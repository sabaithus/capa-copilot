/**
 * Inspection readiness: the checks an auditor applies to a CAPA, run on the evidence in the
 * plan rather than on "is the field filled in". Each rule is data with the clause it comes
 * from; the result is a count of checks passed ("7 of 10"), never a "compliance %".
 *
 * Text rules use word lists, kept here as data so a plant can extend them. They detect what
 * the plan says, not whether it is true; a person still signs.
 */
import { tokenize } from './retrieval';
import { humanErrorWarning } from './util';

/** Hierarchy of controls (strongest first) as vocabulary. */
export const CONTROL_LEVELS = [
  { level: 'elimination', strength: 5, words: ['eliminate', 'remove the cause', 'redesign', 'design change', 'no longer'] },
  { level: 'engineering', strength: 4, words: ['interlock', 'poka-yoke', 'mistake-proof', 'error-proof', 'sensor', 'alarm', 'automatic', 'automated', 'fixture', 'blocks', 'prevent cycle', 'lockout', 'limit switch', 'vision system', 'gauge'] },
  { level: 'administrative', strength: 3, words: ['procedure', 'sop', 'checklist', 'work instruction', 'sign-off', 'approval', 'record', 'logbook', 'mandatory', 'verification step', 'audit'] },
  { level: 'training', strength: 1, words: ['train', 'retrain', 'awareness', 'remind', 'toolbox talk', 'communicate', 'briefing'] },
];

const CONTAINMENT_WORDS = ['quarantine', 'hold', 'on hold', 'segregat', 'sort', '100%', 'scrap', 'reinspect', 're-inspect', 'inspect batch', 'recall', 'block stock', 'stop shipment', 'containment'];
const ADVERSE_WORDS = ['adverse', 'side effect', 'does not affect', 'no impact', 'impact assessment', 'validation', 'revalidat', 'verify that', 'performance', 'safety', 'biocompat', 'regulatory'];

// "per SOP-QA-008" is a reference to how, not a control: strip references before classifying.
const withoutReferences = (text) => String(text || '').replace(/\b(per|according to|as in|see)\s+[A-Z][A-Z0-9_]*(?:-[A-Z0-9]+)*-\d+/gi, ' ');
const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Words from the list that start a word in the text ("segregat" finds "segregated", "hold" not "threshold"). */
const has = (text, words) => {
  const t = withoutReferences(text).toLowerCase();
  return words.filter((w) => new RegExp(`(^|[^a-z0-9])${escape(w)}`).test(t));
};

/** Strongest control level named in an action. */
export function controlLevel(text) {
  for (const c of CONTROL_LEVELS) {
    const hits = has(text, c.words);
    if (hits.length) return { level: c.level, strength: c.strength, words: hits };
  }
  return { level: 'unclear', strength: 0, words: [] };
}

/** Token overlap of two texts (Jaccard), to tell a copy-pasted preventive action. */
export function overlap(a, b) {
  const x = new Set(tokenize(a));
  const y = new Set(tokenize(b));
  if (!x.size || !y.size) return 0;
  let inter = 0;
  x.forEach((w) => y.has(w) && inter++);
  return inter / (x.size + y.size - inter);
}

/**
 * The rules. Each returns { ok, detail } or null when it does not apply yet.
 * ctx: { plan, risk, criterion, claims, signaturesValid, approved, integrity }
 */
