import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from './helpers.js';

tmpHome();
const { DerivClient } = await import('../src/brokers/deriv.js');
const { DerivTrader } = await import('../src/engine/deriv.js');
const { Store } = await import('../src/store.js');
const { Gate } = await import('../src/gate.js');
const { loadAreas } = await import('../src/areas.js');
const { createArm, disarm } = await import('../src/arm.js');

/** A fake Deriv WebSocket. `sent` records every request. */
function fakeWs({ profit = 4, balance = 1000 } = {}) {
  const sent = [];
  const ws = {
    readyState: 0,
    send(raw) {
      const m = JSON.parse(raw); sent.push(m);
      const reply = (o) => setImmediate(() => ws.onmessage({ data: JSON.stringify({ req_id: m.req_id, ...o }) }));
      if (m.ping) return reply({ ping: 'pong' });
      if (m.balance) return reply({ balance: { balance, currency: 'USD', loginid: 'DOT1' } });
      if (m.active_symbols) return reply({ active_symbols: [{ underlying_symbol: 'frxXAUUSD', exchange_is_open: 1, is_trading_suspended: 0 }] });
      if (m.ticks_history) return reply({ candles: [{ epoch: 1700000000, open: 2400, high: 2402, low: 2398, close: 2401 }, { epoch: 1700003600, open: 2401, high: 2410, low: 2400, close: 2409 }] });
      if (m.proposal) return reply({ proposal: { id: 'prop-1', ask_price: m.amount, spot: 2409, commission: 0.1, limit_order: m.limit_order ? { stop_loss: { order_amount: -m.limit_order.stop_loss, value: 2400 }, take_profit: { order_amount: m.limit_order.take_profit, value: 2430 } } : undefined, payout: m.multiplier ? undefined : m.amount * 1.95 } });
      if (m.buy) return reply({ buy: { contract_id: 777, buy_price: Number(m.price), payout: 0, transaction_id: 1 } });
      if (m.proposal_open_contract) return reply({ subscription: { id: 'sub1' }, proposal_open_contract: { contract_id: 777, is_sold: 1, status: profit >= 0 ? 'won' : 'lost', profit, payout: 0, entry_spot: 2409, exit_spot: 2415 } });
      if (m.forget) return reply({ forget: 1 });
      if (m.sell) return reply({ sell: { sold_for: 5, transaction_id: 2 } });
    },
    close() { ws.onclose?.(); },
  };
  setImmediate(() => { ws.readyState = 1; ws.onopen?.(); });
  return { ws, sent };
}

const restOk = (accounts, otpUrl) => async (url, init) => {
  const u = new URL(url);
  const json = (data) => new Response(JSON.stringify({ data }), { status: 200 });
  if (u.pathname.endsWith('/accounts')) return json(accounts);
  if (u.pathname.endsWith('/otp')) return json({ url: otpUrl });
  return new Response('{}', { status: 404 });
};
const acct = (type) => [{ account_id: 'DOT1', account_type: type, status: 'active', currency: 'USD', balance: '1000' }];

test('public connection needs no token and reads candles', async () => {
  const { ws } = fakeWs();
  const c = new DerivClient({ wsFactory: () => ws });
  await c.connect();
  const candles = await c.history('frxXAUUSD', { style: 'candles', granularity: 3600, count: 2 });
  assert.equal(candles.length, 2);
  assert.equal(await c.marketOpen('frxXAUUSD'), true);
  c.close();
});

test('the OTP URL must be Deriv\'s own host and the right account type', async () => {
  for (const bad of ['wss://evil.example/trading/v1/options/ws/demo?otp=x', 'wss://api.derivws.com/trading/v1/options/ws/real?otp=x', 'wss://api.derivws.com:444/trading/v1/options/ws/demo?otp=x', 'ws://api.derivws.com/trading/v1/options/ws/demo?otp=x']) {
    const c = new DerivClient({ token: 't', appId: '1', accountId: 'DOT1', accountType: 'demo', fetch: restOk(acct('demo'), bad), wsFactory: () => fakeWs().ws });
    await assert.rejects(() => c.connect(), /official demo WebSocket|Invalid Deriv OTP/, bad);
  }
  const good = new DerivClient({ token: 't', appId: '1', accountId: 'DOT1', accountType: 'demo', fetch: restOk(acct('demo'), 'wss://api.derivws.com/trading/v1/options/ws/demo?otp=abc'), wsFactory: () => fakeWs().ws });
  assert.equal((await good.connect()).isVirtual, true);
  good.close();
});

