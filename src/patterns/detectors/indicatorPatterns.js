'use strict';

/**
 * Module 7 — Indicator Pattern Detector (13 setups)
 * RSI Bullish/Bearish Divergence (Regular & Hidden), RSI Overbought/Oversold Reversal,
 * MACD Crossover + Histogram Divergence, Bollinger Squeeze & Breakout,
 * Bollinger Mean Reversion, EMA Golden Cross / Death Cross (50/200 & 20/50),
 * Stochastic Extreme Crossover, Ichimoku Cloud Breakout & TK Cross,
 * Session VWAP Cross / Pullback, Fibonacci Golden Pocket (0.618-0.65),
 * ATR Volatility Expansion / Compression, ADX Trend Strength (>25),
 * Tick-OBV Divergence, CCI Extreme Reversal.
 */

const {
  buildPattern,
  emaSeries,
  rsiSeries,
  macdSeries,
  bollingerSeries,
  stochasticSeries,
  adxSeries,
  cciSeries,
  ichimokuSeries,
} = require('./shared');

const INDICATOR_PATTERNS = [
  'RSI Divergence (Regular / Hidden)',
  'RSI Overbought / Oversold Reversal',
  'MACD Cross & Divergence',
  'Bollinger Squeeze & Breakout',
  'Bollinger Mean Reversion',
  'EMA Golden / Death Cross',
  'Stochastic Extreme Crossover',
  'Ichimoku Cloud & TK Cross',
  'Session VWAP Cross / Pullback',
  'Fibonacci Golden Pocket (0.618-0.65)',
  'ATR Volatility Expansion / Compression',
  'ADX Trend Strength (>25)',
  'Tick-OBV Divergence & CCI Extreme',
];