export const GATES = [
  {
    id: 'containment',
    judgement: true,
    clause: 'ISO 13485 §8.3',
    title: 'Containment of affected product',
    check: ({ plan, risk }) => {
      const found = has(`${plan.problemStatement} ${plan.correctiveAction} ${plan.preventiveAction}`, CONTAINMENT_WORDS);
      if (risk?.level !== 'High' && !found.length) return { ok: true, detail: `Not required at ${risk?.level || 'this'} risk.` };
      return found.length ? { ok: true, detail: `Plan contains the product (${found.slice(0, 3).join(', ')}).` } : { ok: false, detail: 'High risk, but the plan says nothing about the affected product (hold, sort, quarantine).' };
    },
  },
  {
    id: 'corrective-removes-cause',
    judgement: true,
    clause: 'ISO 13485 §8.5.2(d)',
    title: 'Corrective action removes the cause, not just the parts',
    check: ({ plan }) => {
      const containment = has(plan.correctiveAction, CONTAINMENT_WORDS);
      const control = controlLevel(plan.correctiveAction);
      if (containment.length && control.strength < 3) {
        return { ok: false, detail: `"${plan.correctiveAction.slice(0, 90)}" only deals with the affected parts (${containment.slice(0, 2).join(', ')}). Add an action on the cause.` };
      }
      return { ok: true, detail: `Acts on the process (${control.level === 'unclear' ? 'no containment-only wording' : control.level}).` };
    },
  },
  {
    id: 'preventive-strength',
    judgement: true,
    clause: 'ISO 13485 §8.5.3; hierarchy of controls',
    title: 'Preventive action is stronger than training',
    check: ({ plan }) => {
      const c = controlLevel(plan.preventiveAction);
      if (c.level === 'training') return { ok: false, detail: `Training or awareness only (${c.words.join(', ')}). Recurrence data shows these rarely hold: add a procedural or engineering control.` };
      if (c.level === 'unclear') return { ok: false, detail: 'The kind of control is not stated (interlock, checklist in the SOP, design change...).' };
      return { ok: true, detail: `${c.level[0].toUpperCase()}${c.level.slice(1)} control (${c.words.slice(0, 2).join(', ')}).` };
    },
  },
  {
    id: 'ca-not-pa',
    clause: 'ISO 13485 §8.5.2 / §8.5.3',
    title: 'Corrective and preventive actions are different actions',
    check: ({ plan }) => {
      const o = overlap(plan.correctiveAction, plan.preventiveAction);
      return o > 0.6 ? { ok: false, detail: `The two actions are ${Math.round(o * 100)}% the same words.` } : { ok: true, detail: 'Distinct actions.' };
    },
  },
  {
    id: 'systemic-cause',
    judgement: true,
    clause: 'ISO 13485 §8.5.2(b), incorporated in FDA QMSR (21 CFR 820)',
    title: 'Root cause is systemic, not a person',
    check: ({ plan }) => {
      const w = humanErrorWarning(plan.rootCause);
      return w ? { ok: false, detail: w } : { ok: true, detail: 'No blame on a person.' };
    },
  },
  {
    id: 'cause-confirmed',
    reviewable: true,
    clause: 'ISO 13485 §8.5.2(b)',
    title: 'Root cause is confirmed, not a hypothesis',
    check: ({ plan }) =>
      /\[[^\]]*hypothes/i.test(plan.rootCause)
        ? { ok: false, judgement: true, gapOnly: true, detail: 'The root cause is still marked [hypothesis]. Confirm it (data, test, trial), or accept it as a gap with the reason.' }
        : { ok: true, detail: 'No open hypothesis in the root cause.' },
  },
  {
    id: 'claims-backed',
    // Becomes a reviewer check when claims are in another language than their source.
    reviewable: true,
    clause: 'ISO 13485 §4.2.5 (records); ALCOA+',
    title: 'Every fact is backed by its source',
    check: ({ claims, edited }) => {
      if (!claims) return null;
      if (claims.unsupported) return { ok: false, judgement: true, gapOnly: true, detail: `${claims.unsupported} claim(s) cite a source that does not say it. Fix the claim, or accept it as a gap with the reason.` };
      if (claims.unchecked || claims.partial || claims.precedent || claims.uncited) {
        const parts = [`${claims.supported} claim(s) checked against their sources`];
        if (claims.uncited) parts.push(`${claims.uncited} fact(s) in the 5 Whys or root cause cite no source and are not marked [hypothesis]`);
        if (claims.precedent) parts.push(`${claims.precedent} backed only by an earlier case (it happened before, not proof it happened now)`);
        if (claims.partial) parts.push(`${claims.partial} only partly matched by their source, compared by a reviewer`);
        if (claims.unchecked) parts.push(`${claims.unchecked} written in another language than their source, numbers checked, wording compared by a reviewer`);
        return { ok: true, judgement: true, detail: `${parts.join('; ')}.` };
      }
      return { ok: true, detail: `${claims.supported} claim(s) checked against their sources${edited ? ' (human edits are not machine-checked)' : ''}.` };
    },
  },
  {
    id: 'adverse-effects',
    judgement: true,
    clause: 'ISO 13485 §8.5.2(e)',
    title: 'Action checked for adverse effects on the device',
    check: ({ plan }) => {
      const found = has(`${plan.correctiveAction} ${plan.preventiveAction}`, ADVERSE_WORDS);
      return found.length ? { ok: true, detail: `Addressed (${found.slice(0, 2).join(', ')}).` } : { ok: false, detail: 'Nothing says the change was checked for effects on device safety or performance (e.g. revalidation of the molding process).' };
    },
  },
  {
    id: 'effectiveness-window',
    reviewable: true,
    clause: 'ISO 13485 §8.5.2(f)',
    title: 'Effectiveness window can prove the fix',
    check: ({ criterion }) => {
      if (!criterion) return null;
      if (!criterion.feasible) return { ok: false, judgement: true, gapOnly: true, detail: 'Zero recurrences cannot prove it within a year; add a process measure, or accept it as a gap with the reason.' };
      return criterion.windowSufficient
        ? { ok: true, detail: `${criterion.windowDays} days ≥ ${criterion.minDays} needed (false-pass ${Math.round(criterion.falsePassAtWindow * 100)}%).` }
        : { ok: false, judgement: true, gapOnly: true, detail: `${criterion.windowDays} days < ${criterion.minDays} needed: a 'pass' would be ${Math.round(criterion.falsePassAtWindow * 100)}% likely by chance. Lengthen the window, or accept it as a gap with the reason.` };
    },
  },
  {
    id: 'signed',
    clause: 'Modeled on 21 CFR Part 11 §11.50, §11.70 (not a validated Part 11 system)',
    title: 'Signed, and the signatures match the plan',
    check: ({ signaturesValid, required }) => (signaturesValid >= required ? { ok: true, detail: `${signaturesValid} of ${required} signature(s).` } : { ok: false, detail: `${signaturesValid} of ${required} signature(s).` }),
  },
  {
    id: 'audit-trail',
    clause: 'Modeled on 21 CFR Part 11 §11.10(e) (not a validated Part 11 system)',
    title: 'Audit trail intact',
    check: ({ integrity }) => {
      if (!integrity) return null;
      if (integrity.ok === false) return { ok: false, detail: integrity.reason || 'Hash chain broken.' };
      return { ok: true, detail: integrity.ok ? `${integrity.length} events, chain verified.` : 'Not sealed yet.' };
    },
  },
];

