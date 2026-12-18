/**
 * Claim-level citation check: does the cited source actually say what the claim says?
 *
 * Checking that a cited key exists (checkCitations) stops invented sources. This goes one step
 * further, per sentence of the plan:
 *   - every number in the claim (temperatures, counts, batch numbers) must appear in a cited source;
 *   - most of the claim's content words must appear in the cited sources;
 *   - the best-matching sentence of the source is kept as the quote that backs the claim.
 * A claim that fails is flagged "not supported by <source>", so a reviewer sees exactly which
 * link of the 5 Whys rests on nothing. Thresholds are parameters, not magic in the code.
 */
import { tokenize } from './retrieval';
import { extractCitations } from './util';

export const EVIDENCE_POLICY = { supportedCoverage: 0.5, partialCoverage: 0.25 };

/**
 * Script of a text: 'latin', 'other' (Cyrillic, Greek, CJK...) or 'none'. A claim written in
 * Russian about an English source shares no words with it, so word coverage says nothing:
 * such a claim is checked on its numbers only and left to the reviewer, not called false.
 */
export function scriptOf(text) {
  const letters = String(text || '').match(/\p{L}/gu) || [];
  if (!letters.length) return 'none';
  const latin = letters.filter((c) => /[a-z\u00c0-\u024f]/i.test(c)).length;
  return latin / letters.length >= 0.5 ? 'latin' : 'other';
}

const CITATION = /\[([^\]]{1,200})\]/g;
const WHY_PREFIX = /^\s*(why\s*\d+\s*[:.)-]|\d+[.)])\s*/i;

/** Numbers as written in prose: 12, 480, 0.04, 60-65 (both ends), 2412-B (2412). */
export function numbersIn(text) {
  return [...new Set((String(text || '').match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(',', '.').replace(/^0+(?=\d)/, '')))];
}

/** Text of every source the agent may cite, keyed like the citations. */
export function sourceTexts({ analysis, sops = [] }) {
  const map = new Map();
  const add = (key, label, text, version = null, kind = 'case') => key && map.set(String(key).toUpperCase(), { key: String(key).toUpperCase(), label, text: String(text || ''), version, kind });
  const t = analysis?.target;
  if (t) add(t.key, t.summary, `${t.summary}. ${t.description || ''}`);
  for (const c of [...(analysis?.similar || []), ...(analysis?.related || [])]) {
    add(c.key, c.summary, `${c.summary}. ${c.description || ''}${c.rootCause ? `. Root cause: ${c.rootCause}` : ''}`, null, 'precedent');
  }
  for (const e of analysis?.events || []) add(e.key, e.summary, `${e.summary} on ${String(e.occurredOn || '').slice(0, 10)}. ${e.description || ''}`, null, 'change');
  for (const s of sops) if (s.sopId) add(s.sopId, s.title, `${s.title}. ${s.content || s.excerpt || ''}`, s.version || null, 'sop');
  return map;
}

/** Splits plan text into claims: lines, "->" steps, and sentences. */
export function splitClaims(text) {
  return String(text || '')
    .split(/\n+|\s+->\s+|\s+→\s+/)
    .flatMap((line) => line.split(/(?<=[.!?\]])\s+(?=[\p{Lu}(])/u))
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
}

const sentencesOf = (text) =>
  String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Checks one claim against the sources it cites. */
