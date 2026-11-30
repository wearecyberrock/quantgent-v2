import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { round2 } from '../util.js';

/**
 * Deriv API client (WebSocket + REST OTP), ported from Quantgent V1.
 *
 * Flow: personal access token + App ID -> REST /accounts (checks the account is active and is the type you
 * asked for) -> REST OTP -> official WebSocket. No legacy `authorize` message. The OTP URL is validated to be
 * Deriv's own host and the right account type before connecting, and secrets are never logged.
 * A REAL-account buy only goes out if `authorizeBuy(payload)` returns true (the gate decides).
 *
 * NOTE: written against Deriv's current REST+OTP API as used by V1. It has not been run against a live
 * account from this build environment: run `quantgent doctor` and watch a demo session first.
 */
const REST = 'https://api.derivws.com/trading/v1/options';
export const PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
const SYMBOL_RE = /^[A-Za-z0-9_]{2,24}$/;
const HISTORY_CACHE = new Map();
export const clearHistoryCache = () => HISTORY_CACHE.clear();
const num = (v) => {
  if (v == null || !['number', 'string'].includes(typeof v) || String(v).trim() === '' || !Number.isFinite(Number(v))) throw new Error('Invalid numeric broker response');
  return Number(v);
};

export class DerivClient extends EventEmitter {
  constructor({ token, appId, accountId, accountType = 'demo', authorizeBuy = () => false, fetch: fetchImpl = globalThis.fetch, url = PUBLIC_WS, wsFactory, autoReconnect = false, pingIntervalMs = 30000 } = {}) {
    super();
    if (!['demo', 'real'].includes(accountType)) throw new Error('accountType must be demo or real');
    Object.assign(this, { token, appId: appId || process.env.DERIV_APP_ID || '', accountId, accountType, authorizeBuy, fetch: fetchImpl, url, autoReconnect, pingIntervalMs });
    this.wsFactory = wsFactory || (async (u) => {
      const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
      let agent;
      if (proxy) { const { HttpsProxyAgent } = await import('https-proxy-agent'); agent = new HttpsProxyAgent(proxy); }
      return new WebSocket(u, { agent, handshakeTimeout: 15000 });
    });
    this.ws = null; this.nextReq = 1; this.pending = new Map(); this.subs = new Map();
    this.authorized = null; this.closed = false; this.reconnectMs = 1000; this.pingTimer = null;
  }
  get isLive() { return this.accountType === 'real'; }