/**
 * Runs every gate. Returns the results and the count.
 *
 * Judgement checks (is this containment? is the cause a person? how strong is the control?)
 * are semantic: the word lists only PROPOSE an answer. They count once a reviewer confirms or
 * rejects them for this exact plan (ctx.confirmations, bound to the plan hash); a later edit of
 * the plan voids the confirmation. Code decides only what code can decide.
 */
/** Judgement checks a reviewer has not yet decided for this exact plan (they block signing). */
export function openReviews(readiness) {
  return (readiness?.results || []).filter((r) => r.judgement && !r.confirmed);
}

export function inspectionReadiness(ctx, gates = GATES) {
  const results = gates
    .map((g) => {
      const r = g.check(ctx);
      if (!r) return null;
      const base = { id: g.id, clause: g.clause, title: g.title, ok: r.ok, detail: r.detail };
      if (!g.judgement && !r.judgement) return base;
      // A machine-found failure (a source that does not say the claim, an open hypothesis, a window
      // too short) is a fact: a reviewer can only accept it as a gap, with the reason, not pass it.
      const gapOnly = Boolean(r.gapOnly);
      const c = ctx.confirmations?.[g.id];
      if (c && ctx.planHash && c.planHash === ctx.planHash && !(gapOnly && c.ok)) {
        return { ...base, judgement: true, gapOnly, proposed: r.ok, confirmed: true, ok: c.ok, detail: `${c.ok ? 'Confirmed' : 'Accepted as a gap'} by ${c.by}${c.note ? `: ${c.note}` : ''}. Check proposed: ${r.ok ? 'pass' : 'gap'} (${r.detail})` };
      }
      return { ...base, judgement: true, gapOnly, proposed: r.ok, confirmed: false, ok: false, detail: `Proposed ${r.ok ? 'pass' : 'gap'}: ${r.detail}${gapOnly ? '' : ' A reviewer confirms.'}` };
    })
    .filter(Boolean);
  const passed = results.filter((r) => r.ok).length;
  return { passed, total: results.length, results };
}
