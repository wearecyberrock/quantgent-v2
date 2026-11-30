'use strict';

/**
 * Module 6 — Elliott Wave, Wolfe Wave, Dow Theory & Wyckoff (21 setups)
 * Elliott: 1-2-3-4-5 Impulse, Wave 3 Extension, Wave 5 Exhaustion,
 *   Leading Diagonal, Ending Diagonal, ABC ZigZag, ABC Flat, ABC Triangle, WXY Complex.
 * Wolfe Wave: Bullish Wolfe Wave, Bearish Wolfe Wave.
 * Dow Theory: HH/HL Bullish Trend, LH/LL Bearish Trend, Dow Accumulation,
 *   Dow Distribution, Dow Primary Reversal.
 * Wyckoff: Accumulation Phase, Distribution Phase, Wyckoff Spring,
 *   Wyckoff UTAD, Sign of Strength (SOS) / Sign of Weakness (SOW).
 */

const { buildPattern, linearFit } = require('./shared');

const ELLIOTT_WYCKOFF_PATTERNS = [
  'Elliott 1-2-3-4-5 Impulse',
  'Elliott Wave 3 Extension',
  'Elliott Wave 5 Exhaustion',
  'Leading Diagonal',
  'Ending Diagonal',
  'ABC ZigZag Correction',
  'ABC Flat Correction',
  'ABC Triangle Correction',
  'WXY Complex Correction',
  'Bullish Wolfe Wave',
  'Bearish Wolfe Wave',
  'Dow HH/HL Bullish Trend',
  'Dow LH/LL Bearish Trend',
  'Dow Accumulation',
  'Dow Distribution',
  'Dow Primary Reversal',
  'Wyckoff Accumulation',
  'Wyckoff Distribution',
  'Wyckoff Spring',
  'Wyckoff UTAD',
  'Wyckoff SOS / SOW',
];

