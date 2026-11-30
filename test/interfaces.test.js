import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from './helpers.js';

tmpHome();
const { Supervisor } = await import('../src/engine/supervisor.js');
const { Store } = await import('../src/store.js');
const { createServer, loadToken } = await import('../src/http.js');
const { buildMcp } = await import('../src/mcp.js');
const { loadAreas } = await import('../src/areas.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');

async function boot() {
  tmpHome();
  const sup = new Supervisor({ areas: loadAreas({ areas: { jse: { enabled: true } } }), store: new Store(), env: {} });
  const server = createServer(sup);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', token = loadToken('agent'), body } = {}) =>
    fetch(url + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { sup, server, url, call, close: () => { server.closeAllConnections(); server.close(); } };
}

test('HTTP: rejects missing and wrong tokens, serves status with the right one', async () => {
  const s = await boot();
  assert.equal((await s.call('/api/status', { token: 'nope' })).status, 401);
  assert.equal((await fetch(s.url + '/api/status')).status, 401);
  const ok = await s.call('/api/status');
  assert.equal(ok.status, 200);
  const j = await ok.json();
  assert.equal(j.admin, false);
  const areas = await (await s.call('/api/areas')).json();
  assert.deepEqual(areas.areas.map((a) => a.id), ['deriv', 'us_market', 'us_stock', 'jse']);
  assert.ok(areas.areas.every((a) => a.why.length > 40), 'every mode explains why it was chosen');
  assert.equal(j.areas.length, 4);
  assert.ok(j.areas.every((a) => a.mode === 'paper'));
  s.close();
});

test('HTTP: the agent token can kill but cannot clear a kill switch; the admin token can', async () => {
  const s = await boot();
  const k = await s.call('/api/kill', { method: 'POST', body: { area: 'us_market' } });
  assert.equal(k.status, 200);
  assert.equal(s.sup.statusOf('us_market').killSwitch, true);
  assert.equal((await s.call('/api/clear-kill', { method: 'POST', body: { area: 'us_market' } })).status, 403);
  assert.equal(s.sup.statusOf('us_market').killSwitch, true);
  assert.equal((await s.call('/api/clear-kill', { method: 'POST', body: { area: 'us_market' }, token: loadToken('admin') })).status, 200);
  assert.equal(s.sup.statusOf('us_market').killSwitch, false);
  s.close();
});

test('HTTP: only the admin token can switch to real money; the agent token cannot', async () => {
  const s = await boot();
  assert.equal((await s.call('/api/live', { method: 'POST', body: { area: 'jse', on: true } })).status, 403);
  assert.equal(s.sup.statusOf('jse').mode, 'paper');
  const ok = await s.call('/api/live', { method: 'POST', body: { area: 'jse', on: true }, token: loadToken('admin') });
  assert.equal(ok.status, 200);
  assert.equal(s.sup.statusOf('jse').mode, 'live');
  await s.call('/api/live', { method: 'POST', body: { area: 'jse', on: false }, token: loadToken('admin') });
  assert.equal(s.sup.statusOf('jse').mode, 'paper');
  for (const p of ['/api/arm', '/api/areas/us_market/arm']) assert.equal((await s.call(p, { method: 'POST', body: {}, token: loadToken('admin') })).status, 404, p);
  s.close();
});

test('HTTP: a huge body is refused', async () => {
  const s = await boot();
  const big = await s.call('/api/kill', { method: 'POST', body: { reason: 'x'.repeat(70000) } });
  assert.equal(big.status, 413);
  s.close();
});

test('HTTP: the status page loads without a token and sets a restrictive CSP', async () => {
  const s = await boot();
  const r = await fetch(s.url + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await r.text(), /Stop all new trades/);
  s.close();
});

async function mcpClient(extra = {}) {
  const server = buildMcp({ areas: loadAreas(), url: 'http://127.0.0.1:1', ...extra });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  return client;
}

test('MCP: exposes the read/run/kill tools and NOTHING that arms money, clears a kill, or places a raw order', async () => {
  tmpHome();
  const c = await mcpClient();
  const names = (await c.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['backtest', 'copilot_status', 'get_account', 'get_signal', 'get_status', 'kill_switch', 'list_areas', 'list_tickets', 'recent_activity', 'research', 'start_area', 'stop_area']);
  for (const bad of ['arm', 'clear_kill', 'place_order', 'submit_order', 'live', 'withdraw']) assert.equal(names.some((n) => n.includes(bad)), false, bad);
});

test('MCP: status and kill work offline (server down) and report paper mode', async () => {
  tmpHome();
  const c = await mcpClient();
  const st = JSON.parse((await c.callTool({ name: 'get_status', arguments: {} })).content[0].text);
  assert.equal(st.length, 4);
  assert.ok(st.every((a) => a.mode === 'paper'));
  const k = JSON.parse((await c.callTool({ name: 'kill_switch', arguments: { area: 'jse', reason: 'test' } })).content[0].text);
  assert.equal(k.areas.find((a) => a.id === 'jse').killSwitch, true);
  const one = JSON.parse((await c.callTool({ name: 'get_status', arguments: { area: 'jse' } })).content[0].text);
  assert.equal(one.killSwitch, true);
});

test('MCP: starting an area with no server running is a clear error, not a silent start', async () => {
  tmpHome();
  const c = await mcpClient();
  const r = await c.callTool({ name: 'start_area', arguments: { area: 'us_market' } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /not running/);
});

test('MCP: rejects an unknown area before doing anything', async () => {
  tmpHome();
  const c = await mcpClient();
  const r = await c.callTool({ name: 'get_status', arguments: { area: 'crypto' } }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
  assert.equal(r.isError, true);
});

test('MCP over a running server: start and stop go through the HTTP API', async () => {
  const s = await boot();
  const c = await mcpClient({ url: s.url });
  await c.callTool({ name: 'start_area', arguments: { area: 'jse' } });
  assert.equal(s.sup.statusOf('jse').running, true);
  await c.callTool({ name: 'stop_area', arguments: { area: 'jse' } });
  assert.equal(s.sup.statusOf('jse').running, false);
  s.close();
});

test('HTTP: the chart library is served locally and the chart API needs a token', async () => {
  const s = await boot();
  const lib = await fetch(s.url + '/vendor/lightweight-charts.js');
  assert.equal(lib.status, 200);
  assert.match(await lib.text(), /LightweightCharts/);
  assert.equal((await fetch(s.url + '/api/chart/deriv')).status, 401);
  s.close();
});
