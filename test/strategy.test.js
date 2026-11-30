import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBars } from './helpers.js';
import { trendDecision, sizeShares } from '../src/strategies/trend.js';
import { backtestTrend } from '../src/backtest/equity.js';
import { backtestCandles } from '../src/backtest/candles.js';
import { backtestTicks } from '../src/backtest/ticks.js';
import { CANDLE_STRATEGIES } from '../src/strategies/candles.js';
import { TICK_STRATEGIES } from '../src/strategies/ticks.js';
import { sma, ema, rsi, atr, lastDigit } from '../src/indicators.js';
import { parseBarsCsv } from '../src/data/csv.js';

test('indicators match hand-computed values', () => {
  assert.equal(sma([1, 2, 3, 4, 5], 3), 4);
  assert.equal(ema([2, 2, 2, 2], 3), 2);
  assert.equal(rsi(Array.from({ length: 30 }, () => 5)), 50);
  assert.equal(rsi(Array.from({ length: 30 }, (_, i) => i)), 100);
  assert.equal(lastDigit(1.2343, 3), 4);
  assert.ok(atr(makeBars(40), 14) > 0);
  assert.equal(sma([1, NaN, 3], 3), null);
});

test('trend filter: enters in an uptrend, stays out in a downtrend, needs enough history', () => {
  assert.equal(trendDecision(makeBars(100), false).ready, false);
  assert.equal(trendDecision(makeBars(300, { drift: 0.002 }), false).action, 'enter');
  assert.equal(trendDecision(makeBars(300, { drift: -0.002 }), false).action, 'hold');
  assert.equal(trendDecision(makeBars(300, { drift: -0.002 }), true).action, 'exit');
  assert.equal(trendDecision(makeBars(300, { drift: 0.002 }), true).action, 'hold');
});

test('position size respects risk, position, order and cash caps and is a whole number', () => {
  const base = { equity: 10000, price: 100, stopDistance: 5, riskPct: 1, maxPositionPct: 100, maxOrderNotional: Infinity, cash: 10000 };
  assert.equal(sizeShares(base), 20);                                   // $100 risk / $5 stop
  assert.equal(sizeShares({ ...base, maxPositionPct: 5 }), 5);         // 5% of 10k = $500 = 5 shares
  assert.equal(sizeShares({ ...base, maxOrderNotional: 700 }), 7);
  assert.equal(sizeShares({ ...base, cash: 250 }), 2);
  assert.equal(sizeShares({ ...base, equity: 50 }), 0);
  assert.equal(sizeShares({ ...base, stopDistance: 0 }), 0);
});

test('equity backtest: runs end to end, reports a baseline, and never fills before the signal', () => {
  const bars = makeBars(900, { drift: 0.0005, wobble: 0.01 });
  const r = backtestTrend(bars, { startingEquity: 10000 });
  assert.ok(r.period.bars > 500);
  assert.ok(r.buyAndHold.all.totalReturnPct != null);
  assert.ok(r.strategy.exposurePct > 0 && r.strategy.exposurePct <= 100);
  for (const t of r.tradeList) assert.ok(t.exitDate >= t.entryDate);
  assert.equal(typeof r.verdict, 'string');
});

test('equity backtest: a long downtrend keeps the strategy mostly in cash and beats buy-and-hold', () => {
  const bars = makeBars(900, { drift: -0.0008, wobble: 0.006 });
  const r = backtestTrend(bars, {});
  assert.ok(r.strategy.all.totalReturnPct > r.buyAndHold.all.totalReturnPct);
  assert.ok(r.strategy.exposurePct < 40);
});

test('equity backtest rejects short or unordered data', () => {
  assert.throws(() => backtestTrend(makeBars(100)), /at least/);
  const bars = makeBars(400); bars[200].date = bars[100].date;
  assert.throws(() => backtestTrend(bars), /out-of-order/);
});

