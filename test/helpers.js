import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A fresh, empty Quantgent home for one test file. */
export function tmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-'));
  process.env.QUANTGENT_HOME = dir;
  delete process.env.QUANTGENT_ARM_SECRET;
  return dir;
}

/** Daily bars with a steady drift (up or down) plus a small deterministic wobble. */
export function makeBars(n, { start = 100, drift = 0.0006, wobble = 0.004, from = '2020-01-01' } = {}) {
  const bars = [];
  let price = start, t = Date.parse(from + 'T00:00:00Z');
  for (let i = 0; i < n; i++) {
    const w = Math.sin(i * 1.7) * wobble + Math.cos(i * 0.31) * wobble;
    const open = price, close = price * (1 + drift + w);
    bars.push({ date: new Date(t).toISOString().slice(0, 10), open, high: Math.max(open, close) * 1.003, low: Math.min(open, close) * 0.997, close, volume: 1000 });
    price = close; t += 86400_000;
    while ([0, 6].includes(new Date(t).getUTCDay())) t += 86400_000;
  }
  return bars;
}

/** Bars whose LAST date is `endDate` (a weekday), going back n weekdays. */
export function barsEndingAt(endDate, n, opts = {}) {
  const bars = makeBars(n, opts);
  let t = Date.parse(endDate + 'T00:00:00Z');
  for (let i = bars.length - 1; i >= 0; i--) {
    bars[i].date = new Date(t).toISOString().slice(0, 10);
    t -= 86400_000;
    while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86400_000;
  }
  return bars;
}

/** A fake Alpaca. Records every request; `handlers` can override a route. */
export function fakeAlpaca({ bars = {}, positions = [], open = true, equity = 100000, cash = 100000, price = 500, handlers = {}, failPost = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method || 'GET', key = `${method} ${u.pathname}`;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, host: u.host, path: u.pathname, query: Object.fromEntries(u.searchParams), body, headers: init.headers });
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (handlers[key]) return handlers[key]({ u, body, json });
    if (key === 'GET /v2/account') return json({ id: 'acct', status: 'ACTIVE', currency: 'USD', equity: String(equity), cash: String(cash), buying_power: String(cash) });
    if (key === 'GET /v2/positions') return json(positions.map((p) => ({ symbol: p.symbol, qty: String(p.qty), avg_entry_price: '100', market_value: String(p.qty * 100), unrealized_pl: '0', side: 'long' })));
    if (key === 'GET /v2/clock') return json({ is_open: open, next_open: 'x', next_close: 'y', timestamp: 'z' });
    if (key === 'POST /v2/orders') { if (failPost) throw new Error('socket hang up'); return json({ id: 'ord-' + calls.length, client_order_id: body.client_order_id, status: 'accepted', legs: body.order_class ? [{ id: 'leg', type: 'stop', status: 'held' }] : [] }); }
    if (key === 'GET /v2/orders') return json([]);
    if (key === 'GET /v2/orders:by_client_order_id') return json({ message: 'not found' }, 404);
    if (u.pathname.startsWith('/v2/positions/') && method === 'DELETE') return json({ id: 'close-1', status: 'accepted' });
    let m = /^\/v2\/stocks\/([A-Z]+)\/bars$/.exec(u.pathname);
    if (m) return json({ bars: (bars[m[1]] || []).map((b) => ({ t: b.date + 'T04:00:00Z', o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume })), next_page_token: null });
    m = /^\/v2\/stocks\/([A-Z]+)\/trades\/latest$/.exec(u.pathname);
    if (m) return json({ trade: { p: price } });
    return json({ message: 'unhandled ' + key }, 404);
  };
  return { fetch, calls };
}
