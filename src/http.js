import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { homePath } from './home.js';
import { writeAtomic } from './util.js';
import { createArm, disarm } from './arm.js';
import { currentSignal } from './signals.js';
import { sp500Report } from './backtest/monthly.js';
import { buildChart } from './chart/pipeline.js';
import { aiRead } from './chart/ai.js';
import { aiSettings, listModels, askJSON, PROVIDERS } from './ai/providers.js';
import { scorecard, COPILOT_MODES } from './ai/copilot.js';
import { keyStatus, setKeys, updateConfig } from './settings.js';
import { z } from 'zod/v4';

const LWC = fs.readFileSync(new URL('../node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js', import.meta.url), 'utf8');

/** Bot activity for one market as chart markers. */
function tradeMarks(store, symbol) {
  const kinds = new Set(['order', 'deriv-buy', 'deriv-settled', 'stop-hit', 'ticket-filled']);
  return store.tail(2000).filter((e) => e.symbol === symbol && kinds.has(e.type)).map((e) => ({
    time: Math.floor(Date.parse(e.t) / 1000), kind: e.type, live: !!e.live,
    side: e.type === 'deriv-buy' ? (e.contract === 'MULTDOWN' ? 'sell' : 'buy') : e.side || null,
    text: e.type === 'deriv-settled' ? `${e.profit >= 0 ? '+' : ''}${e.profit}` : e.type === 'deriv-buy' ? `stake ${e.stake}` : `${e.side || ''} ${e.qty || ''}`.trim(),
  }));
}

/**
 * Local control API and a small status page. Two bearer tokens:
 *   agent token  (QUANTGENT_API_TOKEN or <home>/api.token)   read status, start/stop areas, kill switch
 *   admin token  (QUANTGENT_ADMIN_TOKEN or <home>/admin.token) clear a kill switch, confirm JSE tickets
 * Switching to real money needs the ADMIN token (the GUI's "Go live" button); agents only ever get the agent token.
 * Binds to 127.0.0.1 by default. Put it behind HTTPS (nginx/Caddy) before exposing it.
 */
export function loadToken(kind) {
  const env = kind === 'admin' ? process.env.QUANTGENT_ADMIN_TOKEN : process.env.QUANTGENT_API_TOKEN;
  if (env) return env;
  const file = homePath(kind === 'admin' ? 'admin.token' : 'api.token');
  if (!fs.existsSync(file)) writeAtomic(file, crypto.randomBytes(24).toString('hex'));
  return fs.readFileSync(file, 'utf8').trim();
}
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const PAGE = fs.readFileSync(new URL('./ui/index.html', import.meta.url), 'utf8');

