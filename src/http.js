import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { homePath } from './home.js';
import { writeAtomic } from './util.js';

/**
 * Local control API and a small status page. Two bearer tokens:
 *   agent token  (QUANTGENT_API_TOKEN or <home>/api.token)   read status, start/stop areas, kill switch
 *   admin token  (QUANTGENT_ADMIN_TOKEN or <home>/admin.token) clear a kill switch, confirm JSE tickets
 * Arming real money is NOT possible here at all: it is an interactive terminal command (`quantgent arm`).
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

const PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Quantgent</title>
<style>:root{color-scheme:dark light;font:15px system-ui}body{margin:0;padding:16px;max-width:980px;margin-inline:auto}h1{font-size:20px}
.card{border:1px solid #8884;border-radius:10px;padding:12px;margin:10px 0}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.live{background:#b00020;color:#fff;padding:1px 8px;border-radius:99px}.paper{background:#2e7d32;color:#fff;padding:1px 8px;border-radius:99px}
button{padding:6px 12px;border-radius:8px;border:1px solid #8886;background:transparent;color:inherit;cursor:pointer}.kill{border-color:#b00020;color:#b00020}
code,pre{font-size:12px;opacity:.85;white-space:pre-wrap}input{padding:6px;border-radius:6px;border:1px solid #8886;background:transparent;color:inherit}</style>
<h1>Quantgent</h1><div class=row><input id=t type=password placeholder="agent token" size=34><button onclick="save()">Connect</button><button class=kill onclick="killAll()">KILL ALL</button></div><div id=o></div>
<script>
let tok=sessionStorage.getItem('qgt')||'';document.getElementById('t').value=tok;
function save(){tok=document.getElementById('t').value;sessionStorage.setItem('qgt',tok);load()}
async function api(p,m='GET',b){const r=await fetch(p,{method:m,headers:{authorization:'Bearer '+tok,'content-type':'application/json'},body:b?JSON.stringify(b):undefined});return r.json()}
async function killAll(){if(confirm('Stop all new entries in every area?')){await api('/api/kill','POST',{});load()}}
async function act(id,a){await api('/api/areas/'+id+'/'+a,'POST');load()}
async function load(){const o=document.getElementById('o');if(!tok){o.textContent='Enter the agent token.';return}
const s=await api('/api/status');if(!s.areas){o.textContent=JSON.stringify(s);return}
o.innerHTML=s.areas.map(a=>'<div class=card><div class=row><b>'+a.label+'</b><span class='+a.mode+'>'+a.mode.toUpperCase()+'</span>'+(a.running?'running':'stopped')+(a.killSwitch?' · <b>KILL SWITCH</b>':'')+(a.uncertainOrders?' · '+a.uncertainOrders+' uncertain order(s)':'')+
'</div><div>'+a.risk.stateLabel+' · today '+a.risk.dayPnl+' '+a.currency+' · trades '+a.risk.tradesToday+'</div><div class=row><button onclick="act(\\''+a.id+'\\',\\'start\\')">Start</button><button onclick="act(\\''+a.id+'\\',\\'stop\\')">Stop</button></div>'+
'<pre>'+(a.error?('ERROR: '+a.error+'\\n'):'')+JSON.stringify(a.last||{},null,1).slice(0,900)+'</pre></div>').join('')}
load();setInterval(()=>{if(tok)load()},10000)
</script>`;

export function createServer(sup, { agentToken = loadToken('agent'), adminToken = loadToken('admin') } = {}) {
  const send = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); };
  const body = (req) => new Promise((resolve, reject) => {
    let n = 0, over = false; const chunks = [];
    req.on('data', (c) => { n += c.length; if (over) return; if (n > 65536) { over = true; chunks.length = 0; reject(new Error('Body too large')); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
      if (m === 'GET' && (p === '/' || p === '/index.html')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self' 'unsafe-inline'", 'cache-control': 'no-store' }); return res.end(PAGE); }
      if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      const isAdmin = same(bearer, adminToken), isAgent = isAdmin || same(bearer, agentToken);
      if (!isAgent) return send(res, 401, { error: 'unauthorised' });
      if (m === 'GET' && p === '/api/status') return send(res, 200, { areas: sup.status() });
      if (m === 'GET' && p === '/api/audit') return send(res, 200, { events: sup.store.tail(Math.min(Number(url.searchParams.get('limit')) || 50, 500)) });
      if (m === 'GET' && p === '/api/tickets') return send(res, 200, { tickets: sup.tickets() });
      let g;
      if (m === 'POST' && (g = /^\/api\/areas\/([a-z_]+)\/(start|stop)$/.exec(p))) return send(res, 200, g[2] === 'start' ? await sup.start(g[1]) : await sup.stop(g[1]));
      if (m === 'POST' && p === '/api/kill') { const b = await body(req); return send(res, 200, { areas: sup.kill(b.area || null, b.reason || 'api') }); }
      // Admin-only: these loosen or bookkeep, so the agent token is not enough.
      if (m === 'POST' && p === '/api/clear-kill') { if (!isAdmin) return send(res, 403, { error: 'admin token required' }); const b = await body(req); return send(res, 200, sup.clearKill(b.area)); }
      if (m === 'POST' && (g = /^\/api\/tickets\/([\w-]+)\/confirm$/.exec(p))) { if (!isAdmin) return send(res, 403, { error: 'admin token required' }); const b = await body(req); return send(res, 200, sup.confirmTicket(g[1], { price: Number(b.price), qty: b.qty === undefined ? undefined : Number(b.qty) })); }
      return send(res, 404, { error: 'not found' });
    } catch (e) { send(res, e.message === 'Body too large' ? 413 : 400, { error: e.message }); }
  });
}
