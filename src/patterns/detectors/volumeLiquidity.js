'use strict';

/**
 * Module 8 — Volume & Liquidity Analysis (Deriv Tick-Density & Tick-Delta Proxy)
 *
 * IMPORTANT HONESTY INVARIANT FOR DERIV `frxXAUUSD`:
 * Deriv OTC Spot Gold (`frxXAUUSD`) provides tick updates and OHLC candles without
 * centralized futures order-book depth, real lot volume, or Open Interest.
 * Accordingly, this module computes:
 *   1. `tickVolume` (accumulated ticks per candle when streamed live, or transparent
 *      candle-range/tick-intensity proxy when historical candles lack `tickVolume`).
 *   2. `tickDelta` (`upTicks - downTicks`, or body/range signed proxy when only OHLC exists).
 * And it explicitly sets `dataQuality.exchangeVolumeAvailable = false`,
 * `dataQuality.openInterestAvailable = false`, `dataQuality.futuresCvdAvailable = false`.
 */

const { buildPattern, smaSeries } = require('./shared');

const VOLUME_LIQUIDITY_PATTERNS = [
  'Tick-Volume Climax',
  'Tick-Volume / Price Divergence',
  'Low-Volume Pullback',
  'Breakout Tick-Surge Confirmation',
  'Effort vs Result Absorption',
  'Buying / Selling Delta Imbalance',
  'Tick Accumulation Proxy',
  'Tick Distribution Proxy',
  'Footprint Imbalance Proxy',
  'Liquidity Pool Proximity',
  'Stop-Hunt Wick + Delta Reclaim',
  'VSA No Demand',
  'VSA No Supply',
  'Stopping Volume Proxy',
  'Tick-Momentum Thrust',
];

function extractVolumeSeries(candles) {
  let hasLiveTicks = false;
  const vol = [];
  const delta = [];
  for (const c of candles) {
    if (c.tickVolume !== null && c.tickVolume > 0) {
      hasLiveTicks = true;
      vol.push(c.tickVolume);
      const d = c.tickDelta !== null
        ? c.tickDelta
        : ((c.upTicks ?? 0) - (c.downTicks ?? 0));
      delta.push(d);
    } else if (c.volume > 0) {
      vol.push(c.volume);
      const rng = Math.max(1e-9, c.high - c.low);
      delta.push(c.volume * ((c.close - c.open) / rng));
    } else {
      // Candle range + body intensity proxy for historical Deriv OHLC bars
      const rng = Math.max(1e-6, c.high - c.low);
      const proxyV = Math.max(1, Math.round(rng * 100 + Math.abs(c.close - c.open) * 50));
      vol.push(proxyV);
      delta.push(proxyV * ((c.close - c.open) / rng));
    }
  }
  return { vol, delta, hasLiveTicks };
}

