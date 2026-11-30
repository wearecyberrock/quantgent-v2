import { bounded, round2, floor2 } from './util.js';

/**
 * Risk budgets, independent of any strategy. No loss-chasing, no martingale.
 * Ported from Quantgent V1 (RiskEngine) and extended with mark() for equity accounts.
 */
export class RiskEngine {
  constructor(opts = {}) {
    this.maxStakePctPerTrade = bounded(opts.maxStakePctPerTrade, 0.1, 100, 2);
    this.dailyLossLimitPct = bounded(opts.dailyLossLimitPct, 0.5, 50, 5);
    this.maxDrawdownPct = bounded(opts.maxDrawdownPct, 1, 50, 15);
    this.maxTradesPerDay = Math.floor(bounded(opts.maxTradesPerDay, 1, 1000, 50));
    this.maxConsecutiveLosses = Math.floor(bounded(opts.maxConsecutiveLosses, 1, 100, 4));
    this.coolOffMinutes = bounded(opts.coolOffMinutes, 1, 1440, 30);
    this.tradeCooldownSeconds = bounded(opts.tradeCooldownSeconds, 0, 86400, 0);
    this.maxDailyStops = Math.floor(bounded(opts.maxDailyStops, 1, 20, 3));
    this.recoveryWinsRequired = Math.floor(bounded(opts.recoveryWinsRequired, 1, 10, 2));
    this.enableRecovery = opts.enableRecovery !== false;
    this.timeZone = opts.timeZone || 'UTC';
    this.clock = opts.clock || Date.now;
    this.killSwitch = false;
    this.peakBalance = Number.isFinite(opts.startingBalance) && opts.startingBalance > 0 ? opts.startingBalance : 0;
    this.reset(this.peakBalance);
    if (opts.state) this.restore(opts.state);
  }

