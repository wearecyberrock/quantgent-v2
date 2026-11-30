import { getArm } from './arm.js';
import { RiskEngine } from './risk.js';

/**
 * The execution gate. EVERY order, from every area and every caller (engine loop, MCP, HTTP),
 * must pass check() before it reaches a broker. It is the only place that decides paper vs live.
 *
 *  - live  = the area holds a valid arm (see arm.js). Otherwise the area is in paper mode.
 *  - A broker pointed at real money while the area is not armed (or the reverse) is refused.
 *  - Entries are subject to the kill switch, the risk engine, the order-size cap and, when live,
 *    the arm's own order cap and daily-loss cap.
 *  - Exits (reduceOnly) are always allowed so a position can be closed under a kill switch or an expired arm.
 *  - Orders in flight with no recorded result block new live entries until reconciled.
 */
export class Gate {
  constructor({ areaId, config, store, clock = Date.now }) {
    this.open = 0; // positions open right now across this area's bots
    this.areaId = areaId;
    this.config = config;
    this.store = store;
    this.clock = clock;
    // Paper and live keep SEPARATE risk state: a paper account's balance and peak must never judge a real one.
    const saved = store.area(areaId).risk || {};
    const make = (state) => new RiskEngine({ ...config.risk, timeZone: config.timeZone, clock, state });
    this.engines = { paper: make(saved.paper), live: make(saved.live) };
  }
  get live() { return !!getArm(this.areaId, this.clock()); }
  get mode() { return this.live ? 'live' : 'paper'; }
  /** The risk engine for the current mode. */
  get risk() { return this.engines[this.mode]; }
  /** The largest single order allowed right now: the area cap, tightened by the arm's cap when live. Size to this, then check(). */
  orderCap() {
    const arm = getArm(this.areaId, this.clock());
    return Math.min(this.config.maxOrderNotional ?? Infinity, arm?.limits.maxOrderNotional ?? Infinity);
  }
  persist() {
    this.store.area(this.areaId).risk = { paper: this.engines.paper.exportState(), live: this.engines.live.exportState() };
    this.store.save();
  }

  /** Stops new entries in BOTH modes. Exits stay allowed. */
  kill(reason = 'manual') {
    this.engines.paper.killSwitch = true; this.engines.live.killSwitch = true;
    this.store.audit('kill', { area: this.areaId, reason });
    this.persist();
  }
  /** Only a human (CLI or authenticated HTTP) calls this; it is not exposed over MCP. */
  clearKill() {
    this.engines.paper.killSwitch = false; this.engines.live.killSwitch = false;
    this.store.audit('kill-cleared', { area: this.areaId });
    this.persist();
  }

  /**
   * @param order { symbol, side:'buy'|'sell', notional, reduceOnly?, brokerIsLive }
   * @param balance current account equity/balance in the area's currency
   * @returns { ok, live, stake?, reason? }
   */
  check(order, balance) {
    const live = this.live;
    const deny = (reason) => { this.store.audit('order-denied', { area: this.areaId, symbol: order.symbol, side: order.side, notional: order.notional, reason }); return { ok: false, live, reason }; };
    if (!Number.isFinite(order.notional) || order.notional <= 0) return deny('Order size must be a positive number.');
    if (order.brokerIsLive !== live) {
      return deny(order.brokerIsLive
        ? 'The broker is connected to a REAL account but this area is not armed. Refusing.'
        : 'This area is armed for real money but the broker is connected to a paper/demo account. Refusing so the two cannot be confused.');
    }
    if (order.reduceOnly) return { ok: true, live };
    if (this.risk.killSwitch) return deny('Kill switch is on.');
    const cap = this.config.maxOrderNotional;
    if (Number.isFinite(cap) && order.notional > cap + 1e-9) return deny(`Order ${order.notional} exceeds this area's cap of ${cap}.`);
    if (live) {
      const arm = getArm(this.areaId, this.clock());
      if (arm.limits.maxOrderNotional != null && order.notional > arm.limits.maxOrderNotional + 1e-9) return deny(`Order ${order.notional} exceeds the live cap of ${arm.limits.maxOrderNotional}.`);
      if (arm.limits.maxDailyLoss != null && -this.risk.dayPnl >= arm.limits.maxDailyLoss) return deny(`The live daily loss limit (${arm.limits.maxDailyLoss}) is reached.`);
      const pending = this.store.uncertain(this.areaId);
      if (pending.length) return deny(`${pending.length} earlier order(s) have no recorded result. Reconcile them before trading live (quantgent reconcile).`);
    }
    const r = this.risk.allows(balance);
    if (!r.allowed) return deny(r.reason);
    return { ok: true, live, stake: r.stake };
  }
}
