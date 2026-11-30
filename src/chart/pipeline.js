import { createRequire } from 'node:module';
import fs from 'node:fs';
import { derivCandles, makeData } from '../signals.js';
import { homePath } from '../home.js';

const require = createRequire(import.meta.url);
const { detectAllPatterns, PATTERN_CATEGORIES } = require('../patterns/detectors');
const { eventStudy } = require('../patterns/patternEvidence');

/**
 * The chart pipeline:
 *   1. candles for a market and timeframe
 *   2. the pattern engine (171 deterministic detectors ported from Quantgent V1, no lookahead) -> drawings
 *   3. the history map: a walk-forward event study on the same market, so every pattern on the chart carries
 *      its own record here (how often it appeared, how often price then moved its way) and the times it appeared
 *   4. (optional) the AI layer reads 1-3 and adds its own drawings (src/chart/ai.js)
 */
export const TIMEFRAMES = { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const HORIZON = 6; // bars ahead used for the track record

const evidenceCache = new Map();
const unixDay = (d) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);

/** Candles for an area + symbol + timeframe: { symbol, tf, source, candles: [{time, open, high, low, close}] } */
export async function loadCandles(areas, areaId, { symbol, tf, deps = {} } = {}) {
  const cfg = areas[areaId];
  if (!cfg) throw new Error(`Unknown mode "${areaId}".`);
  if (cfg.kind === 'deriv') {
    const sym = symbol || cfg.bots?.[0]?.symbol || cfg.symbol;
    const t = TIMEFRAMES[tf] ? tf : '1h';
    try {
      const candles = await derivCandles(sym, TIMEFRAMES[t], 1500, deps);
      return { symbol: sym, tf: t, source: 'Deriv', candles };
    } catch (e) {
      // Deriv throttles price history at times: fall back to the last candles saved by `quantgent research`.
      const cached = cachedDeriv(sym, t);
      if (cached) return { symbol: sym, tf: t, source: `Deriv, saved ${cached.when} (live history unavailable: ${e.message.split(' (')[0]})`, candles: cached.candles };
      throw e;
    }
  }
  const sym = symbol || cfg.symbols[0];
  try {
    const bars = await makeData(cfg, deps).dailyBars(sym, { limit: 900 });
    return { symbol: sym, tf: '1d', source: cfg.broker === 'jse' ? 'JSE data' : cfg.broker, candles: bars.map((b) => ({ time: unixDay(b.date), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 })) };
  } catch (e) {
    // No broker data yet: the S&P 500 can still be charted from Deriv's public US 500 feed.
    if (areaId === 'us_market' && sym === 'SPY') {
      const candles = await derivCandles('OTC_SPC', 86400, 400, deps);
      return { symbol: 'SPY', tf: '1d', source: 'Deriv US 500 index (public feed; connect your broker for SPY itself)', candles };
    }
    throw e;
  }
}

function cachedDeriv(sym, tf) {
  const file = homePath('data', 'deriv', `${sym}.json`);
  if (!fs.existsSync(file) || tf === '15m') return null;
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  const g = TIMEFRAMES[tf], out = [];
  for (const c of d.candles) { // H1 -> 4h / 1d
    const b = Math.floor(c.time / g) * g, last = out.at(-1);
    if (!last || last.time !== b) out.push({ time: b, open: c.open, high: c.high, low: c.low, close: c.close });
    else { last.high = Math.max(last.high, c.high); last.low = Math.min(last.low, c.low); last.close = c.close; }
  }
  return { candles: out.slice(-1500), when: new Date(d.at || fs.statSync(file).mtimeMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' };
}

/** What the pattern engine sees on the latest candle, plus a cleaned-up drawing list. */
export function analyze(candles, symbol) {
  const res = detectAllPatterns(candles, { symbol });
  const patterns = res.patterns.filter((p) => p.status !== 'failed');
  return {
    price: res.price, atr: res.atr, counts: res.counts, catalogSize: res.counts.catalogSize, indicators: res.indicators,
    patterns: patterns.map((p) => ({
      id: p.id, name: p.name, category: p.category, direction: p.direction, status: p.status, confidence: p.confidence,
      targetPrice: p.targetPrice, invalidationPrice: p.invalidationPrice,
      draw: { lines: p.lines || [], zones: p.zones || [], markers: p.markers || [], points: p.points || [] },
    })),
  };
}

/** The history map for a market: per pattern, its record on THIS market and when it happened. Cached per hour. */
export function evidenceFor(candles, symbol, tf) {
  const key = `${symbol}|${tf}`;
  const hit = evidenceCache.get(key);
  if (hit && Date.now() - hit.at < 3600_000 && hit.last === candles.at(-1).time) return hit.value;
  let value = null;
  try {
    const window = Math.min(250, Math.max(80, Math.floor(candles.length / 4)));
    const s = eventStudy(candles, { symbol, horizons: [HORIZON, 24], window });
    value = { horizon: HORIZON, bars: s.bars, from: s.from, to: s.to, baselineUp: s.baseline[HORIZON]?.upShare ?? null, summary: s.summary, byKey: {} };
    for (const r of s.patterns) {
      const c = r.byHorizon[HORIZON];
      value.byKey[`${r.name}|${r.direction}`] = {
        events: r.events, times: r.times,
        hitRate: c?.all?.hitRate ?? null, meanAtr: c?.all?.mean ?? null, ci: c?.all?.ci ?? null,
        verdict: c?.verdict || 'too_few_events', holdoutMean: c?.holdout?.mean ?? null,
      };
    }
  } catch (e) { value = { error: e.message, byKey: {} }; }
  evidenceCache.set(key, { at: Date.now(), last: candles.at(-1).time, value });
  return value;
}

const VERDICT_TEXT = {
  held_out_of_sample: 'held up on unseen data',
  found_then_failed_hold_out: 'looked good, then failed on unseen data',
  found_too_few_to_check: 'promising, too few cases to confirm',
  no_evidence: 'no reliable edge here so far',
  too_few_events: 'too few cases to judge',
};

/** Everything the chart needs, in one object. */
export async function buildChart(areas, areaId, { symbol, tf, deps } = {}) {
  const data = await loadCandles(areas, areaId, { symbol, tf, deps });
  return { area: areaId, ...chartFromCandles(data) };
}

/** The same, from candles already in hand (the trading bots use this so they never fetch twice). */
export function chartFromCandles(data) {
  if (data.candles.length < 60) throw new Error(`Only ${data.candles.length} candles for ${data.symbol}; need at least 60.`);
  const now = analyze(data.candles.slice(-600), data.symbol);
  const ev = evidenceFor(data.candles, data.symbol, data.tf);
  const patterns = now.patterns.map((p) => {
    const h = ev.byKey[`${p.name}|${p.direction}`];
    return { ...p, history: h ? {
      seen: h.events, times: h.times.slice(-200),
      movedItsWayPct: h.hitRate == null ? null : Math.round(h.hitRate * 100),
      avgMoveAtr: h.meanAtr == null ? null : Number(h.meanAtr.toFixed(2)),
      verdict: h.verdict, verdictText: VERDICT_TEXT[h.verdict] || h.verdict,
    } : null };
  });
  return {
    symbol: data.symbol, tf: data.tf, source: data.source, candles: data.candles,
    price: now.price, atr: now.atr, catalogSize: now.catalogSize, categories: PATTERN_CATEGORIES, indicators: now.indicators,
    patterns, evidence: { horizonBars: ev.horizon, bars: ev.bars, baselineUpPct: ev.baselineUp == null ? null : Math.round(ev.baselineUp * 100), summary: ev.summary, error: ev.error },
  };
}
