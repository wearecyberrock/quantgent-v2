import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome, barsEndingAt } from './helpers.js';

tmpHome();
const { monthEnds, monthlyDecision, allocationShares } = await import('../src/strategies/monthly.js');
const { backtestMonthlySeries } = await import('../src/backtest/monthly.js');
const { IbkrBroker } = await import('../src/brokers/ibkr.js');
const { Supervisor } = await import('../src/engine/supervisor.js');
const { Store } = await import('../src/store.js');
const { loadAreas } = await import('../src/areas.js');
const { createArm, disarm } = await import('../src/arm.js');

test('month ends skip the unfinished month and keep the last close of each month', () => {
  const bars = [{ date: '2026-01-30', close: 1 }, { date: '2026-01-31', close: 2 }, { date: '2026-02-27', close: 3 }, { date: '2026-03-02', close: 4 }];
  assert.deepEqual(monthEnds(bars, '2026-03-05').map((x) => [x.month, x.close]), [['2026-01', 2], ['2026-02', 3]]);
});

test('monthly rule: invested above the 10-month average, cash below, waits for enough history', () => {
  const up = barsEndingAt('2026-02-27', 300, { drift: 0.002, start: 100 });
  const down = barsEndingAt('2026-02-27', 300, { drift: -0.002, start: 100 });
  assert.equal(monthlyDecision(up, false, {}, '2026-03-04').action, 'enter');
  assert.equal(monthlyDecision(up, true, {}, '2026-03-04').action, 'hold');
  assert.equal(monthlyDecision(down, true, {}, '2026-03-04').action, 'exit');
  assert.equal(monthlyDecision(down, false, {}, '2026-03-04').action, 'hold');
  assert.equal(monthlyDecision(up.slice(-100), false, {}, '2026-03-04').ready, false);
});

test('equal-weight allocation: whole shares, never more than cash or the cap', () => {
  assert.equal(allocationShares({ equity: 10000, cash: 10000, price: 100, allocationPct: 95, slots: 5, cap: Infinity }), 19);
  assert.equal(allocationShares({ equity: 10000, cash: 500, price: 100, allocationPct: 95, slots: 1, cap: Infinity }), 5);
  assert.equal(allocationShares({ equity: 10000, cash: 10000, price: 100, allocationPct: 95, slots: 1, cap: 300 }), 3);
  assert.equal(allocationShares({ equity: 50, cash: 50, price: 100, allocationPct: 95, slots: 1, cap: Infinity }), 0);
});

test('monthly backtest: on a series that crashes, the rule sidesteps much of the fall', () => {
  const s = []; let p = 100;
  for (let i = 0; i < 240; i++) { p *= i % 60 < 45 ? 1.01 : 0.96; s.push({ month: `m${String(i).padStart(3, '0')}`, close: p }); }
  const r = backtestMonthlySeries(s);
  assert.ok(r.monthlyTrend.maxDrawdownPct < r.buyAndHold.maxDrawdownPct);
  assert.ok(r.monthlyTrend.tradesPerYear > 0);
});

/** A fake IBKR Client Portal gateway. */
function fakeGateway({ account = 'DU123456', authed = true, bars = {}, positions = [], confirmRounds = 1, summary = { netliquidation: { amount: 100000, currency: 'USD' }, availablefunds: { amount: 100000 } } } = {}) {
  const calls = []; let replies = 0;
  const request = async (method, url, body) => {
    const u = new URL(url), p = u.pathname.replace('/v1/api', '');
    calls.push({ method, p, q: Object.fromEntries(u.searchParams), body });
    const ok = (b) => ({ status: 200, body: b });
    if (p === '/iserver/auth/status') return ok({ authenticated: authed, connected: true });
    if (!authed) return { status: 401, body: 'not authenticated' };
    if (p === '/iserver/accounts') return ok({ accounts: [account], selectedAccount: account });
    if (p === `/portfolio/${account}/summary`) return ok(summary);
    if (p === `/portfolio/${account}/positions/0`) return ok(positions.map((x) => ({ conid: 1, ticker: x.symbol, position: x.qty, mktValue: x.qty * 100, avgCost: 90 })));
    if (p === '/iserver/secdef/search') return ok([{ conid: 756733, symbol: u.searchParams.get('symbol'), description: 'ARCA' }]);
    if (p === '/iserver/marketdata/history') return ok({ data: (bars.SPY || []).map((b) => ({ t: Date.parse(b.date + 'T20:00:00Z'), o: b.open, h: b.high, l: b.low, c: b.close, v: 1 })) });
    if (p === `/iserver/account/${account}/orders`) return ok(confirmRounds ? [{ id: 'reply-1', message: ['Are you sure?'] }] : [{ order_id: '111', order_status: 'Submitted' }]);
    if (p.startsWith('/iserver/reply/')) { replies++; return ok(replies >= confirmRounds ? [{ order_id: '111', order_status: 'Submitted' }] : [{ id: `reply-${replies + 1}`, message: ['Again?'] }]); }
    if (p === '/iserver/account/orders') return ok({ orders: [{ orderId: 9, ticker: 'SPY', status: 'PreSubmitted', order_ref: 'x-stop' }] });
    if (method === 'DELETE') return ok({ msg: 'cancelled' });
    if (p === '/tickle') return ok({});
    return { status: 404, body: 'nope ' + p };
  };
  return { request, calls };
}

