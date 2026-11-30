'use strict';
/**
 * Robust research statistics for Quantgent: is a result real, or luck and overfitting?
 *
 * Our own implementations of published methods (no code copied):
 * - Probabilistic and Deflated Sharpe Ratio: Bailey & López de Prado, "The Sharpe Ratio Efficient Frontier"
 *   (2012) and "The Deflated Sharpe Ratio" (2014).
 * - Probability of Backtest Overfitting by combinatorially symmetric cross-validation (CSCV): Bailey, Borwein,
 *   López de Prado & Zhu (2015).
 * - Benjamini–Hochberg (1995) false discovery rate and Holm (1979) step-down corrections.
 * - Wald–Wolfowitz runs test, Ljung–Box (1978) autocorrelation test, Lo–MacKinlay (1988) variance ratio with the
 *   heteroskedasticity-robust z, and the rescaled-range Hurst estimate.
 * - Inverse normal: Acklam's rational approximation, refined by one Halley step.
 *
 * Everything here describes recorded samples. None of it is a forecast, and none of it changes a strategy, a stake,
 * a risk limit or a promotion gate.
 */

const EULER_GAMMA = 0.5772156649015329;
const TINY = 1e-300;
const EPS = 1e-15;

const finite = (xs) => Array.isArray(xs) && xs.every(Number.isFinite);
function need(xs, n, what) {
  if (!finite(xs) || xs.length < n) throw new Error(`${what} needs at least ${n} finite numbers.`);
}

// ---------- special functions ----------
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];
function lnGamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1;
  let a = LANCZOS[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
// Regularized lower and upper incomplete gamma, P(a, x) and Q(a, x).
function gammaP(a, x) {
  if (!(a > 0) || !(x >= 0)) return NaN;
  if (x === 0) return 0;
  if (x >= a + 1) return 1 - gammaQ(a, x);
  let ap = a, del = 1 / a, sum = del;
  for (let i = 0; i < 1000; i++) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * EPS) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
}
function gammaQ(a, x) {
  if (!(a > 0) || !(x >= 0)) return NaN;
  if (x < a + 1) return 1 - gammaP(a, x);
  let b = x + 1 - a, c = 1 / TINY, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
}
function betaCf(a, b, x) {
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m < 1000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
// Regularized incomplete beta I_x(a, b).
function betaInc(a, b, x) {
  if (!(x >= 0 && x <= 1)) return NaN;
  if (x === 0 || x === 1) return x;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betaCf(a, b, x)) / a : 1 - (bt * betaCf(b, a, 1 - x)) / b;
}
function normCdf(x) {
  if (!Number.isFinite(x)) return x > 0 ? 1 : x < 0 ? 0 : NaN;
  const q = 0.5 * gammaQ(0.5, (x * x) / 2);
  return x >= 0 ? 1 - q : q;
}
const ACK_A = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
const ACK_B = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
const ACK_C = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
const ACK_D = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
function normInv(p) {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  const lo = 0.02425;
  let x;
  if (p < lo || p > 1 - lo) {
    const q = Math.sqrt(-2 * Math.log(p < lo ? p : 1 - p));
    x = (((((ACK_C[0] * q + ACK_C[1]) * q + ACK_C[2]) * q + ACK_C[3]) * q + ACK_C[4]) * q + ACK_C[5]) /
      ((((ACK_D[0] * q + ACK_D[1]) * q + ACK_D[2]) * q + ACK_D[3]) * q + 1);
    if (p > 1 - lo) x = -x;
  } else {
    const q = p - 0.5, r = q * q;
    x = ((((((ACK_A[0] * r + ACK_A[1]) * r + ACK_A[2]) * r + ACK_A[3]) * r + ACK_A[4]) * r + ACK_A[5]) * q) /
      (((((ACK_B[0] * r + ACK_B[1]) * r + ACK_B[2]) * r + ACK_B[3]) * r + ACK_B[4]) * r + 1);
  }
  const e = normCdf(x) - p, u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}
function studentTCdf(t, df) {
  if (!Number.isFinite(t) || !(df > 0)) return NaN;
  const tail = 0.5 * betaInc(df / 2, 0.5, df / (df + t * t));
  return t > 0 ? 1 - tail : tail;
}
const chiSquareSf = (x, k) => (x <= 0 ? 1 : gammaQ(k / 2, x / 2));

