import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpHome } from './helpers.js';

tmpHome();
const { Store } = await import('../src/store.js');
const { Gate } = await import('../src/gate.js');
const { createArm, getArm, disarm } = await import('../src/arm.js');
const { homePath } = await import('../src/home.js');
const { loadAreas } = await import('../src/areas.js');
const { RiskEngine } = await import('../src/risk.js');

const ALPACA = { areas: { us_market: { broker: 'alpaca', strategy: 'daily_trend', symbols: ['SPY', 'QQQ'], maxOrderNotional: 1000, riskPct: 1, maxPositionPct: 40, decideAfter: '09:45' } } };
const mk = () => { const areas = loadAreas(ALPACA); const store = new Store(); return { store, gate: new Gate({ areaId: 'us_market', config: areas.us_market, store }), areas }; };
const buy = (extra = {}) => ({ symbol: 'SPY', side: 'buy', notional: 500, brokerIsLive: false, ...extra });

test('an area is in paper mode until someone arms it', () => {
  const { gate } = mk();
  assert.equal(gate.mode, 'paper');
  assert.equal(gate.check(buy(), 10000).ok, true);
});

test('a broker pointed at real money is refused while disarmed', () => {
  const { gate } = mk();
  const r = gate.check(buy({ brokerIsLive: true }), 10000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /not armed/);
});

test('arming switches to live, and a paper broker is then refused', () => {
  const { gate } = mk();
  createArm('us_market', { maxOrderNotional: 800, maxDailyLoss: 100, hours: 2 });
  assert.equal(gate.mode, 'live');
  assert.equal(gate.check(buy({ brokerIsLive: true }), 10000).ok, true);
  const mismatch = gate.check(buy({ brokerIsLive: false }), 10000);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /paper\/demo/);
  disarm('us_market');
});

test('the arm caps order size below the area cap', () => {
  const { gate } = mk();
  createArm('us_market', { maxOrderNotional: 300, maxDailyLoss: 100, hours: 1 });
  const r = gate.check(buy({ brokerIsLive: true, notional: 500 }), 10000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /live cap/);
  disarm();
});

test('an expired arm does not trade live', () => {
  const { gate } = mk();
  createArm('us_market', { maxOrderNotional: 800, maxDailyLoss: 100, hours: 1 }, Date.now() - 2 * 3600_000);
  assert.equal(getArm('us_market'), null);
  assert.equal(gate.mode, 'paper');
});

test('a tampered arm file is rejected', () => {
  createArm('us_market', { maxOrderNotional: 100, maxDailyLoss: 10, hours: 1 });
  const f = homePath('arm.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.us_market.limits.maxOrderNotional = 1e9;
  fs.writeFileSync(f, JSON.stringify(j));
  assert.equal(getArm('us_market'), null);
  disarm();
});

test('live switch: caps and expiry are optional, bad values are refused', () => {
  assert.throws(() => createArm('jse', { maxOrderNotional: -1 }), /maxOrderNotional/);
  assert.throws(() => createArm('jse', { hours: 0 }), /hours/);
  const a = createArm('us_market', {});
  assert.equal(a.expiresAt, null);
  assert.ok(getArm('us_market', Date.now() + 10 * 365 * 86400_000), 'no expiry means it stays on');
  const { gate } = mk();
  assert.equal(gate.check(buy({ brokerIsLive: true, notional: 999 }), 10000).ok, true, 'no extra cap beyond the area cap');
  assert.equal(gate.check(buy({ brokerIsLive: true, notional: 1001 }), 10000).ok, false, 'the area cap still applies');
  disarm();
});

test('kill switch blocks entries but never blocks an exit', () => {
  const { gate } = mk();
  gate.kill('test');
  assert.match(gate.check(buy(), 10000).reason, /Kill switch/);
  assert.equal(gate.check(buy({ side: 'sell', reduceOnly: true }), 10000).ok, true);
  gate.clearKill();
  assert.equal(gate.check(buy(), 10000).ok, true);
});

test('paper and live keep separate risk state', () => {
  const { gate } = mk();
  gate.risk.mark(100000); gate.risk.peakBalance = 100000;
  createArm('us_market', { maxOrderNotional: 800, maxDailyLoss: 100, hours: 1 });
  assert.notEqual(gate.risk.peakBalance, 100000); // the live engine did not inherit the paper peak
  assert.equal(gate.check(buy({ brokerIsLive: true }), 2000).ok, true);
  disarm();
});

test('an order with no recorded result blocks live trading until reconciled', () => {
  const { gate, store } = mk();
  createArm('us_market', { maxOrderNotional: 800, maxDailyLoss: 100, hours: 1 });
  store.journalIntent({ id: 'x1', area: 'us_market', symbol: 'SPY', side: 'buy' });
  assert.match(gate.check(buy({ brokerIsLive: true }), 10000).reason, /no recorded result/);
  store.reconcile('x1', 'checked');
  assert.equal(gate.check(buy({ brokerIsLive: true }), 10000).ok, true);
  disarm();
});

test('the arm daily-loss limit stops live entries', () => {
  const { gate } = mk();
  createArm('us_market', { maxOrderNotional: 800, maxDailyLoss: 50, hours: 1 });
  gate.risk.mark(10000); gate.risk.dayPnl = -60;
  assert.match(gate.check(buy({ brokerIsLive: true }), 10000).reason, /daily loss limit/);
  disarm();
});

test('bad order sizes are refused', () => {
  const { gate } = mk();
  for (const n of [0, -5, NaN, Infinity * 0]) assert.equal(gate.check(buy({ notional: n }), 10000).ok, false);
});

test('risk engine rounds the stake DOWN and enforces the daily loss budget', () => {
  const r = new RiskEngine({ startingBalance: 1000, maxStakePctPerTrade: 1.019, dailyLossLimitPct: 2 });
  assert.equal(r.stakeFor(1000), 10.19);
  r.record(-19.99); r.rollDay(1000);
  assert.ok(r.stakeFor(980.01) <= 0.01 + 1e-9);
  r.record(-0.01);
  assert.equal(r.allows(980).allowed, false);
});

test('the risk state survives a restart and a kill switch stays on', () => {
  const a = mk(); a.gate.kill('persist-test');
  const b = mk();
  assert.equal(b.gate.engines.paper.killSwitch, true);
  b.gate.clearKill();
});