function detectVolumeLiquidity(candles, ctx = {}) {
  const out = [];
  if (candles.length < 25) {
    return {
      patterns: out,
      dataQuality: {
        source: ctx.symbol || 'frxXAUUSD',
        mode: 'tick_proxy',
        exchangeVolumeAvailable: false,
        openInterestAvailable: false,
        futuresCvdAvailable: false,
        hasLiveTickCounts: false,
        note: 'Deriv frxXAUUSD lacks exchange volume/OI; using tick-density & tick-delta proxies.',
      },
    };
  }

  const { vol, delta, hasLiveTicks } = extractVolumeSeries(candles);
  const volSma = smaSeries(vol, 20);
  const atr = ctx.atrNow || 1;
  const n = candles.length;
  const last = candles.at(-1);
  const prev = candles.at(-2);
  const vNow = vol[n - 1];
  const vAvg = volSma[n - 1] || vNow || 1;
  const dNow = delta[n - 1];
  const vRatio = vAvg > 0 ? vNow / vAvg : 1;
  const rng = Math.max(1e-9, last.high - last.low);
  const body = Math.abs(last.close - last.open);
  const isBull = last.close >= last.open;

  // 1) Tick-Volume Climax
  if (vRatio >= 2.0) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Tick-Volume Climax',
      direction: isBull ? 'bullish' : 'bearish',
      status: 'confirmed',
      confidence: 0.78,
      anchorTime: last.time,
      detectedAt: last.time,
      meta: { vRatio: Number(vRatio.toFixed(2)), proxy: !hasLiveTicks },
    }));
  }

  // 2) Effort vs Result Absorption (huge tick volume / narrow body or large wick)
  if (vRatio >= 1.65 && body <= 0.35 * rng) {
    const dir = (last.close - last.low) > (last.high - last.close) ? 'bullish' : 'bearish';
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Effort vs Result Absorption',
      direction: dir,
      status: 'confirmed',
      confidence: 0.8,
      anchorTime: last.time,
      detectedAt: last.time,
      invalidationPrice: dir === 'bullish' ? last.low - 0.3 * atr : last.high + 0.3 * atr,
      targetPrice: dir === 'bullish' ? last.close + 2 * atr : last.close - 2 * atr,
      markers: [{ time: last.time, position: dir === 'bullish' ? 'belowBar' : 'aboveBar', shape: 'circle', color: '#f3ba2f', text: 'Absorb' }],
    }));
  }

  // 3) Buying / Selling Delta Imbalance
  const deltaRatio = vNow > 0 ? dNow / vNow : 0;
  if (Math.abs(deltaRatio) >= 0.45 && vRatio >= 1.15) {
    const dir = deltaRatio > 0 ? 'bullish' : 'bearish';
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Buying / Selling Delta Imbalance',
      direction: dir,
      status: 'confirmed',
      confidence: 0.74,
      anchorTime: last.time,
      detectedAt: last.time,
      meta: { deltaRatio: Number(deltaRatio.toFixed(2)) },
    }));
  }

  // 4) Low-Volume Pullback inside trend
  if (vRatio <= 0.7 && candles.length >= 10) {
    const priorMove = prev.close - candles[n - 8].close;
    if (priorMove > 1.2 * atr && last.close < prev.close) {
      out.push(buildPattern({
        category: 'volume_liquidity',
        name: 'Low-Volume Pullback',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.72,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    } else if (priorMove < -1.2 * atr && last.close > prev.close) {
      out.push(buildPattern({
        category: 'volume_liquidity',
        name: 'Low-Volume Pullback',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.72,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    }
  }

  // 5) Breakout Tick-Surge Confirmation
  const prevHi = Math.max(...candles.slice(-21, -1).map((c) => c.high));
  const prevLo = Math.min(...candles.slice(-21, -1).map((c) => c.low));
  if (last.close > prevHi && vRatio >= 1.35) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Breakout Tick-Surge Confirmation',
      direction: 'bullish',
      status: 'confirmed',
      confidence: 0.82,
      anchorTime: last.time,
      detectedAt: last.time,
      invalidationPrice: prevHi - 0.5 * atr,
      targetPrice: last.close + 2.2 * atr,
    }));
  } else if (last.close < prevLo && vRatio >= 1.35) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Breakout Tick-Surge Confirmation',
      direction: 'bearish',
      status: 'confirmed',
      confidence: 0.82,
      anchorTime: last.time,
      detectedAt: last.time,
      invalidationPrice: prevLo + 0.5 * atr,
      targetPrice: last.close - 2.2 * atr,
    }));
  }

  // 6) Stop-Hunt Wick + Delta Reclaim
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  if (last.low < prevLo && last.close > prevLo && lowerWick >= body * 1.3 && dNow > 0) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Stop-Hunt Wick + Delta Reclaim',
      direction: 'bullish',
      status: 'confirmed',
      confidence: 0.84,
      anchorTime: last.time,
      detectedAt: last.time,
      invalidationPrice: last.low - 0.25 * atr,
      targetPrice: last.close + 2.2 * atr,
    }));
  } else if (last.high > prevHi && last.close < prevHi && upperWick >= body * 1.3 && dNow < 0) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Stop-Hunt Wick + Delta Reclaim',
      direction: 'bearish',
      status: 'confirmed',
      confidence: 0.84,
      anchorTime: last.time,
      detectedAt: last.time,
      invalidationPrice: last.high + 0.25 * atr,
      targetPrice: last.close - 2.2 * atr,
    }));
  }

  // 7) VSA No Demand / No Supply & Stopping Volume Proxy
  if (isBull && body < 0.4 * atr && vRatio < 0.72) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'VSA No Demand',
      direction: 'bearish',
      status: 'confirmed',
      confidence: 0.68,
      anchorTime: last.time,
      detectedAt: last.time,
    }));
  } else if (!isBull && body < 0.4 * atr && vRatio < 0.72) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'VSA No Supply',
      direction: 'bullish',
      status: 'confirmed',
      confidence: 0.68,
      anchorTime: last.time,
      detectedAt: last.time,
    }));
  }

  if (vRatio >= 1.8 && !isBull && lowerWick >= 0.45 * rng) {
    out.push(buildPattern({
      category: 'volume_liquidity',
      name: 'Stopping Volume Proxy',
      direction: 'bullish',
      status: 'confirmed',
      confidence: 0.75,
      anchorTime: last.time,
      detectedAt: last.time,
    }));
  }

  // 8) Cumulative Tick-Delta Divergence vs Price
  const cvd = [];
  let run = 0;
  for (let i = Math.max(0, n - 25); i < n; i++) {
    run += delta[i];
    cvd.push({ idx: i, close: candles[i].close, cvd: run });
  }
  if (cvd.length >= 12) {
    const mid = Math.floor(cvd.length / 2);
    const first = cvd.slice(0, mid);
    const second = cvd.slice(mid);
    const min1 = first.reduce((a, b) => (b.close < a.close ? b : a));
    const min2 = second.reduce((a, b) => (b.close < a.close ? b : a));
    const max1 = first.reduce((a, b) => (b.close > a.close ? b : a));
    const max2 = second.reduce((a, b) => (b.close > a.close ? b : a));
    if (min2.close < min1.close && min2.cvd > min1.cvd) {
      out.push(buildPattern({
        category: 'volume_liquidity',
        name: 'Tick-Volume / Price Divergence',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.75,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    } else if (max2.close > max1.close && max2.cvd < max1.cvd) {
      out.push(buildPattern({
        category: 'volume_liquidity',
        name: 'Tick-Volume / Price Divergence',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.75,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    }
  }

  return {
    patterns: out,
    dataQuality: {
      source: ctx.symbol || 'frxXAUUSD',
      mode: hasLiveTicks ? 'live_tick_proxy' : 'candle_range_proxy',
      exchangeVolumeAvailable: false,
      openInterestAvailable: false,
      futuresCvdAvailable: false,
      hasLiveTickCounts: hasLiveTicks,
      note: 'Deriv frxXAUUSD does not expose exchange lot volume, Open Interest, or futures CVD; tick-density and tick-delta proxies are used.',
    },
  };
}

module.exports = { detectVolumeLiquidity, VOLUME_LIQUIDITY_PATTERNS };
