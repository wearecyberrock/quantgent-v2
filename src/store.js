import fs from 'node:fs';
import { homePath } from './home.js';
import { readJson, writeAtomic } from './util.js';

/** Durable state (risk, positions, decisions) plus two append-only logs: audit and the order journal. */
export class Store {
  constructor(dir = null) {
    this.file = dir ? `${dir}/state.json` : homePath('state.json');
    this.auditFile = dir ? `${dir}/audit.jsonl` : homePath('audit.jsonl');
    this.journalFile = dir ? `${dir}/journal.jsonl` : homePath('journal.jsonl');
    this.state = readJson(this.file, { areas: {} });
    if (!this.state.areas) this.state.areas = {};
  }
  area(id) { return (this.state.areas[id] ||= {}); }
  save() { writeAtomic(this.file, JSON.stringify(this.state, null, 2)); }
  /** Something happened that the owner may want to read later. Never put secrets in `data`. */
  audit(type, data = {}) {
    const row = { t: new Date().toISOString(), type, ...data };
    fs.mkdirSync(this.auditFile.replace(/\/[^/]*$/, ''), { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.auditFile, JSON.stringify(row) + '\n', { mode: 0o600 });
    return row;
  }
  tail(limit = 50, file = this.auditFile) {
    try { return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map((l) => JSON.parse(l)); } catch { return []; }
  }
  /** Written BEFORE an order is sent; a matching 'result' row is written after. An intent with no result is an uncertain order. */
  journalIntent(intent) {
    fs.appendFileSync(this.journalFile, JSON.stringify({ t: new Date().toISOString(), kind: 'intent', ...intent }) + '\n', { mode: 0o600 });
  }
  journalResult(id, result) {
    fs.appendFileSync(this.journalFile, JSON.stringify({ t: new Date().toISOString(), kind: 'result', id, ...result }) + '\n', { mode: 0o600 });
  }
  /** Intents that never got a result (crash or timeout while sending). They block live trading until reconciled. */
  uncertain(area) {
    const rows = this.tail(100000, this.journalFile);
    const done = new Set(rows.filter((r) => r.kind === 'result' || r.kind === 'reconciled').map((r) => r.id));
    return rows.filter((r) => r.kind === 'intent' && (!area || r.area === area) && !done.has(r.id));
  }
  reconcile(id, note) {
    fs.appendFileSync(this.journalFile, JSON.stringify({ t: new Date().toISOString(), kind: 'reconciled', id, note }) + '\n', { mode: 0o600 });
  }
}
