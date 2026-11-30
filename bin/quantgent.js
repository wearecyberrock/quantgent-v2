#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { homeDir, homePath, loadEnv } from '../src/home.js';
import { loadAreas } from '../src/areas.js';
import { Supervisor } from '../src/engine/supervisor.js';
import { createServer, loadToken } from '../src/http.js';
import { createArm, disarm, armSummary } from '../src/arm.js';
import { AlpacaBroker } from '../src/brokers/alpaca.js';
import { DerivClient } from '../src/brokers/deriv.js';
import { reconcile } from '../src/engine/reconcile.js';
import { currentSignal, runBacktest, derivCandles, makeData } from '../src/signals.js';
import { runMcp } from '../src/mcp.js';

loadEnv();
const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const cmd = argv[0] || 'help';
const flags = {}, pos = [];
for (let i = 1; i < argv.length; i++) {
  if (argv[i].startsWith('--')) { const k = argv[i].slice(2); flags[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; } else pos.push(argv[i]);
}
const PORT = Number(flags.port || process.env.QUANTGENT_PORT || 8799);
const URL_ = process.env.QUANTGENT_URL || `http://127.0.0.1:${PORT}`;
const out = (o) => console.log(flags.json || typeof o !== 'string' ? JSON.stringify(o, null, 2) : o);
const die = (m) => { console.error(`quantgent: ${m}`); process.exit(1); };
const areas = loadAreas();
const needArea = (a) => { if (!areas[a]) die(`pick an area: ${Object.keys(areas).join(', ')}`); return a; };

async function serverUp(token) {
  try { const r = await fetch(URL_ + '/api/status', { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}
async function adminCall(p, body) {
  const token = loadToken('admin');
  if (!(await serverUp(token))) return null;
  const r = await fetch(URL_ + p, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) die(j.error || `HTTP ${r.status}`); return j;
}

function fmtStatus(s) {
  return s.map((a) => `${a.mode === 'live' ? 'LIVE ' : 'paper'}  ${a.id.padEnd(10)} ${a.running ? 'running' : 'stopped'}  ${a.risk.stateLabel.padEnd(12)} day ${a.risk.dayPnl >= 0 ? '+' : ''}${a.risk.dayPnl} ${a.currency}  trades ${a.risk.tradesToday}${a.uncertainOrders ? `  UNCERTAIN ORDERS: ${a.uncertainOrders}` : ''}${a.error ? `  error: ${a.error}` : ''}${a.arm.armed ? `  [armed until ${a.arm.expiresAt}]` : ''}`).join('\n');
}

const HELP = `Quantgent V2 - a risk-gated trading engine (Deriv, US market, US stocks, Jamaica Stock Exchange)

  quantgent init                     create the home folder, a .env template and print the MCP config
  quantgent doctor                   check keys and connectivity for every area (changes nothing)
  quantgent status                   mode, risk and last result per area
  quantgent signal <area> [symbol]   what the strategy says now (places nothing)
  quantgent backtest <area> [--symbol S] [--csv file] [--years N]
  quantgent research [--tf h1|h4] [--markets a,b] [--strategies x,y] [--refresh]   test every Deriv strategy on
                                     every Deriv multiplier market with real costs, against random entries
  quantgent step <area>              one decision pass now (demo unless live)
  quantgent run [--areas a,b] [--port 8799] [--host 127.0.0.1]   start the engine, API and status page
  quantgent kill [area]              stop all new entries (exits stay allowed)
  quantgent clear-kill <area>        a human clears the kill switch
  quantgent live on [area] [--yes] [--max-order N] [--max-daily-loss N] [--hours H]   REAL MONEY (default area: deriv)
  quantgent live off [area]          back to demo/paper immediately
  quantgent tickets | fill <id> <price> [qty]   JSE order tickets and confirming a real fill
  quantgent reconcile [--ack]        resolve orders with an unknown outcome
  quantgent mcp                      MCP server on stdio for agents

Areas: ${Object.keys(areas).filter((k) => areas[k].enabled).join(', ')} (enabled)${Object.keys(areas).some((k) => !areas[k].enabled) ? `; off: ${Object.keys(areas).filter((k) => !areas[k].enabled).join(', ')}` : ''}.
Demo/paper until you run \`quantgent live on\`.`;

async function main() {
  switch (cmd) {
    case 'help': case '--help': case '-h': return out(HELP);

    case 'init': {
      homeDir();
      const envFile = homePath('.env');
      if (!fs.existsSync(envFile)) fs.writeFileSync(envFile, fs.readFileSync(path.join(HERE, '.env.example'), 'utf8'), { mode: 0o600 });
      loadToken('agent'); loadToken('admin');
      out(`Home: ${homeDir()}\nKeys go in ${envFile} (mode 600). Nothing trades real money until you run \`quantgent arm\`.\n\nMCP config for your agent:\n${JSON.stringify({ mcpServers: { quantgent: { command: 'node', args: [path.join(HERE, 'bin', 'quantgent.js'), 'mcp'] } } }, null, 2)}`);
      return;
    }

    case 'doctor': return doctor();

    case 'areas': return out(Object.values(areas).map((a) => ({ id: a.id, label: a.label, symbols: a.symbols || [a.symbol], strategy: a.strategy || 'daily trend', maxOrderNotional: a.maxOrderNotional, arm: armSummary(a.id) })));

    case 'status': {
      const token = loadToken('agent');
      const s = (await serverUp(token)) ? (await (await fetch(URL_ + '/api/status', { headers: { authorization: `Bearer ${token}` } })).json()).areas : new Supervisor({ areas }).status();
      return out(flags.json ? s : fmtStatus(s));
    }

    case 'signal': return out(await currentSignal(areas, needArea(pos[0]), pos[1]));

    case 'backtest': {
      const id = needArea(pos[0]);
      const ticks = flags.ticks ? JSON.parse(fs.readFileSync(flags.ticks, 'utf8')) : null;
      const r = await runBacktest(areas, id, { symbol: flags.symbol, csv: flags.csv, years: flags.years ? Number(flags.years) : undefined, deps: { ticks: async () => ticks } });
      if (r.result?.tradeList) r.result.tradeList = r.result.tradeList.slice(-10);
      return out(r);
    }

    case 'research': {
      const { research } = await import('../src/backtest/derivlab.js');
      const r = await research({ tf: flags.tf === 'h4' ? 'h4' : 'h1', symbols: flags.markets ? String(flags.markets).split(',') : null, strategies: flags.strategies ? String(flags.strategies).split(',') : null, refresh: !!flags.refresh, log: (m) => process.stderr.write(m + '\n') });
      if (flags.json) return out(r);
      const lines = [`Deriv research: ${r.markets} markets, ${r.tf.toUpperCase()}, real commission, holdout = last 40% of the data`];
      for (const [k, v] of Object.entries(r.results)) {
        lines.push(`\n${k.padEnd(16)} holdout ${v.holdout.n} trades, ${v.holdout.expR ?? '-'}R/trade, ${v.holdout.winPct ?? '-'}% wins, total ${v.holdout.sumR}R, markets positive ${v.marketsPositiveHoldout}${v.verdict ? `\n${''.padEnd(17)}-> ${v.verdict}` : ''}`);
        for (const row of [...v.rows].sort((a, b) => (b.holdout.expR ?? -9) - (a.holdout.expR ?? -9)).slice(0, 3)) if (row.holdout.n) lines.push(`${''.padEnd(19)}${row.market.padEnd(10)} dev ${row.dev.expR}R (${row.dev.n})  holdout ${row.holdout.expR}R (${row.holdout.n})`);
      }
      return out(lines.join('\n'));
    }

    case 'step': {
      const sup = new Supervisor({ areas });
      return out(await sup.stepOnce(needArea(pos[0])));
    }

    case 'run': {
      const sup = new Supervisor({ areas });
      const host = flags.host || '127.0.0.1';
      const server = createServer(sup);
      await new Promise((res) => server.listen(PORT, host, res));
      console.log(`Quantgent running: open http://${host}:${PORT}\n  admin token (full control): ${homePath('admin.token')}\n  agent token (view, start, stop): ${homePath('api.token')}`);
      const want = flags.areas ? String(flags.areas).split(',') : Object.keys(areas).filter((k) => areas[k].enabled && areas[k].autostart);
      for (const id of want) { try { await sup.start(needArea(id)); console.log(`  ${id}: ${sup.statusOf(id).mode}`); } catch (e) { console.log(`  ${id}: not started - ${e.message}`); } }
      const stop = async () => { console.log('Stopping...'); await sup.stopAll(); server.close(); process.exit(0); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
      return;
    }

    case 'kill': {
      const token = loadToken('agent');
      if (await serverUp(token)) { const r = await fetch(URL_ + '/api/kill', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ area: pos[0] || null, reason: 'cli' }) }); return out(fmtStatus((await r.json()).areas)); }
      return out(fmtStatus(new Supervisor({ areas }).kill(pos[0] || null, 'cli')));
    }
    case 'clear-kill': {
      const id = needArea(pos[0]);
      const r = await adminCall('/api/clear-kill', { area: id }) ?? new Supervisor({ areas }).clearKill(id);
      return out(fmtStatus([r]));
    }

    case 'live': {
      if (pos[0] === 'on') return arm(needArea(pos[1] || 'deriv'));
      if (pos[0] === 'off') { disarm(pos[1] || null); return out(pos[1] ? `${pos[1]} is back to demo/paper.` : 'Every area is back to demo/paper.'); }
      return out(Object.fromEntries(Object.keys(areas).map((k) => [k, armSummary(k)])));
    }
    case 'arm': return arm(needArea(pos[0] || 'deriv'));
    case 'disarm': { disarm(pos[0] || null); return out(pos[0] ? `${pos[0]} is back to demo/paper.` : 'Every area is back to demo/paper.'); }

    case 'tickets': return out(new Supervisor({ areas }).tickets());
    case 'fill': {
      const [id, price, qty] = pos;
      if (!id || !price) die('usage: quantgent fill <ticket-id> <fill-price> [qty]');
      const body = { price: Number(price), qty: qty ? Number(qty) : undefined };
      const r = await adminCall(`/api/tickets/${id}/confirm`, body) ?? new Supervisor({ areas }).confirmTicket(id, body);
      return out(r);
    }

    case 'reconcile': {
      const r = await reconcile(new Supervisor({ areas }), { ack: !!flags.ack });
      return out(r.length ? r : 'Nothing to reconcile.');
    }

    case 'mcp': return runMcp();
    default: die(`unknown command "${cmd}". Run: quantgent help`);
  }
}

async function arm(id) {
  const cfg = areas[id];
  // Show which REAL account this is before switching anything.
  let account;
  if (cfg.broker === 'alpaca') {
    const a = await new AlpacaBroker({ keyId: process.env.ALPACA_LIVE_KEY_ID, secret: process.env.ALPACA_LIVE_SECRET, live: true }).account();
    account = `${a.id} (equity ${a.equity} ${a.currency})`;
  } else if (cfg.kind === 'deriv') {
    if (!process.env.DERIV_REAL_ACCOUNT_ID) die('Set DERIV_REAL_ACCOUNT_ID (your real Deriv account, e.g. CR1234567) in ~/.quantgent/.env first.');
    const c = new DerivClient({ token: process.env.DERIV_TOKEN, appId: process.env.DERIV_APP_ID, accountId: process.env.DERIV_REAL_ACCOUNT_ID, accountType: 'real' });
    const a = await c.connect(); c.close();
    account = `${a.loginid} (balance ${a.balance} ${a.currency})`;
  } else account = 'JSE tickets (you place each order with your broker)';
  const limits = { maxOrderNotional: flags['max-order'] ?? null, maxDailyLoss: flags['max-daily-loss'] ?? null, hours: flags.hours ?? null };
  console.log(`REAL account: ${account}\nRisk per trade: ${cfg.risk?.maxStakePctPerTrade ?? '?'}% of balance at the stop, daily loss limit ${cfg.risk?.dailyLossLimitPct ?? '?'}%${limits.maxOrderNotional ? `, max stake ${limits.maxOrderNotional}` : ''}${limits.hours ? `, for ${limits.hours}h` : ', until you turn it off'}.`);
  if (!flags.yes) {
    if (!process.stdin.isTTY) die('Add --yes to switch to real money without a prompt.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ok = (await rl.question('Trade REAL money on this account? [y/N] ')).trim().toLowerCase();
    rl.close();
    if (ok !== 'y' && ok !== 'yes') die('Not switched.');
  }
  createArm(id, { ...limits, account });
  console.log(`${id} is LIVE. Turn it off any time: quantgent live off ${id}. If \`quantgent run\` is running, it switches accounts within a minute.`);
}

async function doctor() {
  const rows = [];
  const add = (name, status, detail = '') => { rows.push({ name, status, detail }); console.log(`${{ ok: ' ok ', fail: 'FAIL', skip: 'skip' }[status]}  ${name}${detail ? ` - ${detail}` : ''}`); };
  const major = Number(process.versions.node.split('.')[0]);
  add('Node version', major >= 20 ? 'ok' : 'fail', process.versions.node);
  add('Home folder', 'ok', homeDir());
  // Deriv public data
  try { const c = await derivCandles('frxXAUUSD', 3600, 50); add('Deriv public data (gold H1 candles)', c.length ? 'ok' : 'fail', `${c.length} candles`); } catch (e) { add('Deriv public data', 'fail', e.message); }
  if (process.env.DERIV_TOKEN && process.env.DERIV_APP_ID && process.env.DERIV_DEMO_ACCOUNT_ID) {
    try { const c = new DerivClient({ token: process.env.DERIV_TOKEN, appId: process.env.DERIV_APP_ID, accountId: process.env.DERIV_DEMO_ACCOUNT_ID, accountType: 'demo' }); const a = await c.connect(); const b = await c.balance(); c.close(); add('Deriv DEMO account', 'ok', `${a.loginid} balance ${b.balance} ${b.currency}`); } catch (e) { add('Deriv DEMO account', 'fail', e.message); }
  } else add('Deriv DEMO account', 'skip', 'set DERIV_TOKEN, DERIV_APP_ID, DERIV_DEMO_ACCOUNT_ID');
  process.env.DERIV_REAL_ACCOUNT_ID ? add('Deriv REAL account ID set', 'ok', 'not connected by doctor') : add('Deriv REAL account ID', 'skip', 'only needed to arm');
  // Alpaca
  if (process.env.ALPACA_KEY_ID && process.env.ALPACA_SECRET) {
    try {
      const b = new AlpacaBroker({ keyId: process.env.ALPACA_KEY_ID, secret: process.env.ALPACA_SECRET });
      const a = await b.account(); const clock = await b.clock();
      add('Alpaca PAPER account', 'ok', `equity ${a.equity} ${a.currency}, market ${clock.isOpen ? 'open' : 'closed'}`);
      const bars = await b.dailyBars('SPY', { limit: 260 }); add('Alpaca daily bars (SPY)', bars.length >= 201 ? 'ok' : 'fail', `${bars.length} bars`);
    } catch (e) { add('Alpaca PAPER account', 'fail', e.message); }
  } else add('Alpaca PAPER account', 'skip', 'set ALPACA_KEY_ID and ALPACA_SECRET (free paper keys)');
  try { const ib = new (await import('../src/brokers/ibkr.js')).IbkrBroker(); const a = await ib.account(); add('IBKR gateway (US Market / US Stocks)', 'ok', `${a.id} ${ib.isLive ? 'REAL' : 'paper'} account, ${a.equity} ${a.currency}`); }
  catch (e) { add('IBKR gateway (US Market / US Stocks)', 'skip', e.message.slice(0, 140)); }
  add('Alpaca LIVE keys', process.env.ALPACA_LIVE_KEY_ID && process.env.ALPACA_LIVE_SECRET ? 'ok' : 'skip', 'only needed to arm us_market / us_stock');
  // JSE
  const dir = homePath('data', 'jse'); const have = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.csv')) : [];
  add('JSE data', have.length || process.env.TWELVEDATA_KEY ? 'ok' : 'skip', have.length ? `${have.length} CSV file(s) in ${dir}` : process.env.TWELVEDATA_KEY ? 'Twelve Data key set' : `put CSVs in ${dir} or set TWELVEDATA_KEY`);
  add('Arm secret', process.env.QUANTGENT_ARM_SECRET ? 'ok' : 'skip', process.env.QUANTGENT_ARM_SECRET ? 'set in the environment' : 'using a key file; set QUANTGENT_ARM_SECRET (only in YOUR shell/service) to keep it away from agents');
  const sup = new Supervisor({ areas });
  const un = sup.store.uncertain();
  add('Orders with unknown outcome', un.length ? 'fail' : 'ok', un.length ? `${un.length}: run quantgent reconcile` : 'none');
  process.exitCode = rows.some((r) => r.status === 'fail') ? 1 : 0;
}

main().then(() => { if (!['run', 'mcp'].includes(cmd)) process.exit(process.exitCode || 0); }).catch((e) => die(e.message));
