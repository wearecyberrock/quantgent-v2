import { TICK_STRATEGIES } from '../strategies/ticks.js';
import { CANDLE_STRATEGIES } from '../strategies/candles.js';
import { LAB } from '../strategies/intraday.js';
import { floor2, round2 } from '../util.js';
import { review, propose, shadowOutcome, LIMITS } from '../ai/copilot.js';
import { chartFromCandles } from '../chart/pipeline.js';

export const DERIV_STRATEGIES = { ...CANDLE_STRATEGIES, ...LAB };

/** Several bots under one area, sharing its gate (risk, kill switch, open-position limit). */
export class DerivFleet {
  constructor(traders) { this.traders = traders; }
  async start() {
    for (const t of this.traders) { try { await t.start(); } catch (e) { t.status = { bot: t.name, state: 'error', error: e.message }; } }
  }
  async stop() { for (const t of this.traders) await t.stop().catch(() => {}); }
  async poll(now = Date.now()) {
    const bots = [];
    for (const t of this.traders) { try { bots.push(await t.poll(now)); } catch (e) { bots.push((t.status = { bot: t.name, state: 'error', error: e.message })); } }
    return { bots };
  }
}

/**
 * One Deriv bot: one market, one strategy, one timeframe, one contract at a time.
 * Multiplier mode (default): reads closed candles once per bar, sizes the stake so that hitting the stop loses
 * exactly the risk budget, always sends a stop-loss (and take-profit when the strategy has a target), and
 * closes at market after the strategy's holding time. Rise/Fall tick mode is kept for synthetic research.
 * Every purchase passes the gate; the intent is journaled first; an unknown outcome blocks live trading.
 */
export class DerivTrader {
  constructor({ config, gate, store, client, log = () => {}, area = null, aiDeps = {} }) {
    Object.assign(this, { config, gate, store, client, log, aiDeps });
    this.area = area || config; // live area settings (co-pilot mode can change while running)
    this.mode = config.contract || 'multiplier';
    this.strategy = (this.mode === 'multiplier' ? DERIV_STRATEGIES : TICK_STRATEGIES)[config.strategy];
    if (!this.strategy) throw new Error(`Unknown ${this.mode} strategy "${config.strategy}". Known: ${Object.keys(this.mode === 'multiplier' ? DERIV_STRATEGIES : TICK_STRATEGIES).join(', ')}`);
    if (this.strategy.exitFor) throw new Error(`${config.strategy} exits on an indicator, which the live engine does not run yet; use it in research only.`);
    this.name = `${config.symbol}/${config.strategy}/${config.granularity / 3600}h`;
    this.busy = false; this.lastCandle = 0; this.nextDue = 0; this.prices = []; this.stopTicks = null;
    this.status = { bot: this.name, state: 'idle' };
    this.allowedBuy = null;
    this.multipliers = config.multipliers || [100, 200, 300, 500, 800];
  }

  /** The client calls this for a real-account buy; true only for the one proposal the gate just approved. */
  authorizeBuy = (payload) => this.gate.live && this.allowedBuy === payload.buy;

  async start() {
    const acct = await this.client.connect();
    this.account = acct;
    if (this.mode === 'multiplier') {
      try { // use the broker's real multiplier list for this market
        const cf = await this.client.send({ contracts_for: this.config.symbol });
        const m = cf.contracts_for?.available?.find((x) => x.contract_type === 'MULTUP');
        if (m?.multiplier_range?.length) this.multipliers = m.multiplier_range.map(Number).filter(Number.isFinite);
      } catch { /* keep the configured list */ }
    }
    this.status = { bot: this.name, state: 'connected', account: acct ? { id: acct.loginid, currency: acct.currency, balance: acct.balance } : 'public data only (no token)' };
    this.store.audit('deriv-connected', { bot: this.name, live: this.client.isLive, account: acct?.loginid || 'public' });
    if (this.mode === 'risefall') this.stopTicks = await this.client.subscribeTicks(this.config.symbol, (t) => this.onTick(t));
  }
  async stop() { try { await this.stopTicks?.(); } catch { /* closing */ } this.client.close(); this.status = { bot: this.name, state: 'stopped' }; }
  async balance() { return (await this.client.balance()).balance; }

