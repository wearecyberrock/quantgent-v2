import { round2 } from '../util.js';
import { monthEnds, DEFAULT_MONTHLY } from '../strategies/monthly.js';

/**
 * Backtest the monthly rule on month-end prices, against buy-and-hold over the same months.
 * series: [{ month, close, divYield? (annual, as a fraction), cashRate? (annual, fraction) }]
 * The decision at month m's close is applied to month m+1's return. A switch costs `costPct`.
 */
export function backtestMonthlySeries(series, { months = DEFAULT_MONTHLY.months, costPct = 0.1 } = {}) {
  const run = (rule) => {
    let eq = 1, peak = 1, dd = 0, inMkt = true, switches = 0; const rets = [];
    for (let i = months; i < series.length - 1; i++) {
      const want = rule(i);
      if (want !== inMkt) { eq *= 1 - costPct / 100; switches++; inMkt = want; }
      const a = series[i], b = series[i + 1];
      const r = inMkt ? b.close / a.close - 1 + (a.divYield || 0) / 12 : (a.cashRate || 0) / 12;
      eq *= 1 + r; rets.push(r); peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    }
    const yrs = rets.length / 12, m = rets.reduce((x, y) => x + y, 0) / rets.length, sd = Math.sqrt(rets.reduce((x, y) => x + (y - m) ** 2, 0) / rets.length);
    return { years: round2(yrs), cagrPct: round2((eq ** (1 / yrs) - 1) * 100), maxDrawdownPct: round2(dd * 100), sharpe: sd ? round2(m / sd * Math.sqrt(12)) : null, tradesPerYear: round2(switches / yrs), growthOf1000: Math.round(1000 * eq) };
  };
  const avg = (i) => series.slice(i - months + 1, i + 1).reduce((a, x) => a + x.close, 0) / months;
  return { from: series[months].month, to: series.at(-1).month, buyAndHold: run(() => true), monthlyTrend: run((i) => series[i].close > avg(i)) };
}

/** Same thing from daily bars (e.g. a broker's history or a CSV). No dividends: compare like with like. */
export function backtestMonthlyBars(bars, opts = {}) {
  const series = monthEnds(bars).map((x) => ({ month: x.month, close: x.close }));
  if (series.length < (opts.months || 10) + 12) throw new Error(`Need at least ${(opts.months || 10) + 12} months of prices (have ${series.length}).`);
  return backtestMonthlySeries(series, opts);
}

/** The S&P 500 since 1871 (monthly, with dividends), from the open `datasets/s-and-p-500` repository (Shiller data). */
export async function sp500History(fetchImpl = globalThis.fetch) {
  const res = await fetchImpl('https://raw.githubusercontent.com/datasets/s-and-p-500/main/data/data.csv', { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Could not download S&P 500 history (HTTP ${res.status}).`);
  const rows = (await res.text()).trim().split('\n').slice(1).map((l) => l.split(','));
  let lastDiv = 0, lastRate = 0;
  return rows.map(([d, p, div, , , rate]) => {
    if (+div > 0) lastDiv = +div; if (+rate > 0) lastRate = +rate;
    return { month: d.slice(0, 7), close: +p, divYield: lastDiv / +p, cashRate: Math.max(0, lastRate - 1) / 100 };
  }).filter((r) => r.close > 0);
}

export async function sp500Report(fetchImpl) {
  const s = await sp500History(fetchImpl);
  const periods = [['1881', 'all 145 years'], ['1950', 'since 1950'], ['1996', 'last 30 years'], ['2010', 'since 2010']];
  return {
    source: 'S&P 500 monthly prices and dividends since 1871 (Shiller data via github.com/datasets/s-and-p-500). Monthly AVERAGE prices, which flatter timing rules slightly.',
    periods: periods.map(([from, label]) => ({ period: label, ...backtestMonthlySeries(s.filter((x) => x.month >= from)) })),
  };
}
