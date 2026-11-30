import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpHome } from './helpers.js';

tmpHome();
process.env.ASSIMILIS_PROVIDER_KEY = 'asim_test_key_0123456789abcdef';
const { z } = await import('zod/v4');
const { askJSON, extractJson } = await import('../src/ai/providers.js');
const { scorecard, shadowOutcome } = await import('../src/ai/copilot.js');
const { DerivClient } = await import('../src/brokers/deriv.js');
const { DerivTrader } = await import('../src/engine/deriv.js');
const { Store } = await import('../src/store.js');
const { Gate } = await import('../src/gate.js');
const { loadAreas } = await import('../src/areas.js');
const { Supervisor } = await import('../src/engine/supervisor.js');
const { createServer, loadToken } = await import('../src/http.js');

/** A fake Assimilis endpoint: answers each request with the next reply in the list (as text, like a chat model). */
function fakeAssimilis(replies) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body, auth: init.headers.authorization });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: typeof r === 'string' ? r : 'Here you go:\n```json\n' + JSON.stringify(r) + '\n```' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

test('Assimilis provider (Antigravity / ChatGPT via Hermes): sends the model, reads JSON out of prose, re-asks once on bad JSON', async () => {
  const S = z.object({ ok: z.boolean(), n: z.number() });
  const a = fakeAssimilis([{ ok: true, n: 3 }]);
  const r = await askJSON({ system: 's', user: 'u', schema: S, provider: 'assimilis', model: '@antigravity:gemini-4-argon-high', deps: { fetch: a.fetch } });
  assert.deepEqual(r.data, { ok: true, n: 3 });
  assert.equal(a.calls[0].body.model, '@antigravity:gemini-4-argon-high');
  assert.match(a.calls[0].auth, /asim_test_key/);
  assert.match(a.calls[0].url, /\/api\/public\/assimilis\/v1\/chat\/completions$/);
  const b = fakeAssimilis(['not json at all', { ok: false, n: 1 }]);
  assert.equal((await askJSON({ system: 's', user: 'u', schema: S, provider: 'assimilis', model: 'auto', deps: { fetch: b.fetch } })).data.n, 1);
  assert.equal(b.calls.length, 2);
  const c = fakeAssimilis(['nope', 'still nope']);
  await assert.rejects(() => askJSON({ system: 's', user: 'u', schema: S, provider: 'assimilis', model: 'auto', deps: { fetch: c.fetch } }), /expected format/);
});

test('Codex provider (ChatGPT plan): runs `codex exec` read-only with an output schema and reads the answer file', async () => {
  const dir = fs.mkdtempSync('/tmp/qg-fakecodex-'), bin = path.join(dir, 'codex'), log = path.join(dir, 'args.json');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2); fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(a));
