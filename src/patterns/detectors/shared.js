'use strict';

/**
 * Shared math, indicators, swing/ZigZag geometry, and persistent pattern lifecycle
 * helpers for all 8 Quantgent deterministic pattern detection modules.
 *
 * Cardinal invariant: zero lookahead. Every pivot, swing, or pattern confirmation
 * carries `confirmedAt` / `knownAt` equal to or after the bar where it could actually
 * be observed in real time.
 */

function normCandles(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c, idx) => {
      const time = Number(c.time ?? c.t ?? idx);
      const open = Number(c.open ?? c.o);
      const high = Number(c.high ?? c.h);
      const low = Number(c.low ?? c.l);
      const close = Number(c.close ?? c.c);
      const volume = Number(c.volume ?? c.v ?? 0);
      const tickVolume = Number.isFinite(Number(c.tickVolume)) ? Number(c.tickVolume) : null;
      const upTicks = Number.isFinite(Number(c.upTicks)) ? Number(c.upTicks) : null;
      const downTicks = Number.isFinite(Number(c.downTicks)) ? Number(c.downTicks) : null;
      const tickDelta = Number.isFinite(Number(c.tickDelta)) ? Number(c.tickDelta) : null;
      return {
        index: idx,
        time,
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
        tickVolume,
        upTicks,
        downTicks,
        tickDelta,
      };
    })
    .filter(
      (c) =>
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high > 0 &&
        c.low > 0 &&
        c.close > 0 &&
        c.high >= c.low
    );
}

function smaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = prev + k * (values[i] - prev);
    out[i] = prev;
  }
  return out;
}

function atrSeries(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length === 0) return out;
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    if (i < period) {
      sum += tr;
      if (i === period - 1) out[i] = sum / period;
    } else {
      out[i] = (out[i - 1] * (period - 1) + tr) / period;
    }
  }
  return out;
}

function rsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d / period;
    else loss += -d / period;
  }
  out[period] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(0, d)) / period;
    loss = (loss * (period - 1) + Math.max(0, -d)) / period;
    out[i] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

function macdSeries(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const fastEma = emaSeries(closes, fast);
  const slowEma = emaSeries(closes, slow);
  const macdLine = closes.map((_, i) =>
    fastEma[i] !== null && slowEma[i] !== null ? fastEma[i] - slowEma[i] : null
  );
  const validStart = macdLine.findIndex((v) => v !== null);
  const signalLine = new Array(closes.length).fill(null);
  if (validStart >= 0) {
    const sub = macdLine.slice(validStart);
    const subSig = emaSeries(sub, signalPeriod);
    for (let i = 0; i < subSig.length; i++) signalLine[validStart + i] = subSig[i];
  }
  const histogram = macdLine.map((m, i) =>
    m !== null && signalLine[i] !== null ? m - signalLine[i] : null
  );
  return { macdLine, signalLine, histogram };
}

function bollingerSeries(closes, period = 20, mult = 2) {
  const middle = smaSeries(closes, period);
  return closes.map((_, i) => {
    if (middle[i] === null) return null;
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sumSq += (closes[j] - middle[i]) ** 2;
    }
    const sd = Math.sqrt(sumSq / period);
    return {
      middle: middle[i],
      upper: middle[i] + mult * sd,
      lower: middle[i] - mult * sd,
      sd,
      width: middle[i] > 0 ? (2 * mult * sd) / middle[i] : 0,
    };
  });
}

function stochasticSeries(candles, kPeriod = 14, dPeriod = 3) {
  const k = new Array(candles.length).fill(null);
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      hi = Math.max(hi, candles[j].high);
      lo = Math.min(lo, candles[j].low);
    }
    k[i] = hi > lo ? ((candles[i].close - lo) / (hi - lo)) * 100 : 50;
  }
  const d = new Array(candles.length).fill(null);
  for (let i = kPeriod - 1 + dPeriod - 1; i < candles.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - dPeriod + 1; j <= i; j++) {
      if (k[j] === null) ok = false;
      else sum += k[j];
    }
    if (ok) d[i] = sum / dPeriod;
  }
  return { k, d };
}

