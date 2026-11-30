'use strict';
/**
 * Pattern evidence: do the pattern detectors predict anything on recorded candles?
 *
 * An event study, run walk-forward so nothing sees the future:
 * - the detector only ever gets the bars up to bar i (a rolling window);
 * - a pattern is an event on the first bar it is reported as confirmed;
 * - entry is the next bar's open, exit the close h bars later, measured in ATR(14) units known at bar i and
 *   signed by the pattern's direction;
 * - the excess is measured against every bar's same move (the unconditional drift), so a pattern is not credited
 *   for a market that simply went up;
 * - events closer than h bars apart are thinned, so overlapping holds don't count twice;
 * - discovery on the first 70% of bars with Benjamini–Hochberg across every pattern and horizon, then the last 30%
 *   must agree on its own.
 *
 * Read-only research. Nothing here feeds the confluence engine, a strategy, a stake or a gate.
 */

const { detectAllPatterns } = require('./detectors');
const { normCandles, atrSeries } = require('./detectors/shared');
const S = require('./robustStats');

const DEFAULTS = {
  horizons: [1, 3, 6, 12, 24],
  window: 250,
  minEvents: 20,
  minHoldout: 10,
  fdr: 0.1,
  holdoutFraction: 0.3,
  costAtr: 0,
  bootstrapSamples: 1000,
  seed: 7,
};

function checkOptions(o) {
  if (!Array.isArray(o.horizons) || !o.horizons.length || o.horizons.some((h) => !Number.isInteger(h) || h < 1 || h > 200))
    throw new Error('Horizons must be whole numbers of bars from 1 to 200.');
  if (!Number.isInteger(o.window) || o.window < 50 || o.window > 2000) throw new Error('The window must be 50–2,000 bars.');
  if (!(o.holdoutFraction > 0.1 && o.holdoutFraction < 0.6)) throw new Error('The hold-out must be 10–60% of the bars.');
  if (!(o.fdr > 0 && o.fdr < 0.5)) throw new Error('The false discovery rate must be between 0 and 0.5.');
  if (!(o.costAtr >= 0 && o.costAtr < 1)) throw new Error('The cost must be 0–1 ATR.');
}

// Thin a time-ordered event list so no two holds of h bars overlap.
function thin(events, h) {
  const out = [];
  let last = -Infinity;
  for (const e of events) if (e.bar >= last + h) { out.push(e); last = e.bar; }
  return out;
}

function stats(values, hits, o, seed) {
  if (values.length < 2) return { n: values.length, mean: values[0] ?? null, p: null };
  const t = S.tTest(values);
  const wins = hits.filter(Boolean).length;
  return {
    n: values.length,
    mean: t.mean,
    sd: t.sd,
    t: t.t,
    p: t.p,
    ci: values.length >= 10 ? S.bootstrapMeanCi(values, { samples: o.bootstrapSamples, seed }) : null,
    hitRate: wins / values.length,
  };
}

