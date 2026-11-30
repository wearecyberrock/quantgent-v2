'use strict';

/**
 * Module 4 — Smart Money Concepts (SMC) Detector (24 concepts)
 * BOS, CHoCH, MSS, SMS, Bullish/Bearish Order Blocks, Breaker Blocks,
 * Mitigation Blocks, Rejection Blocks, Bullish/Bearish FVG, Inversion FVG,
 * Volume Imbalance, Liquidity Void, BSL, SSL, EQH, EQL, Liquidity Sweep/Grab,
 * Inducement (IDM), Displacement, Premium/Discount/Equilibrium,
 * OTE (0.618-0.786), Power of 3 (AMD), Judas Swing, Turtle Soup.
 */

const { buildPattern } = require('./shared');

const SMC_PATTERNS = [
  'BOS (Break of Structure)', 'CHoCH (Change of Character)',
  'MSS (Market Structure Shift)', 'SMS (Shift in Market Structure)',
  'Bullish Order Block', 'Bearish Order Block',
  'Breaker Block', 'Mitigation Block', 'Rejection Block',
  'Bullish FVG', 'Bearish FVG', 'Inversion FVG',
  'Volume Imbalance', 'Liquidity Void',
  'Buy-Side Liquidity (BSL)', 'Sell-Side Liquidity (SSL)',
  'Equal Highs (EQH)', 'Equal Lows (EQL)',
  'Liquidity Sweep / Grab', 'Inducement (IDM)',
  'Displacement', 'Premium / Discount Zone',
  'OTE (Optimal Trade Entry)', 'Power of 3 / Judas / Turtle Soup',
];