test('IBKR: needs a logged-in gateway, and knows paper (DU...) from real (U...)', async () => {
  await assert.rejects(() => new IbkrBroker({ request: fakeGateway({ authed: false }).request }).account(), /not authenticated|log in/i);
  const paper = new IbkrBroker({ request: fakeGateway().request });
  assert.equal((await paper.account()).equity, 100000);
  assert.equal(paper.isLive, false);
  const real = new IbkrBroker({ request: fakeGateway({ account: 'U7654321' }).request });
  await real.account();
  assert.equal(real.isLive, true);
});

test('IBKR: answers the confirmation questions, sends a market order with a protective stop', async () => {
  const g = fakeGateway({ confirmRounds: 2 });
  const b = new IbkrBroker({ request: g.request });
  const r = await b.submit({ symbol: 'SPY', side: 'buy', qty: 3, stopPrice: 500, clientOrderId: 'abc' });
  assert.equal(r.id, '111');
  const order = g.calls.find((c) => c.method === 'POST' && c.p.endsWith('/orders'));
  assert.equal(order.body.orders[0].orderType, 'MKT');
  assert.equal(order.body.orders[0].quantity, 3);
  assert.equal(order.body.orders[1].orderType, 'STP');
  assert.equal(order.body.orders[1].parentId, 'abc');
  assert.equal(g.calls.filter((c) => c.p.startsWith('/iserver/reply/')).length, 2);
});

test('IBKR: closing cancels open orders first, then sells the position', async () => {
  const g = fakeGateway({ positions: [{ symbol: 'SPY', qty: 4 }], confirmRounds: 0 });
  await new IbkrBroker({ request: g.request }).close('SPY');
  const del = g.calls.findIndex((c) => c.method === 'DELETE'), sell = g.calls.findIndex((c) => c.method === 'POST' && c.p.endsWith('/orders'));
  assert.ok(del >= 0 && sell > del);
  assert.equal(g.calls[sell].body.orders[0].side, 'SELL');
});

const NOW = Date.parse('2026-03-04T16:00:00Z'); // Wed 11:00 New York
test('US market via IBKR paper: buys SPY with ~95% of the account on the monthly rule', async () => {
  tmpHome();
  const g = fakeGateway({ bars: { SPY: barsEndingAt('2026-03-03', 320, { drift: 0.002, start: 400 }) }, confirmRounds: 0 });
  const s = new Supervisor({ areas: loadAreas({}), store: new Store(), env: {}, ibkrRequest: g.request, clock: () => NOW });
  const r = await s.stepOnce('us_market');
  assert.equal(r.mode, 'paper');
  assert.equal(r.symbols.SPY.action, 'entered');
  const o = g.calls.find((c) => c.method === 'POST' && c.p.endsWith('/orders')).body.orders;
  assert.equal(o.length, 1, 'the monthly rule uses no stop order');
  const price = barsEndingAt('2026-03-03', 320, { drift: 0.002, start: 400 }).at(-1).close;
  assert.ok(o[0].quantity * price <= 95000 + price && o[0].quantity * price > 90000);
});

test('US market via IBKR: a REAL login while the mode is demo is refused (and the reverse)', async () => {
  tmpHome();
  const bars = { SPY: barsEndingAt('2026-03-03', 320, { drift: 0.002, start: 400 }) };
  const g = fakeGateway({ account: 'U7654321', bars, confirmRounds: 0 });
  const s = new Supervisor({ areas: loadAreas({}), store: new Store(), env: {}, ibkrRequest: g.request, clock: () => NOW });
  const r = await s.stepOnce('us_market');
  assert.equal(r.symbols.SPY.action, 'blocked');
  assert.match(r.symbols.SPY.reason, /REAL account/);
  assert.equal(g.calls.filter((c) => c.method === 'POST' && c.p.endsWith('/orders')).length, 0);
  createArm('us_market', {}, NOW);
  const g2 = fakeGateway({ account: 'DU1', bars, confirmRounds: 0 });
  const r2 = await new Supervisor({ areas: loadAreas({}), store: new Store(), env: {}, ibkrRequest: g2.request, clock: () => NOW }).stepOnce('us_market');
  assert.match(r2.symbols.SPY.reason, /paper\/demo/);
  disarm();
});
