/**
 * Tamper-evident audit ledger.
 *
 * Every audit event of a CAPA is linked into a SHA-256 hash chain:
 *
 *   hash(n) = SHA-256( canonical JSON of { issueKey, seq, at, actor…, event, detail, prevHash: hash(n-1) } )
 *
 * so changing, reordering or deleting any past event breaks every hash after it.
 * The chain is anchored three ways, each one stored apart from the record it protects:
 *
 *   1. Head seal: after each save the latest { seq, hash } is written to its own KVS key.
 *      Cutting events off the end of the record (which leaves a valid shorter chain) is
 *      caught because the seal remembers a longer chain.
 *   2. Daily seal: once a day the heads of all CAPAs become leaves of a Merkle tree. The
 *      root is chained to the previous day's root, so rewriting history means rewriting
 *      every daily seal since then, and each CAPA can prove it is in a day's root.
 *   3. The CAPA report page in Confluence prints the head hash. Confluence keeps its own
 *      page history, outside this app's storage.
 */
import { createHash } from 'crypto';

export const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

/** JSON with sorted keys and no whitespace, so the same data always hashes the same. */
export function canonical(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

const HASHED_FIELDS = ['seq', 'at', 'actorType', 'actorName', 'actorId', 'event', 'detail', 'prevHash'];

/** The first prevHash of a chain is bound to the issue, so events cannot be moved between CAPAs. */
export const genesisHash = (issueKey) => sha256(`never-twice/genesis/${issueKey}`);

export function hashEvent(issueKey, event) {
  const body = { issueKey };
  for (const f of HASHED_FIELDS) body[f] = event[f] ?? null;
  return sha256(canonical(body));
}

/**
 * Links every event that has no hash yet onto the chain (mutates the array).
 * Events written before the ledger existed are sealed on the next save and flagged as
 * `sealedLate`, so the report can say they were not protected from the start.
 */
export function chainEvents(issueKey, audit = []) {
  let prev = genesisHash(issueKey);
  const sealedAt = new Date().toISOString();
  audit.forEach((e, i) => {
    if (!e.hash) {
      if (e.at && Date.parse(sealedAt) - Date.parse(e.at) > 5 * 60 * 1000) e.sealedLate = sealedAt;
      e.seq = i;
      e.prevHash = prev;
      e.hash = hashEvent(issueKey, e);
    }
    prev = e.hash;
  });
  return audit;
}

export const headOf = (audit = []) =>
  audit.length ? { seq: audit.length - 1, hash: audit[audit.length - 1].hash } : { seq: -1, hash: null };

/**
 * Re-computes the chain from the start.
 * Returns { ok, length, head, brokenAt, reason }. brokenAt is the first event that fails.
 */
export function verifyChain(issueKey, audit = [], seal = null) {
  // A record written before the ledger existed has no hashes and no seal yet. That is not
  // tampering: it is sealed (and flagged sealedLate) the next time it is saved.
  if (audit.length && !audit.some((e) => e.hash) && !seal) {
    return { ok: null, unsealed: true, length: audit.length, head: null, brokenAt: null, reason: 'Recorded before the audit ledger was enabled. It is sealed at the next change or daily seal.' };
  }
  let prev = genesisHash(issueKey);
  for (let i = 0; i < audit.length; i++) {
    const e = audit[i];
    const fail = (reason) => ({ ok: false, length: audit.length, head: null, brokenAt: i, reason });
    if (!e.hash) return fail(`Event ${i + 1} is not sealed.`);
    if (e.seq !== i) return fail(`Event ${i + 1} is out of order (it says it is event ${Number(e.seq) + 1}).`);
    if (e.prevHash !== prev) return fail(`Event ${i + 1} does not link to the event before it.`);
    if (hashEvent(issueKey, e) !== e.hash) return fail(`Event ${i + 1} was changed after it was recorded.`);
    prev = e.hash;
  }
  const head = headOf(audit);
  if (seal && seal.seq >= 0) {
    if (seal.seq >= audit.length) {
      return {
        ok: false, length: audit.length, head, brokenAt: audit.length,
        reason: `Events were removed: the seal records ${seal.seq + 1} events, the record has ${audit.length}.`,
      };
    }
    if (audit[seal.seq].hash !== seal.hash) {
      return { ok: false, length: audit.length, head, brokenAt: seal.seq, reason: `Event ${seal.seq + 1} does not match its seal.` };
    }
  }
  return { ok: true, length: audit.length, head, brokenAt: null, reason: null };
}

// ---------------------------------------------------------------------------
// Merkle tree for the daily seal
// ---------------------------------------------------------------------------

export const leafHash = ({ issueKey, seq, hash }) => sha256(`leaf:${canonical({ issueKey, seq, hash })}`);
const nodeHash = (a, b) => sha256(`node:${a}${b}`);

/** Leaves are sorted by issue key, so the root does not depend on storage order. */
export function sortLeaves(leaves) {
  return [...leaves].sort((a, b) => (a.issueKey < b.issueKey ? -1 : a.issueKey > b.issueKey ? 1 : 0));
}

function levels(leaves) {
  let level = sortLeaves(leaves).map(leafHash);
  const out = [level];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1] ?? level[i]));
    out.push(next);
    level = next;
  }
  return out;
}

