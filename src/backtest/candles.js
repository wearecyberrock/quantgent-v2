import { round2 } from '../util.js';
import { tradeStats, wilson } from './metrics.js';

/**
 * Backtest a candle strategy that trades Deriv multipliers (stop distance + reward:risk, time exit).
 * Results are in R (multiples of the amount risked at the stop). Costs are charged in R per trade.
 * Conservative fill rules: signal on a closed candle, entry at that close, and when a later candle touches
 * BOTH the stop and the target the stop is assumed to hit first.
 */
export function backtestCandles(candles, strategy, { costR = 0.05, folds = 6, minWarmup = null } = {}) {
  const warm = minWarmup ?? strategy.warmup ?? 30;
  if (!Array.isArray(candles) || candles.length < warm + 50) throw new Error('Need more candles to backtest.');
  const trades = [];
  let busyUntil = -1;
  for (let i = warm; i < candles.length - 1; i++) {
    if (i <= busyUntil) continue;
    const sig = strategy.candleSignal(candles.slice(Math.max(0, i - 200), i + 1));
    if (!sig || !(sig.stopDistance > 0)) continue;
    const up = sig.type === 'MULTUP', entry = candles[i].close;
    const stop = up ? entry - sig.stopDistance : entry + sig.stopDistance;
    const target = up ? entry + sig.rr * sig.stopDistance : entry - sig.rr * sig.stopDistance;
    const hold = sig.holdBars || 24;
    let r = null, end = i;
    for (let j = i + 1; j < candles.length && j <= i + hold; j++) {
      const c = candles[j]; end = j;
      const hitStop = up ? c.low <= stop : c.high >= stop, hitTarget = up ? c.high >= target : c.low <= target;
      if (hitStop) { r = -1; break; }
      if (hitTarget) { r = sig.rr; break; }
      if (j === i + hold) r = ((up ? c.close - entry : entry - c.close) / sig.stopDistance);
    }
    if (r === null) continue;
    busyUntil = end;
    trades.push({ time: candles[i].time, type: sig.type, r: round2(r - costR), pnl: round2(r - costR) });
  }
  const n = trades.length, wins = trades.filter((t) => t.r > 0).length;
  const expectancyR = n ? round2(trades.reduce((a, t) => a + t.r, 0) / n) : null;
  const foldSize = Math.max(1, Math.floor(n / folds));
  const foldR = [];
  for (let f = 0; f < folds && f * foldSize < n; f++) {
    const part = trades.slice(f * foldSize, f === folds - 1 ? n : (f + 1) * foldSize);
    foldR.push(part.length ? round2(part.reduce((a, t) => a + t.r, 0) / part.length) : null);
  }
  const positiveFolds = foldR.filter((x) => x !== null && x > 0).length;
  const out = { trades: n, winRatePct: n ? round2(wins / n * 100) : null, winRate95: wilson(wins, n), expectancyR, foldExpectancyR: foldR, positiveFolds, costR, stats: tradeStats(trades) };
  out.verdict = n < 100 ? `Only ${n} trades: directional at best (V1 rule: under ~100 trades is not evidence).`
    : expectancyR > 0 && positiveFolds >= folds - 1 ? `Positive expectancy (${expectancyR}R) in ${positiveFolds}/${foldR.length} folds. Candidate: confirm on demo before real money.`
    : 'No stable positive expectancy on this data.';
  return out;
}
