import fs from 'node:fs';
import { homePath } from '../home.js';
import { parseBarsCsv } from './csv.js';

/**
 * Jamaica Stock Exchange daily bars. The JSE sells real-time data separately and has no public trading API,
 * so Quantgent uses end-of-day data from Twelve Data (exchange code XJAM, needs TWELVEDATA_KEY) or CSV files
 * you drop in <home>/data/jse/<SYMBOL>.csv (columns: date, open, high, low, close). CSV wins when present.
 *
 * NOTE: the Twelve Data request format below follows its public docs and has not been run with a real key
 * from this build environment. Verify your tickers return data with `quantgent signal jse <SYMBOL>`.
 */
export class JseData {
  constructor({ apiKey = process.env.TWELVEDATA_KEY, fetch: f = globalThis.fetch, dir = homePath('data', 'jse'), exchange = 'XJAM' } = {}) {
    Object.assign(this, { apiKey, fetch: f, dir, exchange });
  }
  async dailyBars(symbol, { limit = 400 } = {}) {
    const csv = `${this.dir}/${symbol}.csv`;
    if (fs.existsSync(csv)) return parseBarsCsv(fs.readFileSync(csv, 'utf8')).slice(-limit);
    if (!this.apiKey) throw new Error(`No data for ${symbol}: put ${csv} in place or set TWELVEDATA_KEY.`);
    const url = new URL('https://api.twelvedata.com/time_series');
    for (const [k, v] of Object.entries({ symbol, exchange: this.exchange, interval: '1day', outputsize: Math.min(limit, 5000), order: 'ASC', apikey: this.apiKey })) url.searchParams.set(k, v);
    const res = await this.fetch(url, { signal: AbortSignal.timeout(20000) });
    const j = await res.json();
    if (j.status === 'error' || !Array.isArray(j.values)) throw new Error(`Twelve Data: ${j.message || 'no data'} for ${symbol}`);
    return j.values.map((v) => ({ date: v.datetime.slice(0, 10), open: +v.open, high: +v.high, low: +v.low, close: +v.close, volume: +v.volume || 0 }))
      .filter((b) => [b.open, b.high, b.low, b.close].every((x) => Number.isFinite(x) && x > 0));
  }
  async lastPrice(symbol) { const b = await this.dailyBars(symbol, { limit: 5 }); return b.at(-1).close; }
}
