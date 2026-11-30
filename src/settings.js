import fs from 'node:fs';
import { homePath } from './home.js';
import { readJson, writeAtomic } from './util.js';

/** Keys the app may store in ~/.quantgent/.env (mode 600). Values are never sent back to the browser. */
export const KEY_NAMES = [
  'DERIV_TOKEN', 'DERIV_APP_ID', 'DERIV_DEMO_ACCOUNT_ID', 'DERIV_REAL_ACCOUNT_ID',
  'ANTHROPIC_API_KEY', 'ASSIMILIS_PROVIDER_KEY', 'ASSIMILIS_PORT', 'CODEX_BIN',
  'IBKR_GATEWAY_URL', 'IBKR_ACCOUNT_ID', 'QUANTGENT_US_BROKER', 'ALPACA_KEY_ID', 'ALPACA_SECRET', 'ALPACA_LIVE_KEY_ID', 'ALPACA_LIVE_SECRET',
  'TWELVEDATA_KEY',
];
const SECRET = /TOKEN|KEY|SECRET/;

export function keyStatus(env = process.env) {
  return Object.fromEntries(KEY_NAMES.map((k) => [k, env[k] ? (SECRET.test(k) ? 'set' : env[k]) : '']));
}

/** Write KEY=value pairs into the .env file and the running process. Empty string removes a key. */
export function setKeys(pairs, env = process.env, file = homePath('.env')) {
  const bad = Object.keys(pairs).filter((k) => !KEY_NAMES.includes(k));
  if (bad.length) throw new Error(`Unknown setting: ${bad.join(', ')}`);
  for (const [k, v] of Object.entries(pairs)) if (/[\r\n]/.test(String(v))) throw new Error(`${k} must be one line.`);
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { /* new file */ }
  for (const [k, raw] of Object.entries(pairs)) {
    const v = String(raw ?? '').trim();
    const i = lines.findIndex((l) => new RegExp(`^\\s*#?\\s*${k}\\s*=`).test(l));
    if (v) { const line = `${k}=${v}`; if (i >= 0) lines[i] = line; else lines.push(line); env[k] = v; }
    else { if (i >= 0) lines.splice(i, 1); delete env[k]; }
  }
  writeAtomic(file, lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n');
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = isObj(v) && isObj(a?.[k]) ? merge(a[k], v) : v; return o; };
/** Deep-merge a patch into ~/.quantgent/config.json. */
export function updateConfig(patch, file = homePath('config.json')) {
  const next = merge(readJson(file, {}) || {}, patch);
  writeAtomic(file, JSON.stringify(next, null, 2));
  return next;
}