  /** Called often by the supervisor; only touches the broker when a new candle has closed. */
  async poll(now = Date.now()) {
    if (this.mode !== 'multiplier' || this.busy || this.reviewing || now < this.nextDue) return this.status;
    const g = this.config.granularity;
    let candles;
    try {
      candles = (await this.client.history(this.config.symbol, { style: 'candles', granularity: g, count: 400 }))
        .filter((c) => c.time + g <= now / 1000); // closed candles only
    } catch (e) { // back off (1, 2, 4... up to 15 min): Deriv throttles history requests
      this.failures = (this.failures || 0) + 1;
      this.nextDue = now + Math.min(15 * 60_000, 60_000 * 2 ** (this.failures - 1));
      throw new Error(`${e.message} (Deriv price history unavailable; retrying ${new Date(this.nextDue).toISOString().slice(11, 16)} UTC)`);
    }
    this.failures = 0;
    const last = candles.at(-1);
    this.nextDue = ((last ? last.time : Math.floor(now / 1000)) + 2 * g) * 1000 + 3000; // just after the next close
    if (!last || last.time <= this.lastCandle) return this.status;
    this.lastCandle = last.time;
    const s = this.strategy;
    const sig = s.at ? s.at(candles, candles.length - 1, s.prepare ? s.prepare(candles) : null) : s.candleSignal(candles);
    this.status = { bot: this.name, state: 'watching', lastCandle: new Date(last.time * 1000).toISOString(), signal: sig ? sig.reason : null, lastResult: this.status.lastResult };
    this.resolveShadows(candles);
    const mode = this.copilotMode();
    if (!sig && mode !== 'autonomous') return this.status;
    if (!(await this.client.marketOpen(this.config.symbol))) return (this.status = { ...this.status, state: 'market-closed' });
    // Do not await: an AI review takes seconds and a multiplier is held for hours; neither may block the other bots.
    const fail = (e) => this.store.audit('deriv-error', { bot: this.name, error: e.message });
    if (mode === 'off') { this.pending = this.trade(sig, last.close, { source: 'strategy' }).catch(fail); return this.status; }
    this.reviewing = true;
    this.pending = this.withCopilot(mode, sig, candles).catch(fail).finally(() => { this.reviewing = false; });
    return this.status;
  }

  copilotMode() { const m = this.area?.copilot?.mode; return ['advise', 'confirm', 'autonomous'].includes(m) ? m : 'off'; }

  recentResults() {
    return this.store.tail(400).filter((e) => e.type === 'deriv-settled' && e.bot === this.name).slice(-10).map((e) => ({ profit: e.profit, r: e.r ?? null, source: e.source || 'strategy' }));
  }

  /** The co-pilot step: review the strategy's signal (or, in autonomous mode, look for its own trade). */
  async withCopilot(mode, sig, candles) {
    const cfg = this.config, last = candles.at(-1), tf = { 900: '15m', 3600: '1h', 14400: '4h', 86400: '1d' }[cfg.granularity] || '1h';
    const ai = { provider: this.area?.copilot?.provider || null, model: this.area?.copilot?.model || null, deps: this.aiDeps };
    const chart = chartFromCandles({ symbol: cfg.symbol, tf, source: 'Deriv', candles });
    const id = `ai-${cfg.symbol}-${last.time}`;
    if (sig) {
      let d;
      try { d = await review({ chart, signal: sig, strategy: this.strategy, recent: this.recentResults(), ...ai }); }
      catch (e) {
        this.store.audit('ai-error', { bot: this.name, symbol: cfg.symbol, error: e.message, mode });
        if ((this.area?.copilot?.onError || 'trade') === 'skip' && mode !== 'advise') return;
        return this.trade(sig, last.close, { source: 'strategy', note: 'AI unavailable: ' + e.message });
      }
      this.store.audit('ai-decision', { id, bot: this.name, symbol: cfg.symbol, mode, action: d.action, alignment: d.alignment, confidence: d.confidence, stopMultiplier: d.stopMultiplier, targetR: d.targetR, reason: d.reason, model: d.model, provider: d.provider, signal: sig.type });
      this.status = { ...this.status, ai: { action: d.action, alignment: d.alignment, reason: d.reason, at: new Date().toISOString() } };
      if (mode === 'advise') return this.trade(sig, last.close, { source: 'strategy', decisionId: id });
      if (d.action === 'skip') { this.addShadow(sig, last, id); return; }
      const adjusted = d.action === 'adjust' ? { ...sig, stopDistance: sig.stopDistance * d.stopMultiplier, rr: d.targetR ?? sig.rr, reason: `${sig.reason} (AI adjusted: stop x${d.stopMultiplier}${d.targetR ? `, target ${d.targetR}R` : ''})` } : sig;
      return this.trade(adjusted, last.close, { source: 'strategy+ai', decisionId: id });
    }
    let p;
    try { p = await propose({ chart, recent: this.recentResults(), ...ai }); }
    catch (e) { this.store.audit('ai-error', { bot: this.name, symbol: cfg.symbol, error: e.message, mode }); return; }
    this.store.audit('ai-decision', { id, bot: this.name, symbol: cfg.symbol, mode, action: p.action, confidence: p.confidence, reason: p.reason, model: p.model, provider: p.provider, signal: null });
    if (p.action === 'none' || p.confidence < LIMITS.minConfidence) return;
    const atr = chart.atr || Math.abs(last.high - last.low);
    return this.trade({ type: p.action === 'buy' ? 'MULTUP' : 'MULTDOWN', stopDistance: p.stopAtr * atr, rr: p.targetR, holdBars: this.area?.copilot?.holdBars || 24, reason: `AI: ${p.reason}` }, last.close, { source: 'ai', decisionId: id });
  }