test('asking for a real account when the ID is a demo account is refused', async () => {
  const c = new DerivClient({ token: 't', appId: '1', accountId: 'DOT1', accountType: 'real', fetch: restOk(acct('demo'), 'x'), wsFactory: () => fakeWs().ws });
  await assert.rejects(() => c.connect(), /active real account/);
});

test('a real-account buy is rejected unless the gate approved exactly that proposal', async () => {
  const { ws, sent } = fakeWs();
  let approved = null;
  const c = new DerivClient({ token: 't', appId: '1', accountId: 'DOT1', accountType: 'real', authorizeBuy: (p) => p.buy === approved, fetch: restOk(acct('real'), 'wss://api.derivws.com/trading/v1/options/ws/real?otp=abc'), wsFactory: () => ws });
  await c.connect();
  await assert.rejects(() => c.send({ buy: 'prop-1', price: 5 }), /not authorised by the gate/);
  assert.equal(sent.filter((m) => m.buy).length, 0, 'nothing reached the wire');
  approved = 'prop-1';
  assert.equal((await c.send({ buy: 'prop-1', price: 5 })).buy.contract_id, 777);
  await assert.rejects(() => c.send({ buy: 'other', price: 5 }), /not authorised/);
  c.close();
});

test('a multiplier is never priced without a stop-loss no larger than the stake', async () => {
  const c = new DerivClient({ wsFactory: () => fakeWs().ws }); await c.connect();
  await assert.rejects(() => c.proposal({ type: 'MULTUP', amount: 10, symbol: 'frxXAUUSD', multiplier: 100 }), /stop-loss/);
  await assert.rejects(() => c.proposal({ type: 'MULTUP', amount: 10, symbol: 'frxXAUUSD', multiplier: 100, stopLoss: 11 }), /stop-loss/);
  c.close();
});

function setup({ profit = 4, balance = 1000, live = false } = {}) {
  tmpHome();
  const areas = loadAreas(), store = new Store(), cfg = areas.deriv;
  const gate = new Gate({ areaId: 'deriv', config: cfg, store });
  const { ws, sent } = fakeWs({ profit, balance });
  const client = new DerivClient({ wsFactory: () => ws, accountType: live ? 'real' : 'demo' });
  client.authorized = { loginid: 'DOT1', currency: 'USD', balance, isVirtual: !live };
  const trader = new DerivTrader({ config: cfg, gate, store, client });
  client.authorizeBuy = trader.authorizeBuy;
  trader.strategy = { candleSignal: () => ({ type: 'MULTUP', stopDistance: 10, rr: 2, holdBars: 1, reason: 'test signal' }) };
  return { trader, gate, store, client, sent, cfg };
}

test('multiplier trade on demo: sized inside the risk budget, stop-loss attached, result recorded', async () => {
  const { trader, gate, store, client, sent } = setup({ profit: 4 });
  await client.connect();
  await trader.trade({ type: 'MULTUP', stopDistance: 10, rr: 2, holdBars: 1, reason: 'test signal' }, 2400);
  const prop = sent.find((m) => m.proposal);
  assert.equal(prop.contract_type, 'MULTUP');
  assert.ok(prop.amount <= 250, 'stake within 25% of the balance');
  assert.ok(prop.limit_order.stop_loss <= prop.amount, 'stop-loss never exceeds the stake');
  assert.equal(prop.limit_order.stop_loss, 20, 'hitting the stop loses exactly 2% of 1000');
  assert.equal(prop.limit_order.take_profit, 40, 'target is 2R');
  assert.ok([100, 200, 300, 500, 800].includes(prop.multiplier));
  assert.equal(sent.filter((m) => m.buy).length, 1);
  assert.equal(gate.risk.trades, 1);
  assert.equal(gate.risk.dayPnl, 4);
  assert.equal(store.uncertain('deriv').length, 0);
  assert.ok(store.tail(20).some((r) => r.type === 'deriv-settled'));
});

