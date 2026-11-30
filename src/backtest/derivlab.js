import fs from 'node:fs';
import { DerivClient } from '../brokers/deriv.js';
import { derivCandles } from '../signals.js';
import { homePath } from '../home.js';
import { DERIV_STRATEGIES } from '../engine/deriv.js';
import { round2, sleep } from '../util.js';

/**
 * The Deriv research lab: any strategy x any Deriv multiplier market, with Deriv's REAL commission (read from a
 * live proposal), the rule that a stop must fit inside the stake at the smallest multiplier, a 60/40 time split,
 * and a random-entry baseline so "made money" can be told apart from "the market went up".
 */
const SLIP_BPS = 1;
let seed = 12345;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
export const RANDOM_BASELINE = {
  name: 'Random entries (baseline)', prepare: DERIV_STRATEGIES.donchian_trend.prepare,
  at(c, i, s) { if (!s.a14[i] || rnd() > 0.03) return null; return { type: rnd() < 0.5 ? 'MULTUP' : 'MULTDOWN', stopDistance: 1.5 * s.a14[i], rr: 2, holdBars: 48 }; },
};

export function toH4(c) {
  const out = []; let cur = null;
  for (const x of c) {
    const b = Math.floor(x.time / 14400) * 14400;
    if (!cur || cur.time !== b) { if (cur) out.push(cur); cur = { time: b, open: x.open, high: x.high, low: x.low, close: x.close }; }
    else { cur.high = Math.max(cur.high, x.high); cur.low = Math.min(cur.low, x.low); cur.close = x.close; }
  }
  if (cur) out.push(cur);
  return out;
}

/** Trades with R after costs. Entry at the signal candle's close; stop checked before target inside a bar. */
export function simulate(candles, strat, { costBps, minMult = 100 }) {
  const trades = []; let busy = -1;
  const ctx = strat.prepare ? strat.prepare(candles) : null;
  for (let i = strat.at ? 210 : 40; i < candles.length - 1; i++) {
    if (i <= busy) continue;
    const sig = strat.at ? strat.at(candles, i, ctx) : strat.candleSignal(candles.slice(Math.max(0, i - 200), i + 1));
    if (!sig || !(sig.stopDistance > 0)) continue;
    const entry = candles[i].close, stopFrac = sig.stopDistance / entry;
    if (stopFrac * minMult > 1) continue;
    const up = sig.type === 'MULTUP';
    const stop = up ? entry - sig.stopDistance : entry + sig.stopDistance;
    const target = sig.rr ? (up ? entry + sig.rr * sig.stopDistance : entry - sig.rr * sig.stopDistance) : null;
    const hold = sig.holdBars || 24;
    let r = null, end = i;
    for (let j = i + 1; j < candles.length && j <= i + hold; j++) {
      const c = candles[j]; end = j;
      if (up ? c.low <= stop : c.high >= stop) { r = -1; break; }
      if (target !== null && (up ? c.high >= target : c.low <= target)) { r = sig.rr; break; }
      const move = (up ? c.close - entry : entry - c.close) / sig.stopDistance;
      if (sig.exit && sig.exit(candles, j, ctx)) { r = move; break; }
      if (j === i + hold) r = move;
    }
    if (r === null) continue;
    const costR = ((costBps + SLIP_BPS) / 1e4) / stopFrac;
    trades.push({ t: candles[i].time, r: r - costR, costR });
    busy = end;
  }
  return trades;
}
export const stats = (ts) => {
  const n = ts.length; if (!n) return { n: 0, expR: null, winPct: null, sumR: 0 };
  const s = ts.reduce((a, t) => a + t.r, 0);
  return { n, expR: round2(s / n), winPct: round2(ts.filter((t) => t.r > 0).length / n * 100), sumR: round2(s) };
};

