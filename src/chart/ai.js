import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod/v4';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

/**
 * The AI layer: Claude reads the raw candles, the swing structure, every pattern the engine found and each
 * pattern's track record on this market, then marks the chart the way a discretionary trader would:
 * demand boxes (green) under price, supply boxes (red) above it, trendlines through real swing points,
 * key levels, and labels on the patterns that matter. Every drawing it returns is checked against the
 * actual price and time range before it reaches the chart.
 *
 * Needs ANTHROPIC_API_KEY (or an `ant auth login` profile). Model: QUANTGENT_AI_MODEL, default claude-opus-5-5.
 */
export const DEFAULT_MODEL = process.env.QUANTGENT_AI_MODEL || 'claude-opus-5-5';
const FALLBACK_MODEL = 'claude-opus-4-8';

const Drawing = z.object({
  kind: z.enum(['zone', 'line', 'level', 'label']),
  side: z.enum(['bullish', 'bearish', 'neutral']),
  label: z.string(),
  reason: z.string(),
  t1: z.number(),
  p1: z.number(),
  t2: z.number().nullable(),
  p2: z.number().nullable(),
});
export const Reading = z.object({
  bias: z.enum(['bullish', 'bearish', 'neutral']),
  read: z.string(),
  plan: z.string(),
  drawings: z.array(Drawing),
});

const SYSTEM = `You are a chart analyst inside a trading app. You mark up price charts the way an experienced discretionary trader does on TradingView, using only the data given to you.

How to draw (unix-second times and prices must come from the data):
- zone: a box. t1 = where the zone starts, t2 = null (it extends to now). p1 = top price, p2 = bottom price. Demand/support zones are side "bullish" (shown green), supply/resistance zones are side "bearish" (shown red). Base zones on real swing highs/lows, order blocks or bases in the candles.
- line: a trendline through two real swing points (t1,p1) -> (t2,p2). Use swing points from the data.
- level: a horizontal price level at p1 (t1 = when it formed, t2/p2 = null).
- label: a short note anchored at (t1,p1), for a pattern worth pointing out.

Rules:
- At most 12 drawings. Fewer, cleaner marks beat clutter. Prefer the zones and lines price is closest to.
- Each "reason" is one short sentence, and when you lean on a detected pattern, cite its track record on this market from the data (for example "seen 40 times here, moved its way 55%").
- "read" is 2-4 plain sentences on what the chart shows now. "plan" is 1-2 sentences: what would confirm or cancel the idea (levels to watch). Plain language, no hype.
- Be honest: if the patterns' records here are weak or mixed, say so. Never promise an outcome.`;

/** Compact, model-friendly snapshot of the chart. */
export function chartBrief(chart, { bars = 160 } = {}) {
  const c = chart.candles.slice(-bars);
  const r = (x) => (Number.isFinite(x) ? Number(x.toPrecision(7)) : null);
  return {
    market: chart.symbol, timeframe: chart.tf, source: chart.source, lastPrice: chart.price, atr14: chart.atr,
    candles_t_o_h_l_c: c.map((k) => [k.time, r(k.open), r(k.high), r(k.low), r(k.close)]),
    swings: swingPoints(c),
    indicators: chart.indicators,
    patternsNow: chart.patterns.slice(0, 30).map((p) => ({
      name: p.name, direction: p.direction, status: p.status, confidence: p.confidence,
      zones: p.draw.zones.filter((z) => Number.isFinite(z.low) && Number.isFinite(z.high)).slice(0, 2).map((z) => ({ low: r(z.low), high: r(z.high), from: z.fromTime ?? null })),
      points: p.draw.points.filter((x) => Number.isFinite(x.price)).slice(0, 6).map((x) => [x.time, r(x.price)]),
      recordHere: p.history ? { seen: p.history.seen, movedItsWayPct: p.history.movedItsWayPct, verdict: p.history.verdictText } : 'no history on this market',
    })),
    recordNote: `Records are measured ${chart.evidence.horizonBars} candles after each past occurrence on this market. Base rate of an up move over that span: ${chart.evidence.baselineUpPct ?? '?'}%.`,
  };
}

/** Swing highs/lows (fractal, 3 bars each side), the points a trader would anchor lines and zones on. */
export function swingPoints(c, k = 3) {
  const out = [];
  for (let i = k; i < c.length - k; i++) {
    const win = c.slice(i - k, i + k + 1);
    if (c[i].high === Math.max(...win.map((x) => x.high))) out.push({ type: 'high', t: c[i].time, p: c[i].high });
    if (c[i].low === Math.min(...win.map((x) => x.low))) out.push({ type: 'low', t: c[i].time, p: c[i].low });
  }
  return out.slice(-40);
}

/** Keep only drawings that sit on the real chart: times inside the data (or a little ahead), prices near the range. */
export function validateDrawings(drawings, candles) {
  const t0 = candles[0].time, tN = candles.at(-1).time, step = candles.at(-1).time - candles.at(-2).time;
  const lo = Math.min(...candles.map((x) => x.low)), hi = Math.max(...candles.map((x) => x.high)), pad = (hi - lo) * 0.25;
  const okT = (t) => t == null || (t >= t0 && t <= tN + step * 30);
  const okP = (p) => p == null || (p >= lo - pad && p <= hi + pad);
  return drawings.filter((d) => okT(d.t1) && okP(d.p1) && okT(d.t2) && okP(d.p2)
    && (d.kind !== 'line' || (d.t2 != null && d.p2 != null && d.t2 !== d.t1))
    && (d.kind !== 'zone' || (d.p2 != null && d.p2 !== d.p1))).slice(0, 12);
}

const cache = new Map();

/** Ask Claude to read and mark up the chart. Returns { bias, read, plan, drawings, model } or { error }. */
export async function aiRead(chart, { client = null, model = DEFAULT_MODEL, force = false } = {}) {
  const key = `${chart.symbol}|${chart.tf}|${chart.candles.at(-1).time}`;
  if (!force && cache.has(key)) return cache.get(key);
  let anthropic = client;
  try { anthropic ||= new Anthropic(); } catch (e) { return { error: 'AI is off: set ANTHROPIC_API_KEY in ~/.quantgent/.env (or log in with `ant auth login`).' }; }
  const brief = chartBrief(chart);
  const ask = (m) => anthropic.messages.parse({
    model: m,
    max_tokens: 16000,
    output_config: { effort: 'medium', format: zodOutputFormat(Reading) },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Mark up this chart.\n\n${JSON.stringify(brief)}` }],
  });
  try {
    let res = await ask(model);
    if (res.stop_reason === 'refusal' && model !== FALLBACK_MODEL) res = await ask(FALLBACK_MODEL); // declined: try once on the fallback model
    if (res.stop_reason === 'refusal') return { error: 'The AI declined to read this chart.' };
    if (!res.parsed_output) return { error: `The AI reply could not be read (stop: ${res.stop_reason}).` };
    const out = { ...res.parsed_output, drawings: validateDrawings(res.parsed_output.drawings, chart.candles), model: res.model, at: new Date().toISOString() };
    cache.set(key, out);
    return out;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { error: 'AI is off: the Anthropic API key was rejected.' };
    if (e instanceof Anthropic.RateLimitError) return { error: 'The AI is rate-limited right now; try again in a minute.' };
    if (e instanceof Anthropic.APIError) return { error: `AI request failed (${e.status}): ${e.message}` };
    return { error: `AI request failed: ${e.message}` };
  }
}
