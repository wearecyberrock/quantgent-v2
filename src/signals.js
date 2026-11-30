import { AlpacaBroker } from './brokers/alpaca.js';
import { DerivClient } from './brokers/deriv.js';
import { JseData } from './data/jse.js';
import { readBarsCsv } from './data/csv.js';
import { trendDecision, DEFAULT_TREND } from './strategies/trend.js';
import { CANDLE_STRATEGIES } from './strategies/candles.js';
import { TICK_STRATEGIES } from './strategies/ticks.js';
import { backtestTrend } from './backtest/equity.js';
import { backtestCandles } from './backtest/candles.js';
import { backtestTicks } from './backtest/ticks.js';

/** Market data for an equity area. Read-only: always the paper keys, never the live ones. */
export function makeData(cfg, { env = process.env, fetch: f = globalThis.fetch } = {}) {
  if (cfg.broker === 'jse') return new JseData({ fetch: f });
  return new AlpacaBroker({ keyId: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET, live: false, fetch: f });
}

/** Deriv candles, paged backwards from now. Public data: no token needed. */
export async function derivCandles(symbol, granularity, total = 5000, { client } = {}) {
  const c = client || new DerivClient();
  if (!client) await c.connect();
  try {
    let out = [], end = 'latest';
    while (out.length < total) {
      const page = await c.history(symbol, { style: 'candles', granularity, count: Math.min(5000, total - out.length), end });
      if (!page.length) break;
      out = [...page, ...out];
      end = page[0].time - 1;
      if (page.length < 100) break;
    }
    return out;
  } finally { if (!client) c.close(); }
}

/** What the strategy says RIGHT NOW for a symbol, assuming no current position. Places nothing. */
export async function currentSignal(areas, areaId, symbol, deps = {}) {
  const cfg = areas[areaId];
  if (!cfg) throw new Error(`Unknown area "${areaId}".`);
  if (cfg.kind === 'deriv') {
    const sym = symbol || cfg.symbol;
    const strat = CANDLE_STRATEGIES[cfg.strategy];
    if (!strat) throw new Error(`The configured Deriv strategy "${cfg.strategy}" is a tick strategy; use backtest.`);
    const candles = (await derivCandles(sym, cfg.granularity, 300, deps)).filter((c) => c.time + cfg.granularity <= Date.now() / 1000);
    const sig = strat.candleSignal(candles);
    return { area: areaId, symbol: sym, strategy: cfg.strategy, research: strat.research, asOf: new Date(candles.at(-1).time * 1000).toISOString(), signal: sig ? { type: sig.type, reason: sig.reason, stopDistance: sig.stopDistance } : null, note: sig ? undefined : 'No entry on the latest closed candle (the London breakout only fires 07:00-10:59 UTC).' };
  }
  const sym = symbol || cfg.symbols[0];
  const p = { ...DEFAULT_TREND, ...cfg.params };
  const bars = (await makeData(cfg, deps).dailyBars(sym, { limit: p.slow + 80 }));
  const d = trendDecision(bars, false, p);
  return { area: areaId, symbol: sym, strategy: 'daily trend filter', asOf: bars.at(-1)?.date, decision: d.action, ready: d.ready, reason: d.reason, close: d.close, slowAverage: d.slow, fastAverage: d.fast, atr: d.atr, stopDistance: d.stopDistance };
}

/** Backtest an area on real history (CSV file, or fetched from the area's data source). Reports the baseline and an honest verdict. */
export async function runBacktest(areas, areaId, { symbol, csv, years = 8, params, deps = {} } = {}) {
  const cfg = areas[areaId];
  if (!cfg) throw new Error(`Unknown area "${areaId}".`);
  if (cfg.kind === 'deriv') {
    const sym = symbol || cfg.symbol;
    if (CANDLE_STRATEGIES[cfg.strategy]) {
      const candles = await derivCandles(sym, cfg.granularity, Math.min(20000, years * 24 * 250), deps);
      return { area: areaId, symbol: sym, strategy: cfg.strategy, candles: candles.length, from: new Date(candles[0].time * 1000).toISOString(), result: backtestCandles(candles, CANDLE_STRATEGIES[cfg.strategy]) };
    }
    const prices = (await deps.ticks?.(sym)) ?? null;
    if (!prices) throw new Error('Tick strategies need recorded ticks; pass a JSON price file via the CLI (--ticks file.json).');
    return { area: areaId, symbol: sym, strategy: cfg.strategy, result: backtestTicks(prices, TICK_STRATEGIES[cfg.strategy]) };
  }
  const sym = symbol || cfg.symbols[0];
  const bars = csv ? readBarsCsv(csv) : await makeData(cfg, deps).dailyBars(sym, { limit: Math.round(years * 252) });
  return { area: areaId, symbol: sym, source: csv ? `csv:${csv}` : cfg.broker, bars: bars.length, result: backtestTrend(bars, { riskPct: cfg.riskPct, maxPositionPct: cfg.maxPositionPct, params: { ...cfg.params, ...params } }) };
}
