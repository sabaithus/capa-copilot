/**
 * CAPA analysis: normalisation, two-stage similarity, recurrence and risk.
 *
 * Stage 1, recall: BM25F over the project's nonconformance history (retrieval.js) finds
 *   every ticket that talks about the same things, in any wording, with no vocabulary.
 * Stage 2, precision: failure-mode verification. A ticket only counts as the SAME problem
 *   when it has the same failure mode on the same (or an unknown) component. Failure mode
 *   and component come from the plant's own self-building taxonomy (taxonomy.js), filled
 *   by LLM extraction or by people. Without them, a stricter text threshold applies.
 *
 * Design principle: "AI proposes, code verifies, human approves". The ranking, the
 * thresholds and the risk matrix are plain, explainable code.
 */
import { adfToText, daysBetween, DAY_MS } from './util';
import { getIssue, searchAll, getNcProperty, NC_PROPERTY } from './jira';
import { buildIndex } from './retrieval';
import { sameName, clean } from './taxonomy';
import { PROCESS_EVENT_LABEL, changeTypeOf, analyzeChanges } from './changes';

export const NC_LABEL = 'nonconformance';
export const ACTION_LABEL = 'nevertwice-action';
export const AI_PROPERTY = 'nevertwice-ai'; // attributes extracted by the LLM
// Sub-tasks created at launch; recognised by label, or by summary where the project drops labels.
const ACTION_SUMMARY = /^\[(Corrective action|Preventive action|Effectiveness check|Containment)( #\d+)?\]/i;

// Thresholds on normalised BM25F similarity (0..1), calibrated on the labelled set in
// test/fixtures/history.js (4 industries, hard negatives): see test/retrieval.test.js.
/** Most recent issues read as history (10 pages); older ones are reported as not read. */
export const HISTORY_LIMIT = 1000;
export const CANDIDATE_MIN = 0.05; // stage 1: candidate if at least this similar in text
export const TEXT_ONLY_MIN = 0.25; // no failure modes known: text alone must be this similar to count as the same problem
export const RELATED_MIN = 0.1; // ...and this similar to be shown as possibly related

// Production location: "Line 3", "line-3", "Station 2", "Cell B4", "Press #12", "Machine 7".
const LOCATION_LABEL = /^(line|station|cell|press|machine)-[a-z0-9]+$/;
const LOCATION_TEXT = /\b(line|station|cell|press|machine)\s*[#-]?\s*([a-z]?\d+[a-z]?)\b/i;
export const normalizeLocation = (value) => {
  const m = String(value || '').match(LOCATION_TEXT);
  return m ? `${m[1].toLowerCase()}-${m[2].toLowerCase()}` : null;
};
const findLocation = (labels, text) => labels.find((l) => LOCATION_LABEL.test(l)) || normalizeLocation(text);

export const DEFAULT_RISK_POLICY = {
  severityByPriority: { highest: 'High', high: 'High', medium: 'Medium', low: 'Low', lowest: 'Low' },
  windowDays: 90, // recurrence window for the risk matrix
  escalationWindowDays: 60, // "Nth case on Line X in N days"
  highAt: 6, // severity (1-3) x recurrence (1-3) at or above -> High
  mediumAt: 3,
};
const SEVERITY_RANK = { Low: 1, Medium: 2, High: 3 };

/** Converts a raw Jira issue (+ optional properties) into the shape CAPA logic uses. */
export function normalizeIssue(raw, prop, siteUrl = '', policy = DEFAULT_RISK_POLICY) {
  const f = raw.fields || {};
  const p = prop || raw.properties?.[NC_PROPERTY] || {};
  const ai = raw.properties?.[AI_PROPERTY] || {};
  const labels = (f.labels || []).map((l) => l.toLowerCase());
  const description = adfToText(f.description).trim();
  const text = `${f.summary || ''}\n${description}`;
  const statusCategory = f.status?.statusCategory?.key;
  const component = p.product ? p.product.replace(/-/g, ' ') : ai.component || null;

  return {
    key: raw.key,
    summary: f.summary || '',
    description,
    labels,
    line: p.line || findLocation(labels, text) || normalizeLocation(ai.location),
    component,
    product: component, // kept for older callers
    defect: p.defect ? clean(p.defect) : ai.failureMode || null,
    failureMode: p.defect ? clean(p.defect) : ai.failureMode || null,
    processStep: ai.processStep || null,
    suspiciousInstructions: ai.suspiciousInstructions || null,
    attributesSource: p.defect ? 'record' : ai.failureMode ? 'ai' : null,
    batch: p.batch || (text.match(/batch\s+([A-Z0-9-]+)/i) || [])[1] || null,
    severity: p.severity || policy.severityByPriority[(f.priority?.name || '').toLowerCase()] || 'Medium',
    occurredOn: p.occurredOn || f.created,
    rootCause: p.rootCause || null,
    status: f.status?.name || '',
    resolved: statusCategory === 'done',
    projectKey: f.project?.key,
    isSubtask: Boolean(f.issuetype?.subtask),
    isAction: labels.includes(ACTION_LABEL) || ACTION_SUMMARY.test(f.summary || ''),
    isProcessEvent: labels.includes(PROCESS_EVENT_LABEL),
    eventType: labels.includes(PROCESS_EVENT_LABEL) ? changeTypeOf(labels, p) : null,
    url: siteUrl ? `${siteUrl}/browse/${raw.key}` : '',
  };
}

export const prettyLine = (line) => {
  if (!line) return null;
  const [kind, ...rest] = String(line).split('-');
  return rest.length ? `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ${rest.join('-').toUpperCase()}` : line;
};

/** Document for the retrieval index. Past root causes are strong evidence of "same problem". */
const asDoc = (n) => ({ key: n.key, summary: n.summary, description: n.description, rootCause: n.rootCause || '' });

/**
 * Stage 2: decides whether a text match is the same problem, and explains why.
 *   tier 'same'     same failure mode on the same or unknown component (or very close text when modes are unknown)
 *   tier 'related'  same failure mode on another component, or same component with another failure mode
 *   tier null       not related enough to show
 */
export function classifyMatch(target, other, textSimilarity, matchedTerms = []) {
  const modesKnown = Boolean(target.failureMode && other.failureMode);
  const sameMode = modesKnown && sameName(target.failureMode, other.failureMode);
  const componentsKnown = Boolean(target.component && other.component);
  const sameComponent = componentsKnown && sameName(target.component, other.component);
  const sameLocation = Boolean(target.line && other.line && target.line === other.line);

  let tier = null;
  if (modesKnown) {
    // Same failure mode on the same part is the same problem whatever the wording; with an
    // unknown part the text must at least overlap.
    if (sameMode && (sameComponent || (!componentsKnown && textSimilarity >= CANDIDATE_MIN))) tier = 'same';
    else if (sameMode || (sameComponent && textSimilarity >= RELATED_MIN)) tier = 'related';
  } else if (textSimilarity >= TEXT_ONLY_MIN) tier = 'same';
  else if (textSimilarity >= RELATED_MIN) tier = 'related';

  const reasons = [];
  if (sameMode) reasons.push(`same failure mode (${target.failureMode})`);
  if (sameComponent) reasons.push(`same part (${target.component})`);
  if (sameLocation) reasons.push(`same ${prettyLine(target.line)}`);
  if (matchedTerms.length) reasons.push(`text match ${Math.round(textSimilarity * 100)}%: ${matchedTerms.slice(0, 4).join(', ')}`);

  // Ranking score: evidence of the same problem first, then text closeness.
  const score = textSimilarity + (sameMode ? 0.5 : 0) + (sameComponent ? 0.2 : 0) + (sameLocation ? 0.15 : 0);
  return { tier, score, reasons, sameMode, sameComponent, sameLocation, textSimilarity };
}

/** Rank and classify the candidates against the target. */
export function findSimilar(target, candidates) {
  const index = buildIndex(candidates.map(asDoc));
  const hits = new Map(index.search(asDoc({ ...target, rootCause: '' })).map((h) => [h.key, h]));
  return candidates
    .map((c) => {
      const hit = hits.get(c.key);
      return { ...c, ...classifyMatch(target, c, hit?.similarity || 0, hit?.matched || []) };
    })
    .filter((c) => c.tier)
    .sort((a, b) => (a.tier === b.tier ? 0 : a.tier === 'same' ? -1 : 1) || b.score - a.score || new Date(b.occurredOn) - new Date(a.occurredOn));
}

/**
 * A recurrence (for the effectiveness check): the same problem again, at the same location
 * when both are known. A labeling issue on the same line is not a recurrence of a crack.
 */
export function isRecurrenceOf(target, other) {
  if (other.tier !== 'same') return false;
  if (target.line && other.line && target.line !== other.line) return false;
  return true;
}

/** Dates of the same problem on the same line (other cases only, the target excluded). */
export const sameProblemDates = (analysis) =>
  (analysis?.similar || []).filter((s) => s.key !== analysis.target?.key && isRecurrenceOf(analysis.target, s)).map((s) => s.occurredOn);

/**
 * Should CAPA Copilot analyse this issue? Yes for issues labelled "nonconformance" and for any
 * standard issue in the configured quality project; no for sub-tasks and our own action tasks.
 */
export function isNonconformance(target, config = {}) {
  if (target.isSubtask || target.isAction || target.isProcessEvent) return false;
  return target.labels.includes(NC_LABEL) || Boolean(config.projectKey && target.projectKey === config.projectKey);
}

/** JQL for the history a target is compared with. */
export const historyJql = (projectKey, config = {}) =>
  config.projectKey && config.projectKey === projectKey
    ? `project = "${projectKey}" AND issuetype not in subTaskIssueTypes()`
    : `project = "${projectKey}" AND labels = "${NC_LABEL}"`;

/**
 * Loads the target issue and the nonconformance history of its project, finds the same
 * problem in that history and computes recurrence and the risk matrix.
 */
export async function analyzeIssue(requester, issueKey, siteUrl = '', { raw: preloaded = null, config = {} } = {}) {
  const policy = { ...DEFAULT_RISK_POLICY, ...(config.riskPolicy || {}) };
  const raw = preloaded || (await getIssue(requester, issueKey));
  const target = normalizeIssue(raw, raw.properties?.[NC_PROPERTY], siteUrl, policy);

  const jql = `${historyJql(target.projectKey, config)} AND key != "${target.key}" ORDER BY created DESC`;
  const { issues: rawCandidates, truncated: historyTruncated } = await searchAll(requester, jql, { limit: HISTORY_LIMIT });

  // The enhanced search usually returns properties; if it did not, fetch them individually.
  const needProps = rawCandidates.length && rawCandidates.every((c) => !c.properties || !c.properties[NC_PROPERTY]);
  const props = needProps
    ? await Promise.all(rawCandidates.slice(0, 40).map((c) => getNcProperty(requester, c.key).catch(() => null)))
    : [];

  const candidates = rawCandidates
    .map((c, i) => normalizeIssue(c, props[i], siteUrl, policy))
    .filter((c) => !c.isSubtask && !c.isAction && !c.isProcessEvent);

  const matches = findSimilar(target, candidates);
  const similar = matches.filter((m) => m.tier === 'same');
  const related = matches.filter((m) => m.tier === 'related');
  const recurrence = computeRecurrence(target, similar, policy);
  const risk = computeRisk(target.severity, recurrence.countWindow, policy);

  // Start of the history we can see: the oldest record in the project (for the baseline rate).
  const dates = candidates.map((c) => new Date(c.occurredOn).getTime()).filter((t) => Number.isFinite(t));
  const historyFrom = dates.length ? new Date(Math.min(...dates)).toISOString() : null;

  // Process changes on the same line (maintenance, mold or material changes...), for the change analysis.
  const rawEvents = (await searchAll(requester, `project = "${target.projectKey}" AND labels = "${PROCESS_EVENT_LABEL}" ORDER BY created DESC`, { limit: HISTORY_LIMIT }).catch(() => ({ issues: [] }))).issues;
  const events = rawEvents
    .map((c) => normalizeIssue(c, null, siteUrl, policy))
    .filter((e) => e.eventType && (!target.line || !e.line || e.line === target.line))
    .map((e) => ({ key: e.key, type: e.eventType, occurredOn: e.occurredOn, summary: e.summary, description: e.description, url: e.url }));
  const changes = analyzeChanges({ defectDates: [target.occurredOn, ...sameProblemDates({ target, similar })], events, targetDate: target.occurredOn, from: historyFrom });

  return { target, similar, related, recurrence, risk, historySize: candidates.length, historyTruncated, historyFrom, policy, events, changes };
}

/** Counts the same problem shortly before the target. */
export function computeRecurrence(target, similar, policy = DEFAULT_RISK_POLICY) {
  const ref = new Date(target.occurredOn).getTime();
  const within = (days) =>
    similar.filter((s) => {
      const age = (ref - new Date(s.occurredOn).getTime()) / DAY_MS;
      return age >= -1 && age <= days;
    });
  const inEsc = within(policy.escalationWindowDays);
  const inWindow = within(policy.windowDays);

  const sameLine = inEsc.filter((s) => !target.line || !s.line || s.line === target.line);
  let headline;
  if (sameLine.length >= 1) {
    const what = target.failureMode || 'similar';
    const where = target.line ? ` on ${prettyLine(target.line)}` : '';
    headline = `This is the ${ordinalOf(sameLine.length + 1)} ${what} case${where} in ${policy.escalationWindowDays} days. Full CAPA recommended.`;
  } else if (inWindow.length) {
    headline = `${inWindow.length} case(s) of the same problem in the last ${policy.windowDays} days.`;
  } else {
    headline = `No earlier case of the same problem in the last ${policy.windowDays} days.`;
  }
  return {
    count60: inEsc.length,
    count90: inWindow.length,
    countWindow: inWindow.length,
    sameLineMode60: sameLine.length,
    headline,
  };
}

const ordinalOf = (n) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

/**
 * Risk matrix: severity (Low/Medium/High) x recurrence (0 / 1 / 2+ cases in the window).
 * Thresholds and windows come from the company's risk policy (admin page).
 */
export function computeRisk(severity, countWindow, policy = DEFAULT_RISK_POLICY) {
  const sev = SEVERITY_RANK[severity] || 2;
  const rec = countWindow >= 2 ? 3 : countWindow === 1 ? 2 : 1;
  const score = sev * rec;
  const level = score >= policy.highAt ? 'High' : score >= policy.mediumAt ? 'Medium' : 'Low';
  const recommendation = {
    High: 'Full CAPA required: containment, root cause analysis, corrective and preventive action, effectiveness check.',
    Medium: 'CAPA recommended: correction plus root cause review; monitor for recurrence.',
    Low: 'Correction only; record and trend.',
  }[level];
  const recurrenceLabel = ['', 'none', 'one', 'repeated'][rec];
  return {
    level,
    score,
    severity,
    recurrence: recurrenceLabel,
    explanation: `Severity ${severity} × recurrence ${recurrenceLabel} (${countWindow} in ${policy.windowDays} days) = ${level}`,
    recommendation,
  };
}

/** Compact view of a similar case for the agent and the panel. */
export const summarizeCase = (c, target) => ({
  key: c.key,
  summary: c.summary,
  occurredOn: c.occurredOn?.slice(0, 10),
  daysBefore: target ? daysBetween(c.occurredOn, target.occurredOn) : null,
  line: prettyLine(c.line),
  failureMode: c.failureMode,
  component: c.component,
  defect: c.failureMode,
  severity: c.severity,
  status: c.status,
  rootCause: c.rootCause || 'Not documented',
  whySimilar: c.reasons?.join('; '),
  match: c.tier,
  url: c.url,
});
