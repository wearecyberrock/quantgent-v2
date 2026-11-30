'use strict';

/**
 * Module 5 — Support / Resistance & Supply / Demand Zones (16 setups)
 * Key Horizontal Support & Resistance, S/R Flip (Role Reversal),
 * Breakout & Retest, Fakeout / Bull Trap / Bear Trap,
 * Ascending & Descending Trendline Bounce / Break & Retest,
 * Supply Zone (RBD / DBD), Demand Zone (DBR / RBR),
 * Fresh vs Tested / Weakening Zone, Classic Pivot Points (PP, R1-R3, S1-S3),
 * Psychological Round Numbers ($10 / $25 / $50 / $100),
 * Asian Session High/Low, London & NY Session Levels.
 */

const { buildPattern, linearFit } = require('./shared');

const SR_PATTERNS = [
  'Key Horizontal Support',
  'Key Horizontal Resistance',
  'S/R Flip (Role Reversal)',
  'Breakout & Retest',
  'Fakeout / Bull-Bear Trap',
  'Trendline Bounce',
  'Trendline Break & Retest',
  'Supply Zone (RBD / DBD)',
  'Demand Zone (DBR / RBR)',
  'Fresh Zone Bounce',
  'Tested / Weakening Zone',
  'Classic Pivot Level',
  'Psychological Round Number',
  'Asian Session High/Low',
  'London Session Level',
  'NY Session Level',
];

function clusterLevels(pivots, tolerance) {
  const clusters = [];
  for (const p of pivots) {
    const existing = clusters.find((c) => Math.abs(c.price - p.price) <= tolerance);
    if (existing) {
      existing.touches += 1;
      existing.prices.push(p.price);
      existing.price = existing.prices.reduce((s, v) => s + v, 0) / existing.prices.length;
      existing.lastTime = Math.max(existing.lastTime, p.time);
      existing.firstTime = Math.min(existing.firstTime, p.time);
      existing.kinds.add(p.kind);
    } else {
      clusters.push({
        price: p.price,
        prices: [p.price],
        touches: 1,
        firstTime: p.time,
        lastTime: p.time,
        kinds: new Set([p.kind]),
      });
    }
  }
  return clusters.sort((a, b) => b.touches - a.touches || b.lastTime - a.lastTime);
}

