// Standard indicators. Callers pass only data observed at the decision time (no lookahead).
const ready = (xs, n) => Array.isArray(xs) && Number.isInteger(n) && n > 0 && xs.length >= n && xs.every(Number.isFinite);

export function sma(xs, n) { return ready(xs, n) ? xs.slice(-n).reduce((a, b) => a + b, 0) / n : null; }

export function ema(xs, n) {
  if (!ready(xs, n)) return null;
  let v = xs.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const alpha = 2 / (n + 1);
  for (let i = n; i < xs.length; i++) v += alpha * (xs[i] - v);
  return v;
}

export function rsi(xs, n = 14) {
  if (!ready(xs, n + 1)) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) { const d = xs[i] - xs[i - 1]; gain += Math.max(0, d) / n; loss += Math.max(0, -d) / n; }
  for (let i = n + 1; i < xs.length; i++) {
    const d = xs[i] - xs[i - 1];
    gain = (gain * (n - 1) + Math.max(0, d)) / n;
    loss = (loss * (n - 1) + Math.max(0, -d)) / n;
  }
  return loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
}

export function bollinger(xs, n = 20, k = 2) {
  const middle = sma(xs, n);
  if (middle === null) return null;
  const sd = Math.sqrt(xs.slice(-n).reduce((a, x) => a + (x - middle) ** 2, 0) / n);
  return { middle, upper: middle + k * sd, lower: middle - k * sd, sd };
}

/** Kaufman efficiency ratio: net move / path length. 0 = chop, 1 = clean trend. */
export function efficiencyRatio(xs, n = 20) {
  if (!ready(xs, n + 1)) return null;
  const r = xs.slice(-n - 1);
  let path = 0;
  for (let i = 1; i < r.length; i++) path += Math.abs(r[i] - r[i - 1]);
  return path ? Math.abs(r.at(-1) - r[0]) / path : 0;
}

/** Wilder's average true range over candles [{high,low,close}]. */
export function atr(candles, n = 14) {
  if (!Array.isArray(candles) || candles.length < n + 1) return null;
  const tr = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  if (tr.some((x) => !Number.isFinite(x))) return null;
  let v = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < tr.length; i++) v = (v * (n - 1) + tr[i]) / n;
  return v;
}

export function lastDigit(price, pipSize = 2) {
  if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(pipSize) || pipSize < 0 || pipSize > 8) return null;
  return Number(price.toFixed(pipSize).slice(-1));
}