function eventStudy(rawCandles, options = {}) {
  const o = { ...DEFAULTS, ...options };
  o.horizons = [...new Set(o.horizons)].sort((a, b) => a - b);
  checkOptions(o);
  const detect = typeof o.detect === 'function' ? o.detect : detectAllPatterns;
  const candles = normCandles(rawCandles);
  const maxH = o.horizons.at(-1);
  if (candles.length < o.window + maxH + 100) throw new Error(`Need at least ${o.window + maxH + 100} clean candles.`);
  const n = candles.length, atr = atrSeries(candles, 14);
  const hasVolume = candles.some((c) => c.volume > 0);
  const split = Math.floor(n * (1 - o.holdoutFraction));

  // 1. Walk forward and collect first confirmations.
  const seen = new Set(), events = [], neutral = new Map(), lags = new Map();
  const timeIndex = new Map(candles.map((c, i) => [c.time, i]));
  for (let i = o.window - 1; i < n - 1; i++) {
    const res = detect(candles.slice(i - o.window + 1, i + 1), { symbol: o.symbol });
    const warmup = i === o.window - 1;
    for (const p of res?.patterns || []) {
      if (!p || seen.has(p.id) || p.status !== 'confirmed') continue;
      seen.add(p.id);
      if (warmup) continue; // already on the chart before the study starts: not a new event
      const name = String(p.name || 'Unnamed').slice(0, 80);
      if (p.direction !== 'bullish' && p.direction !== 'bearish') { neutral.set(name, (neutral.get(name) || 0) + 1); continue; }
      const key = name + '|' + p.direction;
      const at = timeIndex.get(Number(p.confirmedAt ?? p.detectedAt));
      if (at !== undefined) (lags.get(key) || lags.set(key, []).get(key)).push(i - at);
      events.push({ key, name, category: String(p.category || ''), direction: p.direction, bar: i, time: candles[i].time });
    }
  }

  // 2. The unconditional move at each horizon, from every bar the study could have entered on.
  const move = (i, h) => (i + h < n && atr[i] > 0 ? (candles[i + h].close - candles[i + 1].open) / atr[i] : null);
  const baseline = {};
  for (const h of o.horizons) {
    const disc = [], all = [];
    for (let i = o.window - 1; i + h < n; i++) {
      const m = move(i, h);
      if (m === null) continue;
      all.push(m);
      if (i + h < split) disc.push(m);
    }
    baseline[h] = {
      mean: all.reduce((a, b) => a + b, 0) / all.length,
      discoveryMean: disc.reduce((a, b) => a + b, 0) / disc.length,
      upShare: all.filter((x) => x > 0).length / all.length,
      bars: all.length,
    };
  }

  // 3. Per pattern and horizon.
  const groups = new Map();
  for (const e of events) (groups.get(e.key) || groups.set(e.key, []).get(e.key)).push(e);
  const rows = [], tests = [];
  for (const [key, list] of groups) {
    const { name, category, direction } = list[0];
    const sign = direction === 'bullish' ? 1 : -1;
    const lag = (lags.get(key) || []).sort((a, b) => a - b);
    const row = {
      name, category, direction,
      events: list.length,
      times: list.map((e) => e.time), // V2: when each event happened, for the chart
      bars: list.map((e) => e.bar),
      medianLagBars: lag.length ? lag[Math.floor(lag.length / 2)] : null,
      flags: [],
      byHorizon: {},
    };
    if (category === 'volume_liquidity' && !hasVolume) row.flags.push('no_volume_in_data');
    for (const h of o.horizons) {
      const measure = (subset, base) => {
        const usable = thin(subset, h).filter((e) => move(e.bar, h) !== null);
        const values = usable.map((e) => sign * (move(e.bar, h) - base) - o.costAtr);
        const hits = usable.map((e) => sign * move(e.bar, h) > o.costAtr);
        return stats(values, hits, o, o.seed + h);
      };
      const all = measure(list, baseline[h].mean);
      const discovery = measure(list.filter((e) => e.bar + h < split), baseline[h].discoveryMean);
      const holdout = measure(list.filter((e) => e.bar >= split), baseline[h].mean);
      const cell = { all, discovery, holdout, verdict: 'too_few_events' };
      if (discovery.n >= o.minEvents && discovery.p !== null) tests.push({ cell, p: discovery.p });
      row.byHorizon[h] = cell;
    }
    rows.push(row);
  }

  // 4. Control the false discovery rate across everything tested, then ask the hold-out.
  const bh = tests.length ? S.benjaminiHochberg(tests.map((t) => t.p), o.fdr) : { adjusted: [], rejected: [] };
  tests.forEach((t, k) => {
    const c = t.cell;
    c.discovery.q = bh.adjusted[k];
    if (!bh.rejected[k]) { c.verdict = 'no_evidence'; return; }
    const h = c.holdout, same = h.n >= o.minHoldout && Math.sign(h.mean) === Math.sign(c.discovery.mean);
    const oneSided = h.t === null || h.t === undefined ? null : 1 - S.studentTCdf(Math.sign(c.discovery.mean) * h.t, h.n - 1);
    c.holdout.pOneSided = oneSided;
    c.verdict = same && oneSided !== null && oneSided < 0.05 ? 'held_out_of_sample' : h.n < o.minHoldout ? 'found_too_few_to_check' : 'found_then_failed_hold_out';
  });
  rows.sort((a, b) => b.events - a.events || a.name.localeCompare(b.name));
  const verdicts = rows.flatMap((r) => Object.values(r.byHorizon).map((c) => c.verdict));
  const count = (v) => verdicts.filter((x) => x === v).length;
  return {
    symbol: o.symbol || null,
    bars: n,
    from: candles[0].time,
    to: candles.at(-1).time,
    splitTime: candles[split].time,
    window: o.window,
    horizons: o.horizons,
    costAtr: o.costAtr,
    fdr: o.fdr,
    hasVolume,
    baseline,
    patterns: rows,
    neutralSkipped: Object.fromEntries([...neutral].sort((a, b) => b[1] - a[1])),
    summary: {
      events: events.length,
      patterns: rows.length,
      tested: tests.length,
      discoveries: bh.rejected.filter(Boolean).length,
      heldOut: count('held_out_of_sample'),
      failedHoldOut: count('found_then_failed_hold_out'),
    },
    method:
      'Walk-forward event study: detector sees bars up to i only; entry next open, exit close at i+h, ATR(14) units, ' +
      'signed by direction, minus the unconditional move; overlapping events thinned; BH across patterns and horizons ' +
      'on the first 70%, then the last 30% must agree (one-sided p < 0.05). Before costs unless costAtr is set. ' +
      'A description of recorded history, not a forecast.',
  };
}

// ---------- plotting ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLORS = {
  held_out_of_sample: '#3d8c6e',
  found_then_failed_hold_out: '#c9a227',
  found_too_few_to_check: '#c9a227',
  no_evidence: '#8e9fb9',
  too_few_events: '#8e9fb9',
};
const LABELS = {
  held_out_of_sample: 'Held out of sample',
  found_then_failed_hold_out: 'Found, then failed the hold-out',
  found_too_few_to_check: 'Found, too few to check',
  no_evidence: 'No evidence after correction',
};

