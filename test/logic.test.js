/** Deterministic CAPA logic: similarity, recurrence, risk, citations, guards. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIssue, findSimilar, isRecurrenceOf, computeRecurrence, computeRisk, isNonconformance } from '../src/lib/capa';
import { extractCitations, humanErrorWarning } from '../src/lib/util';
import { tokenize } from '../src/lib/retrieval';
import { checkCitations } from '../src/lib/workflow';
import { sopIdFromTitle } from '../src/lib/confluence';

const raw = (key, summary, { labels = [], description = '', property, priority = 'High', project = 'X' } = {}) => ({
  key,
  fields: { summary, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] }, labels, priority: { name: priority }, status: {}, project: { key: project }, issuetype: {} },
  properties: property ? { 'nevertwice-nc': property } : {},
});

test('two identical reports outside any vocabulary find each other (no labels, no attributes)', () => {
  const a = normalizeIssue(raw('X-1', 'Delamination on infusion pump housing during pressure test'));
  const b = normalizeIssue(raw('X-2', 'Delamination on infusion pump housing during pressure test'));
  const c = normalizeIssue(raw('X-3', 'Wheel nut torque below specification'));
  const res = findSimilar(a, [b, c]);
  assert.equal(res[0].key, 'X-2');
  assert.equal(res[0].tier, 'same');
  assert.ok(!res.find((r) => r.key === 'X-3'));
});

test('production location is parsed generically (line, station, press, cell)', () => {
  assert.equal(normalizeIssue(raw('X-1', 'Leak at Press #12')).line, 'press-12');
  assert.equal(normalizeIssue(raw('X-1', 'Scratch at station 4B')).line, 'station-4b');
  assert.equal(normalizeIssue(raw('X-1', 'Crack', { labels: ['line-3'] })).line, 'line-3');
});

test('a different failure mode on the same line is not a recurrence', () => {
  const target = { failureMode: 'crack', line: 'line-3' };
  assert.equal(isRecurrenceOf(target, { tier: 'related', line: 'line-3' }), false);
  assert.equal(isRecurrenceOf(target, { tier: 'same', line: 'line-3' }), true);
  assert.equal(isRecurrenceOf(target, { tier: 'same', line: 'line-1' }), false);
});

test('recurrence headline counts same line and failure mode within 60 days', () => {
  const now = new Date();
  const ago = (d) => new Date(now - d * 864e5).toISOString();
  const target = { occurredOn: now.toISOString(), line: 'line-3', failureMode: 'crack' };
  const similar = [
    { occurredOn: ago(9), line: 'line-3', failureMode: 'crack' },
    { occurredOn: ago(24), line: 'line-3', failureMode: 'crack' },
    { occurredOn: ago(75), line: 'line-3', failureMode: 'crack' },
  ];
  const r = computeRecurrence(target, similar);
  assert.equal(r.count90, 3);
  assert.match(r.headline, /3rd crack case on Line 3 in 60 days/);
});

test('risk matrix: severity x recurrence', () => {
  assert.equal(computeRisk('High', 3).level, 'High');
  assert.equal(computeRisk('Medium', 1).level, 'Medium');
  assert.equal(computeRisk('Low', 0).level, 'Low');
  assert.equal(computeRisk('Low', 2).level, 'Medium');
});

test('panel scope: labelled issues and the configured project only, never our own action tasks', () => {
  const nc = normalizeIssue(raw('A-1', 'Crack', { labels: ['nonconformance'], project: 'A' }));
  const plain = normalizeIssue(raw('A-2', 'Fix CSS button', { project: 'A' }));
  const inQms = normalizeIssue(raw('QMS-2', 'Crack', { project: 'QMS' }));
  const action = normalizeIssue(raw('QMS-3', '[Corrective action] x', { labels: ['nevertwice-action'], project: 'QMS' }));
  assert.ok(isNonconformance(nc, {}));
  assert.ok(!isNonconformance(plain, { projectKey: 'QMS' }));
  assert.ok(isNonconformance(inQms, { projectKey: 'QMS' }));
  assert.ok(!isNonconformance(action, { projectKey: 'QMS' }));
  // A project that drops labels: the action task is still recognised by its summary, in any cycle.
  const unlabelled = normalizeIssue(raw('QMS-4', '[Preventive action #2] Update SOP', { project: 'QMS' }));
  assert.ok(!isNonconformance(unlabelled, { projectKey: 'QMS' }));
});

test('citations are extracted from brackets, including lists and section suffixes', () => {
  const c = extractCitations('a [QMS-15] b [QMS-14, SOP-QA-014 §2] c [hypothesis] d [Hypothesis]');
  assert.deepEqual(c.sources.sort(), ['QMS-14', 'QMS-15', 'SOP-QA-014']);
  assert.equal(c.hypotheses, 2);
});

test('citations not returned by the actions are rejected', () => {
  const analysis = { similar: [{ key: 'QMS-14' }, { key: 'QMS-15' }] };
  const sops = [{ sopId: 'SOP-QA-014' }];
  const draft = { problemStatement: 'x [QMS-26]', fiveWhys: 'Why 1 [QMS-15]\nWhy 2 [SOP-QA-014]\nWhy 3 [hypothesis]', rootCause: 'y [QMS-999]', correctiveAction: 'c', preventiveAction: 'p' };
  const r = checkCitations('QMS-26', draft, analysis, sops);
  assert.deepEqual(r.unknown, ['QMS-999']);
  assert.equal(r.hypotheses, 1);
});

test('root causes that blame people are flagged', () => {
  assert.ok(humanErrorWarning('Operator error; retrain the operator'));
  assert.equal(humanErrorWarning('Mold temperature drifted after chiller maintenance'), null);
});

test('SOP ids are extracted from common title styles', () => {
  assert.equal(sopIdFromTitle('SOP-QA-014 Injection Molding Process Control'), 'SOP-QA-014');
  assert.equal(sopIdFromTitle('WI-7 Packing'), 'WI-7');
  assert.equal(sopIdFromTitle('Procedure: Molding'), 'Procedure: Molding');
});

test('tokenizer drops stopwords and numbers, stems English and Russian', () => {
  assert.deepEqual(tokenize('12 of 480 catheter housings cracked at the luer thread'), ['catheter', 'hous', 'crack', 'luer', 'thread']);
  assert.deepEqual(tokenize('Трещины на корпусах катетеров'), ['трещин', 'корпус', 'катетер']);
});

test('same failure mode on the same part counts as the same problem even when the wording differs', () => {
  const withAi = (r, ai) => ({ ...r, properties: { ...r.properties, 'nevertwice-ai': ai } });
  const nc = (occurredOn) => ({ defect: 'crack', line: 'line-3', product: 'catheter-housing', occurredOn });
  const target = normalizeIssue(
    withAi(raw('X-30', 'Hairline fractures near the luer lock of catheter housings, cavity 4, Line 3', { description: '7 of 300 housings' }), {
      failureMode: 'crack', component: 'catheter housing', location: 'Line 3, cavity 4',
    }),
  );
  target.occurredOn = '2026-12-17T16:00:00Z';
  const history = [
    raw('X-14', 'Cracked catheter housings found at final inspection, batch 2411-C, Line 3', { property: nc('2026-11-23T12:00:00Z') }),
    raw('X-20', 'Stress whitening and micro-cracks at luer thread, batch 2412-A, Line 3', { property: nc('2026-12-08T12:00:00Z') }),
    raw('X-26', 'Cracks on catheter housing, batch 2412-B, Line 3', { property: nc('2026-12-17T12:00:00Z') }),
    raw('X-40', 'Short shot on IV connector, Line 1', { property: { defect: 'short-shot', line: 'line-1', product: 'iv-connector', occurredOn: '2026-12-01T00:00:00Z' } }),
  ].map((r) => normalizeIssue(r));
  const same = findSimilar(target, history).filter((m) => m.tier === 'same');
  assert.deepEqual(same.map((m) => m.key).sort(), ['X-14', 'X-20', 'X-26']);
  assert.match(computeRecurrence(target, same).headline, /4th crack case on Line 3/);
});
