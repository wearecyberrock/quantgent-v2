import { loadAreas } from '../areas.js';
import { Store } from '../store.js';
import { Gate } from '../gate.js';
import { armSummary } from '../arm.js';
import { AlpacaBroker } from '../brokers/alpaca.js';
import { IbkrBroker } from '../brokers/ibkr.js';
import { DerivClient } from '../brokers/deriv.js';
import { SimBroker, TicketBroker } from '../brokers/sim.js';
import { JseData } from '../data/jse.js';
import { EquityTrader } from './equity.js';
import { DerivTrader, DerivFleet } from './deriv.js';

/**
 * Owns every area's gate, broker and trading loop. The CLI, the HTTP API and the MCP server all go
 * through this class, so they all share one set of rules.
 */
export class Supervisor {
  constructor({ areas = loadAreas(), store = new Store(), env = process.env, fetch: f = globalThis.fetch, factory = {}, clock = Date.now, ibkrRequest = null } = {}) {
    Object.assign(this, { areas, store, env, fetch: f, factory, clock, ibkrRequest });
    this.rt = {};
    for (const cfg of Object.values(areas)) this.rt[cfg.id] = { gate: new Gate({ areaId: cfg.id, config: cfg, store, clock }), running: false, last: null, error: null };
  }
  area(id) { const rt = this.rt[id]; if (!rt) throw new Error(`Unknown area "${id}". Areas: ${Object.keys(this.rt).join(', ')}`); return rt; }

  /** Build the broker + trader for an area in its CURRENT mode (paper or live). */
  build(id) {
    const cfg = this.areas[id], rt = this.area(id), live = rt.gate.live, e = this.env;
    if (this.factory[id]) return this.factory[id]({ cfg, rt, live });
    if (cfg.kind === 'deriv') {
      const bots = cfg.bots?.length ? cfg.bots : [{ symbol: cfg.symbol, strategy: cfg.strategy, granularity: cfg.granularity, contract: cfg.contract }];
      const traders = bots.filter((b) => b.enabled !== false).map((bot) => {
        const client = new DerivClient({ token: e.DERIV_TOKEN, appId: e.DERIV_APP_ID, accountType: live ? 'real' : 'demo', accountId: live ? e.DERIV_REAL_ACCOUNT_ID : e.DERIV_DEMO_ACCOUNT_ID, autoReconnect: true, fetch: this.fetch });
        const t = new DerivTrader({ config: { ...cfg, ...bot }, gate: rt.gate, store: this.store, client });
        client.authorizeBuy = t.authorizeBuy;
        return t;
      });
      return { trader: new DerivFleet(traders), live };
    }
    let broker, data;
    if (cfg.broker === 'alpaca') {
      broker = new AlpacaBroker({ keyId: live ? e.ALPACA_LIVE_KEY_ID : e.ALPACA_KEY_ID, secret: live ? e.ALPACA_LIVE_SECRET : e.ALPACA_SECRET, live, fetch: this.fetch });
      data = broker;
    } else if (cfg.broker === 'ibkr') {
      // Paper or real is decided by which IBKR login the gateway holds; the gate refuses a mismatch.
      broker = new IbkrBroker({ baseUrl: e.IBKR_GATEWAY_URL, accountId: live ? e.IBKR_LIVE_ACCOUNT_ID || e.IBKR_ACCOUNT_ID : e.IBKR_PAPER_ACCOUNT_ID || e.IBKR_ACCOUNT_ID, request: this.ibkrRequest, session: cfg.session });
      data = broker;
    } else {
      const a = this.store.area(id);
      data = new JseData({ fetch: this.fetch });
      if (live) { a.liveLedger ||= {}; a.tickets ||= []; broker = new TicketBroker({ ledger: a.liveLedger, tickets: a.tickets, startingCash: cfg.startingCash, currency: cfg.currency }); }
      else { a.ledger ||= {}; broker = new SimBroker({ ledger: a.ledger, startingCash: cfg.startingCash, currency: cfg.currency }); }
    }
    return { trader: new EquityTrader({ config: cfg, gate: rt.gate, store: this.store, broker, data, log: (m) => this.store.audit('log', { area: id, m }) }), broker, live };
  }

  async start(id) {
    const rt = this.area(id), cfg = this.areas[id];
    if (!cfg.enabled) throw new Error(`${id} is disabled in config.`);
    if (rt.running) return this.statusOf(id);
    const b = this.build(id);
    Object.assign(rt, { ...b, liveAtStart: b.live, running: true, error: null });
    if (b.trader.start) await b.trader.start();
    this.store.audit('area-start', { area: id, mode: rt.gate.mode });
    const tick = async () => {
      if (!rt.running) return;
      try {
        if (rt.gate.live !== rt.liveAtStart) { // armed or disarmed while running: rebuild against the right account
          await this.stop(id); await this.start(id); return;
        }
        rt.last = cfg.kind === 'deriv' ? await rt.trader.poll() : await rt.trader.step(this.clock());
        rt.error = null;
      } catch (e) { rt.error = e.message; this.store.audit('engine-error', { area: id, error: e.message }); }
      if (rt.running) { rt.timer = setTimeout(tick, (cfg.pollSeconds || 60) * 1000); rt.timer.unref?.(); }
    };
    rt.timer = setTimeout(tick, 50);
    return this.statusOf(id);
  }
  async stop(id) {
    const rt = this.area(id);
    rt.running = false; clearTimeout(rt.timer);
    try { await rt.trader?.stop?.(); } catch { /* closing */ }
    this.store.audit('area-stop', { area: id });
    return this.statusOf(id);
  }
  /** One decision pass without starting a loop (CLI `step`, tests). */
  async stepOnce(id) {
    const rt = this.area(id);
    if (!rt.trader) Object.assign(rt, this.build(id));
    return this.areas[id].kind === 'deriv' ? (await rt.trader.start?.(), rt.trader.poll()) : rt.trader.step(this.clock());
  }
  async startAll() { for (const cfg of Object.values(this.areas)) if (cfg.enabled) await this.start(cfg.id).catch((e) => { this.rt[cfg.id].error = e.message; }); }
  async stopAll() { for (const id of Object.keys(this.rt)) if (this.rt[id].running) await this.stop(id); }

  kill(id = null, reason = 'manual') { for (const k of id ? [id] : Object.keys(this.rt)) this.area(k).gate.kill(reason); return this.status(); }
  clearKill(id) { this.area(id).gate.clearKill(); return this.statusOf(id); }

  statusOf(id) {
    const rt = this.area(id), cfg = this.areas[id], g = rt.gate;
    return {
      id, label: cfg.label, kind: cfg.kind, mode: g.mode, arm: armSummary(id), running: rt.running, killSwitch: g.risk.killSwitch,
      symbols: cfg.symbols || [cfg.symbol], strategy: cfg.strategy || 'trend', currency: cfg.currency,
      risk: g.risk.snapshot(), last: rt.last, error: rt.error, uncertainOrders: this.store.uncertain(id).length,
    };
  }
  status() { return Object.keys(this.rt).map((id) => this.statusOf(id)); }
  tickets() { return this.store.area('jse').tickets || []; }
  confirmTicket(id, fill) {
    const rt = this.area('jse');
    if (!rt.broker?.confirm) Object.assign(rt, this.build('jse'));
    const t = rt.broker.confirm(id, fill);
    this.store.audit('ticket-filled', { id, price: fill.price, qty: t.fillQty });
    this.store.save();
    return t;
  }
}