// The pattern plot: each pattern's mean excess move with its 95% interval, at one horizon, sorted.
// With a limit, both ends are kept (the best and the worst), so the plot never shows only the winners.
function forestRows(study, horizon, { limit = Infinity } = {}) {
  const all = study.patterns
    .map((p) => ({ p, c: p.byHorizon[horizon] }))
    .filter(({ c }) => c && c.all.n >= 10 && c.all.ci)
    .sort((a, b) => b.c.all.mean - a.c.all.mean);
  const keep = all.length <= limit ? all : [...all.slice(0, Math.ceil(limit / 2)), ...all.slice(all.length - Math.floor(limit / 2))];
  return keep
    .map(({ p, c }) => ({
      name: p.name, direction: p.direction, flags: p.flags,
      n: c.all.n, mean: c.all.mean, low: c.all.ci.low, high: c.all.ci.high,
      verdict: c.verdict, q: c.discovery.q ?? null,
    }));
}
function forestSvg(study, horizon, { limit = Infinity, title } = {}) {
  const rows = forestRows(study, horizon, { limit }), total = forestRows(study, horizon).length;
  const W = 900, left = 300, right = 40, top = 56, rowH = 18, H = top + Math.max(1, rows.length) * rowH + 50;
  const span = rows.length ? Math.max(0.25, ...rows.map((r) => Math.max(Math.abs(r.low), Math.abs(r.high)))) : 1;
  const x = (v) => left + ((v + span) / (2 * span)) * (W - left - right);
  const heading = title || `Pattern evidence · ${study.symbol || 'recorded candles'} · ${horizon} bar${horizon === 1 ? '' : 's'} ahead`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(heading)}: mean excess move after each pattern, with 95% intervals" font-family="system-ui, sans-serif" font-size="12">`,
    `<rect width="${W}" height="${H}" fill="#121820"/>`,
    `<text x="16" y="24" fill="#e8ecf2" font-size="15" font-weight="600">${esc(heading)}</text>`,
    `<text x="16" y="42" fill="#8e9fb9">${esc(`${rows.length < total ? `The ${rows.length} best and worst of ${total}` : `All ${total}`} patterns with 10+ events: mean excess move in ATR, signed by direction (right = it was right), 95% interval.`)}</text>`,
    `<line x1="${x(0)}" y1="${top - 6}" x2="${x(0)}" y2="${H - 40}" stroke="#46536e"/>`,
  ];
  rows.forEach((r, i) => {
    const y = top + i * rowH + rowH / 2, color = COLORS[r.verdict] || COLORS.no_evidence;
    const label = (r.name.length > 34 ? r.name.slice(0, 33) + '…' : r.name) + (r.direction === 'bullish' ? ' ▲' : ' ▼');
    out.push(
      `<g><title>${esc(`${r.name} (${r.direction}), n=${r.n}, mean ${r.mean.toFixed(3)} ATR, 95% ${r.low.toFixed(3)} to ${r.high.toFixed(3)}, ${LABELS[r.verdict] || 'not tested'}${r.flags.length ? ', ' + r.flags.join(', ') : ''}`)}</title>`,
      `<text x="${left - 52}" y="${y + 4}" fill="#e8ecf2" text-anchor="end">${esc(label)}</text>`,
      `<text x="${left - 8}" y="${y + 4}" fill="#8e9fb9" text-anchor="end">${r.n}</text>`,
      `<line x1="${x(r.low).toFixed(1)}" y1="${y}" x2="${x(r.high).toFixed(1)}" y2="${y}" stroke="${color}" stroke-width="2"/>`,
      `<circle cx="${x(r.mean).toFixed(1)}" cy="${y}" r="4" fill="${color}"${r.flags.length ? ' fill-opacity="0.4"' : ''}/></g>`,
    );
  });
  if (!rows.length) out.push(`<text x="${left}" y="${top + 12}" fill="#8e9fb9">No pattern had 10 or more separate events at this horizon.</text>`);
  const axisY = H - 30;
  for (const v of [-span, -span / 2, 0, span / 2, span])
    out.push(`<text x="${x(v).toFixed(1)}" y="${axisY}" fill="#8e9fb9" text-anchor="middle">${v.toFixed(2)}</text>`);
  [['held_out_of_sample', 'Held out of sample', 16], ['found_then_failed_hold_out', 'Found, not confirmed', 170], ['no_evidence', 'No evidence', 340]]
    .forEach(([k, label, lx]) => out.push(`<circle cx="${lx + 5}" cy="${H - 11}" r="4" fill="${COLORS[k]}"/><text x="${lx + 14}" y="${H - 7}" fill="#8e9fb9">${label}</text>`));
  out.push(`<text x="${W - 16}" y="${H - 7}" fill="#8e9fb9" text-anchor="end">Pale dot: ran without the data it needs</text>`);
  out.push('</svg>');
  return out.join('');
}

module.exports = { eventStudy, forestRows, forestSvg, thin, DEFAULTS };
