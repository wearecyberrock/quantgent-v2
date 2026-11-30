import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpHome, barsEndingAt, fakeAlpaca } from './helpers.js';

tmpHome();
const { Supervisor } = await import('../src/engine/supervisor.js');
const { Store } = await import('../src/store.js');
const { loadAreas } = await import('../src/areas.js');
const { createArm, disarm } = await import('../src/arm.js');
const { reconcile } = await import('../src/engine/reconcile.js');
const { homePath } = await import('../src/home.js');

const NOW = Date.parse('2026-03-04T15:00:00Z'); // Wed 10:00 New York, 09:00 Jamaica
const env = { ALPACA_KEY_ID: 'PKTEST', ALPACA_SECRET: 'secret', ALPACA_LIVE_KEY_ID: 'AKLIVE', ALPACA_LIVE_SECRET: 'livesecret' };
const up = () => barsEndingAt('2026-03-03', 320, { drift: 0.002, start: 400 });
const down = () => barsEndingAt('2026-03-03', 320, { drift: -0.002, start: 600 });
const ALPACA = { areas: { us_market: { broker: 'alpaca', strategy: 'daily_trend', symbols: ['SPY', 'QQQ'], maxOrderNotional: 1000, riskPct: 1, maxPositionPct: 40, decideAfter: '09:45' } } };
const fresh = () => { tmpHome(); return loadAreas(ALPACA); };
const sup = (alpaca, areas = fresh()) => new Supervisor({ areas, store: new Store(), env, fetch: alpaca.fetch, clock: () => NOW });
const posts = (a) => a.calls.filter((c) => c.method === 'POST' && c.path === '/v2/orders');

test('paper: enters an uptrend with a broker-held stop, uses the paper host, and does not repeat on the same day', async () => {
  const a = fakeAlpaca({ bars: { SPY: up(), QQQ: up() }, price: 700 });
  const s = sup(a);
  const r = await s.stepOnce('us_market');
  assert.equal(r.symbols.SPY.action, 'entered');
  assert.equal(r.mode, 'paper');
  const orders = posts(a);
  assert.equal(orders.length, 2);
  for (const o of orders) {
    assert.equal(o.host, 'paper-api.alpaca.markets');
    assert.equal(o.body.order_class, 'oto');
    assert.equal(o.body.side, 'buy');
    assert.match(o.body.qty, /^\d+$/);
    assert.ok(Number(o.body.stop_loss.stop_price) < 700);
    assert.ok(Number(o.body.qty) * 700 <= 1000 + 1e-6, 'respects the area order cap');
    assert.equal(o.headers['APCA-API-KEY-ID'], 'PKTEST');
  }
  const again = await s.stepOnce('us_market');
  assert.equal(again.symbols.SPY.action, 'done-today');
  assert.equal(posts(a).length, 2, 'no second order on the same day');
  assert.equal(s.store.uncertain().length, 0);
});

test('market closed or too early: nothing is ordered', async () => {
  const closed = fakeAlpaca({ bars: { SPY: up() }, open: false });
  assert.equal((await sup(closed).stepOnce('us_market')).skipped, 'market closed');
  assert.equal(posts(closed).length, 0);
  const a = fakeAlpaca({ bars: { SPY: up() } });
  const early = new Supervisor({ areas: fresh(), store: new Store(), env, fetch: a.fetch, clock: () => Date.parse('2026-03-04T14:32:00Z') }); // 09:32 NY
  assert.match((await early.stepOnce('us_market')).skipped, /waiting until 09:45/);
});

test('a downtrend with no position stays in cash; with a position it closes it (cancelling the stop first)', async () => {
  const flat = fakeAlpaca({ bars: { SPY: down(), QQQ: down() } });
  const r = await sup(flat).stepOnce('us_market');
  assert.equal(r.symbols.SPY.action, 'hold');
  assert.equal(posts(flat).length, 0);
  const held = fakeAlpaca({ bars: { SPY: down(), QQQ: down() }, positions: [{ symbol: 'SPY', qty: 3 }] });
  const r2 = await sup(held).stepOnce('us_market');
  assert.equal(r2.symbols.SPY.action, 'exited');
  assert.ok(held.calls.some((c) => c.method === 'DELETE' && c.path === '/v2/positions/SPY'));
});

test('a kill switch blocks new entries but still lets the engine exit', async () => {
  const a = fakeAlpaca({ bars: { SPY: up(), QQQ: up() } });
  const s = sup(a); s.kill('us_market', 'test');
  assert.match((await s.stepOnce('us_market')).symbols.SPY.reason, /Kill switch/);
  assert.equal(posts(a).length, 0);
  const b = fakeAlpaca({ bars: { SPY: down(), QQQ: down() }, positions: [{ symbol: 'SPY', qty: 2 }] });
  const s2 = sup(b); s2.kill('us_market', 'test');
  assert.equal((await s2.stepOnce('us_market')).symbols.SPY.action, 'exited');
});

