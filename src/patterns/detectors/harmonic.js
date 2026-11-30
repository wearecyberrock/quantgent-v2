'use strict';

/**
 * Module 1 — Harmonic Pattern Detector (17 patterns)
 * Gartley, Bat, Butterfly, Crab, Deep Crab, Cypher, Shark, 5-0, ABCD,
 * Alternate Bat, Alternate Butterfly, Three Drives, Anti-Gartley,
 * Anti-Bat, Anti-Butterfly, Anti-Crab, Anti-Cypher.
 *
 * Uses confirmed ATR ZigZag swings (no lookahead) and evaluates Fibonacci
 * leg ratios with bounded tolerance. Emits both confirmed XABCD structures
 * and forming XABC structures with projected Potential Reversal Zones (PRZ).
 */

const { buildPattern } = require('./shared');

const HARMONIC_SPECS = [
  { name: 'Gartley', abXa: [0.56, 0.68], bcAb: [0.382, 0.886], cdBc: [1.13, 1.618], adXa: [0.74, 0.83], weight: 1.0 },
  { name: 'Bat', abXa: [0.382, 0.52], bcAb: [0.382, 0.886], cdBc: [1.618, 2.618], adXa: [0.85, 0.92], weight: 1.0 },
  { name: 'Alternate Bat', abXa: [0.34, 0.42], bcAb: [0.382, 0.886], cdBc: [2.0, 3.618], adXa: [1.08, 1.18], weight: 0.95 },
  { name: 'Butterfly', abXa: [0.74, 0.83], bcAb: [0.382, 0.886], cdBc: [1.618, 2.618], adXa: [1.22, 1.33], weight: 1.0 },
  { name: 'Alternate Butterfly', abXa: [0.68, 0.81], bcAb: [0.382, 0.886], cdBc: [1.618, 2.24], adXa: [1.22, 1.618], weight: 0.9 },
  { name: 'Crab', abXa: [0.382, 0.618], bcAb: [0.382, 0.886], cdBc: [2.24, 3.618], adXa: [1.55, 1.68], weight: 1.0 },
  { name: 'Deep Crab', abXa: [0.82, 0.92], bcAb: [0.382, 0.886], cdBc: [2.0, 3.618], adXa: [1.55, 1.68], weight: 1.0 },
  { name: 'Cypher', abXa: [0.382, 0.618], bcXc: [1.13, 1.414], cdXc: [0.74, 0.83], weight: 0.95 },
  { name: 'Shark', abXa: [0.382, 0.618], bcAb: [1.13, 1.618], cdXc: [0.85, 1.15], weight: 0.9 },
  { name: '5-0', abXa: [1.13, 1.618], bcAb: [1.618, 2.24], cdBc: [0.46, 0.56], weight: 0.9 },
  { name: 'Anti-Gartley', abXa: [0.56, 0.68], bcAb: [1.13, 2.618], cdBc: [0.58, 0.886], adXa: [1.20, 1.38], weight: 0.85 },
  { name: 'Anti-Bat', abXa: [0.382, 0.618], bcAb: [1.13, 2.618], cdBc: [0.382, 0.618], adXa: [1.08, 1.18], weight: 0.85 },
  { name: 'Anti-Butterfly', abXa: [0.382, 0.618], bcAb: [1.13, 2.618], cdBc: [0.74, 0.83], adXa: [0.74, 0.83], weight: 0.85 },
  { name: 'Anti-Crab', abXa: [0.276, 0.446], bcAb: [1.13, 2.618], cdBc: [0.58, 0.886], adXa: [0.58, 0.68], weight: 0.85 },
  { name: 'Anti-Cypher', abXa: [0.50, 0.786], bcAb: [0.707, 0.886], cdBc: [1.22, 1.34], adXa: [1.20, 1.34], weight: 0.85 },
];

const HARMONIC_PATTERNS = [
  ...HARMONIC_SPECS.map((s) => s.name),
  'ABCD',
  'Three Drives',
];

function inRange(val, range, tol = 0.05) {
  if (!range || !Number.isFinite(val)) return false;
  return val >= range[0] * (1 - tol) && val <= range[1] * (1 + tol);
}

function fitScore(val, range) {
  const mid = (range[0] + range[1]) / 2;
  const half = Math.max(0.05, (range[1] - range[0]) / 2);
  const dist = Math.abs(val - mid) / half;
  return Math.max(0, 1 - dist * 0.45);
}