  async rest(path, method = 'GET') {
    let res;
    try {
      res = await this.fetch(REST + path, { method, headers: { Authorization: `Bearer ${this.token}`, 'Deriv-App-ID': this.appId, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    } catch { throw new Error('Deriv REST connection unavailable'); }
    if (!res.ok) throw Object.assign(new Error(`Deriv REST request failed (HTTP ${res.status})`), { status: res.status });
    try { return (await res.json()).data; } catch { throw new Error('Invalid Deriv REST response'); }
  }

  async connect() {
    this.closed = false;
    let socketUrl = this.url;
    if (this.token) {
      if (!this.accountId || !this.appId) throw new Error('Deriv account ID and App ID are required (DERIV_ACCOUNT_ID, DERIV_APP_ID).');
      const accounts = await this.rest('/accounts');
      const account = Array.isArray(accounts) && accounts.find((a) => a.account_id === this.accountId);
      if (!account || account.account_type !== this.accountType || account.status !== 'active') throw new Error(`An active ${this.accountType} account with that ID is required.`);
      const otp = await this.rest(`/accounts/${encodeURIComponent(this.accountId)}/otp`, 'POST');
      let u; try { u = new URL(otp?.url); } catch { throw new Error('Invalid Deriv OTP URL'); }
      if (u.protocol !== 'wss:' || u.hostname !== 'api.derivws.com' || u.port || u.username || u.password || u.pathname !== `/trading/v1/options/ws/${this.accountType}` || !u.searchParams.get('otp')) throw new Error(`Deriv OTP must target the official ${this.accountType} WebSocket`);
      socketUrl = u.href;
      this.authorized = { loginid: account.account_id, currency: account.currency, balance: num(account.balance), isVirtual: this.accountType === 'demo' };
      if (this.authorized.balance < 0) throw new Error('Invalid Deriv account balance');
    }
    const ws = await this.wsFactory(socketUrl);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      let settled = false;
      const ok = () => { if (!settled) { settled = true; resolve(); } };
      const bad = (e) => { if (!settled) { settled = true; reject(e); } };
      ws.onopen = () => { this.reconnectMs = 1000; this._startPing(); this.emit('open', this.authorized); ok(); };
      ws.onmessage = (ev) => this._onMessage(ev.data);
      ws.onerror = (err) => { bad(new Error(err?.message || 'socket error')); if (this.listenerCount('error')) this.emit('error', new Error(err?.message || 'socket error')); };
      ws.onclose = () => {
        this._stopPing(); bad(new Error('Connection closed before it opened')); this.emit('close');
        for (const { reject: rj, timer } of this.pending.values()) { clearTimeout(timer); rj(new Error('Connection closed')); }
        this.pending.clear();
        if (!this.closed && this.autoReconnect) setTimeout(() => this._reconnect(), (this.reconnectMs = Math.min(this.reconnectMs * 2, 30000)));
      };
    });
    return this.authorized;
  }
  async _reconnect() { if (this.closed) return; try { await this.connect(); this.emit('reconnected'); } catch { /* onclose schedules the next try */ } }
  _startPing() {
    this._stopPing();
    if (!this.pingIntervalMs) return;
    this.pingTimer = setInterval(() => { if (this.ws?.readyState === 1) this.send({ ping: 1 }, { timeoutMs: 10000 }).catch(() => {}); }, this.pingIntervalMs);
    this.pingTimer.unref?.();
  }
  _stopPing() { if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; } }