  _today() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.timeZone }).format(new Date(this.clock()));
  }
  reset(startBalance) {
    this.day = this._today();
    this.dayStartBalance = startBalance;
    this.dayPnl = 0; this.trades = 0; this.lossStreak = 0; this.coolOffUntil = 0; this.nextTradeAt = 0;
    this.dailyStops = 0; this.recoveryMode = false; this.recoveryWins = 0; this.hardStopToday = false;
  }
  rollDay(balance) { if (this._today() !== this.day) this.reset(balance); }
  /** Equity accounts: today's P&L is the change in equity since the day started. */
  mark(balance) {
    this.rollDay(balance);
    if (!this.dayStartBalance) this.dayStartBalance = balance;
    this.dayPnl = round2(balance - this.dayStartBalance);
  }
  remainingLossBudget() { return Math.max(0, this.dayStartBalance * this.dailyLossLimitPct / 100 + this.dayPnl); }

  /** Largest stake allowed now, rounded DOWN so cent rounding can never exceed a cap. */
  stakeFor(balance) {
    if (!Number.isFinite(balance) || balance <= 0) return 0;
    const drawdownBudget = Math.max(0, balance - this.peakBalance * (1 - this.maxDrawdownPct / 100));
    const base = floor2(Math.min(balance, balance * this.maxStakePctPerTrade / 100, this.remainingLossBudget(), drawdownBudget));
    return this.enableRecovery && this.recoveryMode ? floor2(base * 0.5) : base;
  }

  allows(balance) {
    if (!Number.isFinite(balance) || balance <= 0) return no('Balance must be finite and positive.');
    this.rollDay(balance);
    if (!this.dayStartBalance) this.dayStartBalance = balance; // first sight of the account today
    this.peakBalance = Math.max(this.peakBalance, balance);
    if (this.killSwitch) return no('Kill switch is on.');
    if (this.hardStopToday) return no(`Hard stop for today after ${this.dailyStops} risk stops. Resumes next day.`);
    const now = this.clock();
    if (now < this.coolOffUntil) return no(`Cooling off after losses: ${Math.ceil((this.coolOffUntil - now) / 60000)} min left.`);
    if (this.coolOffUntil) { this.coolOffUntil = 0; this.lossStreak = 0; }
    if (now < this.nextTradeAt) return no('Trade cooldown is active.');
    if (this.trades >= this.maxTradesPerDay) return no(`Daily trade limit reached (${this.maxTradesPerDay}).`);
    if (this.remainingLossBudget() < 0.01) return no(`Daily loss limit reached (${this.dailyLossLimitPct}% of the day's start).`);
    if (balance <= this.peakBalance * (1 - this.maxDrawdownPct / 100) + 1e-9) return no('Maximum drawdown limit reached.');
    const stake = this.stakeFor(balance);
    if (stake <= 0) return no('Balance too low to trade within limits.');
    return { allowed: true, stake };
  }

  record(profit) {
    if (!Number.isFinite(profit)) throw new Error('Settlement profit must be finite.');
    this.trades++;
    this.dayPnl = round2(this.dayPnl + profit);
    this.nextTradeAt = this.clock() + this.tradeCooldownSeconds * 1000;
    if (profit < 0) {
      if (this.recoveryMode) this.recoveryWins = 0;
      this.lossStreak++;
      if (this.lossStreak >= this.maxConsecutiveLosses) {
        this.coolOffUntil = this.clock() + this.coolOffMinutes * 60000;
        this.dailyStops++;
        if (this.enableRecovery) { this.recoveryMode = true; this.recoveryWins = 0; }
        if (this.dailyStops >= this.maxDailyStops) this.hardStopToday = true;
      }
    } else if (profit > 0) {
      this.lossStreak = 0;
      if (this.recoveryMode && ++this.recoveryWins >= this.recoveryWinsRequired) { this.recoveryMode = false; this.recoveryWins = 0; }
    }
  }

  exportState() {
    return Object.fromEntries(['day', 'dayStartBalance', 'dayPnl', 'trades', 'lossStreak', 'coolOffUntil', 'nextTradeAt', 'peakBalance', 'killSwitch', 'dailyStops', 'recoveryMode', 'recoveryWins', 'hardStopToday'].map((k) => [k, this[k]]));
  }
  restore(s) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s.day) || typeof s.killSwitch !== 'boolean') throw new Error('Invalid saved risk state; inspect it before restarting.');
    for (const k of ['dayStartBalance', 'dayPnl', 'trades', 'lossStreak', 'coolOffUntil', 'nextTradeAt', 'peakBalance']) {
      if (!Number.isFinite(s[k]) || (k !== 'dayPnl' && s[k] < 0)) throw new Error(`Invalid saved risk state: ${k}`);
    }
    Object.assign(this, {
      day: s.day, dayStartBalance: s.dayStartBalance, dayPnl: s.dayPnl, trades: s.trades, lossStreak: s.lossStreak,
      coolOffUntil: s.coolOffUntil, nextTradeAt: s.nextTradeAt, peakBalance: s.peakBalance, killSwitch: s.killSwitch,
      dailyStops: Number.isFinite(s.dailyStops) ? s.dailyStops : 0, recoveryMode: !!s.recoveryMode,
      recoveryWins: Number.isFinite(s.recoveryWins) ? s.recoveryWins : 0, hardStopToday: !!s.hardStopToday,
    });
  }
  snapshot() {
    const now = this.clock();
    const coolingOff = now < this.coolOffUntil;
    const stateLabel = this.killSwitch ? 'KILL SWITCH' : this.hardStopToday ? 'HARD STOP' : coolingOff ? 'COOLDOWN' : this.recoveryMode ? 'RECOVERY 0.5x' : 'ACTIVE';
    return {
      ...this.exportState(), stateLabel, coolingOff, tradesToday: this.trades, remainingLossBudget: round2(this.remainingLossBudget()),
      limits: { maxStakePctPerTrade: this.maxStakePctPerTrade, dailyLossLimitPct: this.dailyLossLimitPct, maxDrawdownPct: this.maxDrawdownPct, maxTradesPerDay: this.maxTradesPerDay, maxConsecutiveLosses: this.maxConsecutiveLosses },
    };
  }
}
const no = (reason) => ({ allowed: false, reason });
