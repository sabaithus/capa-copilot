/**
 * The demo scenario end to end, with the numbers the video shows. If demo data or a model
 * changes, this test says which on-screen number moved, so the script stays consistent.
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { reset, state } from './mocks/forge-api';
import { store, kvs } from './mocks/forge-kvs';
import api from '@forge/api';
import { loadDemoStep, DEMO_BATCHES, removeDemoData } from '../src/lib/demo';
import { analyzeIssue, isNonconformance, normalizeIssue } from '../src/lib/capa';
import { effectivenessCriterion } from '../src/lib/workflow';
import { analyzeTrend, leadTimeDays } from '../src/lib/spc';
import { sameProblemDates } from '../src/lib/capa';
import { testWhys } from '../src/lib/changes';
import { onIssueCreated } from '../src/index';

let newKey;
beforeEach(async () => {
  reset();
  store.clear();
  await kvs.set('config', { projectKey: 'QMS' });
  await loadDemoStep({ step: 'start', projectKey: 'QMS', spaceId: 'S1', spaceKey: 'QMS' });
  for (let i = 0; i < DEMO_BATCHES.length; i++) await loadDemoStep({ step: 'cases', batch: i });
  await loadDemoStep({ step: 'events', batch: 0 });
  await loadDemoStep({ step: 'events', batch: 1 });
  newKey = (await loadDemoStep({ step: 'finish' })).newIssueKey;
});

const analysis = () => analyzeIssue(api.asUser(), newKey, '', { config: { projectKey: 'QMS' } });

test('demo: process change records are not nonconformances', async () => {
  const events = [...state.issues.values()].filter((i) => i.fields.labels.includes('process-change'));
  assert.equal(events.length, 16);
  events.forEach((e) => assert.equal(isNonconformance(normalizeIssue(e), { projectKey: 'QMS' }), false));
  const a = await analysis();
  assert.ok(a.similar.every((s) => !s.labels.includes('process-change')));
});

test('demo: one effectiveness number; it is longer than the 90 days the SOP allows, and the app says so', async () => {
  const a = await analysis();
  const c = effectivenessCriterion(a, 30);
  assert.equal(c.baseline.events, 6, 'the case that started the CAPA is not in its own baseline');
  assert.equal(c.minDays, 106);
  assert.equal(c.windowSufficient, false);
  assert.equal(Math.round(c.falsePassAtWindow * 100), 37);
});

test('demo: the trend chart is out of control and flagged the line 86 days earlier', async () => {
  const a = await analysis();
  const trend = analyzeTrend([a.target.occurredOn, ...sameProblemDates(a)], { historyFrom: a.historyFrom });
  assert.equal(trend.status, 'signal');
  assert.equal(leadTimeDays(trend, a.target.occurredOn), 86);
});

test('demo: chiller service is associated with cracks on the history before this case, dryer service is not shown to be linked (0 of 3 could be chance)', async () => {
  const a = await analysis();
  const chiller = a.changes.types.find((t) => t.type === 'chiller-service');
  const dryer = a.changes.types.find((t) => t.type === 'dryer-service');
  // The service 2 days before the new case raised the question; it is not counted as evidence.
  assert.equal(chiller.pending, 1);
  assert.equal(chiller.followedByDefect, 3);
  assert.equal(chiller.events, 5);
  assert.equal(chiller.notFollowed.length, 2);
  assert.equal(chiller.pValue, 0.0224);
  assert.equal(chiller.status, 'associated');
  assert.equal(chiller.robust, false); // shown on screen: the 14-day window does not confirm it
  assert.equal(a.changes.defectDays, 13);
  // 0 of 3 at this line's chance per window happens about half the time: not evidence against the dryer.
  assert.notEqual(dryer.status, 'no-association');
  assert.notEqual(dryer.status, 'associated');
  // Types with too few records are not tested and do not get a p-value.
  assert.equal(a.changes.types.find((t) => t.type === 'mold-change').status, 'insufficient');
  assert.deepEqual(a.changes.beforeTarget.map((b) => [b.type, b.daysBefore]), [['chiller-service', 2]]);
  const whys = testWhys('Why 1: cracks at the luer thread [QMS-1]\nWhy 2: mold too cold after the chiller service\nWhy 3: wet resin from the dryer', a.changes);
  assert.deepEqual(whys.map((w) => w.status), ['untestable', 'supported', 'weak']);
});

test('demo: removal deletes the process change records too', async () => {
  const r = await removeDemoData();
  assert.equal(state.issues.size, 0);
  assert.equal(r.deleted, 38);
});

test('demo: the new case gets the automatic triage comment with trend and what changed', async () => {
  await onIssueCreated({ issue: { key: newKey } });
  const c = state.comments.find((x) => x.key === newKey);
  assert.ok(c, 'no triage comment');
  const text = JSON.stringify(c.body);
  assert.match(text, /Risk: HIGH/);
  assert.match(text, /This is the 3rd crack case on Line 3 in 60 days/);
  assert.match(text, /flagged it 86 days before this case/);
  assert.match(text, /Chiller service on Line 3.*2 day\(s\) earlier/);
  assert.match(text, /Earlier: 3 of 5 followed by crack within 7 days \(expected by chance 0.7 of 5, p = 0.0224\): associated, sensitive to the window length/);
});

test('demo: the agent cannot save an effectiveness window too short to prove anything', async () => {
  const { saveDraft } = await import('../src/lib/workflow');
  const a = await analysis();
  const draft = {
    problemStatement: `Cracks on catheter housings, Line 3 [${newKey}]`,
    fiveWhys: 'Why 1: mold too cold after the chiller service [hypothesis]',
    rootCause: 'No startup verification after chiller maintenance [hypothesis]',
    correctiveAction: 'Verify mold temperature before restart [hypothesis]',
    preventiveAction: 'Add a startup verification step to the SOP [hypothesis]',
  };
  const short = await saveDraft(newKey, { ...draft, effectivenessDays: 30 }, { analysis: a, sops: [] });
  assert.equal(short.ok, false);
  assert.match(short.message, /at least 106/);
  const none = await saveDraft(newKey, draft, { analysis: a, sops: [] });
  assert.equal(none.ok, true);
  assert.equal(none.effectivenessCriterion.days ?? none.effectivenessCriterion.windowDays ?? 106, 106);
  const longer = await saveDraft(newKey, { ...draft, effectivenessDays: 120 }, { analysis: a, sops: [] });
  assert.equal(longer.ok, true);
});

test('demo: confirming the same draft twice in Rovo saves it once', async () => {
  const { saveDraft } = await import('../src/lib/workflow');
  const { getCapa } = await import('../src/lib/store');
  const a = await analysis();
  const draft = {
    problemStatement: `Cracks on catheter housings, Line 3 [${newKey}]`,
    fiveWhys: 'Why 1: mold too cold after the chiller service [hypothesis]',
    rootCause: 'No startup verification after chiller maintenance, second wording [hypothesis]',
    correctiveAction: 'Verify mold temperature before restart [hypothesis]',
    preventiveAction: 'Add a startup verification step to the SOP [hypothesis]',
  };
  const first = await saveDraft(newKey, draft, { analysis: a, sops: [] });
  assert.equal(first.ok, true);
  const before = (await getCapa(newKey)).audit.length;
  const again = await saveDraft(newKey, { ...draft }, { analysis: a, sops: [] });
  assert.equal(again.ok, true);
  assert.equal(again.unchanged, true);
  assert.match(again.message, /already saved/);
  assert.equal((await getCapa(newKey)).audit.length, before);
  const changed = await saveDraft(newKey, { ...draft, rootCause: 'Different cause [hypothesis]' }, { analysis: a, sops: [] });
  assert.equal(changed.unchanged, undefined);
  assert.equal((await getCapa(newKey)).audit.length, before + 1);
});