function detectHarmonic(candles, ctx = {}) {
  const swings = ctx.swings || [];
  const atr = ctx.atrNow || (candles.at(-1) ? candles.at(-1).high - candles.at(-1).low : 1);
  const patterns = [];
  if (candles.length < 30 || swings.length < 4) return patterns;

  const recentSwings = swings.slice(-24);
  const lastCandle = candles.at(-1);

  // 1) Confirmed 5-point X-A-B-C-D Harmonic patterns
  for (let i = Math.max(0, recentSwings.length - 10); i <= recentSwings.length - 5; i++) {
    const [X, A, B, C, D] = recentSwings.slice(i, i + 5);
    const xa = Math.abs(A.price - X.price);
    const ab = Math.abs(B.price - A.price);
    const bc = Math.abs(C.price - B.price);
    const cd = Math.abs(D.price - C.price);
    if (xa <= 0 || ab <= 0 || bc <= 0 || cd <= 0) continue;

    // Direction: bullish if A > X (W/M structure where D finishes below C for reversal up)
    const bullish = A.kind === 'high' && X.kind === 'low' && D.kind === 'low';
    const bearish = A.kind === 'low' && X.kind === 'high' && D.kind === 'high';
    if (!bullish && !bearish) continue;

    const abXa = ab / xa;
    const bcAb = bc / ab;
    const cdBc = cd / bc;
    const adXa = Math.abs(D.price - A.price) / xa;
    const xc = Math.abs(C.price - X.price);
    const bcXc = xa > 0 ? Math.abs(C.price - A.price) / xa : 0;
    const cdXc = xc > 0 ? Math.abs(D.price - C.price) / xc : 0;

    for (const spec of HARMONIC_SPECS) {
      const checks = [];
      if (!inRange(abXa, spec.abXa)) continue;
      checks.push(fitScore(abXa, spec.abXa));

      if (spec.bcAb) {
        if (!inRange(bcAb, spec.bcAb)) continue;
        checks.push(fitScore(bcAb, spec.bcAb));
      }
      if (spec.cdBc) {
        if (!inRange(cdBc, spec.cdBc)) continue;
        checks.push(fitScore(cdBc, spec.cdBc));
      }
      if (spec.adXa) {
        if (!inRange(adXa, spec.adXa)) continue;
        checks.push(fitScore(adXa, spec.adXa));
      }
      if (spec.bcXc) {
        if (!inRange(bcXc, spec.bcXc)) continue;
        checks.push(fitScore(bcXc, spec.bcXc));
      }
      if (spec.cdXc) {
        if (!inRange(cdXc, spec.cdXc)) continue;
        checks.push(fitScore(cdXc, spec.cdXc));
      }

      const avgFit = checks.reduce((s, v) => s + v, 0) / checks.length;
      const conf = Math.min(0.95, 0.55 + avgFit * 0.35) * spec.weight;
      const przHalf = Math.max(atr * 0.35, cd * 0.05);
      const przLow = D.price - przHalf;
      const przHigh = D.price + przHalf;
      const adSpan = Math.abs(D.price - A.price);
      const targetPrice = bullish ? D.price + 0.618 * adSpan : D.price - 0.618 * adSpan;
      const invalidationPrice = bullish ? przLow - 0.6 * atr : przHigh + 0.6 * atr;
      const direction = bullish ? 'bullish' : 'bearish';
      const color = bullish ? '#43d9a3' : '#ff6b81';

      patterns.push(
        buildPattern({
          category: 'harmonic',
          name: spec.name,
          direction,
          status: 'confirmed',
          confidence: conf,
          anchorTime: D.time,
          detectedAt: D.confirmedTime || lastCandle.time,
          confirmedAt: D.confirmedTime || lastCandle.time,
          invalidationPrice,
          entryZone: { low: przLow, high: przHigh, label: `${spec.name} PRZ` },
          targetPrice,
          points: [
            { time: X.time, price: X.price, label: 'X' },
            { time: A.time, price: A.price, label: 'A' },
            { time: B.time, price: B.price, label: 'B' },
            { time: C.time, price: C.price, label: 'C' },
            { time: D.time, price: D.price, label: 'D' },
          ],
          lines: [
            { from: { time: X.time, value: X.price }, to: { time: A.time, value: A.price }, color, dashed: false, label: `${spec.name} XA` },
            { from: { time: A.time, value: A.price }, to: { time: B.time, value: B.price }, color, dashed: false, label: 'AB' },
            { from: { time: B.time, value: B.price }, to: { time: C.time, value: C.price }, color, dashed: false, label: 'BC' },
            { from: { time: C.time, value: C.price }, to: { time: D.time, value: D.price }, color, dashed: false, label: 'CD' },
          ],
          zones: [
            { low: przLow, high: przHigh, role: 'prz', label: `${spec.name} PRZ`, color },
          ],
          markers: [
            { time: D.time, position: bullish ? 'belowBar' : 'aboveBar', shape: bullish ? 'arrowUp' : 'arrowDown', color, text: `${spec.name} (D)` },
          ],
          meta: { abXa: Number(abXa.toFixed(3)), bcAb: Number(bcAb.toFixed(3)), cdBc: Number(cdBc.toFixed(3)), adXa: Number(adXa.toFixed(3)) },
        })
      );
    }
  }

  // 2) ABCD pattern (4 swings: A-B-C-D)
  for (let i = Math.max(0, recentSwings.length - 8); i <= recentSwings.length - 4; i++) {
    const [A, B, C, D] = recentSwings.slice(i, i + 4);
    const ab = Math.abs(B.price - A.price);
    const bc = Math.abs(C.price - B.price);
    const cd = Math.abs(D.price - C.price);
    if (ab <= 0 || bc <= 0 || cd <= 0) continue;
    const bullish = A.kind === 'high' && B.kind === 'low' && C.kind === 'high' && D.kind === 'low';
    const bearish = A.kind === 'low' && B.kind === 'high' && C.kind === 'low' && D.kind === 'high';
    if (!bullish && !bearish) continue;
    const bcAb = bc / ab;
    const cdBc = cd / bc;
    const cdAbRatio = cd / ab;
    if (inRange(bcAb, [0.382, 0.886], 0.06) && inRange(cdBc, [1.13, 2.618], 0.06) && cdAbRatio >= 0.85 && cdAbRatio <= 1.65) {
      const direction = bullish ? 'bullish' : 'bearish';
      const color = bullish ? '#43d9a3' : '#ff6b81';
      const przHalf = Math.max(atr * 0.3, cd * 0.04);
      patterns.push(
        buildPattern({
          category: 'harmonic',
          name: 'ABCD',
          direction,
          status: 'confirmed',
          confidence: 0.72,
          anchorTime: D.time,
          detectedAt: D.confirmedTime || lastCandle.time,
          confirmedAt: D.confirmedTime || lastCandle.time,
          invalidationPrice: bullish ? D.price - atr * 0.75 : D.price + atr * 0.75,
          entryZone: { low: D.price - przHalf, high: D.price + przHalf, label: 'ABCD PRZ' },
          targetPrice: bullish ? D.price + 0.618 * cd : D.price - 0.618 * cd,
          points: [
            { time: A.time, price: A.price, label: 'A' },
            { time: B.time, price: B.price, label: 'B' },
            { time: C.time, price: C.price, label: 'C' },
            { time: D.time, price: D.price, label: 'D' },
          ],
          lines: [
            { from: { time: A.time, value: A.price }, to: { time: B.time, value: B.price }, color, dashed: false, label: 'ABCD AB' },
            { from: { time: B.time, value: B.price }, to: { time: C.time, value: C.price }, color, dashed: false, label: 'BC' },
            { from: { time: C.time, value: C.price }, to: { time: D.time, value: D.price }, color, dashed: false, label: 'CD' },
          ],
          zones: [{ low: D.price - przHalf, high: D.price + przHalf, role: 'prz', label: 'ABCD PRZ', color }],
          markers: [{ time: D.time, position: bullish ? 'belowBar' : 'aboveBar', shape: bullish ? 'arrowUp' : 'arrowDown', color, text: 'ABCD' }],
          meta: { bcAb: Number(bcAb.toFixed(3)), cdBc: Number(cdBc.toFixed(3)), cdAb: Number(cdAbRatio.toFixed(3)) },
        })
      );
    }
  }

  // 3) Three Drives (6 swings: 1-r1-2-r2-3)
  if (recentSwings.length >= 6) {
    const seg = recentSwings.slice(-6);
    const [s0, s1, s2, s3, s4, s5] = seg;
    const bearish = s1.kind === 'high' && s3.kind === 'high' && s5.kind === 'high' && s5.price > s3.price && s3.price > s1.price;
    const bullish = s1.kind === 'low' && s3.kind === 'low' && s5.kind === 'low' && s5.price < s3.price && s3.price < s1.price;
    if (bullish || bearish) {
      const d1 = Math.abs(s1.price - s0.price);
      const d2 = Math.abs(s3.price - s2.price);
      const d3 = Math.abs(s5.price - s4.price);
      const r1 = d1 > 0 ? Math.abs(s2.price - s1.price) / d1 : 0;
      const r2 = d2 > 0 ? Math.abs(s4.price - s3.price) / d2 : 0;
      const ext2 = Math.abs(s2.price - s1.price) > 0 ? d2 / Math.abs(s2.price - s1.price) : 0;
      const ext3 = Math.abs(s4.price - s3.price) > 0 ? d3 / Math.abs(s4.price - s3.price) : 0;
      if (inRange(r1, [0.55, 0.786], 0.08) && inRange(r2, [0.55, 0.786], 0.08) && inRange(ext2, [1.13, 1.618], 0.08) && inRange(ext3, [1.13, 1.618], 0.08)) {
        const direction = bullish ? 'bullish' : 'bearish';
        const color = bullish ? '#43d9a3' : '#ff6b81';
        patterns.push(
          buildPattern({
            category: 'harmonic',
            name: 'Three Drives',
            direction,
            status: 'confirmed',
            confidence: 0.74,
            anchorTime: s5.time,
            detectedAt: s5.confirmedTime || lastCandle.time,
            confirmedAt: s5.confirmedTime || lastCandle.time,
            invalidationPrice: bullish ? s5.price - atr * 0.75 : s5.price + atr * 0.75,
            entryZone: { low: s5.price - atr * 0.3, high: s5.price + atr * 0.3, label: '3-Drives PRZ' },
            targetPrice: s2.price,
            points: seg.map((s, idx) => ({ time: s.time, price: s.price, label: String(idx + 1) })),
            lines: [
              { from: { time: s1.time, value: s1.price }, to: { time: s3.time, value: s3.price }, color, dashed: true, label: '3 Drives' },
              { from: { time: s3.time, value: s3.price }, to: { time: s5.time, value: s5.price }, color, dashed: true, label: '3 Drives' },
            ],
            markers: [{ time: s5.time, position: bullish ? 'belowBar' : 'aboveBar', shape: bullish ? 'arrowUp' : 'arrowDown', color, text: '3 Drives' }],
          })
        );
      }
    }
  }

  // 4) Forming X-A-B-C Harmonic Projection (draws dashed guide + projected PRZ)
  if (recentSwings.length >= 4) {
    const [X, A, B, C] = recentSwings.slice(-4);
    const xa = Math.abs(A.price - X.price);
    const ab = Math.abs(B.price - A.price);
    const bc = Math.abs(C.price - B.price);
    const bullish = A.kind === 'high' && X.kind === 'low' && B.kind === 'low' && C.kind === 'high';
    const bearish = A.kind === 'low' && X.kind === 'high' && B.kind === 'high' && C.kind === 'low';
    if ((bullish || bearish) && xa > 0 && ab > 0 && bc > 0) {
      const abXa = ab / xa;
      const bcAb = bc / ab;
      const candidate = HARMONIC_SPECS.find((sp) => sp.adXa && inRange(abXa, sp.abXa) && sp.bcAb && inRange(bcAb, sp.bcAb));
      if (candidate) {
        const midRatio = (candidate.adXa[0] + candidate.adXa[1]) / 2;
        const projD = bullish ? A.price - xa * midRatio : A.price + xa * midRatio;
        if (projD > 0) {
          const direction = bullish ? 'bullish' : 'bearish';
          const color = bullish ? '#43d9a3' : '#ff6b81';
          const przHalf = Math.max(atr * 0.3, xa * 0.03);
          patterns.push(
            buildPattern({
              category: 'harmonic',
              name: `${candidate.name} (Forming)`,
              direction,
              status: 'forming',
              confidence: 0.45,
              anchorTime: C.time,
              detectedAt: lastCandle.time,
              confirmedAt: null,
              invalidationPrice: bullish ? projD - atr : projD + atr,
              entryZone: { low: projD - przHalf, high: projD + przHalf, label: `${candidate.name} Projected PRZ` },
              targetPrice: bullish ? projD + 0.5 * xa : projD - 0.5 * xa,
              points: [
                { time: X.time, price: X.price, label: 'X' },
                { time: A.time, price: A.price, label: 'A' },
                { time: B.time, price: B.price, label: 'B' },
                { time: C.time, price: C.price, label: 'C' },
                { time: lastCandle.time, price: projD, label: 'D?' },
              ],
              lines: [
                { from: { time: X.time, value: X.price }, to: { time: A.time, value: A.price }, color, dashed: true, label: `${candidate.name}?` },
                { from: { time: A.time, value: A.price }, to: { time: B.time, value: B.price }, color, dashed: true, label: 'AB' },
                { from: { time: B.time, value: B.price }, to: { time: C.time, value: C.price }, color, dashed: true, label: 'BC' },
                { from: { time: C.time, value: C.price }, to: { time: lastCandle.time, value: projD }, color, dashed: true, label: 'CD?' },
              ],
              zones: [{ low: projD - przHalf, high: projD + przHalf, role: 'prz_forming', label: `${candidate.name} PRZ (Forming)`, color }],
            })
          );
        }
      }
    }
  }

  return patterns;
}

module.exports = { detectHarmonic, HARMONIC_PATTERNS, HARMONIC_SPECS };