export function merkleRoot(leaves) {
  if (!leaves.length) return sha256('empty');
  const l = levels(leaves);
  return l[l.length - 1][0];
}

/** Inclusion proof for one CAPA: the sibling hashes from its leaf up to the root. */
export function merkleProof(leaves, issueKey) {
  const sorted = sortLeaves(leaves);
  let index = sorted.findIndex((x) => x.issueKey === issueKey);
  if (index < 0) return null;
  const proof = [];
  const l = levels(leaves);
  for (let d = 0; d < l.length - 1; d++) {
    const level = l[d];
    const isRight = index % 2 === 1;
    const sibling = isRight ? level[index - 1] : level[index + 1] ?? level[index];
    proof.push({ side: isRight ? 'L' : 'R', hash: sibling });
    index = Math.floor(index / 2);
  }
  return proof;
}

export function verifyProof(leaf, proof, root) {
  let h = leafHash(leaf);
  for (const step of proof) h = step.side === 'L' ? nodeHash(step.hash, h) : nodeHash(h, step.hash);
  return h === root;
}

/** One daily seal, chained to the one before it. */
export function makeDailySeal(date, leaves, previous) {
  const root = merkleRoot(leaves);
  const prevSealHash = previous?.sealHash || sha256('never-twice/ledger/genesis');
  const sealHash = sha256(canonical({ date, root, prevSealHash, count: leaves.length }));
  return { date, root, prevSealHash, sealHash, count: leaves.length, leaves: sortLeaves(leaves), at: new Date().toISOString() };
}

/** Checks that consecutive daily seals link up and each one hashes to itself. */
export function verifySealChain(seals) {
  const ordered = [...seals].sort((a, b) => (a.date < b.date ? -1 : 1));
  let prev = sha256('never-twice/ledger/genesis');
  for (const s of ordered) {
    if (s.prevSealHash !== prev) return { ok: false, brokenAt: s.date, reason: `Seal of ${s.date} does not link to the seal before it.` };
    if (merkleRoot(s.leaves || []) !== s.root) return { ok: false, brokenAt: s.date, reason: `Seal of ${s.date} lists different records than its root.` };
    if (sha256(canonical({ date: s.date, root: s.root, prevSealHash: s.prevSealHash, count: s.count })) !== s.sealHash) {
      return { ok: false, brokenAt: s.date, reason: `Seal of ${s.date} was changed.` };
    }
    prev = s.sealHash;
  }
  return { ok: true, count: ordered.length, last: ordered[ordered.length - 1] || null };
}
