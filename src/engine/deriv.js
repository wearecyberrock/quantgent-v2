import { TICK_STRATEGIES } from '../strategies/ticks.js';
import { CANDLE_STRATEGIES } from '../strategies/candles.js';
import { floor2, round2 } from '../util.js';

/**
 * Trades the Deriv area: gold multipliers on closed H1 candles (default) or Rise/Fall on synthetic ticks.
 * One contract at a time. Every purchase passes the gate; the intent is journaled before the buy; a
 * buy with no recorded settlement blocks live trading until reconciled (see gate.js, journal).
 * Multipliers are only ever sent with a stop-loss no larger than the stake.
 */
export class DerivTrader {
  constructor({ config, gate, store, client, log = () => {} }) {
    Object.assign(this, { config, gate, store, client, log });
    this.mode = config.contract; // 'multiplier' | 'risefall'
    this.strategy = (this.mode === 'multiplier' ? CANDLE_STRATEGIES : TICK_STRATEGIES)[config.strategy];
    if (!this.strategy) throw new Error(`Unknown ${this.mode} strategy "${config.strategy}".`);
    if (this.strategy.demoOnly && gate.live) throw new Error(`${this.strategy.name} is demo-only.`);
    this.busy = false; this.lastCandle = 0; this.prices = []; this.stopTicks = null; this.status = { state: 'idle' };
    this.allowedBuy = null; // proposal id the gate has just approved
  }

  /** The client calls this for a real-account buy; it is only true for the one proposal the gate approved. */
  authorizeBuy = (payload) => this.gate.live && this.allowedBuy === payload.buy;

  async start() {
    const acct = await this.client.connect();
    this.account = acct;
    this.status = { state: 'connected', account: acct ? { id: acct.loginid, currency: acct.currency, balance: acct.balance } : null };
    this.store.audit('deriv-connected', { live: this.client.isLive, account: acct?.loginid || 'public' });
    if (this.mode === 'risefall') {
      this.stopTicks = await this.client.subscribeTicks(this.config.symbol, (t) => this.onTick(t));
    }
  }
  async stop() { try { await this.stopTicks?.(); } catch { /* closing */ } this.client.close(); this.status = { state: 'stopped' }; }

  async balance() { return (await this.client.balance()).balance; }

  /** Polled by the supervisor for multiplier mode. */
  async poll() {
    if (this.mode !== 'multiplier' || this.busy) return this.status;
    const g = this.config.granularity;
    const candles = (await this.client.history(this.config.symbol, { style: 'candles', granularity: g, count: 300 }))
      .filter((c) => c.time + g <= Date.now() / 1000); // closed candles only
    const last = candles.at(-1);
    if (!last || last.time <= this.lastCandle) return this.status;
    this.lastCandle = last.time;
    if (!(await this.client.marketOpen(this.config.symbol))) return (this.status = { state: 'market-closed' });
    const sig = this.strategy.candleSignal(candles);
    this.status = { state: 'watching', lastCandle: new Date(last.time * 1000).toISOString(), signal: sig ? sig.reason : null };
    if (sig) await this.trade(sig, last.close);
    return this.status;
  }

  onTick({ quote, pip_size }) {
    this.prices.push(quote); if (this.prices.length > 300) this.prices.shift();
    if (this.busy || this.prices.length < this.strategy.warmup) return;
    const sig = this.strategy.signal(this.prices, { pipSize: pip_size ?? 2 });
    if (sig) this.trade({ ...sig, duration: this.strategy.duration, durationUnit: this.strategy.durationUnit }, quote).catch((e) => this.log('trade error: ' + e.message));
  }