test('a losing trade is recorded and the loss streak builds', async () => {
  const { trader, gate, client } = setup({ profit: -8 });
  await client.connect();
  await trader.trade({ type: 'MULTDOWN', stopDistance: 10, rr: 2, holdBars: 1, reason: 't' }, 2400);
  assert.equal(gate.risk.lossStreak, 1);
  assert.equal(gate.risk.dayPnl, -8);
});

test('a stop wider than the risk budget allows is skipped, not traded', async () => {
  const { trader, client, sent } = setup();
  await client.connect();
  await trader.trade({ type: 'MULTUP', stopDistance: 4000, rr: 2, holdBars: 1, reason: 't' }, 2400);
  assert.equal(sent.filter((m) => m.buy).length, 0);
  assert.equal(trader.status.state, 'skipped');
});

test('a real-account trader refuses to trade while the area is not armed', async () => {
  const { trader, client, sent, gate } = setup({ live: true });
  await client.connect();
  await trader.trade({ type: 'MULTUP', stopDistance: 10, rr: 2, holdBars: 1, reason: 't' }, 2400);
  assert.equal(sent.filter((m) => m.buy).length, 0);
  assert.equal(trader.status.state, 'blocked');
  assert.match(trader.status.reason, /not armed/);
  assert.equal(gate.mode, 'paper');
});

test('armed: a real-account trade goes through, capped by the arm', async () => {
  const { trader, client, sent } = setup({ live: true });
  createArm('deriv', { maxOrderNotional: 5, maxDailyLoss: 20, hours: 1 });
  await client.connect();
  await trader.trade({ type: 'MULTUP', stopDistance: 10, rr: 2, holdBars: 1, reason: 't' }, 2400);
  const prop = sent.find((m) => m.proposal);
  assert.ok(prop.amount <= 5, 'stake obeys the live cap of 5');
  assert.ok(prop.limit_order.stop_loss <= prop.amount, 'and the stop-loss still fits inside the stake');
  assert.equal(sent.filter((m) => m.buy).length, 1);
  disarm();
});

test('a broker error after the buy leaves the order uncertain and trips the kill switch', async () => {
  const { trader, gate, store, client } = setup();
  await client.connect();
  const orig = client.buyAndSettle.bind(client);
  client.buyAndSettle = async () => { throw new Error('Contract settle timed out'); };
  await trader.trade({ type: 'MULTUP', stopDistance: 10, rr: 2, holdBars: 1, reason: 't' }, 2400);
  assert.equal(store.uncertain('deriv').length, 1);
  assert.equal(gate.risk.killSwitch, true);
  client.buyAndSettle = orig;
});

test('sizing: the stop loses exactly the risk budget, uses the smallest workable multiplier, and refuses impossible stops', async () => {
  const { sizeMultiplier: f } = await import('../src/engine/deriv.js');
  const M = [100, 200, 300, 500, 800];
  assert.deepEqual(f({ risk: 20, entry: 2400, stopDistance: 10, rr: 2, multipliers: M, cap: 250 }), { stake: 48, multiplier: 100, stopLoss: 20, takeProfit: 40 });
  const capped = f({ risk: 20, entry: 2400, stopDistance: 10, rr: 2, multipliers: M, cap: 5 });
  assert.ok(capped.stake <= 5 && capped.stopLoss <= capped.stake && capped.multiplier * 10 / 2400 <= 1);
  assert.match(f({ risk: 20, entry: 2400, stopDistance: 40, multipliers: M, cap: 250 }).skip, /wider than Deriv allows/);
  assert.match(f({ risk: 0.2, entry: 2400, stopDistance: 10, multipliers: M, cap: 250 }).skip, /broker minimum/);
});

test('a running bot does not block while a trade is open', async () => {
  const { trader, client } = setup();
  await client.connect();
  let release; client.buyAndSettle = () => new Promise((r) => { release = r; });
  client.history = async () => [{ time: 1, open: 1, high: 1, low: 1, close: 2400 }];
  client.marketOpen = async () => true;
  const t0 = Date.now();
  await trader.poll(Date.now());
  assert.ok(Date.now() - t0 < 1000, 'poll returned while the contract is still open');
  for (let k = 0; k < 100 && !release; k++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(trader.busy, true);
  release({ contractId: 1, profit: 1 });
  await trader.pending;
  assert.equal(trader.busy, false);
});
