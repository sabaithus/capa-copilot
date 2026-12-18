/**
 * Self-building taxonomy of failure modes and components.
 *
 * Nothing is predefined. Every name comes from the plant's own tickets (extracted by the
 * LLM, or typed by a person), and new names are merged into existing ones when they mean the
 * same thing ("cracks", "cracked", "crack" -> "crack"; "luer connector" ~ "iv luer connector"),
 * so recurrence can be counted per failure mode on any product line.
 */
import { kvs } from '@forge/kvs';
import { tokenize } from './retrieval';

const KEY = 'taxonomy';

/** Token set of a name, stemmed: the unit of comparison between names. */
export const nameTokens = (name) => new Set(tokenize(name));

export function jaccard(a, b) {
  const A = a instanceof Set ? a : nameTokens(a);
  const B = b instanceof Set ? b : nameTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((t) => B.has(t) && (inter += 1));
  return inter / (A.size + B.size - inter);
}

/** Lowercase, single-spaced display form of a name. */
export const clean = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Maps a name onto the closest existing one (same stemmed tokens, or Jaccard >= threshold),
 * otherwise keeps it as a new entry. Returns the canonical name.
 */
export function canonicalize(name, existing, threshold = 0.6) {
  const c = clean(name);
  if (!c) return null;
  const t = nameTokens(c);
  if (!t.size) return null;
  let best = null;
  let bestScore = 0;
  for (const e of existing) {
    const s = jaccard(t, nameTokens(e));
    if (s > bestScore) {
      best = e;
      bestScore = s;
    }
  }
  return bestScore >= threshold ? best : c;
}

/** Same thing, by name: equal after canonicalisation, or largely overlapping tokens. */
export function sameName(a, b, threshold = 0.5) {
  if (!a || !b) return false;
  return clean(a) === clean(b) || jaccard(a, b) >= threshold;
}

export async function getTaxonomy() {
  return (await kvs.get(KEY)) || { failureModes: {}, components: {} };
}

/** Canonicalises the extracted names against the taxonomy and records their use. */
export async function registerAttributes(attrs) {
  const tax = await getTaxonomy();
  const failureMode = canonicalize(attrs.failureMode, Object.keys(tax.failureModes));
  const component = canonicalize(attrs.component, Object.keys(tax.components), 0.5);
  if (failureMode) tax.failureModes[failureMode] = (tax.failureModes[failureMode] || 0) + 1;
  if (component) tax.components[component] = (tax.components[component] || 0) + 1;
  await kvs.set(KEY, tax);
  return { ...attrs, failureMode, component };
}

/** Admin edit: rename or merge a failure mode (all later matches use the new name). */
export async function mergeFailureModes(from, to) {
  const tax = await getTaxonomy();
  const target = clean(to);
  tax.failureModes[target] = (tax.failureModes[target] || 0) + (tax.failureModes[from] || 0);
  delete tax.failureModes[from];
  tax.aliases = { ...(tax.aliases || {}), [clean(from)]: target };
  await kvs.set(KEY, tax);
  return tax;
}

/** Applies admin merges to a stored name. */
export const resolveAlias = (tax, name) => (name && tax?.aliases?.[clean(name)]) || name;
