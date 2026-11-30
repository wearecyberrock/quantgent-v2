import { sma, atr } from '../indicators.js';

/**
 * Daily trend filter for equities and ETFs (long-only, flat otherwise).
 *
 *   enter when close > SMA(slow) * (1 + band) and SMA(fast) > SMA(slow)
 *   exit  when close < SMA(slow) * (1 - band) or SMA(fast) < SMA(slow)
 *   protective stop at stopAtr x ATR(atrPeriod) below the entry
 *
 * Why this rule: trend-following has a long published record on real markets (AQR, "A Century of Evidence on
 * Trend-Following Investing") and mostly works by cutting drawdowns, not by beating buy-and-hold in good years.
 * That is a documented tendency, not a promise: run `quantgent backtest` on your own data first.
 * Decisions use COMPLETED daily bars only; the order is placed on the next session.
 */
export const DEFAULT_TREND = { fast: 50, slow: 200, band: 0.005, atrPeriod: 20, stopAtr: 3 };

export function trendDecision(bars, held, params = {}) {
  const p = { ...DEFAULT_TREND, ...params };
  if (!Array.isArray(bars) || bars.length < p.slow + 1) return { action: 'hold', reason: `Need ${p.slow + 1} daily bars, have ${bars?.length ?? 0}.`, ready: false };
  const closes = bars.map((b) => b.close);
  const slow = sma(closes, p.slow), fast = sma(closes, p.fast), close = closes.at(-1), a = atr(bars, p.atrPeriod);
  if (![slow, fast, close, a].every(Number.isFinite)) return { action: 'hold', reason: 'Bad price data.', ready: false };
  const up = close > slow * (1 + p.band) && fast > slow;
  const down = close < slow * (1 - p.band) || fast < slow;
  const base = { ready: true, close, slow, fast, atr: a, stopDistance: p.stopAtr * a };
  if (!held && up) return { ...base, action: 'enter', reason: `Close ${close.toFixed(2)} is above the ${p.slow}-day average ${slow.toFixed(2)} and the ${p.fast}-day is above it.` };
  if (held && down) return { ...base, action: 'exit', reason: `Close ${close.toFixed(2)} fell below the trend filter (${p.slow}-day ${slow.toFixed(2)}).` };
  return { ...base, action: 'hold', reason: held ? 'Trend intact; holding.' : 'No trend; staying in cash.' };
}

/** Whole shares so that being stopped out loses about riskPct of equity, capped by position and order limits. */
export function sizeShares({ equity, price, stopDistance, riskPct, maxPositionPct, maxOrderNotional, cash }) {
  if (![equity, price, stopDistance].every((x) => Number.isFinite(x) && x > 0)) return 0;
  const byRisk = (equity * riskPct / 100) / stopDistance;
  const byPosition = (equity * maxPositionPct / 100) / price;
  const byOrder = Number.isFinite(maxOrderNotional) ? maxOrderNotional / price : Infinity;
  const byCash = Number.isFinite(cash) ? cash / price : Infinity;
  return Math.max(0, Math.floor(Math.min(byRisk, byPosition, byOrder, byCash)));
}
