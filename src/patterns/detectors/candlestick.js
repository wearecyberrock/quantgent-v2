'use strict';

/**
 * Module 3 — Candlestick Formations (36 patterns)
 * Single (14): Doji, Dragonfly Doji, Gravestone Doji, Long-Legged Doji, Hammer,
 *   Inverted Hammer, Hanging Man, Shooting Star, Bullish Marubozu, Bearish Marubozu,
 *   Bullish Spinning Top, Bearish Spinning Top, High Wave, Belt Hold
 * Double (11): Bullish Engulfing, Bearish Engulfing, Bullish Harami, Bearish Harami,
 *   Harami Cross, Piercing Line, Dark Cloud Cover, Tweezer Bottom, Tweezer Top,
 *   Bullish Kicker, Bearish Kicker
 * Triple+ (11): Morning Star, Morning Doji Star, Evening Star, Evening Doji Star,
 *   Three White Soldiers, Three Black Crows, Three Inside Up, Three Inside Down,
 *   Three Outside Up, Three Outside Down, Rising / Falling Three Methods, Abandoned Baby
 */

const { buildPattern } = require('./shared');

const CANDLESTICK_PATTERNS = [
  'Doji', 'Dragonfly Doji', 'Gravestone Doji', 'Long-Legged Doji',
  'Hammer', 'Inverted Hammer', 'Hanging Man', 'Shooting Star',
  'Bullish Marubozu', 'Bearish Marubozu', 'Bullish Spinning Top', 'Bearish Spinning Top',
  'High Wave', 'Belt Hold',
  'Bullish Engulfing', 'Bearish Engulfing', 'Bullish Harami', 'Bearish Harami',
  'Harami Cross', 'Piercing Line', 'Dark Cloud Cover', 'Tweezer Bottom', 'Tweezer Top',
  'Bullish Kicker', 'Bearish Kicker',
  'Morning Star', 'Morning Doji Star', 'Evening Star', 'Evening Doji Star',
  'Three White Soldiers', 'Three Black Crows', 'Three Inside Up', 'Three Inside Down',
  'Three Outside Up', 'Three Outside Down', 'Rising/Falling Three Methods', 'Abandoned Baby',
];

function metrics(c) {
  const range = Math.max(1e-9, c.high - c.low);
  const body = Math.abs(c.close - c.open);
  const top = Math.max(c.open, c.close);
  const bot = Math.min(c.open, c.close);
  return {
    range,
    body,
    bodyRatio: body / range,
    upperWick: c.high - top,
    lowerWick: bot - c.low,
    upperRatio: (c.high - top) / range,
    lowerRatio: (bot - c.low) / range,
    bull: c.close > c.open,
    bear: c.close < c.open,
    mid: (c.open + c.close) / 2,
    top,
    bot,
  };
}

function priorTrend(candles, lookback = 8) {
  if (candles.length < lookback + 1) return 'flat';
  const start = candles.at(-1 - lookback).close;
  const prev = candles.at(-2).close;
  const diff = prev - start;
  const avgRange = candles.slice(-lookback - 1, -1).reduce((s, c) => s + (c.high - c.low), 0) / lookback || 1;
  if (diff > avgRange * 0.8) return 'up';
  if (diff < -avgRange * 0.8) return 'down';
  return 'flat';
}

