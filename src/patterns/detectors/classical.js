'use strict';

/**
 * Module 2 — Classical Chart Patterns (28 formations)
 * Reversal (8): Head & Shoulders, Inverse Head & Shoulders, Double Top, Double Bottom,
 *   Triple Top, Triple Bottom, Rounding Top, Rounding Bottom
 * Continuation (10): Bull Flag, Bear Flag, Bull Pennant, Bear Pennant, Ascending Triangle,
 *   Descending Triangle, Symmetrical Triangle, Rising Wedge, Falling Wedge, Rectangle / Range
 * Channels & Special (10): Ascending Channel, Descending Channel, Horizontal Channel,
 *   Broadening Top, Broadening Bottom, Cup & Handle, Inverted Cup & Handle,
 *   Diamond Top, Diamond Bottom, Island Reversal
 */

const { buildPattern, linearFit } = require('./shared');

const CLASSICAL_PATTERNS = [
  'Head & Shoulders', 'Inverse Head & Shoulders', 'Double Top', 'Double Bottom',
  'Triple Top', 'Triple Bottom', 'Rounding Top', 'Rounding Bottom',
  'Bull Flag', 'Bear Flag', 'Bull Pennant', 'Bear Pennant',
  'Ascending Triangle', 'Descending Triangle', 'Symmetrical Triangle',
  'Rising Wedge', 'Falling Wedge', 'Rectangle / Range',
  'Ascending Channel', 'Descending Channel', 'Horizontal Channel',
  'Broadening Top', 'Broadening Bottom', 'Cup & Handle', 'Inverted Cup & Handle',
  'Diamond Top', 'Diamond Bottom', 'Island Reversal',
];

function pctDiff(a, b) {
  const m = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  return Math.abs(a - b) / m;
}

