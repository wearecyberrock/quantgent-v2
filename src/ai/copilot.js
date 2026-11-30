import { z } from 'zod/v4';
import { askJSON } from './providers.js';
import { chartBrief } from '../chart/ai.js';

/**
 * The AI co-pilot: checks whether a strategy's signal and what the chart shows (patterns, their records here,
 * structure) line up, then takes, adjusts or skips the trade; in autonomous mode it may also propose its own.
 *
 * Modes:  off | advise (logs its view, changes nothing) | confirm (a strategy trade needs its yes) |
 *         autonomous (confirm + its own trades)
 *
 * What it may change is bounded in code: the stop distance (0.75x-1.5x of the strategy's) and the target
 * (1R-3R). It never sets position size: the risk-per-trade setting and the gate always do.
 */
export const COPILOT_MODES = ['off', 'advise', 'confirm', 'autonomous'];
export const LIMITS = { stopMultiplier: [0.75, 1.5], targetR: [1, 3], proposalStopAtr: [0.8, 3], minConfidence: 0.65 };
const clamp = (x, [lo, hi]) => Math.min(hi, Math.max(lo, Number.isFinite(x) ? x : 1));

export const Decision = z.object({
  action: z.enum(['take', 'adjust', 'skip']),
  alignment: z.enum(['aligned', 'mixed', 'conflicting']),
  confidence: z.number(),
  stopMultiplier: z.number(),
  targetR: z.number().nullable(),
  reason: z.string(),
});
export const Proposal = z.object({
  action: z.enum(['buy', 'sell', 'none']),
  confidence: z.number(),
  stopAtr: z.number(),
  targetR: z.number(),
  reason: z.string(),
});

const RULES = `You are the risk-aware co-pilot of an automatic trading bot on Deriv multipliers. You see one market's recent candles, its swing structure, every chart pattern detected now with that pattern's own track record on THIS market, the strategy's signal (if any) with the strategy's research status, and the bot's recent results.

Judge alignment: does the strategy's direction agree with the structure (trend, key zones near price, room to the next opposing zone) and with the patterns that have a decent record here? Patterns with weak or unknown records count for little.

Be selective and honest. Skipping is fine. Never invent prices. Keep "reason" to 1-3 plain sentences naming what lines up or conflicts (cite pattern records, e.g. "seen 40x here, moved its way 58%").`;

/** Review a strategy signal. Returns a bounded decision. */
export async function review({ chart, signal, strategy, recent = [], provider, model, deps }) {
  const user = JSON.stringify({
    task: 'Decide take / adjust / skip for this strategy signal.',
    adjustRules: `stopMultiplier ${LIMITS.stopMultiplier.join('-')} (1 = strategy's stop), targetR ${LIMITS.targetR.join('-')} or null to keep the strategy's target.`,
    signal: { direction: signal.type === 'MULTUP' ? 'buy (up)' : 'sell (down)', reason: signal.reason, stopDistance: signal.stopDistance, targetR: signal.rr, holdBars: signal.holdBars, strategy: strategy.name, strategyResearch: strategy.research || 'unknown' },
    recentResults: recent.slice(-10),
    chart: chartBrief(chart, { bars: 120 }),
  });
  const r = await askJSON({ system: RULES, user, schema: Decision, provider, model, deps });
  const d = r.data;
  return { ...d, confidence: clamp(d.confidence, [0, 1]), stopMultiplier: d.action === 'adjust' ? clamp(d.stopMultiplier, LIMITS.stopMultiplier) : 1, targetR: d.action === 'adjust' && d.targetR != null ? clamp(d.targetR, LIMITS.targetR) : null, model: r.model, provider: r.provider };
}

/** Autonomous mode: may the AI open its own trade on this candle? */
export async function propose({ chart, recent = [], provider, model, deps }) {
  const user = JSON.stringify({
    task: 'No strategy signal on this candle. Propose a trade ONLY if structure and well-recorded patterns clearly line up; otherwise action "none".',
    rules: `stopAtr ${LIMITS.proposalStopAtr.join('-')} (stop distance in ATRs), targetR ${LIMITS.targetR.join('-')}, confidence 0-1 (below ${LIMITS.minConfidence} is ignored).`,
    recentResults: recent.slice(-10),
    chart: chartBrief(chart, { bars: 120 }),
  });
  const r = await askJSON({ system: RULES, user, schema: Proposal, provider, model, deps });
  const p = r.data;
  return { ...p, confidence: clamp(p.confidence, [0, 1]), stopAtr: clamp(p.stopAtr, LIMITS.proposalStopAtr), targetR: clamp(p.targetR, LIMITS.targetR), model: r.model, provider: r.provider };
}

/** Outcome in R of a would-be trade, from candles after it (stop checked before target in a bar). null = not finished yet. */
export function shadowOutcome(candles, s) {
  const i = candles.findIndex((c) => c.time === s.time);
  if (i < 0) return null;
  const up = s.type === 'MULTUP', stop = up ? s.entry - s.stopDistance : s.entry + s.stopDistance;
  const target = s.rr ? (up ? s.entry + s.rr * s.stopDistance : s.entry - s.rr * s.stopDistance) : null;
  for (let j = i + 1; j <= i + s.holdBars; j++) {
    const c = candles[j]; if (!c) return null;
    if (up ? c.low <= stop : c.high >= stop) return -1;
    if (target != null && (up ? c.high >= target : c.low <= target)) return s.rr;
    if (j === i + s.holdBars) return Number((((up ? c.close - s.entry : s.entry - c.close)) / s.stopDistance).toFixed(2));
  }
  return null;
}

/** Is the co-pilot helping? Compares AI-approved trades, AI-skipped signals (what they would have done) and AI's own trades. */
export function scorecard(events, shadows) {
  const settled = events.filter((e) => e.type === 'deriv-settled' && Number.isFinite(e.r));
  const sum = (xs) => Number(xs.reduce((a, x) => a + x, 0).toFixed(2));
  const group = (rs) => ({ trades: rs.length, totalR: sum(rs), avgR: rs.length ? Number((sum(rs) / rs.length).toFixed(2)) : null, winPct: rs.length ? Math.round(rs.filter((x) => x > 0).length / rs.length * 100) : null });
  const done = shadows.filter((s) => Number.isFinite(s.r));
  return {
    decisions: events.filter((e) => e.type === 'ai-decision').length,
    strategyOnly: group(settled.filter((e) => !e.source || e.source === 'strategy').map((e) => e.r)),
    aiApproved: group(settled.filter((e) => e.source === 'strategy+ai').map((e) => e.r)),
    aiOwn: group(settled.filter((e) => e.source === 'ai').map((e) => e.r)),
    aiSkippedWouldHave: group(done.map((s) => s.r)),
    pendingSkipped: shadows.length - done.length,
    note: 'The co-pilot helps if the signals it skipped would have lost (negative R) while the trades it approved did better.',
  };
}
