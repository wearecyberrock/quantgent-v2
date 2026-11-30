'use strict';

/**
 * Unified Pattern Detection Orchestrator (All 8 Modules / 172+ Pattern Catalog).
 * Runs deterministic detectors with zero lookahead, reconciles lifecycle states
 * against prior snapshots, computes flattened chart overlays for TradingView
 * Lightweight Charts & Pine Script v5 generation, and reports data-quality flags.
 */

const {
  normCandles,
  atrSeries,
  emaSeries,
  rsiSeries,
  macdSeries,
  bollingerSeries,
  stochasticSeries,
  adxSeries,
  cciSeries,
  ichimokuSeries,
  confirmedPivots,
  atrZigZag,
  updatePatternLifecycles,
} = require('./shared');
const { detectHarmonic, HARMONIC_PATTERNS } = require('./harmonic');
const { detectClassical, CLASSICAL_PATTERNS } = require('./classical');
const { detectCandlestick, CANDLESTICK_PATTERNS } = require('./candlestick');
const { detectSMC, SMC_PATTERNS } = require('./smc');
const { detectSupportResistance, SR_PATTERNS } = require('./supportResistance');
const { detectElliottWyckoff, ELLIOTT_WYCKOFF_PATTERNS } = require('./elliottWyckoff');
const { detectIndicatorPatterns, INDICATOR_PATTERNS } = require('./indicatorPatterns');
const { detectVolumeLiquidity, VOLUME_LIQUIDITY_PATTERNS } = require('./volumeLiquidity');

const PATTERN_CATEGORIES = [
  'harmonic',
  'classical',
  'candlestick',
  'smc',
  'support_resistance',
  'elliott_wyckoff',
  'indicator',
  'volume_liquidity',
];

const PATTERN_UNIVERSE = {
  harmonic: HARMONIC_PATTERNS,
  classical: CLASSICAL_PATTERNS,
  candlestick: CANDLESTICK_PATTERNS,
  smc: SMC_PATTERNS,
  support_resistance: SR_PATTERNS,
  elliott_wyckoff: ELLIOTT_WYCKOFF_PATTERNS,
  indicator: INDICATOR_PATTERNS,
  volume_liquidity: VOLUME_LIQUIDITY_PATTERNS,
};

function detectAllPatterns(rawCandles, options = {}) {
  const candles = normCandles(rawCandles);
  const symbol = options.symbol || 'frxXAUUSD';
  const previousById = options.previousById instanceof Map
    ? options.previousById
    : new Map(Array.isArray(options.previousPatterns) ? options.previousPatterns.map((p) => [p.id, p]) : []);

  if (candles.length < 20) {
    return {
      symbol,
      barCount: candles.length,
      barTime: candles.at(-1)?.time || null,
      price: candles.at(-1)?.close || null,
      atr: null,
      patterns: [],
      byCategory: Object.fromEntries(PATTERN_CATEGORIES.map((c) => [c, []])),
      counts: { total: 0, bullish: 0, bearish: 0, neutral: 0, catalogSize: totalCatalogSize() },
      overlays: { lines: [], zones: [], markers: [], points: [] },
      latestChoch: null,
      indicators: {},
      dataQuality: {
        source: symbol,
        mode: 'insufficient_bars',
        exchangeVolumeAvailable: false,
        openInterestAvailable: false,
        futuresCvdAvailable: false,
        hasLiveTickCounts: false,
      },
    };
  }

  const closes = candles.map((c) => c.close);
  const atr = atrSeries(candles, 14);
  const atrNow = atr.at(-1) || Math.max(0.01, candles.at(-1).high - candles.at(-1).low);
  const swings = atrZigZag(candles, options.zigzagK || 1.4, atr);
  const pivots = confirmedPivots(candles, 3, 3);
  const indicators = {
    ema20: emaSeries(closes, 20),
    ema50: emaSeries(closes, 50),
    ema200: emaSeries(closes, 200),
    rsi: rsiSeries(closes, 14),
    macd: macdSeries(closes),
    bb: bollingerSeries(closes, 20, 2),
    stoch: stochasticSeries(candles, 14, 3),
    adx: adxSeries(candles, 14),
    cci: cciSeries(candles, 20),
    ichi: ichimokuSeries(candles),
  };

  const ctx = { symbol, swings, pivots, atr, atrNow, indicators };

  const smcRes = detectSMC(candles, ctx);
  const volRes = detectVolumeLiquidity(candles, ctx);
  const smcPatterns = Array.isArray(smcRes) ? smcRes : (smcRes?.patterns || []);
  const latestChoch = smcRes?._latestChoch || smcRes?.latestChoch || null;

  const rawPatterns = [
    ...detectHarmonic(candles, ctx),
    ...detectClassical(candles, ctx),
    ...detectCandlestick(candles, ctx),
    ...smcPatterns,
    ...detectSupportResistance(candles, ctx),
    ...detectElliottWyckoff(candles, ctx),
    ...detectIndicatorPatterns(candles, ctx),
    ...volRes.patterns,
  ];

  const patterns = updatePatternLifecycles(rawPatterns, candles, previousById);

  const byCategory = Object.fromEntries(PATTERN_CATEGORIES.map((c) => [c, []]));
  const overlays = { lines: [], zones: [], markers: [], points: [] };
  let bullish = 0;
  let bearish = 0;
  let neutral = 0;

  for (const p of patterns) {
    if (byCategory[p.category]) byCategory[p.category].push(p);
    if (p.direction === 'bullish') bullish++;
    else if (p.direction === 'bearish') bearish++;
    else neutral++;

    for (const ln of p.lines || []) overlays.lines.push({ ...ln, category: p.category, patternId: p.id, name: p.name, status: p.status });
    for (const z of p.zones || []) overlays.zones.push({ ...z, category: p.category, patternId: p.id, name: p.name, status: p.status });
    for (const m of p.markers || []) overlays.markers.push({ ...m, category: p.category, patternId: p.id, name: p.name, confidence: p.confidence, direction: p.direction });
    for (const pt of p.points || []) overlays.points.push({ ...pt, category: p.category, patternId: p.id, name: p.name });
  }

  return {
    symbol,
    barCount: candles.length,
    barTime: candles.at(-1).time,
    price: candles.at(-1).close,
    atr: Number(atrNow.toFixed(4)),
    patterns,
    byCategory,
    counts: {
      total: patterns.length,
      bullish,
      bearish,
      neutral,
      catalogSize: totalCatalogSize(),
      byCategory: Object.fromEntries(PATTERN_CATEGORIES.map((c) => [c, byCategory[c].length])),
    },
    overlays,
    latestChoch,
    indicators: {
      ema20: indicators.ema20.at(-1),
      ema50: indicators.ema50.at(-1),
      ema200: indicators.ema200.at(-1),
      rsi14: indicators.rsi.at(-1),
      macd: indicators.macd.macdLine.at(-1),
      macdSignal: indicators.macd.signalLine.at(-1),
      bbUpper: indicators.bb.at(-1)?.upper ?? null,
      bbMiddle: indicators.bb.at(-1)?.middle ?? null,
      bbLower: indicators.bb.at(-1)?.lower ?? null,
      adx14: indicators.adx.adx.at(-1),
      cci20: indicators.cci.at(-1),
    },
    dataQuality: volRes.dataQuality,
  };
}

function totalCatalogSize() {
  return Object.values(PATTERN_UNIVERSE).reduce((s, arr) => s + arr.length, 0);
}

module.exports = {
  detectAllPatterns,
  PATTERN_CATEGORIES,
  PATTERN_UNIVERSE,
  totalCatalogSize,
};