  async trade(sig, entry) {
    this.busy = true;
    const cfg = this.config, id = `${cfg.id}-${Date.now()}`;
    let intentOpen = false;
    try {
      const balance = await this.balance();
      this.gate.risk.rollDay(balance);
      const cap = Math.min(this.gate.orderCap(), floor2(balance * cfg.maxExposurePct / 100));
      const pre = this.gate.check({ symbol: cfg.symbol, side: 'buy', notional: Math.max(cfg.minStake, 0.01), brokerIsLive: this.client.isLive }, balance);
      if (!pre.ok) { this.status = { state: 'blocked', reason: pre.reason }; return; }
      const riskBudget = pre.stake; // largest loss we may take on this trade
      let order;
      if (this.mode === 'multiplier') {
        order = this.sizeMultiplier(sig, riskBudget, entry, cap);
        if (order.skip) { this.status = { state: 'skipped', reason: order.skip }; this.store.audit('deriv-skip', { reason: order.skip }); return; }
      } else {
        const stake = floor2(Math.min(riskBudget, cap));
        if (stake < cfg.minStake) { this.status = { state: 'skipped', reason: 'stake below the broker minimum within limits' }; return; }
        order = { stake };
      }
      const chk = this.gate.check({ symbol: cfg.symbol, side: 'buy', notional: order.stake, brokerIsLive: this.client.isLive }, balance);
      if (!chk.ok) { this.status = { state: 'blocked', reason: chk.reason }; return; }

      const prop = await this.client.proposal({ type: sig.type, amount: order.stake, symbol: cfg.symbol, currency: this.account?.currency || cfg.currency, duration: sig.duration, durationUnit: sig.durationUnit, multiplier: order.multiplier, stopLoss: order.stopLoss, takeProfit: order.takeProfit });
      if (prop.ask > order.stake + 1e-9) throw new Error(`Broker ask ${prop.ask} is above the approved stake ${order.stake}; not buying.`);
      this.store.journalIntent({ id, area: cfg.id, symbol: cfg.symbol, side: 'buy', type: sig.type, stake: prop.ask, live: this.gate.live, reason: sig.reason });
      intentOpen = true;
      this.allowedBuy = prop.id;
      this.status = { state: 'in-trade', type: sig.type, stake: prop.ask, reason: sig.reason };
      this.store.audit('deriv-buy', { type: sig.type, stake: prop.ask, multiplier: order.multiplier ?? null, stopLoss: order.stopLoss ?? null, live: this.gate.live, reason: sig.reason });
      const hold = (sig.holdBars || 24) * cfg.granularity * 1000;
      const res = await this.client.buyAndSettle({ proposalId: prop.id, maxPrice: prop.ask }, { sellAfterMs: this.mode === 'multiplier' ? hold : null });
      this.allowedBuy = null;
      this.store.journalResult(id, { ok: true, contractId: res.contractId, profit: res.profit });
      intentOpen = false;
      this.gate.risk.record(round2(res.profit));
      this.gate.persist();
      this.store.audit('deriv-settled', { contractId: res.contractId, profit: res.profit, live: this.gate.live });
      this.status = { state: 'watching', lastResult: res.profit };
    } catch (e) {
      this.allowedBuy = null;
      // A rejected order never reached the market: close its intent. Anything else stays open for reconciliation.
      if (intentOpen && e.orderRejected) { this.store.journalResult(id, { ok: false, error: e.message }); intentOpen = false; }
      this.store.audit('deriv-error', { error: e.message, uncertain: intentOpen });
      if (intentOpen) this.gate.kill('Uncertain order outcome; reconcile before trading again.');
      this.status = { state: 'error', error: e.message };
    } finally { this.busy = false; }
  }

  /** loss at the stop = stake x multiplier x stopDistance / entry, so multiplier <= risk x entry / (stake x stopDistance). */
  sizeMultiplier(sig, risk, entry, cap) {
    const cfg = this.config;
    const stake = floor2(Math.min(cap, Math.max(risk, cfg.minStake)));
    if (stake < cfg.minStake) return { skip: 'stake below the broker minimum within limits' };
    const need = risk * entry / (stake * sig.stopDistance);
    const multiplier = [...cfg.multipliers].sort((a, b) => a - b).filter((m) => m <= need).at(-1);
    if (!multiplier) return { skip: `The stop is too wide for the risk budget even at multiplier ${Math.min(...cfg.multipliers)}.` };
    const stopLoss = floor2(Math.min(stake, stake * multiplier * sig.stopDistance / entry));
    if (stopLoss <= 0) return { skip: 'stop-loss rounds to zero' };
    return { stake, multiplier, stopLoss, takeProfit: floor2((sig.rr || 2) * stopLoss) };
  }
}
