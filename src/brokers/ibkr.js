import https from 'node:https';
import { inSession } from '../areas.js';

/**
 * Interactive Brokers through the Client Portal Web API gateway. IBKR accepts residents of most countries,
 * including Jamaica, which is why it is the default US broker here (Alpaca is the option for US residents).
 *
 * Setup: download IBKR's "Client Portal Gateway", run it (bin/run.sh root/conf.yaml), open https://localhost:5000
 * and log in with your IBKR username. The gateway then serves this API on https://localhost:5000/v1/api with a
 * self-signed certificate. Log in with your PAPER username for paper trading (account IDs start with "DU") and
 * your normal username for real money. IBKR asks you to log in again about once a day.
 *
 * NOTE: written from IBKR's Client Portal API docs and tested here against a mock gateway only. It has not been
 * run against a real IBKR account from this build environment. US historical data through the API can need an
 * IBKR market-data subscription.
 */
export class IbkrBroker {
  constructor({ baseUrl = process.env.IBKR_GATEWAY_URL || 'https://localhost:5000/v1/api', accountId = process.env.IBKR_ACCOUNT_ID || null, request = null, session = { open: '09:30', close: '16:00' } } = {}) {
    Object.assign(this, { baseUrl, accountId, session });
    this.request = request || ((method, url, body) => httpsJson(method, url, body));
    this.conids = new Map();
    this.isLive = undefined; // known after account(): DU... = paper, U... = real
  }
  describe() { return { broker: 'ibkr', live: this.isLive, endpoint: this.baseUrl, account: this.accountId }; }

  async call(method, path, body) {
    const r = await this.request(method, this.baseUrl + path, body);
    if (r.status === 401) throw Object.assign(new Error('IBKR gateway is not logged in. Open https://localhost:5000 and log in.'), { status: 401 });
    if (r.status >= 400) throw Object.assign(new Error(`IBKR ${method} ${path} failed (HTTP ${r.status}): ${typeof r.body === 'string' ? r.body.slice(0, 120) : JSON.stringify(r.body).slice(0, 160)}`), { status: r.status });
    return r.body;
  }

  async ensure() {
    const st = await this.call('GET', '/iserver/auth/status');
    if (!st?.authenticated) throw new Error('IBKR gateway session is not authenticated. Log in at https://localhost:5000.');
    if (!this.accountId) {
      const a = await this.call('GET', '/iserver/accounts');
      this.accountId = a.selectedAccount || a.accounts?.[0];
      if (!this.accountId) throw new Error('IBKR returned no account.');
    }
    this.isLive = !/^D/i.test(this.accountId);
    return this.accountId;
  }

  async account() {
    const id = await this.ensure();
    const s = await this.call('GET', `/portfolio/${id}/summary`);
    const v = (k) => Number(s?.[k]?.amount ?? NaN);
    return { id, currency: s?.netliquidation?.currency || 'USD', equity: v('netliquidation'), cash: v('availablefunds') || v('totalcashvalue'), isLive: this.isLive };
  }
  async positions() {
    const id = await this.ensure();
    const rows = await this.call('GET', `/portfolio/${id}/positions/0`);
    return (rows || []).filter((p) => p.position).map((p) => ({ symbol: p.ticker || p.contractDesc, conid: p.conid, qty: Number(p.position), avgEntry: Number(p.avgCost), marketValue: Number(p.mktValue), side: p.position > 0 ? 'long' : 'short' }));
  }
  async marketOpen(now = Date.now()) { return inSession('America/New_York', this.session, now); }

  async conid(symbol) {
    if (this.conids.has(symbol)) return this.conids.get(symbol);
    const r = await this.call('GET', `/iserver/secdef/search?symbol=${encodeURIComponent(symbol)}&secType=STK`);
    const hit = (r || []).find((x) => (x.symbol || '').toUpperCase() === symbol.toUpperCase() && /NYSE|NASDAQ|ARCA|AMEX|BATS|US/i.test(x.description || x.companyHeader || '')) || (r || [])[0];
    if (!hit?.conid) throw new Error(`IBKR has no US stock called ${symbol}.`);
    const id = Number(hit.conid);
    this.conids.set(symbol, id);
    return id;
  }

