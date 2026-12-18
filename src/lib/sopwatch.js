/**
 * SOP watcher: the preventive action of a CAPA usually lives in a procedure. CAPA Copilot takes a
 * snapshot of that SOP at launch and keeps comparing the live page with it.
 *
 *   Implementation check: a later version must add text that carries the promised change
 *     (share of the preventive action's terms found in the added lines). A match only proposes
 *     it: a person reads the added lines and confirms. An edit that adds nothing of it is
 *     reported as a cosmetic edit, not as implementation.
 *   Regression guard: once implemented (or from launch), a later edit must not widen a numeric
 *     limit ("60-65 C" becoming "55-65 C", "max 0.02%" becoming "max 0.05%") or delete a control
 *     line that the CAPA relies on. Either is flagged on the issue and in the audit trail.
 *
 * Runs on the Confluence page-updated event, on "Re-check SOP" in the panel and in the daily
 * trigger, because page events can arrive late or out of order.
 */
import { htmlToText } from './util';

const STOP = new Set(
  'the and for with that this from into onto after before each every shall must will have been when then than also only within without their there which other line lines step steps sop page section procedure add added update updated include includes mandatory'.split(' ')
);

export const IMPLEMENTED_AT = 0.5;

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const linesOf = (htmlOrText) =>
  (/<[a-z][\s\S]*>/i.test(htmlOrText || '') ? htmlToText(htmlOrText) : String(htmlOrText || ''))
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 2);

/** Content words of a promise like "Add a mandatory post-maintenance startup checklist to SOP-QA-014". */
export function promiseTerms(text) {
  const words = norm(text)
    .replace(/\b(?:sop|wi|proc|qp)[-\s]?(?:[a-z]+-)?\d+\b/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)];
}

// Loose match so "verify" finds "verification" and "checklists" finds "checklist".
const stem = (w) => w.slice(0, Math.max(4, Math.min(6, w.length - 1)));
const containsTerm = (text, term) => text.includes(stem(term));

/** Did the new version add the promised change? */
export function implementationCheck(launchText, currentText, promise) {
  const before = new Set(linesOf(launchText).map(norm));
  const added = linesOf(currentText).filter((l) => !before.has(norm(l)));
  const terms = promiseTerms(promise);
  const addedText = norm(added.join(' '));
  const found = terms.filter((t) => containsTerm(addedText, t));
  const coverage = terms.length ? found.length / terms.length : 0;
  return {
    added,
    terms,
    found,
    coverage: Math.round(coverage * 100) / 100,
    status: !added.length ? 'not-updated' : coverage >= IMPLEMENTED_AT ? 'implemented' : 'cosmetic',
  };
}

const NUM = '(\\d+(?:[.,]\\d+)?)';
// Optional unit after a number: "60 °C", "60°C", "0.02 %", "12 bar", "5 min", "3 mm/s".
const UNIT = '(?:\\s*(?:°\\s*[CF]|%|[a-zA-Zµ]{1,4}(?:/[a-zA-Z]{1,3})?))?';
const PM = new RegExp(`${NUM}${UNIT}\\s*(?:±|\\+\\s*/\\s*-|\\+-)\\s*${NUM}`, 'i');
const BETWEEN = new RegExp(`\\bbetween\\s+${NUM}${UNIT}\\s+and\\s+${NUM}`, 'i');
const RANGE = new RegExp(`${NUM}${UNIT}\\s*(?:-|–|—|\\.\\.|\\bto\\b)\\s*${NUM}`, 'i');
const MAX = new RegExp(`(?:\\bmax(?:imum)?(?:\\s+of)?\\.?:?|≤|<=|<|\\bnot more than|\\bat most|\\bno more than|\\bup to|\\bnot (?:to )?exceed(?:ing)?|\\bbelow)\\s*${NUM}`, 'i');
const MIN = new RegExp(`(?:\\bmin(?:imum)?(?:\\s+of)?\\.?:?|≥|>=|>|\\bat least|\\bnot less than|\\bno less than|\\babove)\\s*${NUM}`, 'i');
const num = (s) => Number(String(s).replace(',', '.'));

/** The numeric limit a line states, or null: ranges, ± tolerances, "between", min/max (both = range). */
export function limitOf(line) {
  const pm = line.match(PM);
  if (pm) return { kind: 'range', lo: round(num(pm[1]) - num(pm[2])), hi: round(num(pm[1]) + num(pm[2])) };
  const bw = line.match(BETWEEN);
  if (bw && num(bw[1]) < num(bw[2])) return { kind: 'range', lo: num(bw[1]), hi: num(bw[2]) };
  const r = line.match(RANGE);
  // A range needs its low end first; "2026-12" style dates and IDs are not limits.
  if (r && num(r[1]) < num(r[2]) && !/\b\d{4}-\d{2}(-\d{2})?\b/.test(r[0])) return { kind: 'range', lo: num(r[1]), hi: num(r[2]) };
  const mx = line.match(MAX);
  const mn = line.match(MIN);
  if (mx && mn && num(mn[1]) < num(mx[1])) return { kind: 'range', lo: num(mn[1]), hi: num(mx[1]) };
  if (mx) return { kind: 'max', hi: num(mx[1]) };
  if (mn) return { kind: 'min', lo: num(mn[1]) };
  return null;
}
const round = (x) => Math.round(x * 1e6) / 1e6;

/** Numeric limits in a procedure, keyed by the words around them. */
export function constraintsOf(text) {
  return linesOf(text)
    .map((line) => {
      const c = limitOf(line);
      if (!c) return null;
      const words = norm(line)
        .replace(/[\d.,]+/g, ' ')
        .split(/[^\p{L}]+/u)
        .filter((w) => w.length >= 3 && !STOP.has(w) && !['max', 'min', 'maximum', 'minimum', 'most', 'least', 'between', 'below', 'above', 'exceed', 'exceeding'].includes(w));
      return { ...c, line, words: new Set(words) };
    })
    .filter(Boolean);
}

