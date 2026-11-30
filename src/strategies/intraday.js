import { atr } from '../indicators.js';

/**
 * Intraday candidates for Deriv multipliers (H1). Standard textbook settings, NOT tuned to the data.
 * Each exposes at(candles, i, ctx) -> signal using only candles[0..i] (closed bars), and an optional exit().
 * prepare() precomputes indicator series once so the backtest is fast; the live engine calls the same code.
 */
function emaSeries(xs, n) { const out = new Array(xs.length).fill(null); if (xs.length < n) return out; let v = xs.slice(0, n).reduce((a, b) => a + b, 0) / n; out[n - 1] = v; const k = 2 / (n + 1); for (let i = n; i < xs.length; i++) { v += k * (xs[i] - v); out[i] = v; } return out; }
function rsiSeries(xs, n) {
  const out = new Array(xs.length).fill(null); if (xs.length <= n) return out;
  let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = xs[i] - xs[i - 1]; g += Math.max(0, d) / n; l += Math.max(0, -d) / n; }
  out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = n + 1; i < xs.length; i++) { const d = xs[i] - xs[i - 1]; g = (g * (n - 1) + Math.max(0, d)) / n; l = (l * (n - 1) + Math.max(0, -d)) / n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
  return out;
}
function atrSeries(c, n) {
  const out = new Array(c.length).fill(null); if (c.length <= n) return out;
  const tr = c.map((x, i) => i ? Math.max(x.high - x.low, Math.abs(x.high - c[i - 1].close), Math.abs(x.low - c[i - 1].close)) : x.high - x.low);
  let v = tr.slice(1, n + 1).reduce((a, b) => a + b, 0) / n; out[n] = v;
  for (let i = n + 1; i < c.length; i++) { v = (v * (n - 1) + tr[i]) / n; out[i] = v; }
  return out;
}
const base = (c) => { const close = c.map((x) => x.close); return { close, e5: emaSeries(close, 5), e20: emaSeries(close, 20), e50: emaSeries(close, 50), e200: emaSeries(close, 200), r2: rsiSeries(close, 2), a14: atrSeries(c, 14) }; };

export const LAB = {
  donchian_trend: {
    name: 'Donchian 20 breakout with 200-EMA trend filter', prepare: base,
    at(c, i, s) {
      if (i < 210 || !s.e200[i] || !s.a14[i]) return null;
      let hi = -Infinity, lo = Infinity; for (let k = i - 20; k < i; k++) { hi = Math.max(hi, c[k].high); lo = Math.min(lo, c[k].low); }
      const x = c[i].close;
      if (x > hi && x > s.e200[i]) return { type: 'MULTUP', stopDistance: 1.5 * s.a14[i], rr: 2, holdBars: 48, reason: '20-bar high breakout above the 200 EMA' };
      if (x < lo && x < s.e200[i]) return { type: 'MULTDOWN', stopDistance: 1.5 * s.a14[i], rr: 2, holdBars: 48, reason: '20-bar low breakdown below the 200 EMA' };
      return null;
    },
  },
  ema_cross: {
    name: 'EMA 20/50 cross with 200-EMA filter', prepare: base,
    at(c, i, s) {
      if (i < 210 || !s.e200[i] || !s.a14[i]) return null;
      const upX = s.e20[i - 1] <= s.e50[i - 1] && s.e20[i] > s.e50[i], dnX = s.e20[i - 1] >= s.e50[i - 1] && s.e20[i] < s.e50[i];
      if (upX && c[i].close > s.e200[i]) return { type: 'MULTUP', stopDistance: 1.5 * s.a14[i], rr: 2, holdBars: 48, reason: 'EMA 20 crossed above 50, above the 200 EMA' };
      if (dnX && c[i].close < s.e200[i]) return { type: 'MULTDOWN', stopDistance: 1.5 * s.a14[i], rr: 2, holdBars: 48, reason: 'EMA 20 crossed below 50, below the 200 EMA' };
      return null;
    },
  },
  rsi2_pullback: {
    name: 'RSI(2) pullback in the 200-EMA trend', prepare: base,
    at(c, i, s) {
      if (i < 210 || !s.e200[i] || !s.a14[i] || s.r2[i] == null) return null;
      const x = c[i].close;
      if (x > s.e200[i] && s.r2[i] < 10) return { type: 'MULTUP', stopDistance: 2 * s.a14[i], rr: null, holdBars: 24, reason: 'RSI(2) oversold in an uptrend', exitDir: 1 };
      if (x < s.e200[i] && s.r2[i] > 90) return { type: 'MULTDOWN', stopDistance: 2 * s.a14[i], rr: null, holdBars: 24, reason: 'RSI(2) overbought in a downtrend', exitDir: -1 };
      return null;
    },
    // exit when price crosses back over the 5 EMA in our favour (direction taken from the bar that entered)
    exitFor: (dir) => (c, j, s) => (dir > 0 ? c[j].close > s.e5[j] : c[j].close < s.e5[j]),
  },
};
// The lab simulator reads sig.exit; attach it per signal.
for (const s of Object.values(LAB)) if (s.exitFor) { const at = s.at; s.at = function (c, i, ctx) { const sig = at.call(this, c, i, ctx); if (sig) sig.exit = s.exitFor(sig.exitDir); return sig; }; }