export function verifyClaim(claim, sources, policy = EVIDENCE_POLICY) {
  const { sources: cited, hypotheses } = extractCitations(claim);
  // Source ids written in the prose (SOP-QA-014, QMS-32) are references, not claims.
  const body = claim.replace(CITATION, ' ').replace(WHY_PREFIX, '').replace(/\b[A-Z][A-Z0-9_]*(?:-[A-Z0-9]+)*-\d+\b/g, ' ');
  if (!cited.length) return { claim, cited, status: hypotheses ? 'hypothesis' : 'uncited' };

  const known = cited.map((k) => sources.get(k)).filter(Boolean);
  if (!known.length) return { claim, cited, status: 'unsupported', reason: `${cited.join(', ')} not among the sources` };

  const sourceText = known.map((s) => s.text).join('\n');
  const terms = [...new Set(tokenize(body))];
  const sourceTerms = new Set(tokenize(sourceText));
  const matched = terms.filter((w) => sourceTerms.has(w));
  const coverage = terms.length ? matched.length / terms.length : 1;
  const sourceNumbers = new Set(numbersIn(sourceText));
  const missingNumbers = numbersIn(body).filter((n) => !sourceNumbers.has(n));

  const claimScript = scriptOf(body);
  const sourceScript = scriptOf(sourceText);
  if (claimScript !== 'none' && sourceScript !== 'none' && claimScript !== sourceScript) {
    // Different languages: the words cannot be compared, the numbers still can.
    const nums = numbersIn(body);
    // The quote: the source sentence sharing the most numbers with the claim, else its first.
    let quote = null;
    let best = -1;
    for (const s of known) {
      for (const sentence of sentencesOf(s.text)) {
        const shared = nums.filter((n) => numbersIn(sentence).includes(n)).length;
        if (shared > best) {
          best = shared;
          quote = { source: s.key, text: sentence.length > 240 ? `${sentence.slice(0, 237)}...` : sentence, version: s.version };
        }
      }
    }
    return missingNumbers.length
      ? { claim, cited, status: 'unsupported', coverage: null, missingNumbers, quote, reason: `${missingNumbers.join(', ')} not found in ${cited.join(', ')}`, hypothesis: hypotheses > 0 }
      : {
          claim,
          cited,
          status: 'unchecked',
          coverage: null,
          missingNumbers,
          quote,
          reason: `written in another language than ${cited.join(', ')}: ${nums.length ? 'its numbers match, ' : ''}the wording is not machine-checked, a reviewer compares it with the source`,
          hypothesis: hypotheses > 0,
        };
  }

  // The quote: the source sentence sharing the most terms with the claim.
  let quote = null;
  let best = 0;
  for (const s of known) {
    for (const sentence of sentencesOf(s.text)) {
      const st = new Set(tokenize(sentence));
      const overlap = terms.filter((w) => st.has(w)).length;
      if (overlap > best) {
        best = overlap;
        quote = { source: s.key, text: sentence.length > 240 ? `${sentence.slice(0, 237)}...` : sentence, version: s.version };
      }
    }
  }

  let status;
  if (missingNumbers.length) status = 'unsupported';
  else if (coverage >= policy.supportedCoverage) status = 'supported';
  else if (coverage >= policy.partialCoverage) status = 'partial';
  else status = 'unsupported';
  // An earlier case shows that this has happened before, not that it happened this time.
  if (status === 'supported' && known.every((k) => k.kind === 'precedent')) status = 'precedent';
  const reason =
    status === 'precedent'
      ? `${cited.join(', ')} ${cited.length > 1 ? 'are earlier cases' : 'is an earlier case'}: it shows this happened before, not that it happened now`
      : status === 'supported'
      ? null
      : missingNumbers.length
      ? `${missingNumbers.join(', ')} not found in ${cited.join(', ')}`
      : status === 'partial'
      ? `${cited.join(', ')} says only part of this (${Math.round(coverage * 100)}% of the terms found): a reviewer compares it with the closest sentence`
      : `${cited.join(', ')} does not say this (${Math.round(coverage * 100)}% of the terms found)`;
  return { claim, cited, status, coverage: Math.round(coverage * 100) / 100, missingNumbers, quote, reason, hypothesis: hypotheses > 0 };
}

// Facts in the causal chain must cite a source or say they are a hypothesis.
const UNCITED_FIELDS = ['fiveWhys', 'rootCause'];
const isStatement = (claim) => {
  const body = claim.replace(WHY_PREFIX, '').trim();
  return !/\?\s*$/.test(body) && body.split(/\s+/).filter(Boolean).length >= 3;
};

/** Checks every cited claim of a plan, and lists the facts of the 5 Whys and root cause that cite nothing. */
export function verifyPlanEvidence(plan, sources, fields = ['problemStatement', 'fiveWhys', 'rootCause', 'correctiveAction', 'preventiveAction'], policy = EVIDENCE_POLICY) {
  const claims = [];
  for (const field of fields) {
    for (const claim of splitClaims(plan?.[field])) {
      const r = verifyClaim(claim, sources, policy);
      if (r.status !== 'uncited') claims.push({ field, ...r });
      else if (UNCITED_FIELDS.includes(field) && isStatement(claim)) claims.push({ field, ...r, reason: 'cites no source and is not marked [hypothesis]' });
    }
  }
  const count = (s) => claims.filter((c) => c.status === s).length;
  const pinned = {};
  for (const c of claims) for (const k of c.cited) if (sources.get(k)?.version) pinned[k] = sources.get(k).version;
  return { claims, supported: count('supported'), partial: count('partial'), unsupported: count('unsupported'), unchecked: count('unchecked'), precedent: count('precedent'), uncited: count('uncited'), hypotheses: count('hypothesis'), sourceVersions: pinned };
}