  _onMessage(raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.req_id && this.pending.has(msg.req_id)) {
      const { resolve, reject, timer, isBuy } = this.pending.get(msg.req_id);
      this.pending.delete(msg.req_id); clearTimeout(timer);
      if (msg.error) reject(Object.assign(new Error(msg.error.message), { code: msg.error.code, orderRejected: !!isBuy && !msg.buy }));
      else resolve(msg);
    }
    const subId = msg.subscription?.id;
    if (subId && this.subs.has(subId)) this.subs.get(subId)(msg);
    if (msg.tick) this.emit('tick', { symbol: msg.tick.symbol, quote: Number(msg.tick.quote), epoch: msg.tick.epoch, pip_size: msg.tick.pip_size });
    if (msg.balance) this.emit('balance', { balance: Number(msg.balance.balance), currency: msg.balance.currency });
  }

  send(payload, { timeoutMs = 20000 } = {}) {
    return new Promise((resolve, reject) => {
      if (payload.buy && (!this.authorized || (!this.authorized.isVirtual && this.authorizeBuy(payload) !== true))) {
        return reject(Object.assign(new Error('Real purchase not authorised by the gate (not armed, or a limit changed).'), { orderRejected: true }));
      }
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('Not connected'));
      const req_id = this.nextReq++;
      const timer = setTimeout(() => { this.pending.delete(req_id); reject(new Error('Deriv request timed out')); }, timeoutMs);
      this.pending.set(req_id, { resolve, reject, timer, isBuy: !!payload.buy });
      try { this.ws.send(JSON.stringify({ ...payload, req_id })); } catch (e) { clearTimeout(timer); this.pending.delete(req_id); reject(e); }
    });
  }

  async subscribeTicks(symbol, onTick) {
    if (!SYMBOL_RE.test(symbol)) throw new Error('Invalid symbol');
    const r = await this.send({ ticks: symbol, subscribe: 1 });
    const id = r.subscription?.id;
    const handler = (m) => { if (m.tick) onTick({ quote: Number(m.tick.quote), epoch: m.tick.epoch, pip_size: m.tick.pip_size }); };
    if (id) this.subs.set(id, handler);
    if (r.tick) onTick({ quote: Number(r.tick.quote), epoch: r.tick.epoch, pip_size: r.tick.pip_size });
    return async () => { if (id) { this.subs.delete(id); try { await this.send({ forget: id }); } catch { /* closing */ } } };
  }

  async balance() {
    const r = await this.send({ balance: 1 });
    if (this.authorized && (r.balance.loginid !== this.authorized.loginid || r.balance.currency !== this.authorized.currency)) throw new Error('Broker balance account or currency does not match the verified account.');
    return { balance: num(r.balance.balance), currency: r.balance.currency, loginid: r.balance.loginid };
  }

  /**
   * Candles/ticks. Recent candle requests are shared between every bot and the GUI for a short time, and retried
   * once after a pause on a Deriv timeout or rate limit, because Deriv limits history requests per connection.
   */
  async history(symbol, opts = {}) {
    const { count = 1000, end = 'latest', style = 'ticks', granularity = 60 } = opts;
    const key = style === 'candles' && end === 'latest' ? `${symbol}|${granularity}|${count}` : null;
    const hit = key && HISTORY_CACHE.get(key);
    if (hit && Date.now() - hit.at < Math.min(60_000, granularity * 500)) return hit.promise;
    const run = async () => {
      try { return await this._history(symbol, opts); }
      catch (e) { if (!/timed out|rate limit/i.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 4000)); return this._history(symbol, opts); }
    };
    const promise = run();
    if (key) { HISTORY_CACHE.set(key, { at: Date.now(), promise }); promise.catch(() => HISTORY_CACHE.delete(key)); }
    return promise;
  }

  async _history(symbol, { count = 1000, end = 'latest', style = 'ticks', granularity = 60 } = {}) {
    if (!SYMBOL_RE.test(symbol) || !Number.isInteger(count) || count < 2 || count > 5000 || !['ticks', 'candles'].includes(style)) throw new Error('Invalid historical data request.');
    const payload = { ticks_history: symbol, count, end, style, adjust_start_time: 1 };
    if (style === 'candles') {
      if (![60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400].includes(granularity)) throw new Error('Unsupported candle timeframe.');
      payload.granularity = granularity;
    }
    const r = await this.send(payload);
    if (style === 'candles') return (r.candles || []).map((c) => ({ time: Number(c.epoch), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) }));
    const prices = r.history?.prices?.map(Number), times = r.history?.times?.map(Number);
    if (!prices || !times || prices.length !== times.length || prices.some((p) => !Number.isFinite(p) || p <= 0)) throw new Error('Broker returned invalid tick history.');
    return { prices, times, pipSize: Number.isInteger(r.pip_size) ? r.pip_size : null };
  }

  /** Is this market open and tradable for this account right now? */
  async marketOpen(symbol) {
    const active = await this.send({ active_symbols: 'brief' }, { timeoutMs: 5000 });
    const m = active.active_symbols?.find((s) => s.underlying_symbol === symbol);
    return !!m && (m.exchange_is_open === 1 || m.exchange_is_open === true) && (m.is_trading_suspended === 0 || m.is_trading_suspended === false);
  }
  async statement(limit = 100) { return (await this.send({ statement: 1, limit, description: 1 })).statement?.transactions || []; }
  async portfolio() { return (await this.send({ portfolio: 1 })).portfolio?.contracts || []; }

  /** Price a contract. Multipliers need `multiplier` and a stop-loss no larger than the stake; we never send one without a stop-loss. */
  async proposal({ type, amount, symbol, duration = 5, durationUnit = 't', barrier, currency = 'USD', multiplier, stopLoss, takeProfit }) {
    if (!SYMBOL_RE.test(symbol)) throw new Error('Unsupported market');
    const isMult = type === 'MULTUP' || type === 'MULTDOWN';
    const payload = { proposal: 1, amount, basis: 'stake', contract_type: type, currency, underlying_symbol: symbol };
    if (isMult) {
      if (!Number.isFinite(multiplier) || multiplier <= 0) throw new Error('A multiplier contract needs a multiplier');
      if (!Number.isFinite(stopLoss) || stopLoss <= 0 || stopLoss > amount + 1e-9) throw new Error('A multiplier contract needs a stop-loss no larger than the stake');
      payload.multiplier = multiplier;
      payload.limit_order = { stop_loss: round2(stopLoss), ...(Number.isFinite(takeProfit) && takeProfit > 0 ? { take_profit: round2(takeProfit) } : {}) };
    } else { payload.duration = duration; payload.duration_unit = durationUnit; }
    if (barrier !== undefined) payload.barrier = String(barrier);
    const r = await this.send(payload);
    const out = { id: r.proposal.id, ask: num(r.proposal.ask_price), spot: Number(r.proposal.spot) };
    if (isMult) {
      const lo = r.proposal.limit_order || {};
      out.payout = null; out.commission = Number(r.proposal.commission) || 0;
      out.stopLoss = lo.stop_loss ? { amount: Math.abs(num(lo.stop_loss.order_amount)), price: Number(lo.stop_loss.value) } : null;
      out.takeProfit = lo.take_profit ? { amount: num(lo.take_profit.order_amount), price: Number(lo.take_profit.value) } : null;
      if (!out.stopLoss) throw new Error('Broker did not confirm the stop-loss; not buying');
    } else out.payout = num(r.proposal.payout);
    return out;
  }
  async sell(contractId) {
    if (!/^\d{1,30}$/.test(String(contractId))) throw new Error('Invalid contract ID');
    const r = await this.send({ sell: Number(contractId), price: 0 });
    return { soldFor: Number(r.sell?.sold_for), transactionId: r.sell?.transaction_id };
  }

  /** Buy a priced proposal; resolves when the contract SETTLES, with the real profit. sellAfterMs closes a no-expiry contract (multiplier) at market. */
  async buyAndSettle({ proposalId, maxPrice }, { timeoutMs = 120000, sellAfterMs = null } = {}) {
    if (sellAfterMs) timeoutMs = Math.max(timeoutMs, sellAfterMs + 600000);
    const r = await this.send({ buy: proposalId, price: maxPrice });
    const contractId = r.buy.contract_id;
    if (!/^\d{1,30}$/.test(String(contractId))) throw new Error('Invalid purchased contract ID; reconcile the submitted order');
    const buyPrice = num(r.buy.buy_price);
    if (buyPrice <= 0 || buyPrice > maxPrice + 1e-9) throw new Error('Purchased price exceeds the authorised maximum; reconcile the order');
    const bought = { contractId, buyPrice, payout: Number(r.buy.payout), transactionId: r.buy.transaction_id };
    this.emit('bought', bought);
    let exitTimer = null, subId;
    const settled = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { clearTimeout(exitTimer); if (subId) this.subs.delete(subId); reject(new Error('Contract settle timed out')); }, timeoutMs);
      if (sellAfterMs) exitTimer = setTimeout(() => { this.sell(contractId).catch((e) => this.emit('sell-failed', { contractId, message: e.message })); }, sellAfterMs);
      this.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 }).then((resp) => {
        subId = resp.subscription?.id;
        const handler = (m) => {
          const c = m.proposal_open_contract; if (!c) return;
          if (c.is_sold === 1 || (c.is_expired === 1 && c.status !== 'open')) {
            clearTimeout(timer); clearTimeout(exitTimer);
            if (subId) { this.subs.delete(subId); this.send({ forget: subId }).catch(() => {}); }
            let profit;
            try { profit = num(c.profit); if (String(c.contract_id) !== String(contractId)) throw new Error('mismatch'); } catch { return reject(new Error('Invalid settlement; reconcile the submitted contract')); }
            resolve({ profit, status: c.status, entrySpot: Number(c.entry_spot), exitSpot: Number(c.exit_spot) });
          }
        };
        if (subId) this.subs.set(subId, handler);
        if (resp.proposal_open_contract) handler(resp);
      }).catch((e) => { clearTimeout(timer); clearTimeout(exitTimer); reject(e); });
    });
    this.emit('settled', settled);
    return { ...bought, ...settled };
  }

  close() { this.closed = true; this._stopPing(); try { this.ws?.close(); } catch { /* already closed */ } }
}
