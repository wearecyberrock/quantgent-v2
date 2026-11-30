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
  constructor({ areas = loadAreas(), store = new Store(), env = process.env, fetch: f = globalThis.fetch, factory = {}, clock = Date.now, ibkrRequest = null, aiDeps = {} } = {}) {
    Object.assign(this, { areas, store, env, fetch: f, factory, clock, ibkrRequest, aiDeps });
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
        const t = new DerivTrader({ config: { ...cfg, ...bot }, gate: rt.gate, store: this.store, client, area: cfg, aiDeps: this.aiDeps || {} });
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

  /**
   * The money view for one area: balance, open positions (with entry / stop / target), trade history with
   * profit and loss, and the numbers that matter (today, total, win rate, average win and loss).
   */
  async account(id) {
    const rt = this.area(id), cfg = this.areas[id], events = this.store.tail(5000);
    const mode = rt.gate.mode, out = { area: id, mode, currency: cfg.currency, connected: false, balance: null, equity: null, cash: null, positions: [], trades: [], orders: [] };
    try {
      if (cfg.kind === 'deriv') {
        const t = rt.trader?.traders?.find((x) => x.client?.authorized);
        if (t) { const b = await t.client.balance(); Object.assign(out, { connected: true, balance: b.balance, equity: b.balance, account: b.loginid, currency: b.currency }); }
        out.positions = (rt.trader?.traders || []).map((x) => x.position).filter(Boolean);
      } else if (rt.broker) {
        const a = await rt.broker.account();
        Object.assign(out, { connected: true, balance: a.cash, equity: a.equity, cash: a.cash, account: a.id, currency: a.currency || cfg.currency });
        out.positions = (await rt.broker.positions()).map((p) => ({ symbol: p.symbol, side: p.side || 'long', qty: p.qty, entry: p.avgEntry, value: p.marketValue, pnl: p.unrealizedPl ?? null, stopPrice: p.stop ?? null }));
      }
    } catch (e) { out.error = e.message; }
    if (cfg.kind === 'deriv') {
      const buys = new Map(events.filter((e) => e.type === 'deriv-buy' && e.id).map((e) => [e.id, e]));
      out.trades = events.filter((e) => e.type === 'deriv-settled').map((s) => {
        const b = buys.get(s.id) || {};
        return { id: s.id, opened: b.t || null, closed: s.t, symbol: s.symbol || b.symbol, bot: s.bot, side: b.side || null, stake: b.stake ?? null, multiplier: b.multiplier ?? null, entry: s.entry ?? b.entry ?? null, exit: s.exit ?? null, stopPrice: b.stopPrice ?? null, targetPrice: b.targetPrice ?? null, profit: s.profit, r: s.r ?? null, source: s.source || b.source || 'strategy', reason: b.reason || '', live: !!s.live };
      }).sort((x, y) => String(y.closed).localeCompare(String(x.closed)));
    } else {
      out.orders = events.filter((e) => (e.type === 'order' || e.type === 'stop-hit' || e.type === 'ticket-filled') && (e.area === id || (id === 'jse' && e.type === 'ticket-filled'))).map((e) => ({ time: e.t, symbol: e.symbol, side: e.side || (e.type === 'stop-hit' ? 'sell' : null), qty: e.qty ?? null, price: e.price ?? e.fill?.price ?? null, stopPrice: e.stopPrice ?? null, kind: e.type, status: e.status || null, reason: e.reason || '', live: !!e.live })).sort((x, y) => String(y.time).localeCompare(String(x.time)));
    }
    const tr = out.trades.filter((t) => t.live === (mode === 'live'));
    const wins = tr.filter((t) => t.profit > 0), losses = tr.filter((t) => t.profit <= 0);
    const sum = (xs) => Math.round(xs.reduce((a, t) => a + t.profit, 0) * 100) / 100;
    out.stats = {
      todayPnl: rt.gate.risk.dayPnl, tradesToday: rt.gate.risk.trades,
      totalPnl: sum(tr), trades: tr.length, winRatePct: tr.length ? Math.round(wins.length / tr.length * 100) : null,
      avgWin: wins.length ? Math.round(sum(wins) / wins.length * 100) / 100 : null, avgLoss: losses.length ? Math.round(sum(losses) / losses.length * 100) / 100 : null,
      bestTrade: tr.length ? Math.max(...tr.map((t) => t.profit)) : null, worstTrade: tr.length ? Math.min(...tr.map((t) => t.profit)) : null,
    };
    out.trades = out.trades.slice(0, 200); out.orders = out.orders.slice(0, 200);
    return out;
  }
  confirmTicket(id, fill) {
    const rt = this.area('jse');
    if (!rt.broker?.confirm) Object.assign(rt, this.build('jse'));
    const t = rt.broker.confirm(id, fill);
    this.store.audit('ticket-filled', { id, price: fill.price, qty: t.fillQty });
    this.store.save();
    return t;
  }
}
