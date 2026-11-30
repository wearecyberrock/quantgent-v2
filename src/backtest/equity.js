import { sma } from '../indicators.js';
import { trendDecision, sizeShares, DEFAULT_TREND } from '../strategies/trend.js';
import { curveMetrics, tradeStats } from './metrics.js';
import { round2 } from '../util.js';

/**
 * Daily-bar backtest of the trend strategy with realistic timing:
 *  - the decision uses bars up to and including day i (completed bars only);
 *  - the order fills at the OPEN of day i+1, with slippage + costs against you;
 *  - a protective stop fills at the stop price, or at the open if the day gaps through it;
 *  - sizing is the same function the live engine uses.
 * It reports the same period buy-and-hold as the baseline, because a strategy that cannot beat or
 * clearly de-risk the baseline is not worth the complexity.
 */
export function backtestTrend(bars, opts = {}) {
  const o = { startingEquity: 10000, costBps: 5, riskPct: 1, maxPositionPct: 100, holdoutFrac: 0.3, ...opts };
  const params = { ...DEFAULT_TREND, ...(opts.params || {}) };
  if (!Array.isArray(bars) || bars.length < params.slow + 60) throw new Error(`Need at least ${params.slow + 60} daily bars to backtest (have ${bars?.length ?? 0}).`);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (![b.open, b.high, b.low, b.close].every((x) => Number.isFinite(x) && x > 0) || (i && b.date <= bars[i - 1].date)) throw new Error(`Bad or out-of-order bar at index ${i}.`);
  }
  const cost = o.costBps / 10000;
  let cash = o.startingEquity, shares = 0, stop = null, entry = null;
  const curve = [], trades = [], exposure = [];
  let pending = null; // order decided at yesterday's close, fills at today's open

  const closeAt = (price, date, why) => {
    const px = price * (1 - cost);
    cash += shares * px;
    trades.push({ entryDate: entry.date, exitDate: date, entry: round2(entry.price), exit: round2(px), shares, pnl: round2(shares * (px - entry.price)), why });
    shares = 0; stop = null; entry = null;
  };

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (pending) {
      if (pending.action === 'enter' && !shares) {
        const px = b.open * (1 + cost);
        const equity = cash;
        const qty = sizeShares({ equity, price: px, stopDistance: pending.stopDistance, riskPct: o.riskPct, maxPositionPct: o.maxPositionPct, cash });
        if (qty > 0) { cash -= qty * px; shares = qty; entry = { price: px, date: b.date }; stop = px - pending.stopDistance; }
      } else if (pending.action === 'exit' && shares) closeAt(b.open, b.date, 'trend exit');
      pending = null;
    }
    if (shares && stop !== null && b.low <= stop) closeAt(Math.min(b.open, stop), b.date, 'stop');
    curve.push({ date: b.date, equity: cash + shares * b.close });
    exposure.push(shares ? 1 : 0);
    const d = trendDecision(bars.slice(0, i + 1), shares > 0, params);
    if (d.ready && d.action !== 'hold') pending = d;
  }
  if (shares) { const last = bars.at(-1); closeAt(last.close, last.date, 'end of data (marked)'); curve[curve.length - 1].equity = cash; }

  // Baseline: buy at the first tradable open and hold to the end.
  const start = Math.max(params.slow, 1), b0 = bars[start];
  const baseShares = Math.floor(o.startingEquity / (b0.open * (1 + cost)));
  const baseCurve = bars.slice(start).map((b) => ({ date: b.date, equity: o.startingEquity - baseShares * b0.open * (1 + cost) + baseShares * b.close }));
  const live = curve.slice(start);

  const split = Math.floor(live.length * (1 - o.holdoutFrac));
  const seg = (c) => curveMetrics(c);
  const result = {
    period: { from: live[0].date, to: live.at(-1).date, bars: live.length },
    strategy: { all: seg(live), inSample: seg(live.slice(0, split)), holdout: seg(live.slice(split)), exposurePct: round2(exposure.slice(start).reduce((a, b) => a + b, 0) / (exposure.length - start) * 100) },
    buyAndHold: { all: seg(baseCurve), holdout: seg(baseCurve.slice(split)) },
    trades: tradeStats(trades), tradeList: trades,
    assumptions: { costBpsPerSide: o.costBps, riskPct: o.riskPct, maxPositionPct: o.maxPositionPct, params },
  };
  result.verdict = verdict(result);
  return result;
}

/** A blunt, honest read of the result. It never promises returns. */
function verdict(r) {
  const s = r.strategy.holdout, b = r.buyAndHold.holdout;
  if ((r.trades.trades || 0) < 10) return 'Not enough trades to judge (under 10). Use a longer history before trusting any number here.';
  if (s.sharpe == null || b.sharpe == null) return 'Holdout too short to compare.';
  const betterRisk = s.maxDrawdownPct < b.maxDrawdownPct * 0.8;
  const betterSharpe = s.sharpe >= b.sharpe;
  if (betterSharpe && betterRisk) return 'Holdout: better risk-adjusted return AND a clearly smaller drawdown than buy-and-hold. Promising, still only history.';
  if (betterRisk) return 'Holdout: smaller drawdown than buy-and-hold but not better risk-adjusted return. It de-risks; it does not add return.';
  if (betterSharpe) return 'Holdout: better risk-adjusted return than buy-and-hold without a clearly smaller drawdown.';
  return 'Holdout: no improvement over buy-and-hold. No evidence this strategy helps on this data.';
}
