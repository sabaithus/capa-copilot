/**
 * Process change records entered by people, not only by the demo loader.
 *
 * A change record is an ordinary Jira issue in the quality project, so it stays visible,
 * searchable and auditable in Jira. What the change analysis needs is stored with it:
 * labels `process-change`, `change-<type>` and the line, and the issue property with the date
 * the change HAPPENED (records are often written days later, so the creation date is wrong).
 */
import { asUser, getCreateIssueTypes, createIssue, setNcProperty, getNcProperty, getIssue, searchIssues } from './jira';
import { PROCESS_EVENT_LABEL, changeTypeName, changeTypeTerms } from './changes';
import { normalizeLocation, normalizeIssue, prettyLine } from './capa';
import { textToAdf } from './util';

const DAY_MS = 86400000;
export const MAX_AGE_DAYS = 3650;

/** "Chiller maintenance!" -> "chiller-maintenance". */
export const slugType = (value) =>
  String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/**
 * Reuses a known change type when the new name means the same thing: same distinctive words
 * ("chiller maintenance" and "chiller-service" are both about the chiller). Otherwise a new type.
 */
export function matchKnownType(input, knownTypes = []) {
  const slug = slugType(input);
  if (!slug) return null;
  if (knownTypes.includes(slug)) return slug;
  const terms = new Set(changeTypeTerms(slug));
  if (!terms.size) return slug;
  const same = knownTypes.filter((k) => {
    const kt = new Set(changeTypeTerms(k));
    return kt.size === terms.size && [...kt].every((t) => terms.has(t));
  });
  return same.length === 1 ? same[0] : slug;
}

/** Checks a record before anything is written. Returns { ok, errors, value }. */
export function validateChange({ type, line, occurredOn, summary }, { now = new Date(), knownTypes = [] } = {}) {
  const errors = [];
  const t = matchKnownType(type, knownTypes);
  if (!t) errors.push('Type of change is required (for example "chiller service").');
  const loc = normalizeLocation(line) || (/^(line|station|cell|press|machine)-[a-z0-9]+$/.test(String(line || '')) ? line : null);
  if (!loc) errors.push('Line or station is required, for example "Line 3" or "Press 12".');
  const d = occurredOn ? new Date(occurredOn) : null;
  if (!d || Number.isNaN(d.getTime())) errors.push('Date of the change is required.');
  else if (d.getTime() > now.getTime() + DAY_MS) errors.push('The date of the change cannot be in the future.');
  else if (d.getTime() < now.getTime() - MAX_AGE_DAYS * DAY_MS) errors.push('The date is more than 10 years ago.');
  const text = String(summary || '').trim();
  return {
    ok: !errors.length,
    errors,
    value: errors.length
      ? null
      : {
          type: t,
          line: loc,
          occurredOn: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12)).toISOString(),
          summary: text || `${changeTypeName(t)} on ${prettyLine(loc)}`,
        },
  };
}

/** Jira fields of a change record. */
export const changeIssueFields = ({ projectKey, issueTypeId, value, description = '' }) => ({
  project: { key: projectKey },
  issuetype: { id: issueTypeId },
  summary: value.summary.slice(0, 250),
  description: textToAdf(`${description ? `${description}\n\n` : ''}Process change record: ${changeTypeName(value.type)}, ${prettyLine(value.line)}, ${value.occurredOn.slice(0, 10)}.`),
  labels: [PROCESS_EVENT_LABEL, `change-${value.type}`, value.line],
});

/** Change types already recorded in the project (for the picker and synonym matching). */
export async function knownChangeTypes(requester, projectKey) {
  if (!projectKey) return [];
  const raw = await searchIssues(requester, `project = "${projectKey}" AND labels = "${PROCESS_EVENT_LABEL}" ORDER BY created DESC`, 200).catch(() => []);
  const counts = new Map();
  raw.map((r) => normalizeIssue(r)).forEach((e) => e.eventType && counts.set(e.eventType, (counts.get(e.eventType) || 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([type, count]) => ({ type, name: changeTypeName(type), count }));
}

/** Records per line, for the setup page. */
export async function changeRecordsByLine(requester, projectKey) {
  if (!projectKey) return [];
  const raw = await searchIssues(requester, `project = "${projectKey}" AND labels = "${PROCESS_EVENT_LABEL}" ORDER BY created DESC`, 500).catch(() => []);
  const byLine = new Map();
  raw.map((r) => normalizeIssue(r)).forEach((e) => {
    const k = e.line || 'no line';
    const row = byLine.get(k) || { line: e.line ? prettyLine(e.line) : 'No line (counts on every line)', records: 0, typed: 0 };
    row.records++;
    if (e.eventType) row.typed++;
    byLine.set(k, row);
  });
  return [...byLine.values()].sort((a, b) => b.records - a.records);
}

/** Creates a change record as the current user. */
export async function recordProcessChange(input, config, { requester = asUser(), now = new Date() } = {}) {
  if (!config.projectKey) return { ok: false, errors: ['Choose the Jira project for nonconformances in CAPA Copilot setup first.'], message: 'Choose the Jira project for nonconformances in CAPA Copilot setup first.' };
  const known = (await knownChangeTypes(requester, config.projectKey)).map((k) => k.type);
  const check = validateChange(input, { now, knownTypes: known });
  if (!check.ok) return { ok: false, errors: check.errors, message: check.errors.join(' ') };
  const types = await getCreateIssueTypes(requester, config.projectKey);
  const standard = types.filter((t) => !t.subtask && (t.hierarchyLevel === 0 || t.hierarchyLevel === undefined) && !/epic|эпик/i.test(t.name));
  const issueType = standard.find((t) => /task|задача/i.test(t.name)) || standard[0] || types.find((t) => !t.subtask);
  if (!issueType) return { ok: false, errors: ['No issue type in this project can hold a change record.'], message: 'No issue type in this project can hold a change record.' };
  const issue = await createIssue(requester, changeIssueFields({ projectKey: config.projectKey, issueTypeId: issueType.id, value: check.value, description: input.description }), []);
  await setNcProperty(requester, issue.key, { occurredOn: check.value.occurredOn, line: check.value.line, eventType: check.value.type });
  return { ok: true, key: issue.key, type: check.value.type, reusedType: known.includes(check.value.type) && slugType(input.type) !== check.value.type };
}

/** Corrects the date or type of an existing change record. */
export async function updateProcessChange(issueKey, input, { requester = asUser(), now = new Date() } = {}) {
  const raw = await getIssue(requester, issueKey);
  const base = normalizeIssue(raw);
  if (!base.isProcessEvent) return { ok: false, errors: [`${issueKey} is not a process change record.`], message: `${issueKey} is not a process change record.` };
  const prop = (await getNcProperty(requester, issueKey)) || {};
  const check = validateChange(
    { type: input.type || base.eventType, line: input.line || base.line, occurredOn: input.occurredOn || prop.occurredOn || base.occurredOn, summary: base.summary },
    { now, knownTypes: [] }
  );
  if (!check.ok) return { ok: false, errors: check.errors, message: check.errors.join(' ') };
  await setNcProperty(requester, issueKey, { ...prop, occurredOn: check.value.occurredOn, line: check.value.line, eventType: check.value.type });
  return { ok: true, key: issueKey, ...check.value };
}