  /** Daily bars, oldest first. */
  async dailyBars(symbol, { limit = 400 } = {}) {
    await this.ensure();
    const conid = await this.conid(symbol);
    const years = Math.min(15, Math.max(1, Math.ceil(limit / 250)));
    const r = await this.call('GET', `/iserver/marketdata/history?conid=${conid}&period=${years}y&bar=1d&outsideRth=false`);
    const bars = (r?.data || []).map((b) => ({ date: new Date(b.t).toISOString().slice(0, 10), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v || 0 }));
    return bars.slice(-limit);
  }
  async lastPrice(symbol) { const b = await this.dailyBars(symbol, { limit: 2 }); return b.at(-1).close; }

  /** Place an order and answer IBKR's "are you sure?" questions (automatic trading cannot click through them). */
  async placeOrders(orders) {
    const id = await this.ensure();
    let r = await this.call('POST', `/iserver/account/${id}/orders`, { orders });
    for (let i = 0; i < 6 && Array.isArray(r) && r[0]?.id && !r[0]?.order_id; i++) {
      r = await this.call('POST', `/iserver/reply/${r[0].id}`, { confirmed: true });
    }
    const placed = Array.isArray(r) ? r.find((x) => x.order_id) : null;
    if (!placed) throw Object.assign(new Error(`IBKR did not accept the order: ${JSON.stringify(r).slice(0, 200)}`), { status: 400 });
    return placed;
  }

  async submit({ symbol, side, qty, stopPrice, clientOrderId }) {
    if (!Number.isInteger(qty) || qty < 1) throw new Error('Quantity must be a whole number of shares.');
    const conid = await this.conid(symbol);
    const parent = { conid, orderType: 'MKT', side: side.toUpperCase(), quantity: qty, tif: 'DAY', cOID: clientOrderId };
    const orders = [parent];
    if (side === 'buy' && stopPrice) orders.push({ conid, orderType: 'STP', side: 'SELL', price: Math.round(stopPrice * 100) / 100, quantity: qty, tif: 'GTC', parentId: clientOrderId, cOID: `${clientOrderId}-stop` });
    const p = await this.placeOrders(orders);
    return { id: String(p.order_id), clientOrderId, status: p.order_status || 'submitted' };
  }

  async openOrders(symbol) {
    await this.ensure();
    const r = await this.call('GET', '/iserver/account/orders');
    return (r?.orders || []).filter((o) => (!symbol || o.ticker === symbol) && !/Filled|Cancelled|Inactive/i.test(o.status || ''));
  }
  async close(symbol) {
    const id = await this.ensure();
    for (const o of await this.openOrders(symbol)) { try { await this.call('DELETE', `/iserver/account/${id}/order/${o.orderId}`); } catch (e) { if (e.status !== 404) throw e; } }
    const pos = (await this.positions()).find((p) => p.symbol === symbol && p.qty > 0);
    if (!pos) return { status: 'no_position' };
    return this.submit({ symbol, side: 'sell', qty: pos.qty, clientOrderId: `close-${symbol}-${Date.now()}` });
  }
  async getByClientId(cOID) {
    await this.ensure();
    const r = await this.call('GET', '/iserver/account/orders');
    const o = (r?.orders || []).find((x) => x.order_ref === cOID);
    return o ? { id: String(o.orderId), status: o.status } : null;
  }
  /** IBKR closes idle gateway sessions; call this every few minutes. */
  async keepAlive() { try { await this.call('POST', '/tickle'); } catch { /* reported by the next call */ } }
}

/** JSON over HTTPS. The gateway on localhost uses a self-signed certificate, so only there is it accepted. */
function httpsJson(method, url, body) {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(u, { method, rejectUnauthorized: !local, headers: { 'content-type': 'application/json', 'user-agent': 'quantgent', ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) }, timeout: 20000 }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let j = s; try { j = s ? JSON.parse(s) : null; } catch { /* text */ } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('IBKR gateway timed out')));
    req.on('error', (e) => reject(new Error(`Cannot reach the IBKR gateway at ${u.origin} (${e.message}). Is it running and logged in?`)));
    if (data) req.write(data);
    req.end();
  });
}