function detectClassical(candles, ctx = {}) {
  const swings = ctx.swings || [];
  const atr = ctx.atrNow || 1;
  const patterns = [];
  if (candles.length < 30) return patterns;

  const last = candles.at(-1);
  const lastIdx = candles.length - 1;
  const highs = swings.filter((s) => s.kind === 'high');
  const lows = swings.filter((s) => s.kind === 'low');
  const tolPrice = Math.max(atr * 0.65, last.close * 0.003);

  // 1) Double Top / Double Bottom
  if (highs.length >= 2) {
    const h1 = highs.at(-2), h2 = highs.at(-1);
    const valley = lows.find((l) => l.index > h1.index && l.index < h2.index);
    if (valley && Math.abs(h1.price - h2.price) <= tolPrice && h2.index - h1.index >= 4) {
      const broken = last.close < valley.price;
      const height = Math.max(h1.price, h2.price) - valley.price;
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Double Top',
        direction: 'bearish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.8 : 0.52,
        anchorTime: h2.time,
        detectedAt: last.time,
        confirmedAt: broken ? last.time : null,
        invalidationPrice: Math.max(h1.price, h2.price) + 0.5 * atr,
        targetPrice: valley.price - height,
        entryZone: { low: valley.price - 0.3 * atr, high: valley.price + 0.3 * atr, label: 'Double Top Neckline' },
        lines: [
          { from: { time: h1.time, value: h1.price }, to: { time: h2.time, value: h2.price }, color: '#ff6b81', dashed: !broken, label: 'Double Top' },
          { from: { time: h1.time, value: valley.price }, to: { time: last.time, value: valley.price }, color: '#ff6b81', dashed: !broken, label: 'Neckline' },
        ],
        markers: broken ? [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff6b81', text: 'Double Top' }] : [],
      }));
    }
  }

  if (lows.length >= 2) {
    const l1 = lows.at(-2), l2 = lows.at(-1);
    const peak = highs.find((h) => h.index > l1.index && h.index < l2.index);
    if (peak && Math.abs(l1.price - l2.price) <= tolPrice && l2.index - l1.index >= 4) {
      const broken = last.close > peak.price;
      const height = peak.price - Math.min(l1.price, l2.price);
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Double Bottom',
        direction: 'bullish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.8 : 0.52,
        anchorTime: l2.time,
        detectedAt: last.time,
        confirmedAt: broken ? last.time : null,
        invalidationPrice: Math.min(l1.price, l2.price) - 0.5 * atr,
        targetPrice: peak.price + height,
        entryZone: { low: peak.price - 0.3 * atr, high: peak.price + 0.3 * atr, label: 'Double Bottom Neckline' },
        lines: [
          { from: { time: l1.time, value: l1.price }, to: { time: l2.time, value: l2.price }, color: '#43d9a3', dashed: !broken, label: 'Double Bottom' },
          { from: { time: l1.time, value: peak.price }, to: { time: last.time, value: peak.price }, color: '#43d9a3', dashed: !broken, label: 'Neckline' },
        ],
        markers: broken ? [{ time: last.time, position: 'belowBar', shape: 'arrowUp', color: '#43d9a3', text: 'Double Bottom' }] : [],
      }));
    }
  }

  // 2) Triple Top / Triple Bottom
  if (highs.length >= 3) {
    const [h1, h2, h3] = highs.slice(-3);
    if (Math.max(h1.price, h2.price, h3.price) - Math.min(h1.price, h2.price, h3.price) <= tolPrice * 1.2) {
      const trough = Math.min(...candles.slice(h1.index, h3.index + 1).map((c) => c.low));
      const broken = last.close < trough;
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Triple Top',
        direction: 'bearish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.82 : 0.55,
        anchorTime: h3.time,
        detectedAt: last.time,
        confirmedAt: broken ? last.time : null,
        invalidationPrice: Math.max(h1.price, h2.price, h3.price) + 0.5 * atr,
        targetPrice: trough - (h2.price - trough),
        lines: [
          { from: { time: h1.time, value: h1.price }, to: { time: h3.time, value: h3.price }, color: '#ff6b81', dashed: !broken, label: 'Triple Top' },
          { from: { time: h1.time, value: trough }, to: { time: last.time, value: trough }, color: '#ff6b81', dashed: !broken, label: 'Neckline' },
        ],
      }));
    }
  }
  if (lows.length >= 3) {
    const [l1, l2, l3] = lows.slice(-3);
    if (Math.max(l1.price, l2.price, l3.price) - Math.min(l1.price, l2.price, l3.price) <= tolPrice * 1.2) {
      const crest = Math.max(...candles.slice(l1.index, l3.index + 1).map((c) => c.high));
      const broken = last.close > crest;
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Triple Bottom',
        direction: 'bullish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.82 : 0.55,
        anchorTime: l3.time,
        detectedAt: last.time,
        confirmedAt: broken ? last.time : null,
        invalidationPrice: Math.min(l1.price, l2.price, l3.price) - 0.5 * atr,
        targetPrice: crest + (crest - l2.price),
        lines: [
          { from: { time: l1.time, value: l1.price }, to: { time: l3.time, value: l3.price }, color: '#43d9a3', dashed: !broken, label: 'Triple Bottom' },
          { from: { time: l1.time, value: crest }, to: { time: last.time, value: crest }, color: '#43d9a3', dashed: !broken, label: 'Neckline' },
        ],
      }));
    }
  }

  // 3) Head & Shoulders / Inverse Head & Shoulders
  if (highs.length >= 3) {
    const [ls, head, rs] = highs.slice(-3);
    const v1 = lows.find((l) => l.index > ls.index && l.index < head.index);
    const v2 = lows.find((l) => l.index > head.index && l.index < rs.index);
    if (v1 && v2 && head.price > ls.price + 0.4 * atr && head.price > rs.price + 0.4 * atr && pctDiff(ls.price, rs.price) <= 0.025) {
      const slope = (v2.price - v1.price) / Math.max(1, v2.index - v1.index);
      const neckNow = v1.price + slope * (lastIdx - v1.index);
      const broken = last.close < neckNow;
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Head & Shoulders',
        direction: 'bearish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.84 : 0.58,
        anchorTime: head.time,
        detectedAt: last.time,
        confirmedAt: broken ? last.time : null,
        invalidationPrice: rs.price + 0.5 * atr,
        targetPrice: neckNow - (head.price - neckNow),
        lines: [
          { from: { time: v1.time, value: v1.price }, to: { time: last.time, value: neckNow }, color: '#ff6b81', dashed: !broken, label: 'H&S Neckline' },
          { from: { time: ls.time, value: ls.price }, to: { time: head.time, value: head.price }, color: '#ff6b81', dashed: true, label: 'LS-H' },
          { from: { time: head.time, value: head.price }, to: { time: rs.time, value: rs.price }, color: '#ff6b81', dashed: true, label: 'H-RS' },
        ],
        markers: broken ? [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff6b81', text: 'H&S Break' }] : [],
      }));
    }
  }
  if (lows.length >= 3) {
    const [ls, head, rs] = lows.slice(-3);
    const p1 = highs.find((h) => h.index > ls.index && h.index < head.index);
    const p2 = highs.find((h) => h.index > head.index && h.index < rs.index);
    if (p1 && p2 && head.price < ls.price - 0.4 * atr && head.price < rs.price - 0.4 * atr && pctDiff(ls.price, rs.price) <= 0.025) {
      const slope = (p2.price - p1.price) / Math.max(1, p2.index - p1.index);
      const neckNow = p1.price + slope * (lastIdx - p1.index);
      const broken = last.close > neckNow;
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Inverse Head & Shoulders',
        direction: 'bullish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.84 : 0.58,
        anchorTime: head.time,
        detectedAt: last.time,
        confirmedAt: broken ? last.time : null,
        invalidationPrice: rs.price - 0.5 * atr,
        targetPrice: neckNow + (neckNow - head.price),
        lines: [
          { from: { time: p1.time, value: p1.price }, to: { time: last.time, value: neckNow }, color: '#43d9a3', dashed: !broken, label: 'Inv H&S Neckline' },
          { from: { time: ls.time, value: ls.price }, to: { time: head.time, value: head.price }, color: '#43d9a3', dashed: true, label: 'LS-H' },
          { from: { time: head.time, value: head.price }, to: { time: rs.time, value: rs.price }, color: '#43d9a3', dashed: true, label: 'H-RS' },
        ],
        markers: broken ? [{ time: last.time, position: 'belowBar', shape: 'arrowUp', color: '#43d9a3', text: 'Inv H&S Break' }] : [],
      }));
    }
  }

  // 4) Trendline-pair geometric patterns (Triangles, Wedges, Channels, Broadening, Rectangle)
  if (highs.length >= 2 && lows.length >= 2) {
    const hiPts = highs.slice(-4).map((s) => ({ x: s.index, y: s.price, time: s.time }));
    const loPts = lows.slice(-4).map((s) => ({ x: s.index, y: s.price, time: s.time }));
    const fitHi = linearFit(hiPts);
    const fitLo = linearFit(loPts);
    if (fitHi && fitLo) {
      const startX = Math.min(hiPts[0].x, loPts[0].x);
      const startTime = candles[Math.max(0, Math.min(lastIdx, startX))].time;
      const hiStart = fitHi.intercept + fitHi.slope * startX;
      const hiEnd = fitHi.intercept + fitHi.slope * lastIdx;
      const loStart = fitLo.intercept + fitLo.slope * startX;
      const loEnd = fitLo.intercept + fitLo.slope * lastIdx;
      const flatTol = Math.max(atr * 0.015, 1e-6);
      const converging = (hiEnd - loEnd) < (hiStart - loStart) * 0.88;
      const diverging = (hiEnd - loEnd) > (hiStart - loStart) * 1.15;
      const breakUp = last.close > hiEnd;
      const breakDown = last.close < loEnd;
      const span = Math.max(atr, Math.abs(hiStart - loStart));

      let detectedName = null;
      let direction = 'neutral';

      if (Math.abs(fitHi.slope) <= flatTol && fitLo.slope > flatTol) {
        detectedName = 'Ascending Triangle';
        direction = breakDown ? 'bearish' : 'bullish';
      } else if (Math.abs(fitLo.slope) <= flatTol && fitHi.slope < -flatTol) {
        detectedName = 'Descending Triangle';
        direction = breakUp ? 'bullish' : 'bearish';
      } else if (fitHi.slope < -flatTol && fitLo.slope > flatTol && converging) {
        detectedName = 'Symmetrical Triangle';
        direction = breakUp ? 'bullish' : breakDown ? 'bearish' : 'neutral';
      } else if (fitHi.slope > flatTol && fitLo.slope > flatTol && converging && fitLo.slope > fitHi.slope) {
        detectedName = 'Rising Wedge';
        direction = 'bearish';
      } else if (fitHi.slope < -flatTol && fitLo.slope < -flatTol && converging && fitHi.slope < fitLo.slope) {
        detectedName = 'Falling Wedge';
        direction = 'bullish';
      } else if (Math.abs(fitHi.slope) <= flatTol && Math.abs(fitLo.slope) <= flatTol) {
        detectedName = breakUp || breakDown ? 'Rectangle / Range' : 'Horizontal Channel';
        direction = breakUp ? 'bullish' : breakDown ? 'bearish' : 'neutral';
      } else if (fitHi.slope > flatTol && fitLo.slope > flatTol && !converging && !diverging) {
        detectedName = 'Ascending Channel';
        direction = breakDown ? 'bearish' : 'bullish';
      } else if (fitHi.slope < -flatTol && fitLo.slope < -flatTol && !converging && !diverging) {
        detectedName = 'Descending Channel';
        direction = breakUp ? 'bullish' : 'bearish';
      } else if (diverging) {
        detectedName = breakDown || last.close > candles[lastIdx - 1].close ? 'Broadening Top' : 'Broadening Bottom';
        direction = breakUp ? 'bullish' : 'bearish';
      }

      if (detectedName) {
        const confirmed = breakUp || breakDown;
        const color = direction === 'bullish' ? '#43d9a3' : direction === 'bearish' ? '#ff6b81' : '#8ea6d8';
        patterns.push(buildPattern({
          category: 'classical',
          name: detectedName,
          direction,
          status: confirmed ? 'confirmed' : 'forming',
          confidence: confirmed ? 0.76 : 0.54,
          anchorTime: startTime,
          detectedAt: last.time,
          confirmedAt: confirmed ? last.time : null,
          invalidationPrice: direction === 'bullish' ? loEnd - 0.4 * atr : direction === 'bearish' ? hiEnd + 0.4 * atr : null,
          targetPrice: direction === 'bullish' ? last.close + span : direction === 'bearish' ? last.close - span : null,
          lines: [
            { from: { time: startTime, value: hiStart }, to: { time: last.time, value: hiEnd }, color, dashed: !confirmed, label: `${detectedName} Top` },
            { from: { time: startTime, value: loStart }, to: { time: last.time, value: loEnd }, color, dashed: !confirmed, label: `${detectedName} Bot` },
          ],
          markers: confirmed ? [{ time: last.time, position: direction === 'bullish' ? 'belowBar' : 'aboveBar', shape: direction === 'bullish' ? 'arrowUp' : 'arrowDown', color, text: detectedName }] : [],
          meta: { slopeTop: fitHi.slope, slopeBottom: fitLo.slope, r2Top: fitHi.r2, r2Bot: fitLo.r2 },
        }));
      }
    }
  }

  // 5) Bull Flag / Bear Flag / Pennant (impulse pole + tight pullback)
  if (candles.length >= 25) {
    const poleStart = Math.max(0, lastIdx - 18);
    const poleMid = Math.max(poleStart + 3, lastIdx - 7);
    const poleMove = candles[poleMid].close - candles[poleStart].open;
    const consSlice = candles.slice(poleMid);
    const consHi = Math.max(...consSlice.map((c) => c.high));
    const consLo = Math.min(...consSlice.map((c) => c.low));
    const consRange = consHi - consLo;
    if (Math.abs(poleMove) >= 2.5 * atr && consRange < Math.abs(poleMove) * 0.55) {
      const bullFlag = poleMove > 0 && last.close >= candles[poleMid].close - 0.5 * Math.abs(poleMove);
      const bearFlag = poleMove < 0 && last.close <= candles[poleMid].close + 0.5 * Math.abs(poleMove);
      const isPennant = (consSlice[0].high - consSlice[0].low) > (last.high - last.low) * 1.25;
      if (bullFlag) {
        const name = isPennant ? 'Bull Pennant' : 'Bull Flag';
        const broke = last.close >= consHi - 0.15 * consRange;
        patterns.push(buildPattern({
          category: 'classical',
          name,
          direction: 'bullish',
          status: broke ? 'confirmed' : 'forming',
          confidence: broke ? 0.78 : 0.58,
          anchorTime: candles[poleStart].time,
          detectedAt: last.time,
          invalidationPrice: consLo - 0.3 * atr,
          targetPrice: last.close + Math.abs(poleMove),
          lines: [
            { from: { time: candles[poleStart].time, value: candles[poleStart].low }, to: { time: candles[poleMid].time, value: candles[poleMid].high }, color: '#43d9a3', dashed: false, label: `${name} Pole` },
            { from: { time: candles[poleMid].time, value: consHi }, to: { time: last.time, value: consHi }, color: '#43d9a3', dashed: !broke, label: name },
          ],
        }));
      } else if (bearFlag) {
        const name = isPennant ? 'Bear Pennant' : 'Bear Flag';
        const broke = last.close <= consLo + 0.15 * consRange;
        patterns.push(buildPattern({
          category: 'classical',
          name,
          direction: 'bearish',
          status: broke ? 'confirmed' : 'forming',
          confidence: broke ? 0.78 : 0.58,
          anchorTime: candles[poleStart].time,
          detectedAt: last.time,
          invalidationPrice: consHi + 0.3 * atr,
          targetPrice: last.close - Math.abs(poleMove),
          lines: [
            { from: { time: candles[poleStart].time, value: candles[poleStart].high }, to: { time: candles[poleMid].time, value: candles[poleMid].low }, color: '#ff6b81', dashed: false, label: `${name} Pole` },
            { from: { time: candles[poleMid].time, value: consLo }, to: { time: last.time, value: consLo }, color: '#ff6b81', dashed: !broke, label: name },
          ],
        }));
      }
    }
  }

  // 6) Rounding Bottom / Rounding Top & Cup & Handle / Inverted Cup & Handle
  if (candles.length >= 40) {
    const win = candles.slice(-40);
    const leftEdge = win.slice(0, 8);
    const midCore = win.slice(12, 28);
    const rightEdge = win.slice(28, 36);
    const handle = win.slice(36);
    const leftHi = Math.max(...leftEdge.map((c) => c.high));
    const midLo = Math.min(...midCore.map((c) => c.low));
    const rightHi = Math.max(...rightEdge.map((c) => c.high));
    const handleLo = Math.min(...handle.map((c) => c.low));
    const depth = leftHi - midLo;
    if (depth >= 2 * atr && Math.abs(leftHi - rightHi) <= tolPrice * 1.5 && handleLo > midLo + 0.5 * depth) {
      const broken = last.close > Math.max(leftHi, rightHi);
      patterns.push(buildPattern({
        category: 'classical',
        name: handle.length >= 3 ? 'Cup & Handle' : 'Rounding Bottom',
        direction: 'bullish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.79 : 0.56,
        anchorTime: win[0].time,
        detectedAt: last.time,
        invalidationPrice: handleLo - 0.3 * atr,
        targetPrice: rightHi + depth,
        lines: [{ from: { time: leftEdge[0].time, value: leftHi }, to: { time: last.time, value: rightHi }, color: '#43d9a3', dashed: !broken, label: 'Cup Rim' }],
      }));
    }
    const leftLo = Math.min(...leftEdge.map((c) => c.low));
    const midHi = Math.max(...midCore.map((c) => c.high));
    const rightLo = Math.min(...rightEdge.map((c) => c.low));
    const handleHi = Math.max(...handle.map((c) => c.high));
    const invDepth = midHi - leftLo;
    if (invDepth >= 2 * atr && Math.abs(leftLo - rightLo) <= tolPrice * 1.5 && handleHi < midHi - 0.5 * invDepth) {
      const broken = last.close < Math.min(leftLo, rightLo);
      patterns.push(buildPattern({
        category: 'classical',
        name: handle.length >= 3 ? 'Inverted Cup & Handle' : 'Rounding Top',
        direction: 'bearish',
        status: broken ? 'confirmed' : 'forming',
        confidence: broken ? 0.79 : 0.56,
        anchorTime: win[0].time,
        detectedAt: last.time,
        invalidationPrice: handleHi + 0.3 * atr,
        targetPrice: rightLo - invDepth,
        lines: [{ from: { time: leftEdge[0].time, value: leftLo }, to: { time: last.time, value: rightLo }, color: '#ff6b81', dashed: !broken, label: 'Inv Cup Rim' }],
      }));
    }
  }

  // 7) Diamond Top / Bottom (expanding then contracting range)
  if (candles.length >= 32) {
    const seg = candles.slice(-32);
    const r1 = Math.max(...seg.slice(0, 10).map((c) => c.high)) - Math.min(...seg.slice(0, 10).map((c) => c.low));
    const r2 = Math.max(...seg.slice(10, 22).map((c) => c.high)) - Math.min(...seg.slice(10, 22).map((c) => c.low));
    const r3 = Math.max(...seg.slice(22).map((c) => c.high)) - Math.min(...seg.slice(22).map((c) => c.low));
    if (r2 > r1 * 1.35 && r2 > r3 * 1.35) {
      const midClose = seg[16].close;
      const topBias = seg[0].open < midClose;
      const name = topBias ? 'Diamond Top' : 'Diamond Bottom';
      const direction = topBias ? 'bearish' : 'bullish';
      patterns.push(buildPattern({
        category: 'classical',
        name,
        direction,
        status: 'forming',
        confidence: 0.62,
        anchorTime: seg[0].time,
        detectedAt: last.time,
        invalidationPrice: direction === 'bearish' ? Math.max(...seg.slice(10, 22).map((c) => c.high)) : Math.min(...seg.slice(10, 22).map((c) => c.low)),
        targetPrice: direction === 'bearish' ? last.close - r2 : last.close + r2,
      }));
    }
  }

  // 8) Island Reversal (gap away + consolidation + gap back)
  if (candles.length >= 6) {
    const a = candles.at(-4), b = candles.at(-3), c = candles.at(-1);
    const prev = candles.at(-5);
    const bullIsland = prev.low > a.high && b.high < prev.low && c.low > Math.max(a.high, b.high);
    const bearIsland = prev.high < a.low && b.low > prev.high && c.high < Math.min(a.low, b.low);
    if (bullIsland || bearIsland) {
      const direction = bullIsland ? 'bullish' : 'bearish';
      patterns.push(buildPattern({
        category: 'classical',
        name: 'Island Reversal',
        direction,
        status: 'confirmed',
        confidence: 0.77,
        anchorTime: a.time,
        detectedAt: last.time,
        invalidationPrice: bullIsland ? Math.min(a.low, b.low) : Math.max(a.high, b.high),
        targetPrice: bullIsland ? last.close + 2 * atr : last.close - 2 * atr,
        markers: [{ time: last.time, position: bullIsland ? 'belowBar' : 'aboveBar', shape: bullIsland ? 'arrowUp' : 'arrowDown', color: bullIsland ? '#43d9a3' : '#ff6b81', text: 'Island Rev' }],
      }));
    }
  }

  return patterns;
}

module.exports = { detectClassical, CLASSICAL_PATTERNS };
