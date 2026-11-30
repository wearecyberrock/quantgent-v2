import crypto from 'node:crypto';
import fs from 'node:fs';
import { homePath } from './home.js';
import { readJson, writeAtomic } from './util.js';

/**
 * Real-money switch. An area trades real money only while it holds a valid signed arm
 * (created by `quantgent live on <area>`). The MCP server and the HTTP API cannot create one.
 * Turning it off and the kill switch are always available.
 *
 * The signing secret is QUANTGENT_ARM_SECRET if set (keep it out of the agents' environment
 * for the strongest separation), otherwise a random key file in the Quantgent home.
 */
const file = () => homePath('arm.json');

function secret() {
  if (process.env.QUANTGENT_ARM_SECRET) return process.env.QUANTGENT_ARM_SECRET;
  const keyFile = homePath('arm.key');
  if (!fs.existsSync(keyFile)) writeAtomic(keyFile, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(keyFile, 'utf8').trim();
}
const sign = (body) => crypto.createHmac('sha256', secret()).update(JSON.stringify(body)).digest('hex');
const bodyOf = (a) => ({ area: a.area, limits: a.limits, issuedAt: a.issuedAt, expiresAt: a.expiresAt, account: a.account || null });

/**
 * Switch an area to real money. Caps and expiry are optional: leave them out for no extra cap and no expiry
 * (the area's own config limits still apply).
 */
export function createArm(area, { maxOrderNotional = null, maxDailyLoss = null, hours = null, account = null } = {}, now = Date.now()) {
  const opt = (v, name) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number (or left out).`); return n; };
  maxOrderNotional = opt(maxOrderNotional, 'maxOrderNotional'); maxDailyLoss = opt(maxDailyLoss, 'maxDailyLoss'); hours = opt(hours, 'hours');
  const arm = { area, limits: { maxOrderNotional, maxDailyLoss }, issuedAt: now, expiresAt: hours ? now + hours * 3600_000 : null, account };
  arm.sig = sign(bodyOf(arm));
  const all = readJson(file(), {}) || {};
  all[area] = arm;
  writeAtomic(file(), JSON.stringify(all, null, 2));
  return arm;
}

/** The valid arm for an area, or null. Checked on every order: expiry and signature are never cached. */
export function getArm(area, now = Date.now()) {
  let all;
  try { all = readJson(file(), {}) || {}; } catch { return null; }
  const a = all[area];
  if (!a || typeof a.sig !== 'string') return null;
  const want = Buffer.from(sign(bodyOf(a)));
  const have = Buffer.from(a.sig);
  if (want.length !== have.length || !crypto.timingSafeEqual(want, have)) return null;
  if (a.expiresAt !== null && !(a.expiresAt > now)) return null;
  return a;
}

export function disarm(area = null) {
  const all = readJson(file(), {}) || {};
  if (area) delete all[area]; else for (const k of Object.keys(all)) delete all[k];
  writeAtomic(file(), JSON.stringify(all, null, 2));
}
export const armSummary = (area) => {
  const a = getArm(area);
  return a ? { armed: true, expiresAt: a.expiresAt ? new Date(a.expiresAt).toISOString() : 'never', ...a.limits, account: a.account } : { armed: false };
};