function adxSeries(candles, period = 14) {
  const n = candles.length;
  const adx = new Array(n).fill(null);
  const plusDi = new Array(n).fill(null);
  const minusDi = new Array(n).fill(null);
  if (n < period * 2 + 1) return { adx, plusDi, minusDi };
  const trArr = new Array(n).fill(0);
  const pDm = new Array(n).fill(0);
  const mDm = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    pDm[i] = up > dn && up > 0 ? up : 0;
    mDm[i] = dn > up && dn > 0 ? dn : 0;
    trArr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close)
    );
  }
  let sTr = 0, sP = 0, sM = 0;
  for (let i = 1; i <= period; i++) {
    sTr += trArr[i];
    sP += pDm[i];
    sM += mDm[i];
  }
  const dx = new Array(n).fill(null);
  for (let i = period; i < n; i++) {
    if (i > period) {
      sTr = sTr - sTr / period + trArr[i];
      sP = sP - sP / period + pDm[i];
      sM = sM - sM / period + mDm[i];
    }
    const pdi = sTr > 0 ? (100 * sP) / sTr : 0;
    const mdi = sTr > 0 ? (100 * sM) / sTr : 0;
    plusDi[i] = pdi;
    minusDi[i] = mdi;
    const sum = pdi + mdi;
    dx[i] = sum > 0 ? (100 * Math.abs(pdi - mdi)) / sum : 0;
  }
  let dxSum = 0;
  let count = 0;
  for (let i = period; i < period * 2; i++) {
    if (dx[i] !== null) {
      dxSum += dx[i];
      count++;
    }
  }
  if (count === period) {
    adx[period * 2 - 1] = dxSum / period;
    for (let i = period * 2; i < n; i++) {
      adx[i] = (adx[i - 1] * (period - 1) + dx[i]) / period;
    }
  }
  return { adx, plusDi, minusDi };
}

function cciSeries(candles, period = 20) {
  const out = new Array(candles.length).fill(null);
  const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
  const smaTp = smaSeries(tp, period);
  for (let i = period - 1; i < candles.length; i++) {
    let md = 0;
    for (let j = i - period + 1; j <= i; j++) md += Math.abs(tp[j] - smaTp[i]);
    md /= period;
    out[i] = md > 0 ? (tp[i] - smaTp[i]) / (0.015 * md) : 0;
  }
  return out;
}

function ichimokuSeries(candles) {
  const n = candles.length;
  const mid = (i, len) => {
    if (i < len - 1) return null;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - len + 1; j <= i; j++) {
      hi = Math.max(hi, candles[j].high);
      lo = Math.min(lo, candles[j].low);
    }
    return (hi + lo) / 2;
  };
  const tenkan = candles.map((_, i) => mid(i, 9));
  const kijun = candles.map((_, i) => mid(i, 26));
  // Note: for zero lookahead at bar i, compare against spanA/B shifted from 26 bars prior.
  const spanA = new Array(n).fill(null);
  const spanB = new Array(n).fill(null);
  for (let i = 26; i < n; i++) {
    const src = i - 26;
    if (tenkan[src] !== null && kijun[src] !== null) {
      spanA[i] = (tenkan[src] + kijun[src]) / 2;
    }
    spanB[i] = mid(src, 52);
  }
  return { tenkan, kijun, spanA, spanB };
}

/**
 * Confirmed fractal pivots (strictly no lookahead: `confirmedAt` is `i + right`).
 */
function confirmedPivots(candles, left = 3, right = 3) {
  const out = [];
  for (let i = left; i < candles.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j < i; j++) {
      if (candles[j].high > candles[i].high) isHigh = false;
      if (candles[j].low < candles[i].low) isLow = false;
    }
    for (let j = i + 1; j <= i + right; j++) {
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) {
      out.push({
        kind: 'high',
        index: i,
        time: candles[i].time,
        price: candles[i].high,
        confirmedAt: i + right,
        confirmedTime: candles[i + right].time,
      });
    }
    if (isLow) {
      out.push({
        kind: 'low',
        index: i,
        time: candles[i].time,
        price: candles[i].low,
        confirmedAt: i + right,
        confirmedTime: candles[i + right].time,
      });
    }
  }
  return out.sort((a, b) => a.index - b.index || (a.kind === 'low' ? -1 : 1));
}

/**
 * ATR-adaptive ZigZag swings with strict alternation (high -> low -> high)
 * and no lookahead (`confirmedAt` is the bar where reversal exceeded `k * ATR`).
 */
function atrZigZag(candles, k = 1.5, atrArr = null) {
  const atr = atrArr || atrSeries(candles, 14);
  const swings = [];
  let dir = 0;
  let ext = null;
  for (let i = 0; i < candles.length; i++) {
    const a = atr[i];
    if (a === null || !(a > 0)) continue;
    if (ext === null) {
      ext = i;
      dir = candles[i].close >= candles[i].open ? 1 : -1;
      continue;
    }
    const move = k * a;
    if (dir === 1) {
      if (candles[i].high >= candles[ext].high) {
        ext = i;
      } else if (candles[ext].high - candles[i].low >= move) {
        swings.push({
          kind: 'high',
          index: ext,
          time: candles[ext].time,
          price: candles[ext].high,
          confirmedAt: i,
          confirmedTime: candles[i].time,
        });
        ext = i;
        dir = -1;
      }
    } else {
      if (candles[i].low <= candles[ext].low) {
        ext = i;
      } else if (candles[i].high - candles[ext].low >= move) {
        swings.push({
          kind: 'low',
          index: ext,
          time: candles[ext].time,
          price: candles[ext].low,
          confirmedAt: i,
          confirmedTime: candles[i].time,
        });
        ext = i;
        dir = 1;
      }
    }
  }
  return swings;
}

