/**
 * Persistence in Forge Key-Value Storage (data never leaves Atlassian).
 *
 * Keys:
 *   config            -> { projectKey, spaceKey, spaceId, demo: {...} }
 *   capa-<ISSUE-KEY>  -> CAPA record for one nonconformance (draft, approval, audit trail…)
 *   seal-<ISSUE-KEY>  -> head of that record's audit hash chain, kept apart from the record
 *   ledger-<DATE>     -> daily Merkle seal over all chain heads, chained day to day
 *   removed-<ISSUE-KEY> -> tombstone for a deleted record (who, when, last head)
 *
 * CAPA records are listed with a key-prefix query, so there is no shared index to race on.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { chainEvents, headOf, verifyChain, makeDailySeal, verifySealChain } from './ledger';
import { writeWitness } from './witness';

const CONFIG_KEY = 'config';
const PREFIX = 'capa-';
const capaKey = (issueKey) => `${PREFIX}${issueKey}`;

export async function getConfig() {
  return (await kvs.get(CONFIG_KEY)) || {};
}

export async function saveConfig(patch) {
  const next = { ...(await getConfig()), ...patch };
  await kvs.set(CONFIG_KEY, next);
  return next;
}

/** Returns the CAPA record for an issue, or null if none exists yet. */
export async function getCapa(issueKey) {
  return (await kvs.get(capaKey(issueKey))) || null;
}

/** Saves the record and links any new audit events onto its hash chain, then moves the seal. */
export async function saveCapa(issueKey, record) {
  record.updatedAt = new Date().toISOString();
  chainEvents(issueKey, record.audit || (record.audit = []));
  const head = headOf(record.audit);
  const previous = await getSeal(issueKey);
  await kvs.set(capaKey(issueKey), record);
  await kvs.set(sealKey(issueKey), { ...head, at: record.updatedAt });
  // New events: move the external witness (a seal label in the Jira issue history).
  if (head?.hash && previous?.hash !== head.hash) await writeWitness(issueKey, head);
  return record;
}

/** Deleting leaves a tombstone, so the daily seals can tell a removal from tampering. */
export async function deleteCapa(issueKey, { reason = 'removed', by = 'system' } = {}) {
  const record = await getCapa(issueKey);
  if (record) await kvs.set(`removed-${issueKey}`, { at: new Date().toISOString(), reason, by, head: headOf(record.audit || []) });
  await kvs.delete(capaKey(issueKey));
  await kvs.delete(sealKey(issueKey));
}

const sealKey = (issueKey) => `seal-${issueKey}`;
export const getSeal = async (issueKey) => (await kvs.get(sealKey(issueKey))) || null;

/** Integrity of one record: re-computes its chain and compares it with the stored seal. */
export async function verifyCapa(issueKey, record) {
  const rec = record || (await getCapa(issueKey));
  if (!rec) return null;
  return verifyChain(issueKey, rec.audit || [], await getSeal(issueKey));
}

async function listByPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...(page.results || []));
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export const listDailySeals = async () => (await listByPrefix('ledger-')).map((r) => r.value);

/**
 * Writes today's seal over the heads of all CAPA records. Idempotent per day: a second run
 * on the same day re-seals only if something changed, linking to the same previous day.
 */
export async function sealToday(date = new Date().toISOString().slice(0, 10)) {
  // Records from before the ledger: chain them now (their events are flagged sealedLate).
  for (const { issueKey, record } of await listCapas()) {
    if ((record.audit || []).some((e) => !e.hash)) await saveCapa(issueKey, record);
  }
  const capas = await listCapas();
  const leaves = capas
    .map(({ issueKey, record }) => ({ issueKey, ...headOf(record.audit || []) }))
    .filter((l) => l.hash);
  const seals = (await listDailySeals()).filter((s) => s.date < date).sort((a, b) => (a.date < b.date ? -1 : 1));
  const seal = makeDailySeal(date, leaves, seals[seals.length - 1]);
  const existing = await kvs.get(`ledger-${date}`);
  if (existing?.root === seal.root) return existing;
  await kvs.set(`ledger-${date}`, seal);
  return seal;
}

/**
 * Full check: every record's chain and seal, the chain of daily seals, and that every head
 * sealed on the last day is still in its record (or the record has a tombstone).
 */