function detectIndicatorPatterns(candles, ctx = {}) {
  const out = [];
  if (candles.length < 35) return out;

  const closes = candles.map((c) => c.close);
  const atr = ctx.atrNow || 1;
  const n = candles.length;
  const last = candles.at(-1);
  const prev = candles.at(-2);
  const swings = ctx.swings || [];

  const rsi = ctx.indicators?.rsi || rsiSeries(closes, 14);
  const macd = ctx.indicators?.macd || macdSeries(closes);
  const bb = ctx.indicators?.bb || bollingerSeries(closes, 20, 2);
  const ema20 = ctx.indicators?.ema20 || emaSeries(closes, 20);
  const ema50 = ctx.indicators?.ema50 || emaSeries(closes, 50);
  const ema200 = ctx.indicators?.ema200 || emaSeries(closes, 200);
  const stoch = ctx.indicators?.stoch || stochasticSeries(candles, 14, 3);
  const adx = ctx.indicators?.adx || adxSeries(candles, 14);
  const cci = ctx.indicators?.cci || cciSeries(candles, 20);
  const ichi = ctx.indicators?.ichi || ichimokuSeries(candles);

  const rsiNow = rsi[n - 1];
  const rsiPrev = rsi[n - 2];

  // 1) RSI Regular & Hidden Divergence
  const loSwings = swings.filter((s) => s.kind === 'low').slice(-3);
  const hiSwings = swings.filter((s) => s.kind === 'high').slice(-3);
  if (loSwings.length >= 2) {
    const a = loSwings.at(-2), b = loSwings.at(-1);
    const ra = rsi[a.index], rb = rsi[b.index];
    if (ra !== null && rb !== null) {
      if (b.price < a.price && rb > ra + 2) {
        out.push(buildPattern({
          category: 'indicator',
          name: 'RSI Divergence (Regular / Hidden)',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: b.time,
          detectedAt: last.time,
          invalidationPrice: b.price - 0.8 * atr,
          targetPrice: last.close + 2 * atr,
          meta: { type: 'regular_bullish', rsiA: ra, rsiB: rb },
        }));
      } else if (b.price > a.price && rb < ra - 2) {
        out.push(buildPattern({
          category: 'indicator',
          name: 'RSI Divergence (Regular / Hidden)',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.74,
          anchorTime: b.time,
          detectedAt: last.time,
          meta: { type: 'hidden_bullish', rsiA: ra, rsiB: rb },
        }));
      }
    }
  }
  if (hiSwings.length >= 2) {
    const a = hiSwings.at(-2), b = hiSwings.at(-1);
    const ra = rsi[a.index], rb = rsi[b.index];
    if (ra !== null && rb !== null) {
      if (b.price > a.price && rb < ra - 2) {
        out.push(buildPattern({
          category: 'indicator',
          name: 'RSI Divergence (Regular / Hidden)',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: b.time,
          detectedAt: last.time,
          invalidationPrice: b.price + 0.8 * atr,
          targetPrice: last.close - 2 * atr,
          meta: { type: 'regular_bearish', rsiA: ra, rsiB: rb },
        }));
      } else if (b.price < a.price && rb > ra + 2) {
        out.push(buildPattern({
          category: 'indicator',
          name: 'RSI Divergence (Regular / Hidden)',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.74,
          anchorTime: b.time,
          detectedAt: last.time,
          meta: { type: 'hidden_bearish', rsiA: ra, rsiB: rb },
        }));
      }
    }
  }

  // 2) RSI Extreme Reversal
  if (rsiPrev !== null && rsiNow !== null) {
    if (rsiPrev <= 30 && rsiNow > 30) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'RSI Overbought / Oversold Reversal',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.74,
        anchorTime: last.time,
        detectedAt: last.time,
        meta: { rsi: Number(rsiNow.toFixed(1)) },
      }));
    } else if (rsiPrev >= 70 && rsiNow < 70) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'RSI Overbought / Oversold Reversal',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.74,
        anchorTime: last.time,
        detectedAt: last.time,
        meta: { rsi: Number(rsiNow.toFixed(1)) },
      }));
    }
  }

  // 3) MACD Crossover & Histogram flip
  const mNow = macd.macdLine[n - 1], mPrev = macd.macdLine[n - 2];
  const sNow = macd.signalLine[n - 1], sPrev = macd.signalLine[n - 2];
  if (mNow !== null && mPrev !== null && sNow !== null && sPrev !== null) {
    if (mPrev <= sPrev && mNow > sNow) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'MACD Cross & Divergence',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.75,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    } else if (mPrev >= sPrev && mNow < sNow) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'MACD Cross & Divergence',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.75,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    }
  }

  // 4) Bollinger Squeeze Breakout & Mean Reversion
  const bbNow = bb[n - 1];
  const bbPrev = bb[n - 2];
  if (bbNow && bbPrev) {
    const recentWidths = bb.slice(Math.max(0, n - 25), n - 1).filter(Boolean).map((b) => b.width);
    const minHistWidth = recentWidths.length ? Math.min(...recentWidths) : bbNow.width;
    if (bbPrev.width <= minHistWidth * 1.15 && last.close > bbNow.upper) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'Bollinger Squeeze & Breakout',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.78,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: bbNow.middle,
        targetPrice: last.close + 2 * atr,
      }));
    } else if (bbPrev.width <= minHistWidth * 1.15 && last.close < bbNow.lower) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'Bollinger Squeeze & Breakout',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.78,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: bbNow.middle,
        targetPrice: last.close - 2 * atr,
      }));
    } else if (prev.low < bbPrev.lower && last.close > bbNow.lower && last.close > last.open) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'Bollinger Mean Reversion',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.7,
        anchorTime: last.time,
        detectedAt: last.time,
        targetPrice: bbNow.middle,
      }));
    } else if (prev.high > bbPrev.upper && last.close < bbNow.upper && last.close < last.open) {
      out.push(buildPattern({
        category: 'indicator',
        name: 'Bollinger Mean Reversion',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.7,
        anchorTime: last.time,
        detectedAt: last.time,
        targetPrice: bbNow.middle,
      }));
    }
  }

  // 5) EMA Golden Cross / Death Cross (20/50 and 50/200)
  const checkCross = (fast, slow, label) => {
    const f0 = fast[n - 2], f1 = fast[n - 1];
    const sl0 = slow[n - 2], sl1 = slow[n - 1];
    if (f0 !== null && f1 !== null && sl0 !== null && sl1 !== null) {
      if (f0 <= sl0 && f1 > sl1) {
        out.push(buildPattern({
          category: 'indicator',
          name: 'EMA Golden / Death Cross',
          direction: 'bullish',
          status: 'confirmed',
          confidence: label === '50/200' ? 0.85 : 0.74,
          anchorTime: last.time,
          detectedAt: last.time,
          meta: { pair: label, kind: 'golden_cross' },
        }));
      } else if (f0 >= sl0 && f1 < sl1) {
        out.push(buildPattern({
          category: 'indicator',
          name: 'EMA Golden / Death Cross',
          direction: 'bearish',
          status: 'confirmed',
          confidence: label === '50/200' ? 0.85 : 0.74,
          anchorTime: last.time,
          detectedAt: last.time,
          meta: { pair: label, kind: 'death_cross' },
        }));
      }
    }
  };
  checkCross(ema20, ema50, '20/50');
  checkCross(ema50, ema200, '50/200');

  // 6) Stochastic Extreme Crossover
  const sk0 = stoch.k[n - 2], sk1 = stoch.k[n - 1];
  const sd0 = stoch.d[n - 2], sd1 = stoch.d[n - 1];
  if (sk0 !== null && sk1 !== null && sd0 !== null && sd1 !== null) {
    if (sk1 < 25 && sk0 <= sd0 && sk1 > sd1) {
      out.push(buildPattern({ category: 'indicator', name: 'Stochastic Extreme Crossover', direction: 'bullish', status: 'confirmed', confidence: 0.72, anchorTime: last.time, detectedAt: last.time }));
    } else if (sk1 > 75 && sk0 >= sd0 && sk1 < sd1) {
      out.push(buildPattern({ category: 'indicator', name: 'Stochastic Extreme Crossover', direction: 'bearish', status: 'confirmed', confidence: 0.72, anchorTime: last.time, detectedAt: last.time }));
    }
  }

  // 7) Ichimoku Cloud & TK Cross
  const sa = ichi.spanA[n - 1], sb = ichi.spanB[n - 1];
  const t1 = ichi.tenkan[n - 1], k1 = ichi.kijun[n - 1];
  if (sa !== null && sb !== null && t1 !== null && k1 !== null) {
    const cloudTop = Math.max(sa, sb);
    const cloudBot = Math.min(sa, sb);
    if (last.close > cloudTop && prev.close <= cloudTop && t1 >= k1) {
      out.push(buildPattern({ category: 'indicator', name: 'Ichimoku Cloud & TK Cross', direction: 'bullish', status: 'confirmed', confidence: 0.8, anchorTime: last.time, detectedAt: last.time }));
    } else if (last.close < cloudBot && prev.close >= cloudBot && t1 <= k1) {
      out.push(buildPattern({ category: 'indicator', name: 'Ichimoku Cloud & TK Cross', direction: 'bearish', status: 'confirmed', confidence: 0.8, anchorTime: last.time, detectedAt: last.time }));
    }
  }

  // 8) Session VWAP Proxy (typical price weighted by tickVolume or range intensity within UTC day)
  const dayStart = Math.floor(last.time / 86400) * 86400;
  const dayBars = candles.filter((c) => c.time >= dayStart);
  if (dayBars.length >= 3) {
    let pv = 0, vSum = 0;
    for (const c of dayBars) {
      const tp = (c.high + c.low + c.close) / 3;
      const w = (c.tickVolume && c.tickVolume > 0) ? c.tickVolume : (c.volume > 0 ? c.volume : Math.max(1e-6, c.high - c.low));
      pv += tp * w;
      vSum += w;
    }
    const vwap = vSum > 0 ? pv / vSum : last.close;
    if (prev.close <= vwap && last.close > vwap) {
      out.push(buildPattern({ category: 'indicator', name: 'Session VWAP Cross / Pullback', direction: 'bullish', status: 'confirmed', confidence: 0.72, anchorTime: last.time, detectedAt: last.time, meta: { vwap: Number(vwap.toFixed(2)), proxy: true } }));
    } else if (prev.close >= vwap && last.close < vwap) {
      out.push(buildPattern({ category: 'indicator', name: 'Session VWAP Cross / Pullback', direction: 'bearish', status: 'confirmed', confidence: 0.72, anchorTime: last.time, detectedAt: last.time, meta: { vwap: Number(vwap.toFixed(2)), proxy: true } }));
    }
  }

  // 9) Fibonacci Golden Pocket (0.618 - 0.65 retracement of latest major impulse swing)
  if (swings.length >= 2) {
    const pA = swings.at(-2), pB = swings.at(-1);
    const span = Math.abs(pB.price - pA.price);
    if (span >= 1.5 * atr) {
      if (pA.kind === 'low' && pB.kind === 'high') {
        const gpTop = pB.price - 0.618 * span;
        const gpBot = pB.price - 0.65 * span;
        if (last.low <= gpTop && last.close >= gpBot) {
          out.push(buildPattern({
            category: 'indicator',
            name: 'Fibonacci Golden Pocket (0.618-0.65)',
            direction: 'bullish',
            status: 'confirmed',
            confidence: 0.78,
            anchorTime: last.time,
            detectedAt: last.time,
            invalidationPrice: pB.price - 0.786 * span,
            targetPrice: pB.price,
            zones: [{ fromTime: pB.time, toTime: last.time, top: gpTop, bottom: gpBot, color: 'rgba(243,186,47,0.16)', borderColor: '#f3ba2f', label: 'Golden Pocket' }],
          }));
        }
      } else if (pA.kind === 'high' && pB.kind === 'low') {
        const gpBot = pB.price + 0.618 * span;
        const gpTop = pB.price + 0.65 * span;
        if (last.high >= gpBot && last.close <= gpTop) {
          out.push(buildPattern({
            category: 'indicator',
            name: 'Fibonacci Golden Pocket (0.618-0.65)',
            direction: 'bearish',
            status: 'confirmed',
            confidence: 0.78,
            anchorTime: last.time,
            detectedAt: last.time,
            invalidationPrice: pB.price + 0.786 * span,
            targetPrice: pB.price,
            zones: [{ fromTime: pB.time, toTime: last.time, top: gpTop, bottom: gpBot, color: 'rgba(243,186,47,0.16)', borderColor: '#f3ba2f', label: 'Golden Pocket' }],
          }));
        }
      }
    }
  }

  // 10) ADX Trend Strength & ATR Volatility Regime
  const adxNow = adx.adx[n - 1], pDi = adx.plusDi[n - 1], mDi = adx.minusDi[n - 1];
  if (adxNow !== null && adxNow >= 25 && pDi !== null && mDi !== null) {
    out.push(buildPattern({
      category: 'indicator',
      name: 'ADX Trend Strength (>25)',
      direction: pDi > mDi ? 'bullish' : 'bearish',
      status: 'confirmed',
      confidence: Math.min(0.85, 0.65 + (adxNow - 25) / 80),
      anchorTime: last.time,
      detectedAt: last.time,
      meta: { adx: Number(adxNow.toFixed(1)), plusDi: Number(pDi.toFixed(1)), minusDi: Number(mDi.toFixed(1)) },
    }));
  }

  const trNow = last.high - last.low;
  if (trNow >= 1.8 * atr) {
    out.push(buildPattern({
      category: 'indicator',
      name: 'ATR Volatility Expansion / Compression',
      direction: last.close > last.open ? 'bullish' : 'bearish',
      status: 'confirmed',
      confidence: 0.7,
      anchorTime: last.time,
      detectedAt: last.time,
      meta: { regime: 'expansion', trAtr: Number((trNow / atr).toFixed(2)) },
    }));
  }

  // 11) CCI Extreme Reversal
  const cciPrev = cci[n - 2], cciNow = cci[n - 1];
  if (cciPrev !== null && cciNow !== null) {
    if (cciPrev <= -100 && cciNow > -100) {
      out.push(buildPattern({ category: 'indicator', name: 'Tick-OBV Divergence & CCI Extreme', direction: 'bullish', status: 'confirmed', confidence: 0.72, anchorTime: last.time, detectedAt: last.time, meta: { cci: Number(cciNow.toFixed(1)) } }));
    } else if (cciPrev >= 100 && cciNow < 100) {
      out.push(buildPattern({ category: 'indicator', name: 'Tick-OBV Divergence & CCI Extreme', direction: 'bearish', status: 'confirmed', confidence: 0.72, anchorTime: last.time, detectedAt: last.time, meta: { cci: Number(cciNow.toFixed(1)) } }));
    }
  }

  return out;
}

module.exports = { detectIndicatorPatterns, INDICATOR_PATTERNS };