  /** A signal the AI skipped: follow it on the chart to see what it would have done. */
  addShadow(sig, last, id) {
    const a = this.store.area(this.config.id);
    (a.shadows ||= []).push({ id, bot: this.name, symbol: this.config.symbol, g: this.config.granularity, time: last.time, entry: last.close, type: sig.type, stopDistance: sig.stopDistance, rr: sig.rr || null, holdBars: sig.holdBars || 24, r: null });
    if (a.shadows.length > 500) a.shadows.splice(0, a.shadows.length - 500);
    this.store.save();
  }
  resolveShadows(candles) {
    const a = this.store.area(this.config.id);
    let changed = false;
    for (const s of a.shadows || []) {
      if (s.r != null || s.symbol !== this.config.symbol || s.g !== this.config.granularity) continue;
      const r = shadowOutcome(candles, s);
      if (r != null) { s.r = r; changed = true; }
    }
    if (changed) this.store.save();
  }

  onTick({ quote, pip_size }) {
    this.prices.push(quote); if (this.prices.length > 300) this.prices.shift();
    if (this.busy || this.prices.length < this.strategy.warmup) return;
    const sig = this.strategy.signal(this.prices, { pipSize: pip_size ?? 2 });
    if (sig) this.trade({ ...sig, duration: this.strategy.duration, durationUnit: this.strategy.durationUnit }, quote, { source: 'strategy' }).catch((e) => this.log('trade error: ' + e.message));
  }