let stdin = ''; process.stdin.on('data', d => stdin += d).on('end', () => { const out = a[a.indexOf('-o') + 1]; const schema = JSON.parse(fs.readFileSync(a[a.indexOf('--output-schema') + 1], 'utf8'));
  fs.writeFileSync(out, JSON.stringify({ ok: schema.additionalProperties === false && stdin.includes('QUESTION'), n: 7 })); });`, { mode: 0o755 });
  const r = await askJSON({ system: 's', user: 'QUESTION', schema: z.object({ ok: z.boolean(), n: z.number() }), provider: 'codex', model: 'gpt-5.3-codex', deps: { codexBin: bin } });
  assert.deepEqual(r.data, { ok: true, n: 7 });
  const args = JSON.parse(fs.readFileSync(log, 'utf8'));
  for (const f of ['exec', '--skip-git-repo-check', '--ephemeral', '--output-schema', '-o', '-m']) assert.ok(args.includes(f), f);
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  await assert.rejects(() => askJSON({ system: 's', user: 'u', schema: z.object({ ok: z.boolean() }), provider: 'codex', deps: { codexBin: '/nonexistent/codex' } }), /Codex CLI not found/);
});

test('extractJson copes with braces inside strings and code fences', () => {
  assert.deepEqual(extractJson('```json\n{"a":"}{","b":{"c":1}}\n```'), { a: '}{', b: { c: 1 } });
  assert.throws(() => extractJson('no json'), /no JSON/);
});

/** Candles that end in an uptrend (enough history for the pattern engine and the history map). */
function candles(n = 420) {
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = []; let p = 2400, t = Math.floor(Date.now() / 1000 / 3600) * 3600 - n * 3600;
  for (let i = 0; i < n; i++) { const o = p; p *= 1 + Math.sin(i / 30) * 0.001 + (rnd() - 0.5) * 0.003; out.push({ time: t, open: o, high: Math.max(o, p) * 1.001, low: Math.min(o, p) * 0.999, close: p }); t += 3600; }
  return out;
}
function fakeWs() {
  const sent = [];
  const ws = { readyState: 0, send(raw) { const m = JSON.parse(raw); sent.push(m); const reply = (o) => setImmediate(() => ws.onmessage({ data: JSON.stringify({ req_id: m.req_id, ...o }) }));
    if (m.balance) return reply({ balance: { balance: 1000, currency: 'USD', loginid: 'DOT1' } });
    if (m.proposal) return reply({ proposal: { id: 'p1', ask_price: m.amount, spot: 2400, limit_order: { stop_loss: { order_amount: -m.limit_order.stop_loss, value: 2390 }, take_profit: m.limit_order.take_profit ? { order_amount: m.limit_order.take_profit, value: 2420 } : undefined } } });
    if (m.buy) return reply({ buy: { contract_id: 9, buy_price: Number(m.price), transaction_id: 1 } });
    if (m.proposal_open_contract) return reply({ subscription: { id: 's' }, proposal_open_contract: { contract_id: 9, is_sold: 1, status: 'won', profit: 15, entry_spot: 2400, exit_spot: 2420 } });
    if (m.forget) return reply({}); }, close() {} };
  setImmediate(() => { ws.readyState = 1; ws.onopen(); });
  return { ws, sent };
}
async function bot(mode, replies, extra = {}) {
  tmpHome();
  const areas = loadAreas({}), cfg = areas.deriv; cfg.copilot = { mode, ...extra };
  const store = new Store(), gate = new Gate({ areaId: 'deriv', config: cfg, store });
  const { ws, sent } = fakeWs(), ai = fakeAssimilis(replies);
  const client = new DerivClient({ wsFactory: () => ws });
  client.authorized = { loginid: 'DOT1', currency: 'USD', balance: 1000, isVirtual: true };
  const t = new DerivTrader({ config: { ...cfg, ...cfg.bots[0], copilot: undefined }, area: cfg, gate, store, client, aiDeps: { fetch: ai.fetch } });
  cfg.copilot.provider = 'assimilis'; cfg.copilot.model = '@antigravity:claude-opus-5-5-high';
  client.authorizeBuy = t.authorizeBuy; await client.connect();
  return { t, store, sent, ai, cfg };
}
const SIG = { type: 'MULTUP', stopDistance: 10, rr: 2, holdBars: 3, reason: 'breakout' };
const buys = (sent) => sent.filter((m) => m.buy).length;

test('co-pilot confirm: a "skip" blocks the trade and the skipped signal is followed to see what it would have done', async () => {
  const { t, store, sent, ai } = await bot('confirm', [{ action: 'skip', alignment: 'conflicting', confidence: 0.8, stopMultiplier: 1, targetR: null, reason: 'Right under a supply zone.' }]);
  const cs = candles();
  await t.withCopilot('confirm', SIG, cs);
  assert.equal(buys(sent), 0);
  assert.equal(ai.calls[0].body.model, '@antigravity:claude-opus-5-5-high');
  assert.match(ai.calls[0].body.messages[1].content, /patternsNow/);
  const d = store.tail(50).find((e) => e.type === 'ai-decision');
  assert.equal(d.action, 'skip');
  const sh = store.area('deriv').shadows;
  assert.equal(sh.length, 1);
  const later = [...cs, ...[1, 2, 3, 4].map((k) => ({ time: cs.at(-1).time + k * 3600, open: cs.at(-1).close, high: cs.at(-1).close + 25, low: cs.at(-1).close - 1, close: cs.at(-1).close + 20 }))];
  t.resolveShadows(later);
  assert.equal(store.area('deriv').shadows[0].r, 2, 'it would have hit the 2R target');
});

test('co-pilot confirm: an "adjust" is clamped to the limits and the trade is tagged strategy+ai', async () => {
  const { t, store, sent } = await bot('confirm', [{ action: 'adjust', alignment: 'aligned', confidence: 0.9, stopMultiplier: 9, targetR: 10, reason: 'Clean trend; give it room.' }]);
  await t.withCopilot('confirm', SIG, candles());
  await t.pending;
  assert.equal(buys(sent), 1);
  const buy = store.tail(50).find((e) => e.type === 'deriv-buy');
  assert.equal(buy.source, 'strategy+ai');
  assert.match(buy.reason, /stop x1.5, target 3R/);
  const settled = store.tail(50).find((e) => e.type === 'deriv-settled');
  assert.equal(settled.source, 'strategy+ai');
  assert.ok(Number.isFinite(settled.r));
});

test('co-pilot advise: logs its view but the strategy still trades; AI down in confirm mode falls back as configured', async () => {
  const a = await bot('advise', [{ action: 'skip', alignment: 'conflicting', confidence: 0.7, stopMultiplier: 1, targetR: null, reason: 'meh' }]);
  await a.t.withCopilot('advise', SIG, candles());
  assert.equal(buys(a.sent), 1);
  const b = await bot('confirm', [new Error('connection refused')]);
  await b.t.withCopilot('confirm', SIG, candles());
  assert.equal(buys(b.sent), 1, 'onError=trade: the strategy trades alone');
  assert.ok(b.store.tail(50).some((e) => e.type === 'ai-error'));
  const c = await bot('confirm', [new Error('connection refused')], { onError: 'skip' });
  await c.t.withCopilot('confirm', SIG, candles());
  assert.equal(buys(c.sent), 0, 'onError=skip: no trade without the AI');
});

test('co-pilot autonomous: opens its own trade only when confident, sized by the same risk rules', async () => {
  const yes = await bot('autonomous', [{ action: 'buy', confidence: 0.8, stopAtr: 1.2, targetR: 2, reason: 'Higher low at demand.' }]);
  await yes.t.withCopilot('autonomous', null, candles());
  assert.equal(buys(yes.sent), 1);
  const prop = yes.sent.find((m) => m.proposal);
  assert.ok(prop.limit_order.stop_loss <= 20 + 1e-9, 'loss at the stop stays within 2% of 1000');
  assert.equal(yes.store.tail(50).find((e) => e.type === 'deriv-buy').source, 'ai');
  const meh = await bot('autonomous', [{ action: 'sell', confidence: 0.5, stopAtr: 1, targetR: 2, reason: 'weak' }]);
  await meh.t.withCopilot('autonomous', null, candles());
  assert.equal(buys(meh.sent), 0);
});

test('scorecard separates strategy-only, AI-approved, AI-own and AI-skipped results', () => {
  const ev = [
    { type: 'ai-decision' }, { type: 'ai-decision' },
    { type: 'deriv-settled', r: 1, source: 'strategy' }, { type: 'deriv-settled', r: -1, source: 'strategy+ai' },
    { type: 'deriv-settled', r: 2, source: 'strategy+ai' }, { type: 'deriv-settled', r: 1.5, source: 'ai' },
  ];
  const s = scorecard(ev, [{ r: -1 }, { r: null }]);
  assert.equal(s.decisions, 2);
  assert.deepEqual([s.strategyOnly.trades, s.aiApproved.totalR, s.aiOwn.trades, s.aiSkippedWouldHave.totalR, s.pendingSkipped], [1, 1, 1, -1, 1]);
  assert.equal(shadowOutcome([{ time: 1, close: 1 }], { time: 9 }), null);
});

test('HTTP: settings save keys (never echoed), AI choice and co-pilot mode; account and co-pilot views answer', async () => {
  tmpHome();
  const sup = new Supervisor({ areas: loadAreas({}), store: new Store(), env: process.env });
  const server = createServer(sup); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (p, { method = 'GET', body, token = loadToken('admin') } = {}) => fetch(url + p, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await call('/api/settings', { method: 'POST', body: { keys: { DERIV_APP_ID: '1234' } }, token: loadToken('agent') })).status, 403);
  const r = await (await call('/api/settings', { method: 'POST', body: { keys: { DERIV_TOKEN: 'secret-token-xyz', DERIV_APP_ID: '1234' }, ai: { provider: 'assimilis', model: '@antigravity:gemini-4-argon-high' }, copilot: { mode: 'confirm' } } })).json();
  assert.equal(r.keys.DERIV_TOKEN, 'set');
  assert.equal(r.keys.DERIV_APP_ID, '1234');
  assert.doesNotMatch(JSON.stringify(r), /secret-token-xyz/);
  assert.equal(sup.areas.deriv.copilot.mode, 'confirm', 'running bots see the new mode at once');
  assert.match(fs.readFileSync(path.join(process.env.QUANTGENT_HOME, '.env'), 'utf8'), /DERIV_TOKEN=secret-token-xyz/);
  const s = await (await call('/api/settings')).json();
  assert.equal(s.ai.provider, 'assimilis');
  assert.equal((await call('/api/settings', { method: 'POST', body: { keys: { EVIL: 'x' } } })).status, 400);
  const acc = await (await call('/api/account/deriv')).json();
  assert.equal(acc.mode, 'paper');
  assert.deepEqual(acc.positions, []);
  assert.ok('totalPnl' in acc.stats);
  const cp = await (await call('/api/copilot')).json();
  assert.equal(cp.mode, 'confirm');
  assert.ok(cp.score);
  server.closeAllConnections(); server.close();
  for (const k of ['DERIV_TOKEN', 'DERIV_APP_ID']) delete process.env[k];
});