/** Cached candles + real commission for one market. Respects Deriv's history rate limit. */
export async function marketData(client, sym, { refresh = false } = {}) {
  const dir = homePath('data', 'deriv'); fs.mkdirSync(dir, { recursive: true });
  const file = `${dir}/${sym}.json`;
  if (!refresh && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 12 * 3600_000) return JSON.parse(fs.readFileSync(file, 'utf8'));
  for (let attempt = 0; ; attempt++) {
    try {
      const cf = await client.send({ contracts_for: sym });
      const m = cf.contracts_for.available.find((x) => x.contract_type === 'MULTUP');
      if (!m) return null;
      const mults = m.multiplier_range.map(Number);
      const p = (await client.send({ proposal: 1, amount: 10, basis: 'stake', contract_type: 'MULTUP', currency: 'USD', underlying_symbol: sym, multiplier: mults[0], limit_order: { stop_loss: 5 } })).proposal;
      const candles = await derivCandles(sym, 3600, 9000, { client });
      const data = { sym, multipliers: mults, costBps: round2(p.commission / (10 * mults[0]) * 1e4), candles, at: Date.now() };
      fs.writeFileSync(file, JSON.stringify(data));
      return data;
    } catch (e) {
      if (attempt >= 5) throw e;
      await sleep(/rate limit/i.test(e.message) ? 65000 : 5000);
    }
  }
}

/** Run strategies x markets. Returns per-strategy aggregates (dev = first 60%, holdout = last 40%) and per-market rows. */
export function runLab(markets, strategies, { tf = 'h1' } = {}) {
  const out = {};
  for (const [name, strat] of Object.entries({ ...strategies, random_baseline: RANDOM_BASELINE })) {
    if (tf === 'h4' && name === 'london_breakout') continue;
    seed = 12345;
    const rows = []; const dev = [], hold = [];
    for (const m of markets) {
      const c = tf === 'h4' ? toH4(m.candles) : m.candles;
      const cut = c[Math.floor(c.length * 0.6)].time;
      const ts = simulate(c, strat, { costBps: m.costBps, minMult: Math.min(...m.multipliers) });
      const d = ts.filter((t) => t.t < cut), h = ts.filter((t) => t.t >= cut);
      dev.push(...d); hold.push(...h);
      rows.push({ market: m.sym, costBps: m.costBps, dev: stats(d), holdout: stats(h) });
    }
    out[name] = { dev: stats(dev), holdout: stats(hold), marketsPositiveHoldout: `${rows.filter((r) => r.holdout.expR > 0).length}/${rows.length}`, rows };
  }
  const base = out.random_baseline.holdout.expR;
  for (const [k, v] of Object.entries(out)) {
    if (k === 'random_baseline') continue;
    const e = v.holdout.expR;
    v.verdict = v.holdout.n < 100 ? 'too few trades to judge'
      : e <= 0 ? 'loses after Deriv costs'
      : e < 0.1 ? 'about break-even after Deriv costs: no usable edge'
      : e > base + 0.1 ? 'positive and clearly better than random entries: a candidate for demo testing'
      : 'positive, but random entries did about as well: market drift, not skill';
  }
  return out;
}

export async function research({ symbols, tf = 'h1', strategies = null, refresh = false, log = () => {} } = {}) {
  const client = new DerivClient(); await client.connect();
  try {
    if (!symbols?.length) {
      const act = (await client.send({ active_symbols: 'brief' })).active_symbols;
      symbols = act.filter((s) => ['forex', 'commodities', 'cryptocurrency'].includes(s.market)).map((s) => s.underlying_symbol);
    }
    const markets = [];
    for (const sym of symbols) { log(`loading ${sym}...`); const d = await marketData(client, sym, { refresh }); if (d) markets.push(d); }
    const strats = strategies ? Object.fromEntries(strategies.map((s) => [s, DERIV_STRATEGIES[s]])) : DERIV_STRATEGIES;
    return { tf, markets: markets.length, results: runLab(markets, strats, { tf }) };
  } finally { client.close(); }
}
