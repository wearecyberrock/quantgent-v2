import { RiskEngine } from '../risk.js';
import { lastDigit } from '../indicators.js';
import { curveMetrics, tradeStats, wilson } from './metrics.js';
import { round2 } from '../util.js';

/**
 * Backtest a Deriv Rise/Fall tick strategy at a fixed net payout (e.g. 0.95 = win pays 0.95 per 1 staked).
 * Only the observed prefix reaches signal(); entry is delayed by `entryDelayTicks`; positions never overlap.
 * Break-even win rate = 1 / (1 + payout). At payout 0.95 that is 51.28%.
 */
export function backtestTicks(prices, strategy, { startingBalance = 1000, netPayout = 0.95, pipSize = 2, entryDelayTicks = 1, risk = {} } = {}) {
  if (!Array.isArray(prices) || prices.length < 200) throw new Error('Provide at least 200 chronological tick prices (not candles).');
  let t = Date.UTC(2026, 0, 1), balance = startingBalance;
  const r = new RiskEngine({ ...risk, startingBalance, clock: () => t });
  const trades = [], curve = [{ date: 0, equity: balance }];
  for (let i = Math.max(strategy.warmup - 1, 0); i < prices.length; i++) {
    t = Date.UTC(2026, 0, 1) + i * 1000;
    const sig = strategy.signal(prices.slice(Math.max(0, i - 199), i + 1), { pipSize });
    if (!sig) continue;
    const entry = i + entryDelayTicks, exit = entry + (strategy.duration || 5);
    if (exit >= prices.length) break;
    const g = r.allows(balance);
    if (!g.allowed) continue;
    let win;
    if (sig.type === 'CALL') win = prices[exit] > prices[entry];
    else if (sig.type === 'PUT') win = prices[exit] < prices[entry];
    else if (sig.type === 'DIGITEVEN') win = lastDigit(prices[exit], pipSize) % 2 === 0;
    else if (sig.type === 'DIGITODD') win = lastDigit(prices[exit], pipSize) % 2 === 1;
    else continue;
    const profit = round2(win ? g.stake * netPayout : -g.stake);
    t = Date.UTC(2026, 0, 1) + exit * 1000;
    r.rollDay(balance); r.record(profit);
    balance = round2(balance + profit);
    trades.push({ pnl: profit, win });
    curve.push({ date: exit, equity: balance });
    i = exit; // no overlap
  }
  const wins = trades.filter((x) => x.win).length;
  const breakEven = round2(100 / (1 + netPayout));
  return {
    trades: trades.length, winRatePct: trades.length ? round2(wins / trades.length * 100) : null, winRate95: wilson(wins, trades.length),
    breakEvenWinRatePct: breakEven, endBalance: balance, netPnl: round2(balance - startingBalance), stats: tradeStats(trades), curve: curveMetrics(curve),
    verdict: trades.length < 100 ? 'Under 100 trades: directional only.' : (wilson(wins, trades.length)[0] > breakEven ? 'Win rate interval clears break-even on this sample (still history).' : 'Win rate interval does not clear break-even: no evidence of an edge.'),
  };
}
