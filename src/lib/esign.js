/**
 * Electronic signatures for CAPA approval, modelled on 21 CFR Part 11 §11.50, §11.70, §11.200
 * and ISO 13485 §4.2.5 (records) / §8.5.2 (review of corrective action).
 *
 * - Two identification components: the signer's Atlassian session (who) and a signing PIN
 *   that only they know (re-confirmed at every signature). The PIN is stored as a salted
 *   PBKDF2-SHA256 hash; the app never keeps the PIN itself.
 * - Manifestation: each signature records the printed name, time (UTC) and meaning.
 * - Binding: each signature includes the SHA-256 of the exact plan it approves. Any later
 *   change to the plan voids the signature, and launch refuses a plan whose hash does not
 *   match its signatures.
 * - Separation of duties: the person who reported the nonconformance cannot approve its CAPA
 *   (configurable), the AI can never sign, and a two-person rule needs distinct signers.
 * - Lockout: five wrong PINs lock signing for 15 minutes.
 */
import { pbkdf2, randomBytes, timingSafeEqual } from 'crypto';
import { kvs } from '@forge/kvs';
import { sha256, canonical } from './ledger';

export const PIN_ITERATIONS = 310000; // OWASP guidance for PBKDF2-HMAC-SHA256
export const MAX_ATTEMPTS = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const SIGNED_FIELDS = ['problemStatement', 'fiveWhys', 'rootCause', 'correctiveAction', 'preventiveAction', 'effectivenessDays'];

// Defaults let a single evaluator run the whole demo (demo issues are reported by the person who loads them).
// Teams turn on separation of duties and the two-person rule in CAPA Copilot setup.
export const DEFAULT_SIGNOFF_POLICY = { requiredSignatures: 1, separateFromReporter: false };

const signerKey = (accountId) => `signer-${accountId}`;

const derive = (pin, salt, iterations) =>
  new Promise((resolve, reject) => pbkdf2(String(pin), Buffer.from(salt, 'hex'), iterations, 32, 'sha256', (e, key) => (e ? reject(e) : resolve(key))));

/** Rules for a new PIN. Returns an error message or null. */
export function pinProblem(pin) {
  const p = String(pin || '');
  if (p.length < 6) return 'Use at least 6 characters.';
  if (p.length > 64) return 'Use at most 64 characters.';
  if (/^(.)\1+$/.test(p)) return 'Do not repeat one character.';
  if ('0123456789012345678909876543210'.includes(p) || 'abcdefghijklmnopqrstuvwxyz'.includes(p.toLowerCase())) return 'Do not use a simple sequence.';
  return null;
}

export async function signerStatus(accountId) {
  const s = await kvs.get(signerKey(accountId));
  return {
    hasPin: Boolean(s?.hash),
    lockedUntil: s?.lockedUntil && s.lockedUntil > Date.now() ? s.lockedUntil : null,
    createdAt: s?.createdAt || null,
    resetAt: !s?.hash && s?.resetAt ? s.resetAt : null,
    resetByName: !s?.hash && s?.resetAt ? s.resetByName || 'a Jira administrator' : null,
  };
}

/** Sets or changes the signing PIN. Changing it needs the current PIN. */
export async function setPin(accountId, pin, currentPin) {
  if (!accountId) throw new Error('No user.');
  const problem = pinProblem(pin);
  if (problem) throw new Error(`PIN not set. ${problem}`);
  const existing = await kvs.get(signerKey(accountId));
  if (existing?.hash) await checkPin(accountId, currentPin);
  const salt = randomBytes(16).toString('hex');
  const hash = (await derive(pin, salt, PIN_ITERATIONS)).toString('hex');
  await kvs.set(signerKey(accountId), { salt, hash, iterations: PIN_ITERATIONS, createdAt: new Date().toISOString(), failed: 0, lockedUntil: null });
  return { ok: true };
}

/**
 * An admin can clear a forgotten or locked PIN; the user then sets a new one.
 * The record keeps who reset it and when (no PIN hash), so the signer is told.
 */
export async function resetPin(accountId, by = null) {
  if (!accountId) throw new Error('Choose the person whose PIN to reset.');
  await kvs.set(signerKey(accountId), { resetAt: new Date().toISOString(), resetBy: by?.accountId || null, resetByName: by?.name || null });
  return { ok: true };
}

/** Throws unless the PIN is right. Counts failures and locks after MAX_ATTEMPTS. */
export async function checkPin(accountId, pin) {
  const s = await kvs.get(signerKey(accountId));
  if (!s?.hash) throw new Error('Set your signing PIN first.');
  if (s.lockedUntil && s.lockedUntil > Date.now()) {
    throw new Error(`Signing is locked after ${MAX_ATTEMPTS} wrong PINs. Try again after ${new Date(s.lockedUntil).toISOString().slice(11, 16)} UTC.`);
  }
  const given = await derive(pin ?? '', s.salt, s.iterations);
  const ok = given.length === 32 && timingSafeEqual(given, Buffer.from(s.hash, 'hex'));
  if (!ok) {
    const failed = (s.failed || 0) + 1;
    const locked = failed >= MAX_ATTEMPTS;
    await kvs.set(signerKey(accountId), { ...s, failed: locked ? 0 : failed, lockedUntil: locked ? Date.now() + LOCK_MS : null });
    throw new Error(locked ? `Wrong PIN. Signing is locked for ${LOCK_MS / 60000} minutes.` : `Wrong PIN. ${MAX_ATTEMPTS - failed} attempts left.`);
  }
  if (s.failed || s.lockedUntil) await kvs.set(signerKey(accountId), { ...s, failed: 0, lockedUntil: null });
  return true;
}

/** Fingerprint of exactly what is being signed. Whitespace at the ends does not count. */
export function planHash(plan) {
  const body = {};
  for (const f of SIGNED_FIELDS) {
    const v = plan?.[f];
    body[f] = f === 'effectivenessDays' ? Number(v) || null : String(v ?? '').trim();
  }
  // The pre-registered effectiveness criterion is signed too (plans from before it existed hash as before).
  if (plan?.criterion) body.criterion = plan.criterion;
  return sha256(canonical(body));
}

/** Signatures that still match the plan, one per person. */
export function validSignatures(signatures = [], plan) {
  const h = planHash(plan);
  const seen = new Set();
  return signatures.filter((s) => s.planHash === h && !s.voided && !seen.has(s.accountId) && seen.add(s.accountId));
}

/**
 * Separation-of-duties check. Returns an error message or null.
 * `people` holds the issue's reporter; the AI actor never has an accountId so it can never sign.
 */
export function dutyConflict(accountId, { reporterId }, policy = DEFAULT_SIGNOFF_POLICY) {
  if (!accountId) return 'Only a signed-in person can sign.';
  if (policy.separateFromReporter && reporterId && reporterId === accountId) {
    return 'You reported this nonconformance, so someone else must approve its CAPA (separation of duties).';
  }
  return null;
}

export const normalizePolicy = (p = {}) => ({
  requiredSignatures: [1, 2, 3].includes(Number(p.requiredSignatures)) ? Number(p.requiredSignatures) : DEFAULT_SIGNOFF_POLICY.requiredSignatures,
  separateFromReporter: p.separateFromReporter === undefined ? DEFAULT_SIGNOFF_POLICY.separateFromReporter : Boolean(p.separateFromReporter),
});
