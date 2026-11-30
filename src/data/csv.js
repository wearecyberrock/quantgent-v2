import fs from 'node:fs';

/**
 * Read daily bars from CSV. Accepts a header row with (case-insensitive) columns:
 * date|time|timestamp, open, high, low, close (adj close is ignored), volume (optional).
 * Works with exports from Yahoo Finance, Stooq, Alpaca, Twelve Data and broker downloads.
 */
export function parseBarsCsv(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error('CSV has no data rows.');
  const head = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
  const idx = (names) => head.findIndex((h) => names.includes(h));
  const iD = idx(['date', 'time', 'timestamp', 'datetime']), iO = idx(['open']), iH = idx(['high']), iL = idx(['low']), iC = idx(['close']), iV = idx(['volume']);
  if ([iD, iO, iH, iL, iC].some((i) => i < 0)) throw new Error('CSV needs columns: date, open, high, low, close.');
  const bars = [];
  for (const line of lines.slice(1)) {
    const c = line.split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
    const b = { date: c[iD].slice(0, 10), open: Number(c[iO]), high: Number(c[iH]), low: Number(c[iL]), close: Number(c[iC]), volume: iV >= 0 ? Number(c[iV]) : 0 };
    if ([b.open, b.high, b.low, b.close].every((x) => Number.isFinite(x) && x > 0)) bars.push(b);
  }
  bars.sort((a, b) => (a.date < b.date ? -1 : 1));
  return bars.filter((b, i) => !i || b.date !== bars[i - 1].date);
}
export const readBarsCsv = (file) => parseBarsCsv(fs.readFileSync(file, 'utf8'));
