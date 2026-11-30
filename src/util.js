import fs from 'node:fs';
import path from 'node:path';

export const round2 = (n) => Math.round(n * 100) / 100;
export const floor2 = (n) => Math.floor((n + 1e-10) * 100) / 100;
export const bounded = (v, lo, hi, fallback) =>
  Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : fallback;

/** Write a file so a crash can never leave half of it behind. */
export function writeAtomic(file, text, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`Cannot read ${file}: ${e.message}. Inspect it before restarting; do not delete it to bypass a guard.`);
  }
}

/** The calendar date (YYYY-MM-DD) in an IANA time zone. */
export function dateIn(tz, when = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(when));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