let spxCache = null;
export function createServer(sup, { agentToken = loadToken('agent'), adminToken = loadToken('admin') } = {}) {
  const send = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); };
  const body = (req) => new Promise((resolve, reject) => {
    let n = 0, over = false; const chunks = [];
    req.on('data', (c) => { n += c.length; if (over) return; if (n > 65536) { over = true; chunks.length = 0; reject(new Error('Body too large')); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });
  return http.createServer(async (req, res) => {
    let g;
    try {
      const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
      if (m === 'GET' && p === '/vendor/lightweight-charts.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' }); return res.end(LWC); }
      if (m === 'GET' && (p === '/' || p === '/index.html')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self' 'unsafe-inline'", 'cache-control': 'no-store' }); return res.end(PAGE); }
      if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      const isAdmin = same(bearer, adminToken), isAgent = isAdmin || same(bearer, agentToken);
      if (!isAgent) return send(res, 401, { error: 'unauthorised' });
      if (m === 'GET' && p === '/api/status') return send(res, 200, { areas: sup.status(), admin: isAdmin });
      if (m === 'GET' && p === '/api/areas') return send(res, 200, { areas: Object.values(sup.areas).map((a) => ({ id: a.id, label: a.label, kind: a.kind, broker: a.broker || 'deriv', strategy: a.strategy, currency: a.currency, symbols: a.symbols || null, bots: a.bots || null, why: a.why || '', enabled: a.enabled })) });
      if (m === 'GET' && (g = /^\/api\/signal\/([a-z_]+)$/.exec(p))) return send(res, 200, await currentSignal(sup.areas, g[1], url.searchParams.get('symbol') || undefined));
      if (m === 'GET' && (g = /^\/api\/chart\/([a-z_]+)$/.exec(p))) {
        const c = await buildChart(sup.areas, g[1], { symbol: url.searchParams.get('symbol') || undefined, tf: url.searchParams.get('tf') || undefined });
        return send(res, 200, { ...c, trades: tradeMarks(sup.store, c.symbol) });
      }
      if (m === 'POST' && (g = /^\/api\/chart\/([a-z_]+)\/ai$/.exec(p))) {
        const b = await body(req);
        const c = await buildChart(sup.areas, g[1], { symbol: b.symbol || undefined, tf: b.tf || undefined });
        return send(res, 200, await aiRead(c, { force: !!b.force, deps: sup.aiDeps }));
      }
      if (m === 'GET' && (g = /^\/api\/account\/([a-z_]+)$/.exec(p))) return send(res, 200, await sup.account(g[1]));
      if (m === 'GET' && p === '/api/copilot') {
        const d = sup.areas.deriv || {};
        return send(res, 200, { mode: d.copilot?.mode || 'off', provider: d.copilot?.provider || aiSettings().provider, model: d.copilot?.model || aiSettings().model, modes: COPILOT_MODES,
          score: scorecard(sup.store.tail(5000), sup.store.area('deriv').shadows || []), recent: sup.store.tail(3000).filter((e) => e.type === 'ai-decision' || e.type === 'ai-error').slice(-20).reverse() });
      }
      if (m === 'GET' && p === '/api/settings') return send(res, 200, { ai: aiSettings(), providers: PROVIDERS, copilot: sup.areas.deriv?.copilot || { mode: 'off' }, modes: COPILOT_MODES, keys: keyStatus(), admin: isAdmin });
      if (m === 'GET' && p === '/api/ai/models') return send(res, 200, { models: await listModels(url.searchParams.get('provider') || aiSettings().provider).catch((e) => { throw new Error(e.message); }) });
      if (m === 'POST' && p === '/api/settings') {
        if (!isAdmin) return send(res, 403, { error: 'admin token required to change settings' });
        const b = await body(req);
        if (b.keys) setKeys(b.keys);
        const patch = {};
        if (b.ai) { if (b.ai.provider && !PROVIDERS.includes(b.ai.provider)) throw new Error('unknown AI provider'); patch.ai = { provider: b.ai.provider, model: b.ai.model ?? '' }; }
        if (b.copilot) {
          if (b.copilot.mode && !COPILOT_MODES.includes(b.copilot.mode)) throw new Error('unknown co-pilot mode');
          const c = { mode: b.copilot.mode, onError: b.copilot.onError === 'skip' ? 'skip' : 'trade', provider: b.copilot.provider || null, model: b.copilot.model || null };
          patch.areas = { deriv: { copilot: c } };
          if (sup.areas.deriv) sup.areas.deriv.copilot = Object.assign(sup.areas.deriv.copilot || {}, c); // running bots read this live
        }
        if (Object.keys(patch).length) updateConfig(patch);
        sup.store.audit('settings-changed', { keys: Object.keys(b.keys || {}), ai: !!b.ai, copilot: b.copilot?.mode || null });
        return send(res, 200, { ok: true, ai: aiSettings(), copilot: sup.areas.deriv?.copilot, keys: keyStatus() });
      }
      if (m === 'POST' && p === '/api/ai/test') {
        if (!isAdmin) return send(res, 403, { error: 'admin token required' });
        const b = await body(req);
        try { const r = await askJSON({ system: 'You are a connection test.', user: 'Reply with ok true and the name of the model you are.', schema: z.object({ ok: z.boolean(), model: z.string() }), provider: b.provider, model: b.model, deps: sup.aiDeps }); return send(res, 200, { ok: true, provider: r.provider, model: r.model, said: r.data.model }); }
        catch (e) { return send(res, 200, { ok: false, error: e.message }); }
      }
      if (m === 'GET' && p === '/api/research/us_market') { if (!spxCache || Date.now() - spxCache.at > 86400_000) spxCache = { at: Date.now(), r: await sp500Report() }; return send(res, 200, spxCache.r); }
      if (m === 'GET' && p === '/api/audit') return send(res, 200, { events: sup.store.tail(Math.min(Number(url.searchParams.get('limit')) || 50, 500)) });
      if (m === 'GET' && p === '/api/tickets') return send(res, 200, { tickets: sup.tickets() });
      if (m === 'POST' && (g = /^\/api\/areas\/([a-z_]+)\/(start|stop)$/.exec(p))) return send(res, 200, g[2] === 'start' ? await sup.start(g[1]) : await sup.stop(g[1]));
      if (m === 'POST' && p === '/api/kill') { const b = await body(req); return send(res, 200, { areas: sup.kill(b.area || null, b.reason || 'api') }); }
      // Admin-only: these loosen or bookkeep, so the agent token is not enough.
      if (m === 'POST' && p === '/api/live') {
        if (!isAdmin) return send(res, 403, { error: 'admin token required to switch real money' });
        const b = await body(req);
        if (!sup.areas[b.area]) return send(res, 400, { error: 'unknown area' });
        if (b.on === true) { createArm(b.area, { maxOrderNotional: b.maxOrder ?? null, maxDailyLoss: b.maxDailyLoss ?? null, hours: b.hours ?? null, account: 'set from the GUI' }); sup.store.audit('live-on', { area: b.area, via: 'gui' }); }
        else { disarm(b.area); sup.store.audit('live-off', { area: b.area, via: 'gui' }); }
        return send(res, 200, sup.statusOf(b.area));
      }
      if (m === 'POST' && p === '/api/clear-kill') { if (!isAdmin) return send(res, 403, { error: 'admin token required' }); const b = await body(req); return send(res, 200, sup.clearKill(b.area)); }
      if (m === 'POST' && (g = /^\/api\/tickets\/([\w-]+)\/confirm$/.exec(p))) { if (!isAdmin) return send(res, 403, { error: 'admin token required' }); const b = await body(req); return send(res, 200, sup.confirmTicket(g[1], { price: Number(b.price), qty: b.qty === undefined ? undefined : Number(b.qty) })); }
      return send(res, 404, { error: 'not found' });
    } catch (e) { send(res, e.message === 'Body too large' ? 413 : 400, { error: e.message }); }
  });
}
