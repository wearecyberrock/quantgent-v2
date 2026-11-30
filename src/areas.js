import { homePath } from './home.js';
import { readJson } from './util.js';

/**
 * The four trading areas. Defaults are deliberately conservative. Override any field in <home>/config.json:
 *   { "areas": { "us_stock": { "symbols": ["AAPL"], "maxOrderNotional": 5000 } } }
 *
 * Recommended defaults (research basis in README, NOT a promise of profit):
 *   deriv      gold (frxXAUUSD) London-breakout multipliers: a real market, with V1's only positive candidate.
 *   us_market  SPY + QQQ index ETFs on a daily trend filter: low turnover, documented drawdown reduction.
 *   us_stock   AAPL, MSFT, NVDA on the same filter with a smaller risk per trade and position cap.
 *   jse        NCBFG, GK, SJ on the same filter: simulated; real orders become tickets (no JSE trading API).
 */
const equityRisk = { maxStakePctPerTrade: 100, dailyLossLimitPct: 3, maxDrawdownPct: 15, maxTradesPerDay: 10, maxConsecutiveLosses: 4, coolOffMinutes: 1440, enableRecovery: false };

export const DEFAULT_AREAS = {
  deriv: {
    id: 'deriv', label: 'Deriv (gold multipliers)', kind: 'deriv', enabled: true, currency: 'USD', timeZone: 'UTC',
    symbol: 'frxXAUUSD', strategy: 'london_breakout', contract: 'multiplier', granularity: 3600,
    multipliers: [50, 100, 150, 200, 250, 500], minStake: 1, maxExposurePct: 10, pollSeconds: 30,
    maxOrderNotional: 10, // stake per trade, account currency
    risk: { maxStakePctPerTrade: 1, dailyLossLimitPct: 2, maxDrawdownPct: 5, maxTradesPerDay: 6, maxConsecutiveLosses: 3, coolOffMinutes: 60, tradeCooldownSeconds: 60 },
  },
  us_market: {
    id: 'us_market', label: 'US market (index ETFs)', kind: 'equity', broker: 'alpaca', enabled: true, currency: 'USD', timeZone: 'America/New_York',
    symbols: ['SPY', 'QQQ'], decideAfter: '09:45', pollSeconds: 300, riskPct: 1, maxPositionPct: 40, maxOrderNotional: 1000,
    params: { fast: 50, slow: 200, band: 0.005, atrPeriod: 20, stopAtr: 3 }, risk: equityRisk,
  },
  us_stock: {
    id: 'us_stock', label: 'US stocks (large caps)', kind: 'equity', broker: 'alpaca', enabled: true, currency: 'USD', timeZone: 'America/New_York',
    symbols: ['AAPL', 'MSFT', 'NVDA'], decideAfter: '09:45', pollSeconds: 300, riskPct: 0.5, maxPositionPct: 15, maxOrderNotional: 500,
    params: { fast: 50, slow: 200, band: 0.01, atrPeriod: 20, stopAtr: 3 }, risk: equityRisk,
  },
  jse: {
    id: 'jse', label: 'Jamaica Stock Exchange', kind: 'equity', broker: 'jse', enabled: true, currency: 'JMD', timeZone: 'America/Jamaica',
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