function detectCandlestick(candles, ctx = {}) {
  const out = [];
  if (candles.length < 10) return out;
  const atr = ctx.atrNow || (candles.at(-1).high - candles.at(-1).low) || 1;

  // Inspect recent bars (last 5 closed bars) so overlays show recent candlestick signals while weighting the latest bar highest
  const startBar = Math.max(5, candles.length - 5);
  for (let idx = startBar; idx < candles.length; idx++) {
    const sub = candles.slice(0, idx + 1);
    const c0 = candles[idx];
    const c1 = candles[idx - 1];
    const c2 = candles[idx - 2];
    const c3 = candles[idx - 3];
    const c4 = candles[idx - 4];
    const m0 = metrics(c0);
    const m1 = metrics(c1);
    const m2 = metrics(c2);
    const trend = priorTrend(sub, 6);
    const isLatest = idx === candles.length - 1;
    const baseConf = isLatest ? 1.0 : 0.65;

    const emit = (name, direction, conf, label) => {
      const color = direction === 'bullish' ? '#43d9a3' : direction === 'bearish' ? '#ff6b81' : '#e6c27a';
      out.push(buildPattern({
        category: 'candlestick',
        name,
        direction,
        status: 'confirmed',
        confidence: conf * baseConf,
        anchorTime: c0.time,
        detectedAt: c0.time,
        confirmedAt: c0.time,
        invalidationPrice: direction === 'bullish' ? Math.min(c0.low, c1.low) - 0.25 * atr : direction === 'bearish' ? Math.max(c0.high, c1.high) + 0.25 * atr : null,
        targetPrice: direction === 'bullish' ? c0.close + 1.8 * atr : direction === 'bearish' ? c0.close - 1.8 * atr : null,
        markers: [{ time: c0.time, position: direction === 'bearish' ? 'aboveBar' : 'belowBar', shape: direction === 'bearish' ? 'arrowDown' : direction === 'bullish' ? 'arrowUp' : 'circle', color, text: label || name }],
      }));
    };

    // Single-candle patterns
    const isDoji = m0.bodyRatio <= 0.1;
    if (isDoji) {
      if (m0.lowerRatio >= 0.6 && m0.upperRatio <= 0.15) emit('Dragonfly Doji', 'bullish', 0.66, 'DF Doji');
      else if (m0.upperRatio >= 0.6 && m0.lowerRatio <= 0.15) emit('Gravestone Doji', 'bearish', 0.66, 'GS Doji');
      else if (m0.upperRatio >= 0.32 && m0.lowerRatio >= 0.32) emit('Long-Legged Doji', 'neutral', 0.52, 'LL Doji');
      else emit('Doji', 'neutral', 0.45, 'Doji');
    } else if (m0.bodyRatio <= 0.32 && m0.upperRatio >= 0.28 && m0.lowerRatio >= 0.28) {
      if (m0.range >= 1.3 * atr) emit('High Wave', 'neutral', 0.55, 'High Wave');
      else emit(m0.bull ? 'Bullish Spinning Top' : 'Bearish Spinning Top', 'neutral', 0.46, 'Spin Top');
    }

    if (m0.bodyRatio <= 0.35 && m0.lowerWick >= m0.body * 2 && m0.upperRatio <= 0.12) {
      if (trend === 'down') emit('Hammer', 'bullish', 0.72, 'Hammer');
      else if (trend === 'up') emit('Hanging Man', 'bearish', 0.68, 'Hanging Man');
    }
    if (m0.bodyRatio <= 0.35 && m0.upperWick >= m0.body * 2 && m0.lowerRatio <= 0.12) {
      if (trend === 'down') emit('Inverted Hammer', 'bullish', 0.68, 'Inv Hammer');
      else if (trend === 'up') emit('Shooting Star', 'bearish', 0.74, 'Shooting Star');
    }

    if (m0.bodyRatio >= 0.85) {
      emit(m0.bull ? 'Bullish Marubozu' : 'Bearish Marubozu', m0.bull ? 'bullish' : 'bearish', 0.72, m0.bull ? 'Bull Maru' : 'Bear Maru');
    } else if (m0.bodyRatio >= 0.68 && ((m0.bull && m0.lowerRatio <= 0.05) || (m0.bear && m0.upperRatio <= 0.05))) {
      emit('Belt Hold', m0.bull ? 'bullish' : 'bearish', 0.64, 'Belt Hold');
    }

    // Two-candle patterns
    if (m1.bear && m0.bull && c0.open <= c1.close && c0.close >= c1.open && m0.body > m1.body && trend === 'down') {
      emit('Bullish Engulfing', 'bullish', 0.78, 'Bull Engulf');
    }
    if (m1.bull && m0.bear && c0.open >= c1.close && c0.close <= c1.open && m0.body > m1.body && trend === 'up') {
      emit('Bearish Engulfing', 'bearish', 0.78, 'Bear Engulf');
    }
    if (m1.bear && m0.bull && m0.top <= m1.top && m0.bot >= m1.bot && m0.body < m1.body * 0.65) {
      emit(isDoji ? 'Harami Cross' : 'Bullish Harami', 'bullish', 0.66, isDoji ? 'Harami Cross' : 'Bull Harami');
    }
    if (m1.bull && m0.bear && m0.top <= m1.top && m0.bot >= m1.bot && m0.body < m1.body * 0.65) {
      emit(isDoji ? 'Harami Cross' : 'Bearish Harami', 'bearish', 0.66, isDoji ? 'Harami Cross' : 'Bear Harami');
    }
    if (m1.bear && m0.bull && c0.open < c1.low && c0.close > m1.mid && c0.close < c1.open && trend === 'down') {
      emit('Piercing Line', 'bullish', 0.72, 'Piercing');
    }
    if (m1.bull && m0.bear && c0.open > c1.high && c0.close < m1.mid && c0.close > c1.open && trend === 'up') {
      emit('Dark Cloud Cover', 'bearish', 0.72, 'Dark Cloud');
    }
    if (Math.abs(c0.low - c1.low) <= 0.12 * atr && m1.bear && m0.bull && trend === 'down') {
      emit('Tweezer Bottom', 'bullish', 0.69, 'Tweezer Bot');
    }
    if (Math.abs(c0.high - c1.high) <= 0.12 * atr && m1.bull && m0.bear && trend === 'up') {
      emit('Tweezer Top', 'bearish', 0.69, 'Tweezer Top');
    }
    if (m1.bear && m0.bull && c0.open > c1.open && m0.bodyRatio >= 0.7 && m1.bodyRatio >= 0.7) {
      emit('Bullish Kicker', 'bullish', 0.8, 'Bull Kicker');
    }
    if (m1.bull && m0.bear && c0.open < c1.open && m0.bodyRatio >= 0.7 && m1.bodyRatio >= 0.7) {
      emit('Bearish Kicker', 'bearish', 0.8, 'Bear Kicker');
    }

    // Three+ candle patterns
    const starSmall = m1.bodyRatio <= 0.3;
    const starDoji = m1.bodyRatio <= 0.1;
    if (m2.bear && m2.bodyRatio >= 0.5 && starSmall && m0.bull && c0.close >= m2.mid && m1.top < m2.bot && trend === 'down') {
      if (c1.high < c2.low && c1.high < c0.low) emit('Abandoned Baby', 'bullish', 0.84, 'Aband Baby');
      else emit(starDoji ? 'Morning Doji Star' : 'Morning Star', 'bullish', 0.8, starDoji ? 'Morn Doji*' : 'Morn Star');
    }
    if (m2.bull && m2.bodyRatio >= 0.5 && starSmall && m0.bear && c0.close <= m2.mid && m1.bot > m2.top && trend === 'up') {
      if (c1.low > c2.high && c1.low > c0.high) emit('Abandoned Baby', 'bearish', 0.84, 'Aband Baby');
      else emit(starDoji ? 'Evening Doji Star' : 'Evening Star', 'bearish', 0.8, starDoji ? 'Eve Doji*' : 'Eve Star');
    }
    if (m2.bull && m1.bull && m0.bull && m2.bodyRatio >= 0.55 && m1.bodyRatio >= 0.55 && m0.bodyRatio >= 0.55 && c0.close > c1.close && c1.close > c2.close) {
      emit('Three White Soldiers', 'bullish', 0.8, '3 Soldiers');
    }
    if (m2.bear && m1.bear && m0.bear && m2.bodyRatio >= 0.55 && m1.bodyRatio >= 0.55 && m0.bodyRatio >= 0.55 && c0.close < c1.close && c1.close < c2.close) {
      emit('Three Black Crows', 'bearish', 0.8, '3 Crows');
    }
    if (m2.bear && m1.bull && m1.top <= m2.top && m1.bot >= m2.bot && m0.bull && c0.close > c2.open) {
      emit('Three Inside Up', 'bullish', 0.77, '3 Inside Up');
    }
    if (m2.bull && m1.bear && m1.top <= m2.top && m1.bot >= m2.bot && m0.bear && c0.close < c2.open) {
      emit('Three Inside Down', 'bearish', 0.77, '3 Inside Dn');
    }
    if (m2.bear && m1.bull && c1.close > c2.open && c1.open < c2.close && m0.bull && c0.close > c1.close) {
      emit('Three Outside Up', 'bullish', 0.79, '3 Outside Up');
    }
    if (m2.bull && m1.bear && c1.close < c2.open && c1.open > c2.close && m0.bear && c0.close < c1.close) {
      emit('Three Outside Down', 'bearish', 0.79, '3 Outside Dn');
    }

    // Rising / Falling Three Methods (5-candle continuation)
    if (c4 && c3) {
      const m4 = metrics(c4);
      const smallMid = [c3, c2, c1].every((c) => c.high <= Math.max(c4.high, c0.high) && c.low >= Math.min(c4.low, c0.low));
      if (m4.bull && m4.bodyRatio >= 0.6 && smallMid && m0.bull && c0.close > c4.high) {
        emit('Rising/Falling Three Methods', 'bullish', 0.75, 'Rising 3M');
      } else if (m4.bear && m4.bodyRatio >= 0.6 && smallMid && m0.bear && c0.close < c4.low) {
        emit('Rising/Falling Three Methods', 'bearish', 0.75, 'Falling 3M');
      }
    }
  }

  return out;
}

module.exports = { detectCandlestick, CANDLESTICK_PATTERNS };
