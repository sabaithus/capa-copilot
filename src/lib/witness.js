/**
 * External witness for the audit chain. The chain head of each CAPA is also written to the
 * issue as a label `nevertwice-seal-<first 16 hex of the head hash>`. Label changes appear in
 * the Jira issue history, which the app cannot rewrite. Rewriting the stored trail, even with
 * every hash recomputed and the stored seal replaced, leaves a label in that history that no
 * event of the trail produces: the verifier reports it.
 *
 * Only one seal label is kept on the issue at a time (the old one is removed when a new one is
 * added); the history keeps them all.
 */
import { route } from '@forge/api';
import { asApp } from './jira';

export const SEAL_PREFIX = 'nevertwice-seal-';
export const sealLabel = (hash) => `${SEAL_PREFIX}${String(hash).slice(0, 16)}`;

async function request(path, opts = {}) {
  const res = await asApp().requestJira(path, { ...opts, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`Jira ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** Moves the issue's seal label to the given chain head. Best effort: never throws. */
export async function writeWitness(issueKey, head) {
  if (!head?.hash) return null;
  try {
    const issue = await request(route`/rest/api/3/issue/${issueKey}?fields=labels`);
    const label = sealLabel(head.hash);
    const current = (issue?.fields?.labels || []).filter((l) => l.startsWith(SEAL_PREFIX));
    if (current.length === 1 && current[0] === label) return label;
    const body = JSON.stringify({ update: { labels: [...current.map((l) => ({ remove: l })), { add: label }] } });
    // Watchers need no e-mail for a seal; Jira refuses notifyUsers=false without admin rights, then we notify.
    await request(route`/rest/api/3/issue/${issueKey}?notifyUsers=false`, { method: 'PUT', body }).catch(() =>
      request(route`/rest/api/3/issue/${issueKey}`, { method: 'PUT', body })
    );
    return label;
  } catch (e) {
    console.warn(`Witness label for ${issueKey} not written: ${e.message}`);
    return null;
  }
}

/** Seal labels ever set on the issue, oldest first, from the Jira issue history. */
export async function witnessHistory(issueKey) {
  const out = [];
  for (let startAt = 0, guard = 0; guard < 10; guard++) {
    const page = await request(route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=100`);
    for (const h of page?.values || []) {
      for (const item of h.items || []) {
        if (item.field !== 'labels') continue;
        const before = new Set(String(item.fromString || '').split(/\s+/));
        String(item.toString || '')
          .split(/\s+/)
          .filter((l) => l.startsWith(SEAL_PREFIX) && !before.has(l))
          .forEach((label) => out.push({ label, at: h.created }));
      }
    }
    startAt += page?.values?.length || 0;
    if (!page || page.isLast !== false || !page.values?.length) break;
  }
  return out;
}

/**
 * Compares the trail with the Jira history. Every seal label in the history must be produced
 * by an event of the stored trail, and the newest label must be the current head.
 */
export function compareWitness(audit = [], history = []) {
  if (!history.length) return { status: 'none', detail: 'No seal in the Jira issue history yet.' };
  const prefixes = new Map(audit.filter((e) => e.hash).map((e, i) => [sealLabel(e.hash), i]));
  const orphan = history.find((h) => !prefixes.has(h.label));
  if (orphan) {
    return { status: 'mismatch', detail: `The Jira history has ${orphan.label} (set ${String(orphan.at).slice(0, 16)}), which no event of the stored trail produces: the trail was rewritten after that date.` };
  }
  const last = history[history.length - 1];
  const sealedTo = prefixes.get(last.label);
  const behind = audit.length - 1 - sealedTo;
  return {
    status: 'ok',
    sealedEvents: sealedTo + 1,
    detail: behind > 0 ? `Jira history witnesses events 1-${sealedTo + 1}; ${behind} newer event(s) not witnessed yet.` : `Jira history witnesses all ${sealedTo + 1} events (${history.length} seal label change(s)).`,
  };
}

export async function verifyWitness(issueKey, audit) {
  try {
    return compareWitness(audit, await witnessHistory(issueKey));
  } catch (e) {
    return { status: 'unavailable', detail: `Jira history could not be read: ${e.message}` };
  }
}