// ---------- moments and a seeded generator ----------
function moments(xs) {
  need(xs, 2, 'Moments');
  const n = xs.length, mean = xs.reduce((a, b) => a + b, 0) / n;
  let m2 = 0, m3 = 0, m4 = 0;
  for (const x of xs) { const d = x - mean; m2 += d * d; m3 += d ** 3; m4 += d ** 4; }
  m2 /= n; m3 /= n; m4 /= n;
  return {
    n, mean,
    sd: Math.sqrt((m2 * n) / (n - 1)),
    skew: m2 > 0 ? m3 / m2 ** 1.5 : 0,
    kurtosis: m2 > 0 ? m4 / (m2 * m2) : 3, // not excess: 3 for a normal sample
  };
}
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function quantile(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
function bootstrapMeanCi(xs, { samples = 2000, seed = 1, level = 0.95 } = {}) {
  need(xs, 2, 'The bootstrap');
  const rnd = mulberry32(seed), n = xs.length, means = new Array(samples);
  for (let b = 0; b < samples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += xs[Math.floor(rnd() * n)];
    means[b] = s / n;
  }
  means.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  return { low: quantile(means, tail), high: quantile(means, 1 - tail), samples, seed, level };
}

// ---------- the Sharpe ratio, honestly ----------
// Unannualized Sharpe ratio of the given returns (per trade or per bar).
function sharpe(returns) {
  const m = moments(returns);
  return m.sd > 0 ? m.mean / m.sd : 0;
}
// PSR: the probability that the true Sharpe ratio is above `benchmark`, allowing for skew and fat tails.
function probabilisticSharpe(returns, benchmark = 0) {
  need(returns, 10, 'The probabilistic Sharpe ratio');
  const m = moments(returns), sr = m.sd > 0 ? m.mean / m.sd : 0;
  const denom = 1 - m.skew * sr + ((m.kurtosis - 1) / 4) * sr * sr;
  if (!(denom > 0)) return null;
  const z = ((sr - benchmark) * Math.sqrt(m.n - 1)) / Math.sqrt(denom);
  return { sharpe: sr, benchmark, n: m.n, skew: m.skew, kurtosis: m.kurtosis, z, probability: normCdf(z) };
}
// The Sharpe ratio the best of `trials` independent tries reaches by luck alone, given the variance of the
// trials' Sharpe ratios (same units).
function expectedMaxSharpe(trials, sharpeVariance) {
  if (!Number.isInteger(trials) || trials < 2) throw new Error('Expected maximum Sharpe needs at least 2 trials.');
  if (!(sharpeVariance >= 0)) throw new Error('Sharpe variance must be zero or more.');
  return Math.sqrt(sharpeVariance) *
    ((1 - EULER_GAMMA) * normInv(1 - 1 / trials) + EULER_GAMMA * normInv(1 - 1 / (trials * Math.E)));
}
// DSR: PSR against the luck benchmark of the selection that produced this strategy.
function deflatedSharpe(returns, { trials, sharpeVariance, trialSharpes } = {}) {
  let n = trials, v = sharpeVariance;
  if (Array.isArray(trialSharpes)) {
    need(trialSharpes, 2, 'The deflated Sharpe ratio');
    n = n ?? trialSharpes.length;
    v = v ?? moments(trialSharpes).sd ** 2;
  }
  const benchmark = expectedMaxSharpe(n, v), psr = probabilisticSharpe(returns, benchmark);
  return psr && { ...psr, trials: n, sharpeVariance: v, luckBenchmark: benchmark };
}

// ---------- the probability of backtest overfitting (CSCV) ----------
// matrix: rows are time slices, columns are strategies (P&L or return per slice). For every split of the S blocks
// into two halves, pick the best strategy in one half and see where it ranks in the other.
function probabilityOfOverfitting(matrix, { blocks = 16, metric = 'sharpe' } = {}) {
  if (!Array.isArray(matrix) || !matrix.length || !Array.isArray(matrix[0])) throw new Error('PBO needs a matrix.');
  const T = matrix.length, N = matrix[0].length;
  if (N < 2) throw new Error('PBO needs at least 2 strategies.');
  if (!Number.isInteger(blocks) || blocks < 2 || blocks % 2 || blocks > 16) throw new Error('PBO blocks must be an even number from 2 to 16.');
  if (T < blocks * 2) throw new Error(`PBO needs at least ${blocks * 2} time slices for ${blocks} blocks.`);
  if (matrix.some((r) => r.length !== N || !finite(r))) throw new Error('PBO needs a full matrix of finite numbers.');
  const edges = Array.from({ length: blocks + 1 }, (_, b) => Math.round((b * T) / blocks));
  const score = (rows) => {
    const out = new Array(N);
    for (let j = 0; j < N; j++) {
      let s = 0, s2 = 0;
      for (const i of rows) { s += matrix[i][j]; s2 += matrix[i][j] ** 2; }
      const n = rows.length, mean = s / n, sd = Math.sqrt(Math.max(0, (s2 - n * mean * mean) / Math.max(1, n - 1)));
      out[j] = metric === 'mean' ? mean : sd > 0 ? mean / sd : mean > 0 ? 1e9 : mean < 0 ? -1e9 : 0;
    }
    return out;
  };
  const rowsOf = (set) => set.flatMap((b) => Array.from({ length: edges[b + 1] - edges[b] }, (_, k) => edges[b] + k));
  const logits = [];
  let oosLoss = 0;
  const half = blocks / 2;
  const combo = [];
  const walk = (start) => {
    if (combo.length === half) {
      const inSet = combo.slice(), outSet = [];
      for (let b = 0; b < blocks; b++) if (!inSet.includes(b)) outSet.push(b);
      const is = score(rowsOf(inSet)), oos = score(rowsOf(outSet));
      let best = 0;
      for (let j = 1; j < N; j++) if (is[j] > is[best]) best = j;
      // average rank of the in-sample winner out of sample: 1 = worst, N = best
      let below = 0, equal = 0;
      for (let j = 0; j < N; j++) { if (oos[j] < oos[best]) below++; else if (oos[j] === oos[best]) equal++; }
      const rank = below + (equal + 1) / 2, w = rank / (N + 1);
      logits.push(Math.log(w / (1 - w)));
      let pnl = 0;
      for (const i of rowsOf(outSet)) pnl += matrix[i][best];
      if (pnl < 0) oosLoss++;
      return;
    }
    for (let b = start; b < blocks; b++) { combo.push(b); walk(b + 1); combo.pop(); }
  };
  walk(0);
  const sorted = logits.slice().sort((a, b) => a - b);
  return {
    probability: logits.filter((l) => l <= 0).length / logits.length,
    splits: logits.length,
    medianLogit: quantile(sorted, 0.5),
    outOfSampleLossRate: oosLoss / logits.length,
    strategies: N,
    slices: T,
    blocks,
    metric,
  };
}

// ---------- multiple testing ----------
function benjaminiHochberg(pValues, q = 0.1) {
  if (!finite(pValues)) throw new Error('Benjamini–Hochberg needs finite p-values.');
  const m = pValues.length, order = pValues.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const adjusted = new Array(m);
  let running = 1;
  for (let k = m - 1; k >= 0; k--) {
    running = Math.min(running, (order[k][0] * m) / (k + 1));
    adjusted[order[k][1]] = Math.min(1, running);
  }
  return { adjusted, rejected: adjusted.map((a) => a <= q), q };
}
function holm(pValues, alpha = 0.05) {
  if (!finite(pValues)) throw new Error('Holm needs finite p-values.');
  const m = pValues.length, order = pValues.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const adjusted = new Array(m);
  let running = 0;
  order.forEach(([p, i], k) => { running = Math.max(running, Math.min(1, p * (m - k))); adjusted[i] = running; });
  return { adjusted, rejected: adjusted.map((a) => a <= alpha), alpha };
}
// Two-sided one-sample t-test of the mean against `mu`.
function tTest(xs, mu = 0) {
  const m = moments(xs);
  if (!(m.sd > 0)) return { ...m, t: null, p: m.mean === mu ? 1 : 0 };
  const t = (m.mean - mu) / (m.sd / Math.sqrt(m.n));
  return { ...m, t, df: m.n - 1, p: 2 * (1 - studentTCdf(Math.abs(t), m.n - 1)) };
}

// ---------- is the series random? ----------
function runsTest(outcomes) {
  if (!Array.isArray(outcomes) || outcomes.length < 10) throw new Error('The runs test needs at least 10 outcomes.');
  const b = outcomes.map(Boolean), n1 = b.filter(Boolean).length, n2 = b.length - n1, n = b.length;
  if (!n1 || !n2) return { runs: 1, expected: 1, z: null, p: null, n1, n2 };
  let runs = 1;
  for (let i = 1; i < n; i++) if (b[i] !== b[i - 1]) runs++;
  const expected = (2 * n1 * n2) / n + 1, variance = (2 * n1 * n2 * (2 * n1 * n2 - n)) / (n * n * (n - 1));
  const z = (runs - expected) / Math.sqrt(variance);
  return { runs, expected, z, p: 2 * (1 - normCdf(Math.abs(z))), n1, n2 };
}
function autocorrelations(xs, lags) {
  const n = xs.length, mean = xs.reduce((a, b) => a + b, 0) / n;
  let den = 0;
  for (const x of xs) den += (x - mean) ** 2;
  const out = [];
  for (let k = 1; k <= lags; k++) {
    let num = 0;
    for (let t = k; t < n; t++) num += (xs[t] - mean) * (xs[t - k] - mean);
    out.push(den > 0 ? num / den : 0);
  }
  return out;
}
function ljungBox(xs, lags = 10) {
  need(xs, lags + 10, 'Ljung–Box');
  const n = xs.length, r = autocorrelations(xs, lags);
  const q = n * (n + 2) * r.reduce((a, rk, i) => a + (rk * rk) / (n - i - 1), 0);
  return { q, lags, p: chiSquareSf(q, lags), autocorrelations: r };
}
// Lo–MacKinlay variance ratio of q-period to 1-period returns. 1 = random walk, >1 = trending, <1 = reverting.
function varianceRatio(returns, q = 2) {
  if (!Number.isInteger(q) || q < 2) throw new Error('The variance ratio needs q of 2 or more.');
  need(returns, q * 10, 'The variance ratio');
  const n = returns.length, mu = returns.reduce((a, b) => a + b, 0) / n;
  let s1 = 0;
  for (const r of returns) s1 += (r - mu) ** 2;
  const var1 = s1 / (n - 1);
  let sq = 0;
  for (let t = q - 1; t < n; t++) {
    let sum = 0;
    for (let j = 0; j < q; j++) sum += returns[t - j];
    sq += (sum - q * mu) ** 2;
  }
  const m = q * (n - q + 1) * (1 - q / n), varq = sq / m, ratio = varq / var1;
  let theta = 0;
  for (let j = 1; j < q; j++) {
    let num = 0;
    for (let t = j; t < n; t++) num += (returns[t] - mu) ** 2 * (returns[t - j] - mu) ** 2;
    theta += ((2 * (q - j)) / q) ** 2 * ((n * num) / (s1 * s1));
  }
  const zRobust = theta > 0 ? (Math.sqrt(n) * (ratio - 1)) / Math.sqrt(theta) : null;
  const zSimple = (ratio - 1) / Math.sqrt((2 * (2 * q - 1) * (q - 1)) / (3 * q * n));
  return { q, ratio, zRobust, pRobust: zRobust === null ? null : 2 * (1 - normCdf(Math.abs(zRobust))), zSimple };
}
// Rescaled-range Hurst exponent of a return series: about 0.5 for noise, above for persistence, below for reversion.
function hurstExponent(returns, { minChunk = 8 } = {}) {
  need(returns, 64, 'The Hurst estimate');
  const points = [];
  for (let size = Math.floor(returns.length / 2); size >= minChunk; size = Math.floor(size / 2)) {
    const chunks = Math.floor(returns.length / size);
    let total = 0, used = 0;
    for (let c = 0; c < chunks; c++) {
      const xs = returns.slice(c * size, (c + 1) * size), mean = xs.reduce((a, b) => a + b, 0) / size;
      let cum = 0, hi = -Infinity, lo = Infinity, ss = 0;
      for (const x of xs) { cum += x - mean; hi = Math.max(hi, cum); lo = Math.min(lo, cum); ss += (x - mean) ** 2; }
      const sd = Math.sqrt(ss / size);
      if (sd > 0) { total += (hi - lo) / sd; used++; }
    }
    if (used) points.push({ size, rs: total / used });
  }
  if (points.length < 3) return null;
  const xs = points.map((p) => Math.log(p.size)), ys = points.map((p) => Math.log(p.rs));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0, den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
  return { hurst: num / den, points };
}

// ---------- drawdowns ----------
function drawdownProfile(pnls, startingBalance) {
  if (!finite(pnls) || !(startingBalance > 0)) throw new Error('The drawdown profile needs finite P&L and positive capital.');
  let balance = startingBalance, peak = startingBalance, maxPct = 0, maxAbs = 0, under = 0, longest = 0, sq = 0;
  for (const p of pnls) {
    balance += p;
    if (balance >= peak) { peak = balance; under = 0; } else { under++; longest = Math.max(longest, under); }
    const dd = peak > 0 ? (peak - balance) / peak : 1;
    maxPct = Math.max(maxPct, dd);
    maxAbs = Math.max(maxAbs, peak - balance);
    sq += (dd * 100) ** 2;
  }
  const net = balance - startingBalance;
  return {
    trades: pnls.length,
    netProfit: net,
    maxDrawdownPct: maxPct * 100,
    maxDrawdown: maxAbs,
    longestUnderwaterTrades: longest,
    ulcerIndex: pnls.length ? Math.sqrt(sq / pnls.length) : 0,
    recoveryFactor: maxAbs > 0 ? net / maxAbs : null,
    endsUnderwater: under > 0,
  };
}

module.exports = {
  lnGamma, gammaP, gammaQ, betaInc, normCdf, normInv, studentTCdf, chiSquareSf,
  moments, mulberry32, quantile, bootstrapMeanCi,
  sharpe, probabilisticSharpe, expectedMaxSharpe, deflatedSharpe, probabilityOfOverfitting,
  benjaminiHochberg, holm, tTest,
  runsTest, autocorrelations, ljungBox, varianceRatio, hurstExponent,
  drawdownProfile,
};