function linearFit(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
    syy += (p.y - my) ** 2;
  }
  if (sxx <= 1e-12) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let ssRes = 0;
  for (const p of points) ssRes += (p.y - (intercept + slope * p.x)) ** 2;
  const r2 = syy > 1e-12 ? Math.max(0, 1 - ssRes / syy) : 1;
  return { slope, intercept, r2, rmse: Math.sqrt(ssRes / n) };
}

function makePatternId(category, name, anchorTime, direction) {
  const slug = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return `${category}-${slug}-${anchorTime}-${direction || 'neutral'}`;
}

function clamp01(x) {
  return Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));
}

function buildPattern({
  category,
  name,
  direction = 'neutral',
  status = 'confirmed',
  confidence = 0.65,
  anchorTime,
  detectedAt,
  confirmedAt = null,
  invalidatedAt = null,
  invalidationPrice = null,
  entryZone = null,
  targetPrice = null,
  points = [],
  lines = [],
  zones = [],
  markers = [],
  meta = {},
}) {
  const timeKey = anchorTime ?? points.at(-1)?.time ?? detectedAt ?? 0;
  return {
    id: makePatternId(category, name, timeKey, direction),
    category,
    name,
    direction,
    status,
    confidence: Number(clamp01(confidence).toFixed(3)),
    detectedAt: detectedAt ?? timeKey,
    confirmedAt: confirmedAt ?? (status === 'confirmed' || status === 'playing_out' ? (detectedAt ?? timeKey) : null),
    invalidatedAt,
    invalidationPrice: Number.isFinite(invalidationPrice) ? invalidationPrice : null,
    entryZone,
    targetPrice: Number.isFinite(targetPrice) ? targetPrice : null,
    points,
    lines,
    zones,
    markers,
    meta,
  };
}

/**
 * Update pattern lifecycle states (`forming` -> `confirmed` -> `playing_out` -> `completed` | `failed`)
 * cleanly using price action since detection and optional previous snapshot identity.
 */
function updatePatternLifecycles(patterns, candles, previousById = new Map()) {
  if (!candles.length) return [];
  const last = candles.at(-1);
  const prevClose = candles.length >= 2 ? candles.at(-2).close : last.close;
  return patterns.map((p) => {
    const prev = previousById.get(p.id);
    let status = p.status || 'confirmed';
    let invalidatedAt = p.invalidatedAt || null;

    if (prev && (prev.status === 'completed' || prev.status === 'failed')) {
      return { ...p, status: prev.status, invalidatedAt: prev.invalidatedAt || invalidatedAt, firstSeenAt: prev.firstSeenAt || p.detectedAt };
    }

    if (p.invalidationPrice !== null && (status === 'confirmed' || status === 'playing_out')) {
      if (p.direction === 'bullish' && last.close < p.invalidationPrice) {
        status = 'failed';
        invalidatedAt = last.time;
      } else if (p.direction === 'bearish' && last.close > p.invalidationPrice) {
        status = 'failed';
        invalidatedAt = last.time;
      }
    }

    if (status !== 'failed' && p.targetPrice !== null && (status === 'confirmed' || status === 'playing_out')) {
      if (p.direction === 'bullish' && last.high >= p.targetPrice) {
        status = 'completed';
      } else if (p.direction === 'bearish' && last.low <= p.targetPrice) {
        status = 'completed';
      } else if (
        (p.direction === 'bullish' && last.close > prevClose) ||
        (p.direction === 'bearish' && last.close < prevClose)
      ) {
        if (status === 'confirmed' && prev) status = 'playing_out';
      }
    }

    return {
      ...p,
      status,
      invalidatedAt,
      firstSeenAt: prev?.firstSeenAt || p.detectedAt,
    };
  });
}

module.exports = {
  normCandles,
  smaSeries,
  emaSeries,
  atrSeries,
  rsiSeries,
  macdSeries,
  bollingerSeries,
  stochasticSeries,
  adxSeries,
  cciSeries,
  ichimokuSeries,
  confirmedPivots,
  atrZigZag,
  linearFit,
  makePatternId,
  buildPattern,
  updatePatternLifecycles,
};