test('live: needs an arm AND live keys, then talks to the live host with the live key only', async () => {
  const areas = fresh();
  createArm('us_market', { maxOrderNotional: 900, maxDailyLoss: 100, hours: 1 }, NOW);
  const noKeys = new Supervisor({ areas, store: new Store(), env: { ALPACA_KEY_ID: 'PKTEST', ALPACA_SECRET: 's' }, fetch: fakeAlpaca().fetch, clock: () => NOW });
  await assert.rejects(() => noKeys.stepOnce('us_market'), /ALPACA_LIVE_KEY_ID/);
  const a = fakeAlpaca({ bars: { SPY: up(), QQQ: up() }, price: 700 });
  const s = new Supervisor({ areas, store: new Store(), env, fetch: a.fetch, clock: () => NOW });
  const r = await s.stepOnce('us_market');
  assert.equal(r.mode, 'live');
  const o = posts(a);
  assert.ok(o.length >= 1);
  for (const c of a.calls) { assert.equal(c.host === 'paper-api.alpaca.markets', false); assert.equal(c.headers['APCA-API-KEY-ID'], 'AKLIVE'); }
  for (const x of o) assert.ok(Number(x.body.qty) * 700 <= 900 + 1e-6, 'respects the arm cap');
  disarm();
});

test('a network failure mid-order leaves it uncertain, blocks live trading, and reconcile resolves it', async () => {
  const areas = fresh();
  const a = fakeAlpaca({ bars: { SPY: up(), QQQ: up() }, failPost: true });
  const s = sup(a, areas);
  const r = await s.stepOnce('us_market');
  assert.equal(r.symbols.SPY.action, 'error');
  assert.equal(s.store.uncertain('us_market').length, 2);
  createArm('us_market', { maxOrderNotional: 900, maxDailyLoss: 100, hours: 1 }, NOW);
  const gate = s.area('us_market').gate;
  assert.match(gate.check({ symbol: 'SPY', side: 'buy', notional: 100, brokerIsLive: true }, 10000).reason, /no recorded result/);
  const out = await reconcile(s);
  assert.equal(out.length, 2);
  assert.equal(s.store.uncertain().length, 0);
  disarm();
});

test('the same order ID is used if the decision record is lost, so a retry cannot double-order', async () => {
  const areas = fresh();
  const a1 = fakeAlpaca({ bars: { SPY: up(), QQQ: up() } });
  await sup(a1, areas).stepOnce('us_market');
  fs.rmSync(homePath('state.json'));                  // the engine forgets it already decided today
  const a2 = fakeAlpaca({ bars: { SPY: up(), QQQ: up() } });
  await new Supervisor({ areas, store: new Store(), env, fetch: a2.fetch, clock: () => NOW }).stepOnce('us_market');
  const ids = (a) => posts(a).map((c) => c.body.client_order_id).sort();
  assert.equal(ids(a1).length, 2);
  assert.deepEqual(ids(a2), ids(a1)); // Alpaca rejects a duplicate client_order_id, so the retry is harmless
});

test('JSE: paper trades a simulated ledger from CSV data; armed, it only issues tickets until you confirm the fill', async () => {
  const areas = fresh();
  fs.mkdirSync(homePath('data', 'jse'), { recursive: true });
  const csv = (bars) => 'date,open,high,low,close\n' + bars.map((b) => [b.date, b.open, b.high, b.low, b.close].join(',')).join('\n');
  for (const sym of ['NCBFG', 'GK', 'SJ']) fs.writeFileSync(homePath('data', 'jse', `${sym}.csv`), csv(barsEndingAt('2026-03-03', 320, { drift: 0.002, start: 90 })));
  const clock = () => Date.parse('2026-03-04T16:00:00Z'); // 11:00 Jamaica
  const s = new Supervisor({ areas, store: new Store(), env: {}, clock });
  const r = await s.stepOnce('jse');
  assert.equal(r.symbols.NCBFG.action, 'entered');
  assert.equal(r.symbols.NCBFG.result.status, 'filled');
  assert.ok(s.store.area('jse').ledger.positions.NCBFG.qty > 0);
  // Armed: orders become tickets, and the real ledger does not move until a fill is confirmed.
  createArm('jse', { maxOrderNotional: 150000, maxDailyLoss: 20000, hours: 1 }, clock());
  const s2 = new Supervisor({ areas, store: new Store(), env: {}, clock });
  const r2 = await s2.stepOnce('jse');
  assert.equal(r2.mode, 'live');
  assert.equal(r2.symbols.NCBFG.result.status, 'ticket_issued');
  const t = s2.tickets().find((x) => x.symbol === 'NCBFG');
  assert.match(t.instruction, /BUY \d+ NCBFG/);
  assert.equal(Object.keys(s2.store.area('jse').liveLedger.positions || {}).length, 0);
  s2.confirmTicket(t.id, { price: 100.5 });
  assert.equal(s2.store.area('jse').liveLedger.positions.NCBFG.qty, t.qty);
  assert.throws(() => s2.confirmTicket(t.id, { price: 100 }), /No open ticket/);
  disarm();
});

test('JSE: outside the session nothing is decided', async () => {
  const s = new Supervisor({ areas: fresh(), store: new Store(), env: {}, clock: () => Date.parse('2026-03-04T20:00:00Z') }); // 15:00 Jamaica
  assert.equal((await s.stepOnce('jse')).skipped, 'market closed');
});
