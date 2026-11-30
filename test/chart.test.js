import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from './helpers.js';

tmpHome();
const Anthropic = (await import('@anthropic-ai/sdk')).default;
const { analyze, evidenceFor, buildChart } = await import('../src/chart/pipeline.js');
const { aiRead, validateDrawings, swingPoints, chartBrief } = await import('../src/chart/ai.js');
const { loadAreas } = await import('../src/areas.js');

/** Hourly candles with trends, pullbacks and noise, so the detectors find things. */
function candles(n = 900, start = 2400) {
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = []; let p = start, t = 1767225600;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 40) * 0.0015, o = p;
    p = Math.max(1, p * (1 + drift + (rnd() - 0.5) * 0.004));
    out.push({ time: t, open: o, high: Math.max(o, p) * (1 + rnd() * 0.0015), low: Math.min(o, p) * (1 - rnd() * 0.0015), close: p });
    t += 3600;
  }
  return out;
}
const fakeDeriv = (cs) => ({ client: { history: async () => cs } });

test('pattern engine: finds patterns on candles and returns their drawings', () => {
  const a = analyze(candles().slice(-600), 'TEST');
  assert.ok(a.catalogSize >= 150, 'the V1 catalog is ported');
  assert.ok(a.patterns.length > 0);
  for (const p of a.patterns) { assert.ok(p.draw && Array.isArray(p.draw.zones) && Array.isArray(p.draw.lines)); assert.notEqual(p.status, 'failed'); }
});

test('history map: each pattern gets its record on this market and the times it appeared', () => {
  const ev = evidenceFor(candles(), 'TEST', '1h');
  assert.ok(!ev.error, ev.error);
  const rows = Object.values(ev.byKey);
  assert.ok(rows.length > 5);
  const r = rows.find((x) => x.events >= 5);
  assert.equal(r.times.length, r.events);
  assert.ok(r.times.every((t, i) => !i || t >= r.times[i - 1]), 'times are in order');
});

test('buildChart puts candles, patterns with history and the evidence summary together', async () => {
  const c = await buildChart(loadAreas({}), 'deriv', { symbol: 'frxXAUUSD', tf: '1h', deps: fakeDeriv(candles()) });
  assert.equal(c.symbol, 'frxXAUUSD');
  assert.ok(c.candles.length >= 600);
  assert.ok(c.patterns.some((p) => p.history && p.history.seen > 0 && Array.isArray(p.history.times)));
  assert.ok(c.evidence.summary.patterns > 0);
});

test('AI drawings outside the chart (wrong time, absurd price, half a line) are dropped', () => {
  const cs = candles(200), last = cs.at(-1);
  const kept = validateDrawings([
    { kind: 'zone', side: 'bullish', t1: cs[50].time, p1: last.close * 1.002, t2: null, p2: last.close * 0.998 },
    { kind: 'level', side: 'neutral', t1: last.time, p1: last.close * 10, t2: null, p2: null },
    { kind: 'line', side: 'bearish', t1: cs[10].time, p1: cs[10].high, t2: null, p2: null },
    { kind: 'label', side: 'neutral', t1: 1, p1: last.close, t2: null, p2: null },
  ], cs);
  assert.deepEqual(kept.map((d) => d.kind), ['zone']);
});

test('swing points are real highs and lows from the candles', () => {
  const cs = candles(200), sw = swingPoints(cs);
  assert.ok(sw.length > 5);
  for (const s of sw) assert.ok(cs.some((c) => c.time === s.t && (s.type === 'high' ? c.high === s.p : c.low === s.p)));
});

async function chartFor() { return buildChart(loadAreas({}), 'deriv', { symbol: 'frxXAUUSD', tf: '1h', deps: fakeDeriv(candles()) }); }
const reply = (body, stop = 'end_turn', model = 'claude-opus-5-5') => new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: JSON.stringify(body) }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });

test('AI read: sends the chart to Claude Opus 5.5 with a JSON schema and returns checked drawings', async () => {
  const c = await chartFor(), last = c.candles.at(-1), sw = swingPoints(c.candles.slice(-160));
  const body = { bias: 'bullish', read: 'Higher lows.', plan: 'Holds above the box.', drawings: [
    { kind: 'zone', side: 'bullish', label: 'Demand', reason: 'r', t1: sw[0].t, p1: last.close * 0.999, t2: null, p2: last.close * 0.995 },
    { kind: 'line', side: 'bullish', label: 'Trend', reason: 'r', t1: sw[0].t, p1: sw[0].p, t2: sw[2].t, p2: sw[2].p },
  ] };
  let sent;
  const client = new Anthropic({ apiKey: 'test', maxRetries: 0, fetch: async (u, init) => { sent = JSON.parse(init.body); return reply(body); } });
  const r = await aiRead(c, { client });
  assert.equal(sent.model, 'claude-opus-5-5');
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.ok(sent.messages[0].content.includes('candles_t_o_h_l_c'));
  assert.equal(r.bias, 'bullish');
  assert.equal(r.drawings.length, 2);
  assert.ok(JSON.stringify(chartBrief(c)).length < 60000, 'the brief stays compact');
});

test('AI read: a declined request is retried once on the fallback model; a bad key gives a clear message', async () => {
  const c = await chartFor();
  const models = [];
  const ok = { bias: 'neutral', read: 'Range.', plan: 'Wait.', drawings: [] };
  const client = new Anthropic({ apiKey: 'test', maxRetries: 0, fetch: async (u, init) => { const m = JSON.parse(init.body).model; models.push(m); return m === 'claude-opus-5-5' ? reply({ bias: 'neutral', read: '', plan: '', drawings: [] }, 'refusal') : reply(ok, 'end_turn', m); } });
  const r = await aiRead(c, { client, force: true });
  assert.deepEqual(models, ['claude-opus-5-5', 'claude-opus-4-8']);
  assert.equal(r.read, 'Range.');
  const bad = new Anthropic({ apiKey: 'bad', maxRetries: 0, fetch: async () => new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid' } }), { status: 401, headers: { 'content-type': 'application/json' } }) });
  assert.match((await aiRead(c, { client: bad, force: true })).error, /missing or was rejected/);
});
