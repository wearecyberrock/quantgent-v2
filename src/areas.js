import { homePath } from './home.js';
import { readJson } from './util.js';

/**
 * The four trading areas. Defaults are deliberately conservative. Override any field in <home>/config.json:
 *   { "areas": { "us_stock": { "symbols": ["AAPL"], "maxOrderNotional": 5000 } } }
 *
 * Four modes. Deriv is the main one and starts with `quantgent run`; start the others from the GUI or with
 * `quantgent run --areas deriv,us_market,...`.
 *   us_market / us_stock  Interactive Brokers (accepts Jamaican residents) or Alpaca (US residents)
 *   jse                   order tickets you place with your Jamaican broker (no JSE broker has an API)
 */
const equityRisk = { maxStakePctPerTrade: 100, dailyLossLimitPct: 3, maxDrawdownPct: 15, maxTradesPerDay: 10, maxConsecutiveLosses: 4, coolOffMinutes: 1440, enableRecovery: false };

export const DEFAULT_AREAS = {
  deriv: {
    id: 'deriv', label: 'Deriv', kind: 'deriv', enabled: true, autostart: true,
    why: 'Deriv is the main mode: fully automatic multipliers on gold, with a stop-loss on every trade. Research: no strategy has beaten Deriv\'s fees across markets; the gold bots made money in a rising gold year, as did random entries.', currency: 'USD', timeZone: 'UTC',
    // The bots that run. Chosen from the research in docs/RESEARCH.md; edit or extend in config.json.
    bots: [
      { symbol: 'frxXAUUSD', strategy: 'london_breakout', granularity: 3600 },
      { symbol: 'frxXAUUSD', strategy: 'donchian_trend', granularity: 3600 },
    ],
    // Defaults for a bot that does not say otherwise:
    symbol: 'frxXAUUSD', strategy: 'london_breakout', contract: 'multiplier', granularity: 3600,
    multipliers: [100, 200, 300, 500, 800], minStake: 1, pollSeconds: 20,
    maxOpenPositions: 3,      // across all bots
    maxExposurePct: 25,       // largest stake as a % of balance
    maxOrderNotional: 1000,   // largest stake per trade (USD)
    risk: { maxStakePctPerTrade: 2, dailyLossLimitPct: 10, maxDrawdownPct: 35, maxTradesPerDay: 40, maxConsecutiveLosses: 6, coolOffMinutes: 120, tradeCooldownSeconds: 0, maxDailyStops: 3 },
  },
  us_market: {
    id: 'us_market', label: 'US Market (S&P 500)', kind: 'equity', enabled: true, currency: 'USD', timeZone: 'America/New_York',
    broker: process.env.QUANTGENT_US_BROKER || 'ibkr', // ibkr works from Jamaica; set QUANTGENT_US_BROKER=alpaca for US residents
    symbols: ['SPY'], strategy: 'monthly_trend', allocationPct: 95, decideAfter: '10:00', session: { open: '09:30', close: '16:00' }, pollSeconds: 300,
    maxOrderNotional: 1_000_000, params: { months: 10 }, risk: equityRisk,
    why: 'The S&P 500 is the 500 biggest US companies in one fund (SPY). It is the most traded market in the world and, over 145 years, has grown about 9-10% a year. The bot holds it while it is above its 10-month average and moves to cash when it falls below: that rule roughly halved the worst crashes in the history test.',
  },
  us_stock: {
    id: 'us_stock', label: 'US Stocks (recommended)', kind: 'equity', enabled: true, currency: 'USD', timeZone: 'America/New_York',
    broker: process.env.QUANTGENT_US_BROKER || 'ibkr',
    symbols: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL'], strategy: 'monthly_trend', allocationPct: 95, decideAfter: '10:00', session: { open: '09:30', close: '16:00' }, pollSeconds: 300,
    maxOrderNotional: 1_000_000, params: { months: 10 }, risk: equityRisk,
    why: 'Five of the largest and most traded US companies (Apple, Microsoft, Nvidia, Amazon, Alphabet), equal weight, each held only while above its own 10-month average. Single stocks swing more than the S&P 500: expect bigger ups and downs.',
  },
  jse: {
    id: 'jse', label: 'Jamaica Stocks (JSE)', kind: 'equity', broker: 'jse', enabled: true, currency: 'JMD', timeZone: 'America/Jamaica',
    symbols: ['NCBFG', 'GK', 'SJ', 'JMMBGL', 'WISYNCO'], strategy: 'monthly_trend', allocationPct: 95, decideAfter: '10:00', session: { open: '09:00', close: '13:00' }, pollSeconds: 600,
    maxOrderNotional: 100_000_000, startingCash: 1_000_000, params: { months: 10 }, risk: equityRisk,
    why: 'Five large, actively traded JSE companies (NCB Financial, GraceKennedy, Sagicor, JMMB, Wisynco), equal weight, same 10-month rule. No Jamaican broker offers a trading API, so the bot tells you exactly what to buy or sell and you place it in your broker app (JMMB Moneyline, NCB, Sagicor, Barita...), then confirm the price.',
  },
};

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) out[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : v;
  return out;
}
export function loadAreas(overrides = null) {
  const user = overrides ?? readJson(homePath('config.json'), {}) ?? {};
  const out = {};
  for (const [id, def] of Object.entries(DEFAULT_AREAS)) out[id] = merge(def, user.areas?.[id]);
  return out;
}

/** Local clock helpers for session checks. */
export function localParts(tz, when = Date.now()) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(when)).map((x) => [x.type, x.value]));
  return { weekday: p.weekday, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
export const hhmm = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
export function inSession(tz, { open, close }, when = Date.now()) {
  const { weekday, minutes } = localParts(tz, when);
  return !['Sat', 'Sun'].includes(weekday) && minutes >= hhmm(open) && minutes < hhmm(close);
}