  async trade(sig, entry, meta = { source: 'strategy' }) {
    if (this.busy) return;
    const cfg = this.config;
    if (this.gate.open >= (cfg.maxOpenPositions ?? 3)) { this.status = { ...this.status, state: 'skipped', reason: `already ${this.gate.open} open positions (max ${cfg.maxOpenPositions ?? 3})` }; return; }
    this.busy = true; this.gate.open++;
    const id = `${cfg.id}-${cfg.symbol}-${Date.now()}`;
    let intentOpen = false;
    try {
      const balance = await this.balance();
      const pre = this.gate.check({ symbol: cfg.symbol, side: 'buy', notional: Math.max(cfg.minStake, 0.01), brokerIsLive: this.client.isLive }, balance);
      if (!pre.ok) { this.status = { ...this.status, state: 'blocked', reason: pre.reason }; return; }
      const cap = Math.min(this.gate.orderCap(), floor2(balance * (cfg.maxExposurePct ?? 25) / 100));
      let order;
      if (this.mode === 'multiplier') {
        order = sizeMultiplier({ risk: pre.stake, entry, stopDistance: sig.stopDistance, rr: sig.rr, multipliers: this.multipliers, cap, minStake: cfg.minStake });
        if (order.skip) { this.status = { ...this.status, state: 'skipped', reason: order.skip }; this.store.audit('deriv-skip', { bot: this.name, reason: order.skip }); return; }
      } else {
        const stake = floor2(Math.min(pre.stake, cap));
        if (stake < cfg.minStake) { this.status = { ...this.status, state: 'skipped', reason: 'stake below the broker minimum' }; return; }
        order = { stake };
      }
      const chk = this.gate.check({ symbol: cfg.symbol, side: 'buy', notional: order.stake, brokerIsLive: this.client.isLive }, balance);
      if (!chk.ok) { this.status = { ...this.status, state: 'blocked', reason: chk.reason }; return; }

      const prop = await this.client.proposal({ type: sig.type, amount: order.stake, symbol: cfg.symbol, currency: this.account?.currency || cfg.currency, duration: sig.duration, durationUnit: sig.durationUnit, multiplier: order.multiplier, stopLoss: order.stopLoss, takeProfit: order.takeProfit });
      if (prop.ask > order.stake + 1e-9) throw Object.assign(new Error(`Broker ask ${prop.ask} is above the approved stake ${order.stake}; not buying.`), { orderRejected: true });
      this.store.journalIntent({ id, area: cfg.id, bot: this.name, symbol: cfg.symbol, side: 'buy', type: sig.type, stake: prop.ask, live: this.gate.live, reason: sig.reason });
      intentOpen = true;
      this.allowedBuy = prop.id;
      const position = { id, bot: this.name, symbol: cfg.symbol, side: sig.type === 'MULTDOWN' || sig.type === 'PUT' ? 'sell' : 'buy', contract: sig.type, stake: prop.ask, multiplier: order.multiplier ?? null,
        stopLoss: order.stopLoss ?? null, takeProfit: order.takeProfit ?? null, entry: Number.isFinite(prop.spot) ? prop.spot : entry,
        stopPrice: prop.stopLoss?.price ?? null, targetPrice: prop.takeProfit?.price ?? null, openedAt: new Date().toISOString(),
        closeBy: this.mode === 'multiplier' ? new Date(Date.now() + (sig.holdBars || 24) * cfg.granularity * 1000).toISOString() : null,
        source: meta.source || 'strategy', decisionId: meta.decisionId || null, reason: sig.reason, live: this.gate.live };
      this.position = position;
      this.status = { ...this.status, state: 'in-trade', position };
      this.store.audit('deriv-buy', position);
      const hold = (sig.holdBars || 24) * cfg.granularity * 1000;
      const res = await this.client.buyAndSettle({ proposalId: prop.id, maxPrice: prop.ask }, { sellAfterMs: this.mode === 'multiplier' ? hold : null });
      this.allowedBuy = null;
      this.store.journalResult(id, { ok: true, contractId: res.contractId, profit: res.profit });
      intentOpen = false;
      this.gate.risk.record(round2(res.profit));
      this.gate.persist();
      const risk = order.stopLoss || order.stake;
      this.store.audit('deriv-settled', { id, bot: this.name, symbol: cfg.symbol, contractId: res.contractId, profit: res.profit, risk, r: risk ? round2(res.profit / risk) : null,
        entry: Number.isFinite(res.entrySpot) ? res.entrySpot : this.position?.entry ?? null, exit: Number.isFinite(res.exitSpot) ? res.exitSpot : null, source: meta.source || 'strategy', live: this.gate.live });
      this.position = null;
      this.status = { ...this.status, state: 'watching', position: null, lastResult: res.profit };
    } catch (e) {
      this.allowedBuy = null;
      if (!intentOpen) this.position = null;
      if (intentOpen && e.orderRejected) { this.store.journalResult(id, { ok: false, error: e.message }); intentOpen = false; }
      this.store.audit('deriv-error', { bot: this.name, error: e.message, uncertain: intentOpen });
      if (intentOpen) this.gate.kill(`Uncertain order outcome on ${this.name}; check the Deriv statement, then quantgent reconcile --ack.`);
      this.status = { ...this.status, state: 'error', error: e.message };
    } finally { this.busy = false; this.gate.open--; }
  }
}

/**
 * Size a multiplier so that hitting the stop loses `risk` (account currency).
 * loss at stop = stake x multiplier x stopDistance / entry. Use the smallest multiplier whose stake fits the cap.
 * Deriv requires the stop-loss to be no larger than the stake, i.e. multiplier x stopDistance/entry <= 1.
 */
export function sizeMultiplier({ risk, entry, stopDistance, rr, multipliers, cap, minStake = 1 }) {
  const stopFrac = stopDistance / entry;
  if (!(stopFrac > 0) || !(risk > 0)) return { skip: 'no risk budget or no stop' };
  const feasible = [...multipliers].filter((m) => m * stopFrac <= 1).sort((a, b) => a - b);
  if (!feasible.length) return { skip: `The stop (${(stopFrac * 100).toFixed(2)}% away) is wider than Deriv allows at x${Math.min(...multipliers)}: it would be stopped out first.` };
  const build = (stake, m) => {
    if (stake < minStake) return { skip: `Stake ${stake} is under the broker minimum ${minStake}; raise the risk per trade or the cap.` };
    const stopLoss = floor2(Math.min(stake, stake * m * stopFrac));
    if (stopLoss <= 0) return { skip: 'stop-loss rounds to zero' };
    return { stake, multiplier: m, stopLoss, takeProfit: rr ? floor2(rr * stopLoss) : undefined };
  };
  for (const m of feasible) {
    const stake = floor2(risk / (m * stopFrac)); // loss at the stop == risk
    if (stake <= cap) return build(stake, m);
  }
  // Even the largest usable multiplier needs more stake than the cap allows: trade the cap (the loss at the stop is then below the risk budget).
  return build(floor2(cap), feasible.at(-1));
}