function detectSupportResistance(candles, ctx = {}) {
  const out = [];
  if (candles.length < 30) return out;
  const swings = ctx.swings || [];
  const pivots = ctx.pivots || [];
  const atr = ctx.atrNow || 1;
  const tol = Math.max(0.45 * atr, candles.at(-1).close * 0.0012);
  const last = candles.at(-1);
  const prev = candles.at(-2);
  const firstTime = candles[Math.max(0, candles.length - 80)].time;

  // 1) Key Horizontal S/R & S/R Flip
  const allPivots = pivots.length ? pivots : swings;
  const clusters = clusterLevels(allPivots, tol).filter((c) => c.touches >= 2).slice(0, 6);
  for (const cl of clusters) {
    const dist = Math.abs(last.close - cl.price);
    const isSup = last.close >= cl.price;
    const touchedNow = last.low <= cl.price + tol * 0.6 && last.high >= cl.price - tol * 0.6;
    const roleFlip = cl.kinds.has('high') && cl.kinds.has('low');
    if (roleFlip && dist <= 1.2 * atr) {
      const dir = last.close > cl.price ? 'bullish' : 'bearish';
      out.push(buildPattern({
        category: 'support_resistance',
        name: 'S/R Flip (Role Reversal)',
        direction: dir,
        status: touchedNow ? 'confirmed' : 'playing_out',
        confidence: Math.min(0.9, 0.68 + cl.touches * 0.05),
        anchorTime: cl.lastTime,
        detectedAt: last.time,
        invalidationPrice: dir === 'bullish' ? cl.price - atr : cl.price + atr,
        targetPrice: dir === 'bullish' ? cl.price + 2.2 * atr : cl.price - 2.2 * atr,
        lines: [{ from: { time: cl.firstTime, value: cl.price }, to: { time: last.time, value: cl.price }, color: '#f3ba2f', dashed: false, label: `S/R Flip (${cl.touches}x)` }],
      }));
    } else if (dist <= 2.5 * atr) {
      const dir = isSup ? 'bullish' : 'bearish';
      out.push(buildPattern({
        category: 'support_resistance',
        name: isSup ? 'Key Horizontal Support' : 'Key Horizontal Resistance',
        direction: dir,
        status: touchedNow ? 'confirmed' : 'forming',
        confidence: Math.min(0.88, 0.6 + cl.touches * 0.06),
        anchorTime: cl.lastTime,
        detectedAt: last.time,
        invalidationPrice: isSup ? cl.price - atr : cl.price + atr,
        targetPrice: isSup ? cl.price + 2 * atr : cl.price - 2 * atr,
        lines: [{ from: { time: cl.firstTime, value: cl.price }, to: { time: last.time, value: cl.price }, color: isSup ? '#3dd9a4' : '#ff6b81', dashed: !touchedNow, label: `${isSup ? 'Sup' : 'Res'} (${cl.touches}x)` }],
      }));
    }

    // Breakout & Retest or Fakeout
    if (candles.length >= 6) {
      const recent4 = candles.slice(-5, -1);
      const brokeAbove = recent4.some((c) => c.close > cl.price + 0.25 * atr && c.open <= cl.price + 0.25 * atr);
      const brokeBelow = recent4.some((c) => c.close < cl.price - 0.25 * atr && c.open >= cl.price - 0.25 * atr);
      if (brokeAbove && last.low <= cl.price + tol * 0.8 && last.close > cl.price) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Breakout & Retest',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: last.time,
          detectedAt: last.time,
          invalidationPrice: cl.price - 0.8 * atr,
          targetPrice: last.close + 2.4 * atr,
          markers: [{ time: last.time, position: 'belowBar', shape: 'arrowUp', color: '#3dd9a4', text: 'BO Retest↑' }],
        }));
      } else if (brokeBelow && last.high >= cl.price - tol * 0.8 && last.close < cl.price) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Breakout & Retest',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.8,
          anchorTime: last.time,
          detectedAt: last.time,
          invalidationPrice: cl.price + 0.8 * atr,
          targetPrice: last.close - 2.4 * atr,
          markers: [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff6b81', text: 'BO Retest↓' }],
        }));
      }
      if (prev.high > cl.price + 0.2 * atr && prev.close < cl.price && last.close < cl.price) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Fakeout / Bull-Bear Trap',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.78,
          anchorTime: prev.time,
          detectedAt: last.time,
          invalidationPrice: prev.high + 0.4 * atr,
          targetPrice: cl.price - 2 * atr,
          markers: [{ time: prev.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff9f43', text: 'Bull Trap' }],
        }));
      } else if (prev.low < cl.price - 0.2 * atr && prev.close > cl.price && last.close > cl.price) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Fakeout / Bull-Bear Trap',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.78,
          anchorTime: prev.time,
          detectedAt: last.time,
          invalidationPrice: prev.low - 0.4 * atr,
          targetPrice: cl.price + 2 * atr,
          markers: [{ time: prev.time, position: 'belowBar', shape: 'arrowUp', color: '#ff9f43', text: 'Bear Trap' }],
        }));
      }
    }
  }

  // 2) Trendline Bounce / Break & Retest
  const hiSwings = swings.filter((s) => s.kind === 'high').slice(-4);
  const loSwings = swings.filter((s) => s.kind === 'low').slice(-4);
  if (loSwings.length >= 2) {
    const pts = loSwings.map((s) => ({ x: s.index, y: s.price }));
    const fit = linearFit(pts);
    if (fit && fit.slope > 0 && fit.r2 >= 0.75) {
      const proj = fit.intercept + fit.slope * (candles.length - 1);
      if (Math.abs(last.low - proj) <= tol && last.close > proj) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Trendline Bounce',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.76,
          anchorTime: loSwings[0].time,
          detectedAt: last.time,
          invalidationPrice: proj - atr,
          targetPrice: last.close + 2 * atr,
          lines: [{ from: { time: loSwings[0].time, value: loSwings[0].price }, to: { time: last.time, value: proj }, color: '#3dd9a4', dashed: false, label: 'Asc TL' }],
        }));
      } else if (prev.close < proj && last.high >= proj - tol * 0.5 && last.close < proj) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Trendline Break & Retest',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.78,
          anchorTime: loSwings[0].time,
          detectedAt: last.time,
          invalidationPrice: proj + atr,
          targetPrice: last.close - 2 * atr,
          lines: [{ from: { time: loSwings[0].time, value: loSwings[0].price }, to: { time: last.time, value: proj }, color: '#ff6b81', dashed: true, label: 'Broken TL' }],
        }));
      }
    }
  }
  if (hiSwings.length >= 2) {
    const pts = hiSwings.map((s) => ({ x: s.index, y: s.price }));
    const fit = linearFit(pts);
    if (fit && fit.slope < 0 && fit.r2 >= 0.75) {
      const proj = fit.intercept + fit.slope * (candles.length - 1);
      if (Math.abs(last.high - proj) <= tol && last.close < proj) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Trendline Bounce',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.76,
          anchorTime: hiSwings[0].time,
          detectedAt: last.time,
          invalidationPrice: proj + atr,
          targetPrice: last.close - 2 * atr,
          lines: [{ from: { time: hiSwings[0].time, value: hiSwings[0].price }, to: { time: last.time, value: proj }, color: '#ff6b81', dashed: false, label: 'Desc TL' }],
        }));
      } else if (prev.close > proj && last.low <= proj + tol * 0.5 && last.close > proj) {
        out.push(buildPattern({
          category: 'support_resistance',
          name: 'Trendline Break & Retest',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.78,
          anchorTime: hiSwings[0].time,
          detectedAt: last.time,
          invalidationPrice: proj - atr,
          targetPrice: last.close + 2 * atr,
          lines: [{ from: { time: hiSwings[0].time, value: hiSwings[0].price }, to: { time: last.time, value: proj }, color: '#3dd9a4', dashed: true, label: 'Broken TL' }],
        }));
      }
    }
  }

  // 3) Supply & Demand Zones + Fresh vs Weakening
  const start = Math.max(2, candles.length - 45);
  const supplyZones = [];
  const demandZones = [];
  for (let i = start; i < candles.length - 2; i++) {
    const base = candles[i];
    const leg1 = candles[i - 1];
    const leg2 = candles[i + 1];
    const baseBody = Math.abs(base.close - base.open);
    const leg2Body = Math.abs(leg2.close - leg2.open);
    if (baseBody <= 0.65 * atr && leg2Body >= 1.25 * atr) {
      if (leg2.close > leg2.open) {
        const type = leg1.close < leg1.open ? 'DBR' : 'RBR';
        const top = Math.max(base.open, base.close);
        const bottom = base.low;
        let tests = 0;
        for (let j = i + 2; j < candles.length - 1; j++) {
          if (candles[j].low <= top && candles[j].close >= bottom) tests++;
        }
        demandZones.push({ idx: i, time: base.time, top, bottom, tests, type });
      } else {
        const type = leg1.close > leg1.open ? 'RBD' : 'DBD';
        const bottom = Math.min(base.open, base.close);
        const top = base.high;
        let tests = 0;
        for (let j = i + 2; j < candles.length - 1; j++) {
          if (candles[j].high >= bottom && candles[j].close <= top) tests++;
        }
        supplyZones.push({ idx: i, time: base.time, top, bottom, tests, type });
      }
    }
  }
  for (const dz of demandZones.filter((z) => last.close >= z.bottom - 0.5 * atr).slice(-2)) {
    const inside = last.low <= dz.top && last.close >= dz.bottom;
    out.push(buildPattern({
      category: 'support_resistance',
      name: 'Demand Zone (DBR / RBR)',
      direction: 'bullish',
      status: inside ? 'confirmed' : 'forming',
      confidence: dz.tests === 0 ? 0.8 : 0.65,
      anchorTime: dz.time,
      detectedAt: last.time,
      invalidationPrice: dz.bottom - 0.4 * atr,
      targetPrice: dz.top + 2.5 * atr,
      zones: [{ fromTime: dz.time, toTime: last.time, top: dz.top, bottom: dz.bottom, color: 'rgba(61, 217, 164, 0.16)', borderColor: '#3dd9a4', label: `${dz.type} (${dz.tests === 0 ? 'Fresh' : dz.tests + 'x'})` }],
    }));
    if (inside) {
      out.push(buildPattern({
        category: 'support_resistance',
        name: dz.tests === 0 ? 'Fresh Zone Bounce' : 'Tested / Weakening Zone',
        direction: dz.tests <= 1 ? 'bullish' : 'neutral',
        status: 'confirmed',
        confidence: dz.tests === 0 ? 0.82 : 0.58,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: dz.bottom - 0.4 * atr,
        targetPrice: dz.top + 2 * atr,
      }));
    }
  }
  for (const sz of supplyZones.filter((z) => last.close <= z.top + 0.5 * atr).slice(-2)) {
    const inside = last.high >= sz.bottom && last.close <= sz.top;
    out.push(buildPattern({
      category: 'support_resistance',
      name: 'Supply Zone (RBD / DBD)',
      direction: 'bearish',
      status: inside ? 'confirmed' : 'forming',
      confidence: sz.tests === 0 ? 0.8 : 0.65,
      anchorTime: sz.time,
      detectedAt: last.time,
      invalidationPrice: sz.top + 0.4 * atr,
      targetPrice: sz.bottom - 2.5 * atr,
      zones: [{ fromTime: sz.time, toTime: last.time, top: sz.top, bottom: sz.bottom, color: 'rgba(255, 107, 129, 0.16)', borderColor: '#ff6b81', label: `${sz.type} (${sz.tests === 0 ? 'Fresh' : sz.tests + 'x'})` }],
    }));
    if (inside) {
      out.push(buildPattern({
        category: 'support_resistance',
        name: sz.tests === 0 ? 'Fresh Zone Bounce' : 'Tested / Weakening Zone',
        direction: sz.tests <= 1 ? 'bearish' : 'neutral',
        status: 'confirmed',
        confidence: sz.tests === 0 ? 0.82 : 0.58,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: sz.top + 0.4 * atr,
        targetPrice: sz.bottom - 2 * atr,
      }));
    }
  }

  // 4) Classic Pivot Points (derived from prior rolling 24h block or prior session)
  const priorWin = candles.slice(-48, -24);
  if (priorWin.length >= 12) {
    const pHigh = Math.max(...priorWin.map((c) => c.high));
    const pLow = Math.min(...priorWin.map((c) => c.low));
    const pClose = priorWin.at(-1).close;
    const pp = (pHigh + pLow + pClose) / 3;
    const r1 = 2 * pp - pLow;
    const s1 = 2 * pp - pHigh;
    const r2 = pp + (pHigh - pLow);
    const s2 = pp - (pHigh - pLow);
    const levels = [
      { label: 'PP', price: pp },
      { label: 'R1', price: r1 },
      { label: 'S1', price: s1 },
      { label: 'R2', price: r2 },
      { label: 'S2', price: s2 },
    ];
    const near = levels.find((lv) => Math.abs(last.close - lv.price) <= 0.8 * atr);
    if (near) {
      const dir = near.label.startsWith('S') ? 'bullish' : near.label.startsWith('R') ? 'bearish' : (last.close > pp ? 'bullish' : 'bearish');
      out.push(buildPattern({
        category: 'support_resistance',
        name: 'Classic Pivot Level',
        direction: dir,
        status: 'confirmed',
        confidence: 0.72,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: dir === 'bullish' ? near.price - atr : near.price + atr,
        targetPrice: dir === 'bullish' ? near.price + 2 * atr : near.price - 2 * atr,
        lines: [{ from: { time: firstTime, value: near.price }, to: { time: last.time, value: near.price }, color: '#60a5fa', dashed: true, label: `Pivot ${near.label}` }],
      }));
    }
  }

  // 5) Psychological Round Numbers (e.g. $10 / $25 / $50 / $100 on XAUUSD)
  const step = last.close > 500 ? 25 : 10;
  const nearestRound = Math.round(last.close / step) * step;
  if (Math.abs(last.close - nearestRound) <= 0.7 * atr) {
    const dir = last.low <= nearestRound && last.close > nearestRound ? 'bullish' : (last.high >= nearestRound && last.close < nearestRound ? 'bearish' : 'neutral');
    out.push(buildPattern({
      category: 'support_resistance',
      name: 'Psychological Round Number',
      direction: dir,
      status: dir === 'neutral' ? 'forming' : 'confirmed',
      confidence: 0.68,
      anchorTime: last.time,
      detectedAt: last.time,
      lines: [{ from: { time: firstTime, value: nearestRound }, to: { time: last.time, value: nearestRound }, color: '#94a3b8', dashed: true, label: `Psych $${nearestRound}` }],
    }));
  }

  // 6) Session High / Low levels (UTC hours: Asian 00-07, London 07-13, NY 13-20)
  const sessions = [
    { name: 'Asian Session High/Low', startHr: 0, endHr: 7, tag: 'Asia' },
    { name: 'London Session Level', startHr: 7, endHr: 13, tag: 'Lon' },
    { name: 'NY Session Level', startHr: 13, endHr: 20, tag: 'NY' },
  ];
  const dayStart = Math.floor(last.time / 86400) * 86400;
  for (const sess of sessions) {
    const sessCandles = candles.filter((c) => {
      const hr = new Date(c.time * 1000).getUTCHours();
      return c.time >= dayStart - 86400 && hr >= sess.startHr && hr < sess.endHr;
    });
    if (sessCandles.length >= 2) {
      const sHi = Math.max(...sessCandles.map((c) => c.high));
      const sLo = Math.min(...sessCandles.map((c) => c.low));
      if (Math.abs(last.close - sLo) <= 0.75 * atr || Math.abs(last.close - sHi) <= 0.75 * atr) {
        const nearLow = Math.abs(last.close - sLo) <= Math.abs(last.close - sHi);
        const dir = nearLow ? (last.close >= sLo ? 'bullish' : 'bearish') : (last.close <= sHi ? 'bearish' : 'bullish');
        out.push(buildPattern({
          category: 'support_resistance',
          name: sess.name,
          direction: dir,
          status: 'confirmed',
          confidence: 0.72,
          anchorTime: sessCandles.at(-1).time,
          detectedAt: last.time,
          invalidationPrice: nearLow ? sLo - 0.8 * atr : sHi + 0.8 * atr,
          targetPrice: nearLow ? sLo + 2 * atr : sHi - 2 * atr,
          lines: [
            { from: { time: sessCandles[0].time, value: sHi }, to: { time: last.time, value: sHi }, color: '#a78bfa', dashed: true, label: `${sess.tag} Hi` },
            { from: { time: sessCandles[0].time, value: sLo }, to: { time: last.time, value: sLo }, color: '#a78bfa', dashed: true, label: `${sess.tag} Lo` },
          ],
        }));
      }
    }
  }

  return out;
}

module.exports = { detectSupportResistance, SR_PATTERNS };
