import crypto from 'node:crypto';
import fs from 'node:fs';
import { homePath } from './home.js';
import { readJson, writeAtomic } from './util.js';

/**
 * Real-money arming. An area trades real money only while it holds a valid, unexpired,
 * signed arm. Arms are created by `quantgent arm` (an interactive terminal command) and
 * nowhere else: the MCP server and the HTTP API have no way to create one. Disarming and
 * the kill switch are always available, because they only reduce risk.
 *
 * The signing secret is QUANTGENT_ARM_SECRET if set (keep it out of the agents' environment
 * for the strongest separation), otherwise a random key file in the Quantgent home.
 */
export const MAX_ARM_HOURS = 168;
const file = () => homePath('arm.json');

function secret() {
  if (process.env.QUANTGENT_ARM_SECRET) return process.env.QUANTGENT_ARM_SECRET;
  const keyFile = homePath('arm.key');
  if (!fs.existsSync(keyFile)) writeAtomic(keyFile, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(keyFile, 'utf8').trim();
}
const sign = (body) => crypto.createHmac('sha256', secret()).update(JSON.stringify(body)).digest('hex');
const bodyOf = (a) => ({ area: a.area, limits: a.limits, issuedAt: a.issuedAt, expiresAt: a.expiresAt, account: a.account || null });

export function createArm(area, { maxOrderNotional, maxDailyLoss, hours, account = null }, now = Date.now()) {
  if (!Number.isFinite(maxOrderNotional) || maxOrderNotional <= 0) throw new Error('maxOrderNotional must be a positive number.');
  if (!Number.isFinite(maxDailyLoss) || maxDailyLoss <= 0) throw new Error('maxDailyLoss must be a positive number.');
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_ARM_HOURS) throw new Error(`hours must be between 0 and ${MAX_ARM_HOURS}.`);
  const arm = { area, limits: { maxOrderNotional, maxDailyLoss }, issuedAt: now, expiresAt: now + hours * 3600_000, account };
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
  if (!(a.expiresAt > now)) return null;
  return a;
}

export function disarm(area = null) {
  const all = readJson(file(), {}) || {};
  if (area) delete all[area]; else for (const k of Object.keys(all)) delete all[k];
  writeAtomic(file(), JSON.stringify(all, null, 2));
}
export const armSummary = (area) => {
  const a = getArm(area);
  return a ? { armed: true, expiresAt: new Date(a.expiresAt).toISOString(), ...a.limits, account: a.account } : { armed: false };
};