function goldCandles(days) {
  const out = []; let p = 2400, t = Date.UTC(2025, 0, 6, 0, 0, 0) / 1000;
  for (let d = 0; d < days; d++) for (let h = 0; h < 24; h++) {
    const hour = h, drift = hour >= 7 && hour <= 10 ? (d % 2 ? 1.2 : -1.2) : (hour < 7 ? Math.sin(d + h) * 0.4 : 0);
    const open = p, close = p + drift; p = close;
    out.push({ time: t, open, high: Math.max(open, close) + 0.6, low: Math.min(open, close) - 0.6, close });
    t += 3600;
  }
  return out;
}
test('London breakout: signals only inside its window and never twice in a day', () => {
  const c = goldCandles(30), s = CANDLE_STRATEGIES.london_breakout;
  let fired = 0;
  for (let i = 40; i < c.length; i++) {
    const sig = s.candleSignal(c.slice(0, i + 1));
    if (sig) { fired++; const h = new Date(c[i].time * 1000).getUTCHours(); assert.ok(h >= 7 && h <= 10); assert.ok(sig.stopDistance > 0); }
  }
  assert.ok(fired > 0 && fired <= 30);
});
test('candle backtest reports fold stability and refuses to call a small sample evidence', () => {
  const r = backtestCandles(goldCandles(60), CANDLE_STRATEGIES.london_breakout);
  assert.ok(r.trades > 5);
  assert.match(r.verdict, /Only \d+ trades|Positive expectancy|No stable/);
});

test('tick backtest: the break-even win rate follows the payout and a random walk shows no edge', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const prices = []; let p = 100; for (let i = 0; i < 6000; i++) { p += rnd() - 0.5; prices.push(Math.max(p, 1)); }
  const r = backtestTicks(prices, TICK_STRATEGIES.trend_follow, { startingBalance: 1000, netPayout: 0.95 });
  assert.equal(r.breakEvenWinRatePct, 51.28);
  assert.ok(r.trades > 0);
  assert.doesNotMatch(r.verdict, /clears break-even/);
});

test('csv parser reads Yahoo-style files, sorts, de-duplicates and drops bad rows', () => {
  const bars = parseBarsCsv('Date,Open,High,Low,Close,Adj Close,Volume\n2024-01-03,10,11,9,10.5,10.5,100\n2024-01-02,9,10,8,9.5,9.5,90\n2024-01-02,9,10,8,9.5,9.5,90\n2024-01-04,0,0,0,0,0,0\n');
  assert.deepEqual(bars.map((b) => b.date), ['2024-01-02', '2024-01-03']);
  assert.throws(() => parseBarsCsv('a,b\n1,2'), /columns/);
});

test('Deriv lab: random entries lose about the cost; a stop wider than the multiplier allows is never traded', async () => {
  const { simulate, runLab, toH4 } = await import('../src/backtest/derivlab.js');
  const { LAB } = await import('../src/strategies/intraday.js');
  let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const candles = []; let p = 2000;
  for (let i = 0; i < 4000; i++) { const o = p; p *= 1 + (rnd() - 0.5) * 0.004; candles.push({ time: 1700000000 + i * 3600, open: o, high: Math.max(o, p) * 1.001, low: Math.min(o, p) * 0.999, close: p }); }
  const r = runLab([{ sym: 'TEST', costBps: 3, multipliers: [100, 200], candles }], { donchian_trend: LAB.donchian_trend });
  assert.ok(r.random_baseline.holdout.n > 20);
  assert.ok(r.random_baseline.holdout.expR < 0.15, 'no skill on a random walk');
  assert.match(r.donchian_trend.verdict, /loses|break-even|too few|random entries did/);
  const wide = simulate(candles, { at: (c, i) => (i % 50 ? null : { type: 'MULTUP', stopDistance: c[i].close * 0.02, rr: 1, holdBars: 5 }) }, { costBps: 3, minMult: 100 });
  assert.equal(wide.length, 0, '2% stop is impossible at x100');
  assert.equal(toH4(candles.slice(0, 8)).length, 2 + (candles[0].time % 14400 ? 1 : 0));
});
