/**
 * Monthly trend rule ("hold it while it is above its 10-month average"), from Faber, "A Quantitative Approach to
 * Tactical Asset Allocation" (2007). Long-only, no leverage, about one trade a year per symbol.
 *
 *   At each month end: if the close is above the average of the last 10 month-end closes, hold; otherwise hold cash.
 *
 * Tested here on the S&P 500 1881-2026 (monthly data with dividends, `quantgent research --area us_market`):
 * 10.7%/yr with a 43% worst fall, against 9.4%/yr and an 82% worst fall for buy-and-hold. It lags in long bull
 * markets (2010-2026: 12.4% vs 14.2%). Past results, not a promise.
 */
export const DEFAULT_MONTHLY = { months: 10 };

/** Month-end closes from daily bars, excluding the month that contains `today` (not finished yet). */
export function monthEnds(bars, today) {
  const curMonth = today ? today.slice(0, 7) : null;
  const out = [];
  for (const b of bars) {
    const m = b.date.slice(0, 7);
    if (m === curMonth) continue;
    if (out.length && out.at(-1).month === m) out.at(-1).close = b.close, out.at(-1).date = b.date;
    else out.push({ month: m, date: b.date, close: b.close });
  }
  return out;
}

export function monthlyDecision(bars, held, params = {}, today = null) {
  const { months } = { ...DEFAULT_MONTHLY, ...params };
  const me = monthEnds(bars, today);
  if (me.length < months) return { action: 'hold', ready: false, reason: `Need ${months} finished months of prices, have ${me.length}.` };
  const last = me.at(-1), avg = me.slice(-months).reduce((a, x) => a + x.close, 0) / months;
  const above = last.close > avg;
  const base = { ready: true, close: last.close, average: avg, monthEnd: last.date, stopDistance: null };
  const pct = ((last.close / avg - 1) * 100).toFixed(1);
  if (above && !held) return { ...base, action: 'enter', reason: `Month-end close ${last.close.toFixed(2)} is ${pct}% above its ${months}-month average ${avg.toFixed(2)}: hold it.` };
  if (!above && held) return { ...base, action: 'exit', reason: `Month-end close ${last.close.toFixed(2)} is ${pct}% below its ${months}-month average ${avg.toFixed(2)}: move to cash.` };
  return { ...base, action: 'hold', reason: above ? `Above its ${months}-month average (${pct}%): keep holding.` : `Below its ${months}-month average (${pct}%): stay in cash.` };
}

/** Whole shares for an equal-weight slot of the portfolio. */
export function allocationShares({ equity, cash, price, allocationPct, slots, cap }) {
  if (![equity, price].every((x) => Number.isFinite(x) && x > 0)) return 0;
  const target = equity * allocationPct / 100 / Math.max(1, slots);
  return Math.max(0, Math.floor(Math.min(target, Number.isFinite(cash) ? cash : Infinity, Number.isFinite(cap) ? cap : Infinity) / price));
}