function detectSMC(candles, ctx = {}) {
  const swings = ctx.swings || [];
  const atr = ctx.atrNow || 1;
  const out = [];
  if (candles.length < 30 || swings.length < 4) return out;

  const last = candles.at(-1);
  const lastIdx = candles.length - 1;
  const highs = swings.filter((s) => s.kind === 'high');
  const lows = swings.filter((s) => s.kind === 'low');

  // 1) Structure: BOS, CHoCH, MSS, SMS
  const lastHigh = highs.at(-1);
  const prevHigh = highs.at(-2);
  const lastLow = lows.at(-1);
  const prevLow = lows.at(-2);

  let bias = 'neutral';
  if (prevHigh && lastHigh && prevLow && lastLow) {
    if (lastHigh.price > prevHigh.price && lastLow.price > prevLow.price) bias = 'bullish';
    else if (lastHigh.price < prevHigh.price && lastLow.price < prevLow.price) bias = 'bearish';
  }

  let latestChoch = null;
  if (lastHigh && last.close > lastHigh.price) {
    const isReversal = bias === 'bearish' || (prevHigh && lastHigh.price < prevHigh.price);
    const name = isReversal ? 'CHoCH (Change of Character)' : 'BOS (Break of Structure)';
    if (isReversal) latestChoch = { direction: 'bullish', at: last.time, level: lastHigh.price };
    out.push(buildPattern({
      category: 'smc',
      name,
      direction: 'bullish',
      status: 'confirmed',
      confidence: isReversal ? 0.84 : 0.78,
      anchorTime: lastHigh.time,
      detectedAt: last.time,
      invalidationPrice: lastLow ? lastLow.price : last.close - 1.5 * atr,
      targetPrice: last.close + 2 * atr,
      lines: [{ from: { time: lastHigh.time, value: lastHigh.price }, to: { time: last.time, value: lastHigh.price }, color: '#43d9a3', dashed: false, label: isReversal ? 'Bull CHoCH' : 'Bull BOS' }],
      markers: [{ time: last.time, position: 'belowBar', shape: 'arrowUp', color: '#43d9a3', text: isReversal ? 'CHoCH↑' : 'BOS↑' }],
    }));
    if (isReversal) {
      out.push(buildPattern({
        category: 'smc',
        name: 'MSS (Market Structure Shift)',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.8,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: lastLow ? lastLow.price : last.close - 1.5 * atr,
        targetPrice: last.close + 2.2 * atr,
      }));
    }
  } else if (lastLow && last.close < lastLow.price) {
    const isReversal = bias === 'bullish' || (prevLow && lastLow.price > prevLow.price);
    const name = isReversal ? 'CHoCH (Change of Character)' : 'BOS (Break of Structure)';
    if (isReversal) latestChoch = { direction: 'bearish', at: last.time, level: lastLow.price };
    out.push(buildPattern({
      category: 'smc',
      name,
      direction: 'bearish',
      status: 'confirmed',
      confidence: isReversal ? 0.84 : 0.78,
      anchorTime: lastLow.time,
      detectedAt: last.time,
      invalidationPrice: lastHigh ? lastHigh.price : last.close + 1.5 * atr,
      targetPrice: last.close - 2 * atr,
      lines: [{ from: { time: lastLow.time, value: lastLow.price }, to: { time: last.time, value: lastLow.price }, color: '#ff6b81', dashed: false, label: isReversal ? 'Bear CHoCH' : 'Bear BOS' }],
      markers: [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: '#ff6b81', text: isReversal ? 'CHoCH↓' : 'BOS↓' }],
    }));
    if (isReversal) {
      out.push(buildPattern({
        category: 'smc',
        name: 'MSS (Market Structure Shift)',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.8,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: lastHigh ? lastHigh.price : last.close + 1.5 * atr,
        targetPrice: last.close - 2.2 * atr,
      }));
    }
  }

  // SMS (failure to make higher high in uptrend / lower low in downtrend)
  if (bias === 'bullish' && lastHigh && prevHigh && lastHigh.price < prevHigh.price) {
    out.push(buildPattern({
      category: 'smc',
      name: 'SMS (Shift in Market Structure)',
      direction: 'bearish',
      status: 'forming',
      confidence: 0.65,
      anchorTime: lastHigh.time,
      detectedAt: last.time,
    }));
  } else if (bias === 'bearish' && lastLow && prevLow && lastLow.price > prevLow.price) {
    out.push(buildPattern({
      category: 'smc',
      name: 'SMS (Shift in Market Structure)',
      direction: 'bullish',
      status: 'forming',
      confidence: 0.65,
      anchorTime: lastLow.time,
      detectedAt: last.time,
    }));
  }

  // 2) Fair Value Gaps (FVG) + Inversion FVG + Volume Imbalance + Liquidity Void + Displacement
  const fvgs = [];
  const lookbackStart = Math.max(2, candles.length - 45);
  for (let i = lookbackStart; i < candles.length; i++) {
    const a = candles[i - 2];
    const mid = candles[i - 1];
    const c = candles[i];
    const bodyMid = Math.abs(mid.close - mid.open);

    // Bullish FVG: candle i-2 high < candle i low
    if (a.high < c.low && (c.low - a.high) >= 0.1 * atr) {
      const subsequent = candles.slice(i + 1);
      const mitigated = subsequent.some((x) => x.low <= a.high);
      const inverted = subsequent.some((x) => x.close < a.high);
      fvgs.push({ kind: 'bullish', low: a.high, high: c.low, time: mid.time, index: i, mitigated, inverted });
    }
    // Bearish FVG: candle i-2 low > candle i high
    if (a.low > c.high && (a.low - c.high) >= 0.1 * atr) {
      const subsequent = candles.slice(i + 1);
      const mitigated = subsequent.some((x) => x.high >= a.low);
      const inverted = subsequent.some((x) => x.close > a.low);
      fvgs.push({ kind: 'bearish', low: c.high, high: a.low, time: mid.time, index: i, mitigated, inverted });
    }

    // Displacement (impulsive large-body bar >= 1.8 ATR)
    if (i >= candles.length - 4 && bodyMid >= 1.8 * atr) {
      const bullDisp = mid.close > mid.open;
      out.push(buildPattern({
        category: 'smc',
        name: 'Displacement',
        direction: bullDisp ? 'bullish' : 'bearish',
        status: 'confirmed',
        confidence: 0.74,
        anchorTime: mid.time,
        detectedAt: last.time,
        markers: [{ time: mid.time, position: bullDisp ? 'belowBar' : 'aboveBar', shape: 'circle', color: bullDisp ? '#43d9a3' : '#ff6b81', text: 'Disp' }],
      }));
    }

    // Volume Imbalance (gap between consecutive candle bodies)
    if (i >= candles.length - 6) {
      const prevTop = Math.max(mid.open, mid.close);
      const prevBot = Math.min(mid.open, mid.close);
      const curTop = Math.max(c.open, c.close);
      const curBot = Math.min(c.open, c.close);
      if (curBot > prevTop + 0.05 * atr) {
        out.push(buildPattern({
          category: 'smc',
          name: 'Volume Imbalance',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.62,
          anchorTime: c.time,
          detectedAt: last.time,
          zones: [{ low: prevTop, high: curBot, role: 'imbalance', label: 'Vol Imb+', color: '#38bdf8' }],
        }));
      } else if (curTop < prevBot - 0.05 * atr) {
        out.push(buildPattern({
          category: 'smc',
          name: 'Volume Imbalance',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.62,
          anchorTime: c.time,
          detectedAt: last.time,
          zones: [{ low: curTop, high: prevBot, role: 'imbalance', label: 'Vol Imb-', color: '#f472b6' }],
        }));
      }
    }
  }

  for (const gap of fvgs.filter((g) => !g.mitigated).slice(-4)) {
    const dir = gap.kind;
    const color = dir === 'bullish' ? '#2dd4bf' : '#fb7185';
    const inGap = last.low <= gap.high && last.high >= gap.low;
    out.push(buildPattern({
      category: 'smc',
      name: dir === 'bullish' ? 'Bullish FVG' : 'Bearish FVG',
      direction: dir,
      status: inGap ? 'playing_out' : 'confirmed',
      confidence: inGap ? 0.8 : 0.68,
      anchorTime: gap.time,
      detectedAt: last.time,
      entryZone: { low: gap.low, high: gap.high, label: `${dir === 'bullish' ? 'Bull' : 'Bear'} FVG` },
      invalidationPrice: dir === 'bullish' ? gap.low - 0.3 * atr : gap.high + 0.3 * atr,
      targetPrice: dir === 'bullish' ? gap.high + 1.8 * atr : gap.low - 1.8 * atr,
      zones: [{ low: gap.low, high: gap.high, fromTime: gap.time, toTime: last.time, role: 'fvg', label: `${dir === 'bullish' ? 'FVG+' : 'FVG-'}`, color }],
    }));
  }

  for (const inv of fvgs.filter((g) => g.inverted).slice(-2)) {
    const dir = inv.kind === 'bullish' ? 'bearish' : 'bullish';
    out.push(buildPattern({
      category: 'smc',
      name: 'Inversion FVG',
      direction: dir,
      status: 'confirmed',
      confidence: 0.72,
      anchorTime: inv.time,
      detectedAt: last.time,
      entryZone: { low: inv.low, high: inv.high, label: 'IFVG' },
      zones: [{ low: inv.low, high: inv.high, fromTime: inv.time, toTime: last.time, role: 'ifvg', label: 'IFVG', color: '#f59e0b' }],
    }));
  }

  // Liquidity Void (3+ large same-direction candles without overlapping opposing wicks)
  if (candles.length >= 6) {
    const tri = candles.slice(-4, -1);
    const allBull = tri.every((c) => c.close > c.open && (c.close - c.open) > 0.8 * atr);
    const allBear = tri.every((c) => c.close < c.open && (c.open - c.close) > 0.8 * atr);
    if (allBull || allBear) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Liquidity Void',
        direction: allBull ? 'bullish' : 'bearish',
        status: 'confirmed',
        confidence: 0.68,
        anchorTime: tri[0].time,
        detectedAt: last.time,
        zones: [{ low: Math.min(...tri.map((c) => c.low)), high: Math.max(...tri.map((c) => c.high)), role: 'void', label: 'Liq Void', color: '#a78bfa' }],
      }));
    }
  }

  // 3) Order Blocks, Breaker Blocks, Mitigation Blocks, Rejection Blocks
  for (let i = Math.max(2, candles.length - 40); i < candles.length - 3; i++) {
    const c = candles[i];
    const next1 = candles[i + 1];
    const next2 = candles[i + 2];
    const impulseUp = next1.close > next1.open && next2.close > next2.open && (next2.close - c.low) >= 2 * atr;
    const impulseDown = next1.close < next1.open && next2.close < next2.open && (c.high - next2.close) >= 2 * atr;
    if (c.close < c.open && impulseUp) {
      const sub = candles.slice(i + 3);
      const brokenThrough = sub.some((x) => x.close < c.low);
      const touched = !brokenThrough && last.low <= c.high && last.close >= c.low;
      if (brokenThrough && last.high >= c.low && last.close <= c.high) {
        out.push(buildPattern({
          category: 'smc',
          name: 'Breaker Block',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.77,
          anchorTime: c.time,
          detectedAt: last.time,
          entryZone: { low: c.low, high: c.high, label: 'Bear Breaker' },
          zones: [{ low: c.low, high: c.high, fromTime: c.time, toTime: last.time, role: 'breaker', label: 'Breaker-', color: '#fb7185' }],
        }));
      } else if (!brokenThrough) {
        out.push(buildPattern({
          category: 'smc',
          name: 'Bullish Order Block',
          direction: 'bullish',
          status: touched ? 'playing_out' : 'confirmed',
          confidence: touched ? 0.83 : 0.72,
          anchorTime: c.time,
          detectedAt: last.time,
          entryZone: { low: c.low, high: c.high, label: 'Bull OB' },
          invalidationPrice: c.low - 0.3 * atr,
          targetPrice: c.high + 2.2 * atr,
          zones: [{ low: c.low, high: c.high, fromTime: c.time, toTime: last.time, role: 'ob', label: 'Bull OB', color: '#22c55e' }],
        }));
      }
    } else if (c.close > c.open && impulseDown) {
      const sub = candles.slice(i + 3);
      const brokenThrough = sub.some((x) => x.close > c.high);
      const touched = !brokenThrough && last.high >= c.low && last.close <= c.high;
      if (brokenThrough && last.low <= c.high && last.close >= c.low) {
        out.push(buildPattern({
          category: 'smc',
          name: 'Breaker Block',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.77,
          anchorTime: c.time,
          detectedAt: last.time,
          entryZone: { low: c.low, high: c.high, label: 'Bull Breaker' },
          zones: [{ low: c.low, high: c.high, fromTime: c.time, toTime: last.time, role: 'breaker', label: 'Breaker+', color: '#22c55e' }],
        }));
      } else if (!brokenThrough) {
        out.push(buildPattern({
          category: 'smc',
          name: 'Bearish Order Block',
          direction: 'bearish',
          status: touched ? 'playing_out' : 'confirmed',
          confidence: touched ? 0.83 : 0.72,
          anchorTime: c.time,
          detectedAt: last.time,
          entryZone: { low: c.low, high: c.high, label: 'Bear OB' },
          invalidationPrice: c.high + 0.3 * atr,
          targetPrice: c.low - 2.2 * atr,
          zones: [{ low: c.low, high: c.high, fromTime: c.time, toTime: last.time, role: 'ob', label: 'Bear OB', color: '#ef4444' }],
        }));
      }
    }
  }

  // Rejection Block (long wick rejection at swing extremes)
  if (lastLow && candles[lastLow.index]) {
    const c = candles[lastLow.index];
    const wick = Math.min(c.open, c.close) - c.low;
    if (wick >= 0.6 * atr && last.low <= Math.min(c.open, c.close) && last.close >= c.low) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Rejection Block',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.71,
        anchorTime: c.time,
        detectedAt: last.time,
        entryZone: { low: c.low, high: Math.min(c.open, c.close), label: 'Bull Rejection Block' },
      }));
    }
  }
  if (lastHigh && candles[lastHigh.index]) {
    const c = candles[lastHigh.index];
    const wick = c.high - Math.max(c.open, c.close);
    if (wick >= 0.6 * atr && last.high >= Math.max(c.open, c.close) && last.close <= c.high) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Rejection Block',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.71,
        anchorTime: c.time,
        detectedAt: last.time,
        entryZone: { low: Math.max(c.open, c.close), high: c.high, label: 'Bear Rejection Block' },
      }));
    }
  }

  // 4) BSL / SSL, Equal Highs (EQH), Equal Lows (EQL), Liquidity Sweep / Turtle Soup, Inducement
  const eqTol = Math.max(atr * 0.2, last.close * 0.0012);
  if (highs.length >= 2) {
    const hA = highs.at(-2), hB = highs.at(-1);
    if (Math.abs(hA.price - hB.price) <= eqTol) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Equal Highs (EQH)',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.67,
        anchorTime: hB.time,
        detectedAt: last.time,
        lines: [{ from: { time: hA.time, value: hA.price }, to: { time: last.time, value: hB.price }, color: '#f59e0b', dashed: true, label: 'EQH / BSL' }],
      }));
    }
    out.push(buildPattern({
      category: 'smc',
      name: 'Buy-Side Liquidity (BSL)',
      direction: 'neutral',
      status: 'confirmed',
      confidence: 0.6,
      anchorTime: hB.time,
      detectedAt: last.time,
      zones: [{ low: hB.price - 0.1 * atr, high: hB.price + 0.1 * atr, role: 'bsl', label: 'BSL', color: '#f59e0b' }],
    }));
    // Liquidity Sweep / Turtle Soup above prior swing high
    if (last.high > hB.price && last.close < hB.price) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Liquidity Sweep / Grab',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.85,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: last.high + 0.3 * atr,
        targetPrice: last.close - 2 * atr,
        markers: [{ time: last.time, position: 'aboveBar', shape: 'arrowDown', color: '#fb7185', text: 'BSL Sweep' }],
      }));
      out.push(buildPattern({
        category: 'smc',
        name: 'Power of 3 / Judas / Turtle Soup',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.78,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    }
  }

  if (lows.length >= 2) {
    const lA = lows.at(-2), lB = lows.at(-1);
    if (Math.abs(lA.price - lB.price) <= eqTol) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Equal Lows (EQL)',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.67,
        anchorTime: lB.time,
        detectedAt: last.time,
        lines: [{ from: { time: lA.time, value: lA.price }, to: { time: last.time, value: lB.price }, color: '#38bdf8', dashed: true, label: 'EQL / SSL' }],
      }));
    }
    out.push(buildPattern({
      category: 'smc',
      name: 'Sell-Side Liquidity (SSL)',
      direction: 'neutral',
      status: 'confirmed',
      confidence: 0.6,
      anchorTime: lB.time,
      detectedAt: last.time,
      zones: [{ low: lB.price - 0.1 * atr, high: lB.price + 0.1 * atr, role: 'ssl', label: 'SSL', color: '#38bdf8' }],
    }));
    if (last.low < lB.price && last.close > lB.price) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Liquidity Sweep / Grab',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.85,
        anchorTime: last.time,
        detectedAt: last.time,
        invalidationPrice: last.low - 0.3 * atr,
        targetPrice: last.close + 2 * atr,
        markers: [{ time: last.time, position: 'belowBar', shape: 'arrowUp', color: '#2dd4bf', text: 'SSL Sweep' }],
      }));
      out.push(buildPattern({
        category: 'smc',
        name: 'Power of 3 / Judas / Turtle Soup',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.78,
        anchorTime: last.time,
        detectedAt: last.time,
      }));
    }
  }

  // 5) Premium / Discount & OTE (0.618 - 0.786 retracement of dealing range)
  if (lastHigh && lastLow) {
    const hi = lastHigh.price;
    const lo = lastLow.price;
    const range = hi - lo;
    if (range > 0) {
      const eq = (hi + lo) / 2;
      const inDiscount = last.close < eq;
      const bullOteLow = hi - 0.786 * range;
      const bullOteHigh = hi - 0.618 * range;
      const bearOteLow = lo + 0.618 * range;
      const bearOteHigh = lo + 0.786 * range;

      out.push(buildPattern({
        category: 'smc',
        name: 'Premium / Discount Zone',
        direction: inDiscount ? 'bullish' : 'bearish',
        status: 'confirmed',
        confidence: 0.64,
        anchorTime: last.time,
        detectedAt: last.time,
        lines: [{ from: { time: Math.min(lastHigh.time, lastLow.time), value: eq }, to: { time: last.time, value: eq }, color: '#94a3b8', dashed: true, label: 'Equilibrium 50%' }],
        meta: { equilibrium: eq, zone: inDiscount ? 'discount' : 'premium' },
      }));

      if (last.close >= bullOteLow && last.close <= bullOteHigh) {
        out.push(buildPattern({
          category: 'smc',
          name: 'OTE (Optimal Trade Entry)',
          direction: 'bullish',
          status: 'confirmed',
          confidence: 0.79,
          anchorTime: last.time,
          detectedAt: last.time,
          entryZone: { low: bullOteLow, high: bullOteHigh, label: 'Bull OTE 61.8-78.6%' },
          invalidationPrice: lo - 0.3 * atr,
          targetPrice: hi,
        }));
      } else if (last.close >= bearOteLow && last.close <= bearOteHigh) {
        out.push(buildPattern({
          category: 'smc',
          name: 'OTE (Optimal Trade Entry)',
          direction: 'bearish',
          status: 'confirmed',
          confidence: 0.79,
          anchorTime: last.time,
          detectedAt: last.time,
          entryZone: { low: bearOteLow, high: bearOteHigh, label: 'Bear OTE 61.8-78.6%' },
          invalidationPrice: hi + 0.3 * atr,
          targetPrice: lo,
        }));
      }
    }
  }

  // Inducement (IDM) — internal minor pivot before major OB/swing
  if (swings.length >= 3) {
    const sPrev = swings.at(-3), sMid = swings.at(-2), sLat = swings.at(-1);
    if (sMid.kind === 'low' && sPrev.kind === 'high' && sLat.kind === 'high' && last.low < sMid.price && last.close > sMid.price) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Inducement (IDM)',
        direction: 'bullish',
        status: 'confirmed',
        confidence: 0.73,
        anchorTime: sMid.time,
        detectedAt: last.time,
      }));
    } else if (sMid.kind === 'high' && sPrev.kind === 'low' && sLat.kind === 'low' && last.high > sMid.price && last.close < sMid.price) {
      out.push(buildPattern({
        category: 'smc',
        name: 'Inducement (IDM)',
        direction: 'bearish',
        status: 'confirmed',
        confidence: 0.73,
        anchorTime: sMid.time,
        detectedAt: last.time,
      }));
    }
  }

  // Keep highest-signal unique SMC entries capped cleanly for overlay readability
  const seen = new Map();
  for (const p of out) {
    const key = p.name + ':' + p.direction;
    const prev = seen.get(key);
    if (!prev || p.confidence > prev.confidence) seen.set(key, p);
  }
  const result = [...seen.values()];
  result._latestChoch = latestChoch;
  return result;
}

module.exports = { detectSMC, SMC_PATTERNS };
