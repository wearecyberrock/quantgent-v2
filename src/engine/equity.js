import { dateIn } from '../util.js';
import { trendDecision, sizeShares, DEFAULT_TREND } from '../strategies/trend.js';
import { monthlyDecision, allocationShares } from '../strategies/monthly.js';
import { inSession, localParts, hhmm } from '../areas.js';

/**
 * Runs the daily trend strategy for one equity area (us_market, us_stock, jse).
 * One decision per symbol per local day, taken on COMPLETED daily bars after `decideAfter`.
 * Every order goes through the gate; every order is journaled before it is sent, with a
 * deterministic client order ID so a crash and restart cannot send it twice.
 */
export class EquityTrader {
  constructor({ config, gate, store, broker, data, log = () => {} }) {
    Object.assign(this, { config, gate, store, broker, data, log });
    this.params = { ...DEFAULT_TREND, ...config.params };
  }

  async marketOpen(now = Date.now()) {
    if (this.config.broker === 'alpaca') return this.broker.marketOpen(); // Alpaca's clock knows US holidays
    if (this.config.session) return inSession(this.config.timeZone, this.config.session, now);
    return this.broker.marketOpen(now);
  }
  get monthly() { return this.config.strategy === 'monthly_trend'; }

  /** One pass. Returns a report of what it decided; never throws for a single symbol's failure. */
  async step(now = Date.now()) {
    const cfg = this.config, st = this.store.area(cfg.id);
    st.decisions ||= {};
    const report = { area: cfg.id, mode: this.gate.mode, at: new Date(now).toISOString(), symbols: {} };
    await this.broker.keepAlive?.();
    const account = await this.broker.account();
    this.gate.risk.mark(account.equity);
    this.gate.persist();
    report.equity = account.equity;
    if (!(await this.marketOpen(now))) return { ...report, skipped: 'market closed' };
    if (localParts(cfg.timeZone, now).minutes < hhmm(cfg.decideAfter)) return { ...report, skipped: `waiting until ${cfg.decideAfter} local` };

    const today = dateIn(cfg.timeZone, now);
    const positions = await this.broker.positions();
    for (const symbol of cfg.symbols) {
      const key = `${this.gate.mode}:${symbol}`; // paper and live decide separately
      if (st.decisions[key] === today) { report.symbols[symbol] = { action: 'done-today' }; continue; }
      try {
        report.symbols[symbol] = await this.decide(symbol, today, positions, account);
        st.decisions[key] = today;
        this.store.save();
      } catch (e) {
        report.symbols[symbol] = { action: 'error', error: e.message };
        this.store.audit('engine-error', { area: cfg.id, symbol, error: e.message });
      }
    }
    return report;
  }

  async decide(symbol, today, positions, account) {
    const cfg = this.config;
    let bars = await this.data.dailyBars(symbol, { limit: this.monthly ? 23 * (this.params.months + 3) : this.params.slow + 80 });
    bars = bars.filter((b) => b.date < today); // completed bars only
    if (!bars.length) throw new Error('no completed daily bars');
    const last = bars.at(-1), held = positions.find((p) => p.symbol === symbol && p.qty > 0);
    this.broker.setPrice?.(symbol, last.close);
    if (this.broker.checkStops && held) {
      const stopped = this.broker.checkStops(symbol, last);
      if (stopped) { this.store.audit('stop-hit', { area: cfg.id, symbol, fill: stopped.fill }); return { action: 'stopped-out', fill: stopped.fill }; }
    }
    const d = this.monthly ? monthlyDecision(bars, !!held, this.params, today) : trendDecision(bars, !!held, this.params);
    if (d.action === 'hold') return { action: 'hold', reason: d.reason };
    const id = `${cfg.id}-${symbol}-${today}-${d.action}`.replace(/[^A-Za-z0-9_-]/g, '');

    if (d.action === 'exit') {
      const g = this.gate.check({ symbol, side: 'sell', notional: held.marketValue || held.qty * last.close, reduceOnly: true, brokerIsLive: this.broker.isLive }, account.equity);
      if (!g.ok) return { action: 'blocked', reason: g.reason };
      return this.send({ id, symbol, side: 'sell', qty: held.qty, d, run: () => this.broker.close(symbol) });
    }

    const price = (await this.data.lastPrice?.(symbol).catch(() => null)) || last.close;
    const qty = this.monthly
      ? allocationShares({ equity: account.equity, cash: account.cash, price, allocationPct: cfg.allocationPct ?? 95, slots: cfg.symbols.length, cap: this.gate.orderCap() })
      : sizeShares({ equity: account.equity, price, stopDistance: d.stopDistance, riskPct: cfg.riskPct, maxPositionPct: cfg.maxPositionPct, maxOrderNotional: this.gate.orderCap(), cash: account.cash });
    if (qty < 1) return { action: 'skipped', reason: `Not enough money for 1 share of ${symbol} at ${price.toFixed(2)} within the limits.` };
    const g = this.gate.check({ symbol, side: 'buy', notional: qty * price, brokerIsLive: this.broker.isLive }, account.equity);
    if (!g.ok) return { action: 'blocked', reason: g.reason };
    const stopPrice = d.stopDistance ? Math.round((price - d.stopDistance) * 100) / 100 : (cfg.stopPct ? Math.round(price * (1 - cfg.stopPct / 100) * 100) / 100 : null);
    return this.send({ id, symbol, side: 'buy', qty, d, stopPrice, price, run: () => this.broker.submit({ symbol, side: 'buy', qty, price, stopPrice, clientOrderId: id }) });
  }

  async send({ id, symbol, side, qty, d, stopPrice, price, run }) {
    const cfg = this.config;
    this.store.journalIntent({ id, area: cfg.id, symbol, side, qty, stopPrice: stopPrice ?? null, live: this.gate.live, reason: d.reason });
    let result;
    try { result = await run(); } catch (e) {
      // A transport failure leaves the intent open on purpose: it may or may not have reached the broker.
      // A clean rejection (HTTP 4xx) is a known result.
      if (e.status >= 400 && e.status < 500) this.store.journalResult(id, { ok: false, error: e.message });
      this.store.audit('order-error', { area: cfg.id, symbol, side, qty, error: e.message });
      return { action: 'error', error: e.message };
    }
    this.store.journalResult(id, { ok: true, status: result.status, brokerId: result.id });
    this.store.audit('order', { area: cfg.id, symbol, side, qty, stopPrice: stopPrice ?? null, price: price ?? null, live: this.gate.live, status: result.status, reason: d.reason });
    if (side === 'buy') this.gate.risk.trades++;
    this.gate.persist();
    return { action: side === 'buy' ? 'entered' : 'exited', qty, stopPrice: stopPrice ?? null, status: result.status, reason: d.reason, result };
  }
}
