/**
 * Gold London breakout on Deriv multipliers (frxXAUUSD, H1), ported from Quantgent V1.
 *
 * Asian range = 00:00-06:59 UTC. Between 07:00 and 10:59 UTC the first H1 close outside the range is traded
 * in that direction: stop at the range middle, target 1.5x the range, closed by 20:00 UTC.
 *
 * RESEARCH STATUS (V1 notes, not re-verified here): positive in all 6 out-of-sample folds, +0.32R a trade,
 * 68 trades, positive at 2x costs, but it did NOT pass the strict multiple-testing gate. It is a CANDIDATE:
 * confirm it on demo and with `quantgent backtest deriv` on fresh data before trusting it with money.
 */
export const CANDLE_STRATEGIES = {
  london_breakout: {
    name: 'Gold London Breakout (H1) - candidate', granularity: 3600, warmup: 30, research: 'candidate',
    candleSignal(candles) {
      const last = candles.at(-1), h = new Date(last.time * 1000).getUTCHours();
      if (h < 7 || h > 10) return null;
      const day = Math.floor(last.time / 86400);
      const today = candles.filter((c) => Math.floor(c.time / 86400) === day);
      const asian = today.filter((c) => new Date(c.time * 1000).getUTCHours() < 7);
      if (asian.length < 5) return null;
      const hi = Math.max(...asian.map((c) => c.high)), lo = Math.min(...asian.map((c) => c.low)), mid = (hi + lo) / 2;
      const session = today.filter((c) => new Date(c.time * 1000).getUTCHours() >= 7 && c.time < last.time);
      if (session.some((c) => c.close > hi || c.close < lo)) return null; // only the first breakout of the day
      const holdBars = Math.max(1, 20 - h), range = hi - lo;
      if (last.close > hi) return { type: 'MULTUP', stopDistance: last.close - mid, rr: 1.5 * range / (last.close - mid), holdBars, reason: `Breakout above the Asian range ${lo.toFixed(2)}-${hi.toFixed(2)}` };
      if (last.close < lo) return { type: 'MULTDOWN', stopDistance: mid - last.close, rr: 1.5 * range / (mid - last.close), holdBars, reason: `Breakout below the Asian range ${lo.toFixed(2)}-${hi.toFixed(2)}` };
      return null;
    },
  },
};
