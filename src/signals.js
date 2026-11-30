import { AlpacaBroker } from './brokers/alpaca.js';
import { IbkrBroker } from './brokers/ibkr.js';
import { monthlyDecision } from './strategies/monthly.js';
import { backtestMonthlyBars, sp500Report } from './backtest/monthly.js';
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
  if (cfg.broker === 'ibkr') return new IbkrBroker({ baseUrl: env.IBKR_GATEWAY_URL });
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
    const { DERIV_STRATEGIES } = await import('./engine/deriv.js');
    const bots = (cfg.bots?.length ? cfg.bots : [cfg]).filter((b) => !symbol || b.symbol === symbol);
    const out = [];
    for (const bot of bots) {
      const strat = DERIV_STRATEGIES[bot.strategy], g = bot.granularity || cfg.granularity;
      const candles = (await derivCandles(bot.symbol, g, 400, deps)).filter((c) => c.time + g <= Date.now() / 1000);
      const sig = strat.at ? strat.at(candles, candles.length - 1, strat.prepare?.(candles)) : strat.candleSignal(candles);
      out.push({ symbol: bot.symbol, strategy: bot.strategy, timeframe: `${g / 3600}h`, asOf: new Date(candles.at(-1).time * 1000).toISOString(), signal: sig ? { type: sig.type, reason: sig.reason, stopDistance: sig.stopDistance, rr: sig.rr } : null });
    }
    return { area: areaId, bots: out };
  }
  const sym = symbol || cfg.symbols[0];
  const p = { ...DEFAULT_TREND, ...cfg.params };
  const monthly = cfg.strategy === 'monthly_trend';
  const bars = (await makeData(cfg, deps).dailyBars(sym, { limit: monthly ? 23 * ((p.months || 10) + 3) : p.slow + 80 }));
  if (monthly) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone }).format(new Date());
    const d = monthlyDecision(bars, false, p, today);
    return { area: areaId, symbol: sym, strategy: '10-month trend', asOf: bars.at(-1)?.date, decision: d.action === 'enter' ? 'hold (be invested)' : 'cash', ready: d.ready, reason: d.reason, monthEndClose: d.close, tenMonthAverage: d.average };
  }
  const d = trendDecision(bars, false, p);
  return { area: areaId, symbol: sym, strategy: 'daily trend filter', asOf: bars.at(-1)?.date, decision: d.action, ready: d.ready, reason: d.reason, close: d.close, slowAverage: d.slow, fastAverage: d.fast, atr: d.atr, stopDistance: d.stopDistance };
}

/** Backtest an area on real history (CSV file, or fetched from the area's data source). Reports the baseline and an honest verdict. */
export async function runBacktest(areas, areaId, { symbol, csv, years = 8, params, deps = {} } = {}) {
  const cfg = areas[areaId];
  if (!cfg) throw new Error(`Unknown area "${areaId}".`);
  if (cfg.kind === 'deriv') {
    const { research } = await import('./backtest/derivlab.js');
    const bots = cfg.bots?.length ? cfg.bots : [cfg];
    const symbols = symbol ? [symbol] : [...new Set(bots.map((b) => b.symbol))];
    return { area: areaId, ...(await research({ symbols, strategies: [...new Set(bots.map((b) => b.strategy))] })) };
  }
  if (cfg.strategy === 'monthly_trend' && !csv && !symbol && areaId === 'us_market') return { area: areaId, ...(await sp500Report(deps.fetch)) };
  const sym = symbol || cfg.symbols[0];
  if (cfg.strategy === 'monthly_trend') {
    const mb = csv ? readBarsCsv(csv) : await makeData(cfg, deps).dailyBars(sym, { limit: Math.round(years * 252) });
    return { area: areaId, symbol: sym, source: csv ? `csv:${csv}` : cfg.broker, bars: mb.length, result: backtestMonthlyBars(mb, { months: cfg.params?.months || 10 }) };
  }
  const bars = csv ? readBarsCsv(csv) : await makeData(cfg, deps).dailyBars(sym, { limit: Math.round(years * 252) });
  return { area: areaId, symbol: sym, source: csv ? `csv:${csv}` : cfg.broker, bars: bars.length, result: backtestTrend(bars, { riskPct: cfg.riskPct, maxPositionPct: cfg.maxPositionPct, params: { ...cfg.params, ...params } }) };
}
