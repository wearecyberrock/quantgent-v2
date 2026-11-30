import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadAreas } from './areas.js';
import { Supervisor } from './engine/supervisor.js';
import { loadToken } from './http.js';
import { armSummary } from './arm.js';
import { currentSignal, runBacktest } from './signals.js';

/**
 * MCP server: lets any agent (Claude Code, Codex, OpenCode, Hermes...) look at and run Quantgent.
 *
 * SAFETY BY DESIGN. There is no tool here that arms real money, clears a kill switch, or places an
 * arbitrary order. An agent can: read status and signals, run backtests, start/stop an area's engine,
 * and hit the kill switch (which only reduces risk). The engine itself still decides trades, through the
 * gate. Real money is switched on only by a human running `quantgent arm` in a terminal.
 */
const DEFAULT_URL = process.env.QUANTGENT_URL || `http://127.0.0.1:${process.env.QUANTGENT_PORT || 8799}`;
const text = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] });

export function buildMcp({ url = DEFAULT_URL, fetch: f = globalThis.fetch, areas = loadAreas() } = {}) {
  const token = () => loadToken('agent');
  async function api(path, method = 'GET', body) {
    const res = await f(url + path, { method, headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120000) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
    return j;
  }
  const serverUp = async () => { try { await f(url + '/api/status', { headers: { authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(1500) }); return true; } catch { return false; } };
  const offline = () => new Supervisor({ areas });
  const server = new McpServer({ name: 'quantgent', version: '2.0.0' });
  const area = z.enum(Object.keys(areas)).describe('deriv | us_market | us_stock | jse');
  const wrap = (fn) => async (args) => { try { return text(await fn(args)); } catch (e) { return fail(e); } };

  server.registerTool('list_areas', { description: 'The four trading areas, what each trades, its strategy, and whether it is armed for real money. Everything is paper unless a human armed it.', inputSchema: {} },
    wrap(async () => Object.values(areas).map((a) => ({ id: a.id, label: a.label, symbols: a.symbols || [a.symbol], strategy: a.strategy || 'daily trend filter', currency: a.currency, maxOrderNotional: a.maxOrderNotional, arm: armSummary(a.id) }))));

  server.registerTool('get_status', { description: 'Live status of every area (or one): mode (paper/live), running, kill switch, today\'s P&L, risk state, uncertain orders, last engine report.', inputSchema: { area: area.optional() } },
    wrap(async ({ area: id }) => { const s = (await serverUp()) ? (await api('/api/status')).areas : offline().status(); return id ? s.find((x) => x.id === id) : s; }));

  server.registerTool('get_signal', { description: 'What the strategy says right now for a symbol (assuming no open position). Places nothing. Equity areas need market data access (Alpaca keys, or JSE CSV / Twelve Data); Deriv uses public data.', inputSchema: { area, symbol: z.string().optional() } },
    wrap(({ area: id, symbol }) => currentSignal(areas, id, symbol)));

  server.registerTool('backtest', { description: 'Backtest an area on real history and compare with buy-and-hold. Honest verdict included: it will say when the evidence is too thin. Optionally pass a CSV path of daily bars.', inputSchema: { area, symbol: z.string().optional(), csv_path: z.string().optional(), years: z.number().min(1).max(30).optional() } },
    wrap(async ({ area: id, symbol, csv_path, years }) => { const r = await runBacktest(areas, id, { symbol, csv: csv_path, years }); if (r.result?.tradeList) r.result.tradeList = r.result.tradeList.slice(-20); return r; }));

  server.registerTool('research', { description: 'Test Deriv strategies on Deriv multiplier markets with real commission and a random-entry baseline. Slow the first time (Deriv rate-limits history: about a minute per market); cached for 12h after.', inputSchema: { markets: z.array(z.string()).max(40).optional(), strategies: z.array(z.string()).optional(), tf: z.enum(['h1', 'h4']).optional() } },
    wrap(async ({ markets, strategies, tf }) => { const { research } = await import('./backtest/derivlab.js'); const r = await research({ symbols: markets, strategies, tf }); for (const v of Object.values(r.results)) v.rows = v.rows.filter((x) => x.holdout.n).sort((a, b) => b.holdout.expR - a.holdout.expR).slice(0, 5); return r; }));

  server.registerTool('start_area', { description: 'Start an area\'s trading engine (paper unless a human armed it). Requires `quantgent run` to be running.', inputSchema: { area } },
    wrap(async ({ area: id }) => { if (!(await serverUp())) throw new Error('The Quantgent server is not running. Start it with `quantgent run`.'); return api(`/api/areas/${id}/start`, 'POST'); }));
  server.registerTool('stop_area', { description: 'Stop an area\'s engine. Open positions keep their broker-side stops.', inputSchema: { area } },
    wrap(async ({ area: id }) => { if (!(await serverUp())) throw new Error('The Quantgent server is not running.'); return api(`/api/areas/${id}/stop`, 'POST'); }));

  server.registerTool('kill_switch', { description: 'EMERGENCY: stop all new entries in one area, or in every area if none is given. Exits stay allowed. Only a human can clear it (`quantgent clear-kill`).', inputSchema: { area: area.optional(), reason: z.string().max(200).optional() } },
    wrap(async ({ area: id, reason }) => (await serverUp()) ? api('/api/kill', 'POST', { area: id, reason: reason || 'agent via MCP' }) : { areas: offline().kill(id || null, reason || 'agent via MCP (server offline)') }));

  server.registerTool('get_account', { description: 'Money for one area: balance, open positions (entry, stop, target, stake), trade history with profit/loss and R, and totals (today, total, win rate). Requires `quantgent run` (or the desktop app) to be running.', inputSchema: { area } },
    wrap(async ({ area: id }) => { if (!(await serverUp())) throw new Error('Quantgent is not running. Start the desktop app or `quantgent run`.'); const a = await api(`/api/account/${id}`); a.trades = (a.trades || []).slice(0, 30); a.orders = (a.orders || []).slice(0, 30); return a; }));
  server.registerTool('copilot_status', { description: 'The AI co-pilot: its mode, which AI it uses, recent decisions with reasons, and its scorecard (trades it approved vs signals it skipped and what they would have done).', inputSchema: {} },
    wrap(async () => { if (!(await serverUp())) throw new Error('Quantgent is not running.'); return api('/api/copilot'); }));

  server.registerTool('recent_activity', { description: 'The audit log: orders, denials, kills, errors. Newest last.', inputSchema: { limit: z.number().int().min(1).max(200).optional() } },
    wrap(async ({ limit }) => (await serverUp()) ? (await api(`/api/audit?limit=${limit || 30}`)).events : offline().store.tail(limit || 30)));

  server.registerTool('list_tickets', { description: 'JSE order tickets waiting for a human to place with their broker (there is no JSE trading API), and recent filled ones.', inputSchema: {} },
    wrap(async () => (await serverUp()) ? (await api('/api/tickets')).tickets : offline().tickets()));

  return server;
}

export async function runMcp() {
  const server = buildMcp();
  await server.connect(new StdioServerTransport());
}