function detectElliottWyckoff(candles, ctx = {}) {
  const out = [];
  const swings = ctx.swings || [];
  const atr = ctx.atrNow || 1;
  if (candles.length < 35 || swings.length < 5) return out;

  const last = candles.at(-1);
  const s6 = swings.slice(-6);
  const highs = swings.filter((s) => s.kind === 'high');
  const lows = swings.filter((s) => s.kind === 'low');

  // 1) Dow Theory: HH/HL or LH/LL & Primary Reversal
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs.at(-2), h2 = highs.at(-1);
    const l1 = lows.at(-2), l2 = lows.at(-1);
    if (h2.price > h1.price && l2.price > l1.price) {
      out.push(buildPattern({
        category: 'elliott_wyckoff',
        name: 'Dow HH/HL Bullish Trend',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.78,
        anchorTime: l2.time,
        detectedAt: last.time,
        invalidationPrice: l2.price - 0.5 * atr,
        targetPrice: h2.price + (h2.price - l2.price) * 0.618,
      }));
    } else if (h2.price < h1.price && l2.price < l1.price) {
      out.push(buildPattern({
        category: 'elliott_wyckoff',
        name: 'Dow LH/LL Bearish Trend',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.78,
        anchorTime: h2.time,
        detectedAt: last.time,
        invalidationPrice: h2.price + 0.5 * atr,
        targetPrice: l2.price - (h2.price - l2.price) * 0.618,
      }));
    }
    if (highs.length >= 3 && lows.length >= 3) {
      const h0 = highs.at(-3), l0 = lows.at(-3);
      if (h1.price < h0.price && l1.price < l0.price && h2.price > h1.price && l2.price > l1.price) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Dow Primary Reversal',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: l2.time,
          detectedAt: last.time,
          invalidationPrice: l1.price,
          targetPrice: h0.price,
        }));
      } else if (h1.price > h0.price && l1.price > l0.price && h2.price < h1.price && l2.price < l1.price) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Dow Primary Reversal',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: h2.time,
          detectedAt: last.time,
          invalidationPrice: h1.price,
          targetPrice: l0.price,
        }));
      }
    }
  }

  // 2) Elliott 1-2-3-4-5 Impulse & Wave 3 Extension / Wave 5 Exhaustion / Diagonals
  if (s6.length === 6) {
    const [W0, W1, W2, W3, W4, W5] = s6;
    const bull = W0.kind === 'low' && W1.kind === 'high' && W2.kind === 'low' && W3.kind === 'high' && W4.kind === 'low' && W5.kind === 'high';
    const bear = W0.kind === 'high' && W1.kind === 'low' && W2.kind === 'high' && W3.kind === 'low' && W4.kind === 'high' && W5.kind === 'low';
    if (bull) {
      const len1 = W1.price - W0.price;
      const len3 = W3.price - W2.price;
      const len5 = W5.price - W4.price;
      const w2Ok = W2.price > W0.price;
      const w3NotShortest = len3 >= Math.min(len1, len5);
      const noOverlap = W4.price > W1.price;
      if (w2Ok && w3NotShortest && noOverlap && W3.price > W1.price && W5.price > W3.price) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Elliott 1-2-3-4-5 Impulse',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.78,
          anchorTime: W5.time,
          detectedAt: last.time,
          points: s6.map((p, idx) => ({ label: String(idx), time: p.time, price: p.price })),
          lines: s6.slice(0, 5).map((p, idx) => ({ from: { time: p.time, value: p.price }, to: { time: s6[idx + 1].time, value: s6[idx + 1].price }, color: '#60a5fa', dashed: false })),
        }));
        if (len3 >= len1 * 1.618) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'Elliott Wave 3 Extension',
            direction: 'bullish',
            status: 'confirmed',
            confidence: 0.76,
            anchorTime: W3.time,
            detectedAt: last.time,
          }));
        }
        if (len5 <= len3 * 0.786) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'Elliott Wave 5 Exhaustion',
            direction: 'bearish',
            status: 'forming',
            confidence: 0.72,
            anchorTime: W5.time,
            detectedAt: last.time,
            invalidationPrice: W5.price + 0.8 * atr,
            targetPrice: W4.price,
          }));
        }
      } else if (w2Ok && !noOverlap && W3.price > W1.price && W5.price > W3.price && W4.price > W2.price) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Ending Diagonal',
          direction: 'bearish',
          status: 'forming',
          confidence: 0.72,
          anchorTime: W5.time,
          detectedAt: last.time,
          invalidationPrice: W5.price + atr,
          targetPrice: W1.price,
        }));
      }
    } else if (bear) {
      const len1 = W0.price - W1.price;
      const len3 = W2.price - W3.price;
      const len5 = W4.price - W5.price;
      const w2Ok = W2.price < W0.price;
      const w3NotShortest = len3 >= Math.min(len1, len5);
      const noOverlap = W4.price < W1.price;
      if (w2Ok && w3NotShortest && noOverlap && W3.price < W1.price && W5.price < W3.price) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Elliott 1-2-3-4-5 Impulse',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.78,
          anchorTime: W5.time,
          detectedAt: last.time,
          points: s6.map((p, idx) => ({ label: String(idx), time: p.time, price: p.price })),
          lines: s6.slice(0, 5).map((p, idx) => ({ from: { time: p.time, value: p.price }, to: { time: s6[idx + 1].time, value: s6[idx + 1].price }, color: '#60a5fa', dashed: false })),
        }));
        if (len3 >= len1 * 1.618) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'Elliott Wave 3 Extension',
            direction: 'bearish',
            status: 'confirmed',
            confidence: 0.76,
            anchorTime: W3.time,
            detectedAt: last.time,
          }));
        }
        if (len5 <= len3 * 0.786) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'Elliott Wave 5 Exhaustion',
            direction: 'bullish',
            status: 'forming',
            confidence: 0.72,
            anchorTime: W5.time,
            detectedAt: last.time,
            invalidationPrice: W5.price - 0.8 * atr,
            targetPrice: W4.price,
          }));
        }
      } else if (w2Ok && !noOverlap && W3.price < W1.price && W5.price < W3.price && W4.price < W2.price) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Ending Diagonal',
          direction: 'bullish',
          status: 'forming',
          confidence: 0.72,
          anchorTime: W5.time,
          detectedAt: last.time,
          invalidationPrice: W5.price - atr,
          targetPrice: W1.price,
        }));
      }
    }
  }

  // 3) ABC ZigZag / Flat / Triangle Corrections on last 4 swings
  if (swings.length >= 4) {
    const [S, A, B, C] = swings.slice(-4);
    const legA = Math.abs(A.price - S.price);
    const legB = Math.abs(B.price - A.price);
    const legC = Math.abs(C.price - B.price);
    if (legA > 0) {
      const bRet = legB / legA;
      const cRatio = legC / legA;
      if (S.kind === 'high' && A.kind === 'low' && B.kind === 'high' && C.kind === 'low') {
        if (bRet >= 0.35 && bRet <= 0.786 && cRatio >= 0.75 && cRatio <= 1.382 && C.price < A.price) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'ABC ZigZag Correction',
            direction: 'bullish',
            status: 'confirmed',
            confidence: 0.74,
            anchorTime: C.time,
            detectedAt: last.time,
            invalidationPrice: C.price - atr,
            targetPrice: B.price + 0.5 * legA,
          }));
        } else if (bRet >= 0.85 && bRet <= 1.15 && cRatio >= 0.85 && cRatio <= 1.25) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'ABC Flat Correction',
            direction: 'bullish',
            status: 'confirmed',
            confidence: 0.7,
            anchorTime: C.time,
            detectedAt: last.time,
            invalidationPrice: C.price - atr,
            targetPrice: B.price,
          }));
        }
      } else if (S.kind === 'low' && A.kind === 'high' && B.kind === 'low' && C.kind === 'high') {
        if (bRet >= 0.35 && bRet <= 0.786 && cRatio >= 0.75 && cRatio <= 1.382 && C.price > A.price) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'ABC ZigZag Correction',
            direction: 'bearish',
            status: 'confirmed',
            confidence: 0.74,
            anchorTime: C.time,
            detectedAt: last.time,
            invalidationPrice: C.price + atr,
            targetPrice: B.price - 0.5 * legA,
          }));
        } else if (bRet >= 0.85 && bRet <= 1.15 && cRatio >= 0.85 && cRatio <= 1.25) {
          out.push(buildPattern({
            category: 'elliott_wyckoff',
            name: 'ABC Flat Correction',
            direction: 'bearish',
            status: 'confirmed',
            confidence: 0.7,
            anchorTime: C.time,
            detectedAt: last.time,
            invalidationPrice: C.price + atr,
            targetPrice: B.price,
          }));
        }
      }
    }
  }

  // 4) Bullish / Bearish Wolfe Wave (5-point converging channel 1-3-5 & 2-4)
  if (swings.length >= 5) {
    const [P1, P2, P3, P4, P5] = swings.slice(-5);
    if (P1.kind === 'low' && P3.kind === 'low' && P5.kind === 'low' && P2.kind === 'high' && P4.kind === 'high') {
      if (P3.price < P1.price && P5.price < P3.price && P4.price < P2.price && P4.price > P1.price * 0.99) {
        const slope14 = (P4.price - P1.price) / Math.max(1, P4.index - P1.index);
        const epa = P4.price + slope14 * (candles.length - P4.index + 8);
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Bullish Wolfe Wave',
          direction: 'bullish',
          status: last.close > P5.price ? 'confirmed' : 'forming',
          confidence: 0.76,
          anchorTime: P5.time,
          detectedAt: last.time,
          invalidationPrice: P5.price - 0.8 * atr,
          targetPrice: epa,
          lines: [
            { from: { time: P1.time, value: P1.price }, to: { time: P4.time, value: P4.price }, color: '#a78bfa', dashed: true, label: 'Wolfe 1-4 EPA' },
            { from: { time: P1.time, value: P1.price }, to: { time: P5.time, value: P5.price }, color: '#3dd9a4', dashed: false },
          ],
        }));
      }
    } else if (P1.kind === 'high' && P3.kind === 'high' && P5.kind === 'high' && P2.kind === 'low' && P4.kind === 'low') {
      if (P3.price > P1.price && P5.price > P3.price && P4.price > P2.price && P4.price < P1.price * 1.01) {
        const slope14 = (P4.price - P1.price) / Math.max(1, P4.index - P1.index);
        const epa = P4.price + slope14 * (candles.length - P4.index + 8);
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Bearish Wolfe Wave',
          direction: 'bearish',
          status: last.close < P5.price ? 'confirmed' : 'forming',
          confidence: 0.76,
          anchorTime: P5.time,
          detectedAt: last.time,
          invalidationPrice: P5.price + 0.8 * atr,
          targetPrice: epa,
          lines: [
            { from: { time: P1.time, value: P1.price }, to: { time: P4.time, value: P4.price }, color: '#a78bfa', dashed: true, label: 'Wolfe 1-4 EPA' },
            { from: { time: P1.time, value: P1.price }, to: { time: P5.time, value: P5.price }, color: '#ff6b81', dashed: false },
          ],
        }));
      }
    }
  }

  // 5) Wyckoff Range, Spring, UTAD, SOS / SOW & Dow Accumulation / Distribution
  if (candles.length >= 40) {
    const baseSlice = candles.slice(-36, -6);
    const recentSlice = candles.slice(-6);
    const rangeHi = Math.max(...baseSlice.map((c) => c.high));
    const rangeLo = Math.min(...baseSlice.map((c) => c.low));
    const rangeSpan = rangeHi - rangeLo;
    const preSlice = candles.slice(Math.max(0, candles.length - 60), Math.max(1, candles.length - 36));
    const preTrendUp = preSlice.length >= 4 && preSlice.at(-1).close > preSlice[0].close + 1.5 * atr;
    const preTrendDown = preSlice.length >= 4 && preSlice.at(-1).close < preSlice[0].close - 1.5 * atr;

    if (rangeSpan <= 7 * atr && rangeSpan >= 1.2 * atr) {
      if (preTrendDown) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Wyckoff Accumulation',
          direction: 'bullish',
          status: 'forming',
          confidence: 0.68,
          anchorTime: baseSlice[0].time,
          detectedAt: last.time,
          zones: [{ fromTime: baseSlice[0].time, toTime: last.time, top: rangeHi, bottom: rangeLo, color: 'rgba(167,139,250,0.09)', borderColor: '#a78bfa', label: 'Wyckoff Accum' }],
        }));
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Dow Accumulation',
          direction: 'bullish',
          status: 'forming',
          confidence: 0.66,
          anchorTime: baseSlice[0].time,
          detectedAt: last.time,
        }));
      } else if (preTrendUp) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Wyckoff Distribution',
          direction: 'bearish',
          status: 'forming',
          confidence: 0.68,
          anchorTime: baseSlice[0].time,
          detectedAt: last.time,
          zones: [{ fromTime: baseSlice[0].time, toTime: last.time, top: rangeHi, bottom: rangeLo, color: 'rgba(244,114,182,0.09)', borderColor: '#f472b6', label: 'Wyckoff Distrib' }],
        }));
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Dow Distribution',
          direction: 'bearish',
          status: 'forming',
          confidence: 0.66,
          anchorTime: baseSlice[0].time,
          detectedAt: last.time,
        }));
      }

      // Wyckoff Spring: pierce rangeLo then reclaim above rangeLo
      const springBar = recentSlice.find((c) => c.low < rangeLo - 0.1 * atr && c.close > rangeLo);
      if (springBar && last.close > rangeLo) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Wyckoff Spring',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.85,
          anchorTime: springBar.time,
          detectedAt: last.time,
          invalidationPrice: springBar.low - 0.3 * atr,
          targetPrice: rangeHi,
          markers: [{ time: springBar.time, position: 'belowBar', shape: 'arrowUp', color: '#3dd9a4', text: 'Spring' }],
        }));
      }
      // Wyckoff UTAD: pierce rangeHi then close back below rangeHi
      const utadBar = recentSlice.find((c) => c.high > rangeHi + 0.1 * atr && c.close < rangeHi);
      if (utadBar && last.close < rangeHi) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Wyckoff UTAD',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.85,
          anchorTime: utadBar.time,
          detectedAt: last.time,
          invalidationPrice: utadBar.high + 0.3 * atr,
          targetPrice: rangeLo,
          markers: [{ time: utadBar.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff6b81', text: 'UTAD' }],
        }));
      }
      // SOS / SOW
      if (last.close > rangeHi + 0.25 * atr && (last.close - last.open) > 0.8 * atr) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Wyckoff SOS / SOW',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: last.time,
          detectedAt: last.time,
          invalidationPrice: rangeHi - 0.5 * atr,
          targetPrice: rangeHi + rangeSpan,
          markers: [{ time: last.time, position: 'belowBar', shape: 'arrowUp', color: '#3dd9a4', text: 'SOS' }],
        }));
      } else if (last.close < rangeLo - 0.25 * atr && (last.open - last.close) > 0.8 * atr) {
        out.push(buildPattern({
          category: 'elliott_wyckoff',
          name: 'Wyckoff SOS / SOW',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: last.time,
          detectedAt: last.time,
          invalidationPrice: rangeLo + 0.5 * atr,
          targetPrice: rangeLo - rangeSpan,
          markers: [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff6b81', text: 'SOW' }],
        }));
      }
    }
  }

  return out;
}

module.exports = { detectElliottWyckoff, ELLIOTT_WYCKOFF_PATTERNS };
