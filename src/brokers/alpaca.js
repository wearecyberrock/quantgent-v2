import { sleep } from '../util.js';

/**
 * Alpaca broker for US stocks and ETFs (REST). Paper by default.
 *
 * The same code serves paper and live: `live` picks https://api.alpaca.markets instead of
 * https://paper-api.alpaca.markets and the separate live key pair. The gate refuses an order if the
 * broker's live flag does not match the area's armed state, so paper keys can never place real orders
 * and live keys can never be used while the area is disarmed.
 *
 * Entries are sent as OTO orders: a market buy with a broker-held protective stop-loss, so the stop
 * survives even if this process dies. Whole shares only (OTO legs do not support fractions).
 *
 * NOTE: written from Alpaca's public API docs and tested against a mock transport here. It has not
 * been run against a real Alpaca account from this build environment. Run `quantgent doctor`, then
 * watch a paper session, before arming.
 */
export class AlpacaBroker {
  constructor({ keyId, secret, live = false, fetch: f = globalThis.fetch, feed = 'iex', baseUrl, dataUrl } = {}) {
    if (!keyId || !secret) throw new Error(live ? 'ALPACA_LIVE_KEY_ID / ALPACA_LIVE_SECRET are not set.' : 'ALPACA_KEY_ID / ALPACA_SECRET are not set.');
    Object.assign(this, { keyId, secret, isLive: !!live, feed, fetch: f });
    this.base = baseUrl || (live ? 'https://api.alpaca.markets' : 'https://paper-api.alpaca.markets');
    this.data = dataUrl || 'https://data.alpaca.markets';
  }
  describe() { return { broker: 'alpaca', live: this.isLive, endpoint: this.base }; }

  async req(base, method, path, { query, body } = {}) {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await this.fetch(url, { method, headers: { 'APCA-API-KEY-ID': this.keyId, 'APCA-API-SECRET-KEY': this.secret, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
      } catch (e) { if (method !== 'GET' || attempt === 2) throw new Error(`Alpaca connection failed: ${e.message}`); await sleep(500 * (attempt + 1)); continue; }
      if (res.status === 429 && method === 'GET') { await sleep(1000 * (attempt + 1)); continue; }
      break;
    }
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) throw Object.assign(new Error(`Alpaca ${method} ${path} failed (HTTP ${res.status}): ${json?.message || text.slice(0, 120)}`), { status: res.status, body: json });
    return json;
  }

  async account() {
    const a = await this.req(this.base, 'GET', '/v2/account');
    if (a.trading_blocked || a.account_blocked) throw new Error('Alpaca account is blocked for trading.');
    return { id: a.id, status: a.status, currency: a.currency, equity: Number(a.equity), cash: Number(a.cash), buyingPower: Number(a.buying_power), daytradeCount: a.daytrade_count, isLive: this.isLive };
  }
  async positions() {
    return (await this.req(this.base, 'GET', '/v2/positions')).map((p) => ({ symbol: p.symbol, qty: Number(p.qty), avgEntry: Number(p.avg_entry_price), marketValue: Number(p.market_value), unrealizedPl: Number(p.unrealized_pl), side: p.side }));
  }
  async clock() {
    const c = await this.req(this.base, 'GET', '/v2/clock');
    return { isOpen: !!c.is_open, nextOpen: c.next_open, nextClose: c.next_close, timestamp: c.timestamp };
  }
  async marketOpen() { return (await this.clock()).isOpen; }
  async openOrders(symbol) { return this.req(this.base, 'GET', '/v2/orders', { query: { status: 'open', symbols: symbol, nested: 'true' } }); }
  async getByClientId(clientOrderId) {
    try { return await this.req(this.base, 'GET', '/v2/orders:by_client_order_id', { query: { client_order_id: clientOrderId } }); }
    catch (e) { if (e.status === 404) return null; throw e; }
  }

  /** Daily bars, oldest first, split- and dividend-adjusted. */
  async dailyBars(symbol, { limit = 400 } = {}) {
    const start = new Date(Date.now() - Math.ceil(limit * 1.6) * 86400_000).toISOString().slice(0, 10);
    const bars = [];
    let token;
    do {
      const r = await this.req(this.data, 'GET', `/v2/stocks/${encodeURIComponent(symbol)}/bars`, { query: { timeframe: '1Day', start, limit: 1000, adjustment: 'all', feed: this.feed, page_token: token } });
      for (const b of r.bars || []) bars.push({ date: b.t.slice(0, 10), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
      token = r.next_page_token;
    } while (token);
    return bars.slice(-limit);
  }
  async lastPrice(symbol) {
    const r = await this.req(this.data, 'GET', `/v2/stocks/${encodeURIComponent(symbol)}/trades/latest`, { query: { feed: this.feed } });
    return Number(r.trade.p);
  }

  /** Market buy with a broker-held protective stop (OTO), or a plain market sell. Whole shares. */
  async submit({ symbol, side, qty, stopPrice, clientOrderId }) {
    if (!Number.isInteger(qty) || qty < 1) throw new Error('Quantity must be a whole number of shares.');
    const body = { symbol, qty: String(qty), side, type: 'market', time_in_force: side === 'buy' ? 'gtc' : 'day', client_order_id: clientOrderId };
    if (side === 'buy' && stopPrice) { body.order_class = 'oto'; body.stop_loss = { stop_price: String(Math.round(stopPrice * 100) / 100) }; }
    const o = await this.req(this.base, 'POST', '/v2/orders', { body });
    return { id: o.id, clientOrderId: o.client_order_id, status: o.status, legs: (o.legs || []).map((l) => ({ id: l.id, type: l.type, status: l.status })) };
  }
  /** Cancel open orders for the symbol (including the protective stop) and then close the position. */
  async close(symbol) {
    for (const o of await this.openOrders(symbol)) { try { await this.req(this.base, 'DELETE', `/v2/orders/${o.id}`); } catch (e) { if (e.status !== 404 && e.status !== 422) throw e; } }
    try { const r = await this.req(this.base, 'DELETE', `/v2/positions/${encodeURIComponent(symbol)}`); return { id: r?.id, status: r?.status || 'submitted' }; }
    catch (e) { if (e.status === 404) return { status: 'no_position' }; throw e; }
  }
}