const jaccard = (a, b) => {
  const inter = [...a].filter((x) => b.has(x)).length;
  return inter / (a.size + b.size - inter || 1);
};

/** Limits that a new version widened or removed, and control lines it deleted. */
export function compareControls(referenceText, currentText, promise = '') {
  const oldC = constraintsOf(referenceText);
  const newC = constraintsOf(currentText);
  const findings = [];
  for (const o of oldC) {
    const match = newC.map((n) => ({ n, s: jaccard(o.words, n.words) })).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s)[0]?.n;
    if (!match) {
      findings.push({ kind: 'limit-removed', before: o.line, after: null });
      continue;
    }
    if (match.kind !== o.kind && !(o.kind === 'range' && match.kind === 'range')) {
      findings.push({ kind: 'limit-changed', before: o.line, after: match.line });
      continue;
    }
    const wider =
      (o.kind === 'range' && (match.lo < o.lo || match.hi > o.hi)) || (o.kind === 'max' && match.hi > o.hi) || (o.kind === 'min' && match.lo < o.lo);
    if (wider) findings.push({ kind: 'limit-widened', before: o.line, after: match.line });
  }
  // A deleted line that carried the promised control (e.g. the startup verification step).
  const terms = promiseTerms(promise);
  const now = new Set(linesOf(currentText).map(norm));
  if (terms.length) {
    for (const line of linesOf(referenceText)) {
      if (now.has(norm(line)) || findings.some((f) => f.before === line)) continue;
      const text = norm(line);
      const hits = terms.filter((t) => containsTerm(text, t)).length;
      if (hits / terms.length >= IMPLEMENTED_AT) findings.push({ kind: 'control-removed', before: line, after: null });
    }
  }
  return findings;
}

export const describeFinding = (f) =>
  ({
    'limit-widened': `limit widened: "${f.before}" → "${f.after}"`,
    'limit-changed': `limit changed: "${f.before}" → "${f.after}"`,
    'limit-removed': `limit removed: "${f.before}"`,
    'control-removed': `control step removed: "${f.before}"`,
  })[f.kind];

/** Which SOP a plan relies on: the one its preventive action names, else the corrective action, else the best match. */
export function pickWatchedSop(plan, sops = []) {
  const fields = [plan?.preventiveAction, plan?.correctiveAction, plan?.rootCause, plan?.fiveWhys].map((x) => String(x || '').toUpperCase());
  for (const f of fields) {
    const hit = sops.find((s) => s.sopId && f.includes(String(s.sopId).toUpperCase()));
    if (hit) return hit;
  }
  return sops[0] || null;
}

/**
 * One evaluation of the watch against the current page. Pure: returns the new watch state and
 * what is new since the last evaluation (for audit events and comments).
 */
export function evaluateWatch(watch, page, promise) {
  const next = { ...watch, checkedAt: new Date().toISOString(), currentVersion: page.version };
  const news = [];
  if (!watch.implemented && page.version > watch.launchVersion) {
    const impl = implementationCheck(watch.launchText, page.text, promise);
    // A word match only PROPOSES that the SOP now carries the preventive action: a person reads
    // the added lines and confirms it (confirmImplementation). A rejected version stays rejected.
    const rejected = watch.implementation?.status === 'rejected' && watch.implementation.version === page.version;
    const status = rejected ? 'rejected' : impl.status === 'implemented' ? 'found' : impl.status;
    next.implementation = { status, version: page.version, coverage: impl.coverage, found: impl.found, terms: impl.terms, added: impl.added.slice(0, 8), text: status === 'found' ? page.text : null, ...(rejected ? { rejectedBy: watch.implementation.rejectedBy } : {}) };
    if (status === 'found' && !(watch.implementation?.status === 'found' && watch.implementation.version === page.version)) {
      news.push({ type: 'found', detail: `${watch.sopId} v${page.version} may carry the promised change (${impl.found.length} of ${impl.terms.length} terms of the preventive action in the added text: ${impl.found.join(', ')}). A person must confirm it in the panel.` });
    } else if (impl.status !== 'implemented' && watch.implementation?.version !== page.version) {
      news.push({ type: 'cosmetic', detail: `${watch.sopId} v${page.version} was edited, but the added text carries ${impl.found.length} of ${impl.terms.length} terms of the preventive action: not counted as implementation.` });
    }
  }
  const reference = next.implemented?.text || watch.launchText;
  const referenceVersion = next.implemented?.version || watch.launchVersion;
  const findings = page.version > referenceVersion ? compareControls(reference, page.text, promise) : [];
  next.regression = findings.length ? { version: page.version, referenceVersion, findings } : null;
  if (findings.length && watch.regression?.version !== page.version) {
    news.push({ type: 'regression', detail: `${watch.sopId} v${page.version} weakens a control this CAPA relies on (compared with v${referenceVersion}): ${findings.map(describeFinding).join('; ')}.` });
  }
  return { watch: next, news };
}

/** A person confirms (or rejects) that the proposed SOP version carries the preventive action. */
export function decideImplementation(watch, { ok, by, at = new Date().toISOString() }) {
  const p = watch?.implementation;
  if (!p || p.status !== 'found') throw new Error('There is no proposed SOP version to confirm. Press "Re-check SOP now" first.');
  if (ok) return { ...watch, implemented: { version: p.version, at, by, coverage: p.coverage, text: p.text }, implementation: { ...p, status: 'confirmed', text: null } };
  return { ...watch, implementation: { ...p, status: 'rejected', rejectedBy: by, text: null } };
}