export async function verifyLedger() {
  const capas = await listCapas();
  const records = [];
  for (const { issueKey, record } of capas) records.push({ issueKey, ...(await verifyCapa(issueKey, record)) });
  const seals = await listDailySeals();
  const sealChain = verifySealChain(seals);
  const byKey = new Map(capas.map((c) => [c.issueKey, c.record]));
  const missing = [];
  const removed = [];
  for (const leaf of sealChain.last?.leaves || []) {
    const rec = byKey.get(leaf.issueKey);
    if (!rec) {
      const tomb = await kvs.get(`removed-${leaf.issueKey}`);
      (tomb ? removed : missing).push(leaf.issueKey);
    } else if (rec.audit?.[leaf.seq]?.hash !== leaf.hash) {
      const r = records.find((x) => x.issueKey === leaf.issueKey);
      if (r && r.ok) Object.assign(r, { ok: false, reason: `History differs from the daily seal of ${sealChain.last.date}.` });
    }
  }
  const broken = records.filter((r) => r.ok === false);
  const unsealed = records.filter((r) => r.unsealed).map((r) => r.issueKey);
  return {
    ok: broken.length === 0 && sealChain.ok && missing.length === 0,
    records: records.length,
    events: records.reduce((n, r) => n + (r.length || 0), 0),
    broken: broken.map((r) => ({ issueKey: r.issueKey, reason: r.reason })),
    unsealed,
    missing,
    removed,
    seals: { ok: sealChain.ok, count: seals.length, reason: sealChain.reason || null, last: sealChain.last ? { date: sealChain.last.date, root: sealChain.last.root, count: sealChain.last.count } : null },
  };
}

/** Returns every CAPA record ({ key, value }) using a key-prefix query. */
export async function listCapas() {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(PREFIX)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    (page.results || []).forEach((r) => {
      if (r.key !== 'capa-index') out.push({ issueKey: r.key.slice(PREFIX.length), record: r.value });
    });
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export async function listCapaKeys() {
  return (await listCapas()).map((c) => c.issueKey);
}

/**
 * Short-lived lock so that a double click or a parallel agent call cannot launch the same
 * CAPA twice. Returns true if this caller owns the lock. KVS has no compare-and-set, so the
 * owner token is re-read after writing to detect a concurrent writer.
 */
const settleMs = () => Number(globalThis.process?.env?.NT_LOCK_SETTLE_MS ?? 150);

export async function acquireLock(name, ttlMs = 120000) {
  const key = `lock-${name}`;
  const current = await kvs.get(key);
  if (current && Date.now() - current.at < ttlMs) return false;
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await kvs.set(key, { token, at: Date.now() });
  await new Promise((r) => setTimeout(r, settleMs()));
  const check = await kvs.get(key);
  return check?.token === token;
}

export async function releaseLock(name) {
  await kvs.delete(`lock-${name}`);
}

/**
 * Runs a read-modify-write of one CAPA record under its lock, so two writers (two signers in the
 * same second, the agent and a person, the SOP watcher and a demo button) cannot overwrite each
 * other's changes. Waits a few seconds for the lock, then asks the person to try again.
 */
export async function withCapaLock(issueKey, fn, { waitMs = 6000, ttlMs = 30000 } = {}) {
  const name = `capa-${issueKey}`;
  const until = Date.now() + waitMs;
  while (!(await acquireLock(name, ttlMs))) {
    if (Date.now() > until) throw new Error('Another change to this CAPA is being saved. Try again in a few seconds.');
    await new Promise((r) => setTimeout(r, 300));
  }
  try {
    return await fn();
  } finally {
    await releaseLock(name).catch(() => null);
  }
}

/**
 * Appends an audit event to a record (does not save). Who did what, when:
 *   actorType: 'ai' | 'human' | 'system'
 */
export function audit(record, { actorType, actorName, actorId = null, event, detail = '' }) {
  record.audit = record.audit || [];
  record.audit.push({ at: new Date().toISOString(), actorType, actorName, actorId, event, detail });
  return record;
}

/** Statuses in the order a CAPA moves through them. */
export const STATUS = {
  DRAFT: 'draft', // proposed by the AI, waiting for human review
  APPROVED: 'approved', // approved by a human, ready to launch
  LAUNCHED: 'launched', // tasks + report created, waiting for effectiveness check
  EFFECTIVE: 'effective', // effectiveness check passed
  NOT_EFFECTIVE: 'not-effective', // recurrence detected after launch: CAPA reopened
};
