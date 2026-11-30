import { round2 } from '../util.js';

/** Metrics from a daily equity curve [{date, equity}]. Sharpe uses a 0% risk-free rate. */
export function curveMetrics(curve) {
  if (!curve || curve.length < 3) return { days: curve?.length || 0, note: 'Too little data.' };
  const rets = [];
  let peak = curve[0].equity, maxDd = 0;
  for (let i = 1; i < curve.length; i++) {
    rets.push(curve[i].equity / curve[i - 1].equity - 1);
    peak = Math.max(peak, curve[i].equity);
    maxDd = Math.max(maxDd, 1 - curve[i].equity / peak);
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
  const years = rets.length / 252;
  const total = curve.at(-1).equity / curve[0].equity - 1;
  return {
    days: curve.length,
    totalReturnPct: round2(total * 100),
    cagrPct: years > 0 && curve.at(-1).equity > 0 ? round2((Math.pow(curve.at(-1).equity / curve[0].equity, 1 / years) - 1) * 100) : null,
    sharpe: sd > 0 ? round2(mean / sd * Math.sqrt(252)) : null,
    maxDrawdownPct: round2(maxDd * 100),
  };
}

export function tradeStats(trades) {
  const n = trades.length;
  if (!n) return { trades: 0 };
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  const sum = (xs) => xs.reduce((a, t) => a + t.pnl, 0);
  return {
    trades: n,
    winRatePct: round2(wins.length / n * 100),
    avgWin: wins.length ? round2(sum(wins) / wins.length) : 0,
    avgLoss: losses.length ? round2(sum(losses) / losses.length) : 0,
    profitFactor: losses.length && sum(losses) !== 0 ? round2(sum(wins) / Math.abs(sum(losses))) : null,
    netPnl: round2(sum(trades)),
  };
}

/** Wilson 95% interval for a win rate. Assumes independent trades, which markets violate: treat it as a rough guide. */
export function wilson(wins, n) {
  if (!n) return null;
  const z = 1.96, p = wins / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [round2((c - h) * 100), round2((c + h) * 100)];
}
