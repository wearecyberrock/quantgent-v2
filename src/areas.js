import { homePath } from './home.js';
import { readJson } from './util.js';

/**
 * The four trading areas. Defaults are deliberately conservative. Override any field in <home>/config.json:
 *   { "areas": { "us_stock": { "symbols": ["AAPL"], "maxOrderNotional": 5000 } } }
 *
 * Deriv is the product and the only area on by default. The other three stay in the code, switched off:
 *   us_market / us_stock  Alpaca (US broker; needs a US-eligible account), daily trend filter
 *   jse                   simulated ledger + order tickets (the JSE has no public trading API)
 * Turn one on with { "areas": { "jse": { "enabled": true } } }.
 */
const equityRisk = { maxStakePctPerTrade: 100, dailyLossLimitPct: 3, maxDrawdownPct: 15, maxTradesPerDay: 10, maxConsecutiveLosses: 4, coolOffMinutes: 1440, enableRecovery: false };

export const DEFAULT_AREAS = {
  deriv: {
    id: 'deriv', label: 'Deriv', kind: 'deriv', enabled: true, currency: 'USD', timeZone: 'UTC',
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
    id: 'us_market', enabled: false, label: 'US market (index ETFs)', kind: 'equity', broker: 'alpaca', currency: 'USD', timeZone: 'America/New_York',
    symbols: ['SPY', 'QQQ'], decideAfter: '09:45', pollSeconds: 300, riskPct: 1, maxPositionPct: 40, maxOrderNotional: 1000,
    params: { fast: 50, slow: 200, band: 0.005, atrPeriod: 20, stopAtr: 3 }, risk: equityRisk,
  },
  us_stock: {
    id: 'us_stock', enabled: false, label: 'US stocks (large caps)', kind: 'equity', broker: 'alpaca', currency: 'USD', timeZone: 'America/New_York',
    symbols: ['AAPL', 'MSFT', 'NVDA'], decideAfter: '09:45', pollSeconds: 300, riskPct: 0.5, maxPositionPct: 15, maxOrderNotional: 500,
    params: { fast: 50, slow: 200, band: 0.01, atrPeriod: 20, stopAtr: 3 }, risk: equityRisk,
  },
  jse: {
    id: 'jse', enabled: false, label: 'Jamaica Stock Exchange', kind: 'equity', broker: 'jse', currency: 'JMD', timeZone: 'America/Jamaica',
    symbols: ['NCBFG', 'GK', 'SJ'], decideAfter: '10:00', session: { open: '09:30', close: '13:00' }, pollSeconds: 600,
    riskPct: 0.5, maxPositionPct: 20, maxOrderNotional: 150000, startingCash: 1_000_000,
    params: { fast: 50, slow: 200, band: 0.01, atrPeriod: 20, stopAtr: 3 }, risk: equityRisk,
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
