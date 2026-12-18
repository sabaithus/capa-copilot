/**
 * End-to-end workflow gates against an in-memory Jira, Confluence and KVS:
 * approval gate, permissions, citation check, idempotent launch, effectiveness and reopen.
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { state, addIssue } from './mocks/forge-api';
import { kvs } from './mocks/forge-kvs';
import { HUMAN, DRAFT, PIN, setup, draftFor } from './helpers/scenario';
import { discardDraft, launchCapa, runEffectivenessCheck, AI_ACTOR } from '../src/lib/workflow';
import { approvePlan } from './helpers/review';

beforeEach(setup);

test('the agent cannot launch a CAPA that a human has not approved', async () => {
  const r = await launchCapa('QMS-1', AI_ACTOR);
  assert.equal(r.ok, false);
  assert.match(r.message, /not approved/);
  await draftFor();
  const r2 = await launchCapa('QMS-1', AI_ACTOR);
  assert.equal(r2.ok, false);
  assert.equal([...state.issues.values()].filter((i) => i.fields.parent).length, 0);
});

test('a draft citing evidence the agent never received is rejected', async () => {
  const r = await draftFor({ ...DRAFT, rootCause: 'Supplier resin lot was wet [QMS-404]' });
  assert.equal(r.ok, false);
  assert.match(r.message, /QMS-404/);
  assert.equal(await kvs.get('capa-QMS-1'), undefined);
});

test('approval diffs human edits against the AI draft in the audit trail', async () => {
  assert.equal((await draftFor()).ok, true);
  const rec = await approvePlan('QMS-1', 'u1', { rootCause: 'Chiller setpoint not restored after maintenance', effectivenessDays: '45' }, PIN);
  assert.equal(rec.status, 'approved');
  const events = rec.audit.map((a) => a.event);
  assert.ok(events.includes('Edited root cause'));
  assert.ok(events.includes('Edited effectiveness check'));
  assert.match(rec.audit.find((a) => a.event === 'Edited root cause').detail, /AI: ".*" → Dana QE: "Chiller setpoint/);
});

test('the agent cannot overwrite a plan after a human approved it', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  const r = await draftFor({ ...DRAFT, rootCause: 'Something else [hypothesis]' });
  assert.equal(r.ok, false);
  assert.equal((await kvs.get('capa-QMS-1')).status, 'approved');
});

test('users without edit permission cannot approve, reject or launch', async () => {
  await draftFor();
  state.canEdit = false;
  await assert.rejects(approvePlan('QMS-1', 'u2', {}, PIN), /permission/);
  await assert.rejects(discardDraft('QMS-1', 'u2'), /permission/);
  state.canEdit = true;
  await approvePlan('QMS-1', 'u1', {}, PIN);
  state.canEdit = false;
  await assert.rejects(launchCapa('QMS-1', HUMAN), /permission/);
});

test('launch creates actions, links evidence and publishes the report exactly once', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  const r = await launchCapa('QMS-1', HUMAN);
  assert.equal(r.ok, true);
  assert.equal(r.subtasks.length, 3);
  assert.ok(r.reportUrl);
  const again = await launchCapa('QMS-1', HUMAN);
  assert.equal(again.ok, false);
  assert.equal([...state.issues.values()].filter((i) => i.fields.parent?.key === 'QMS-1').length, 3);
  assert.equal([...state.pages.values()].filter((p) => p.title.startsWith('CAPA Report')).length, 1);
});

test('parallel launches (double click + agent) do not create duplicates', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  const results = await Promise.all([launchCapa('QMS-1', HUMAN), launchCapa('QMS-1', AI_ACTOR)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal([...state.issues.values()].filter((i) => i.fields.parent?.key === 'QMS-1').length, 3);
});

test('a retry after an interrupted launch reuses what already exists', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  addIssue({ key: 'QMS-50', summary: '[Corrective action] Verify mold temperature', parent: 'QMS-1', subtask: true, labels: ['nevertwice-action'] });
  const r = await launchCapa('QMS-1', HUMAN);
  assert.equal(r.ok, true);
  assert.equal(r.subtasks[0].key, 'QMS-50');
  assert.equal([...state.issues.values()].filter((i) => i.fields.parent?.key === 'QMS-1').length, 3);
});

async function launched() {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  return launchCapa('QMS-1', HUMAN);
}

test('effectiveness is not verified while actions are still open', async () => {
  await launched();
  const r = await runEffectivenessCheck('QMS-1', { mode: 'now' });
  assert.equal(r.verdict, 'actions-open');
  assert.equal((await kvs.get('capa-QMS-1')).status, 'launched');
});

test('actions done and no recurrence closes the CAPA and stamps the report', async () => {
  const l = await launched();
  l.subtasks.forEach((s) => (state.issues.get(s.key).fields.status = { name: 'Done', statusCategory: { key: 'done' } }));
  // On launch day the window shows nothing yet: the check is moved to the pre-registered minimum.
  const early = await runEffectivenessCheck('QMS-1', { mode: 'now' });
  assert.equal(early.verdict, 'insufficient-data');
  let rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.status, 'launched');
  const minDays = rec.final.criterion.minDays;
  assert.equal(rec.launch.checkDate, new Date(Date.parse(rec.launch.at) + minDays * 86400000).toISOString().slice(0, 10));
  assert.match(early.message, /Observation extended to \d+ days/);
  // Evaluated as of the extended date (the demo path) with no recurrence: verified effective.
  const r = await runEffectivenessCheck('QMS-1', { mode: 'now', simulateDue: true });
  assert.match(r.message, /^\[Demo: evaluated as of /);
  assert.equal(r.verdict, 'no-recurrence');
  assert.ok(r.statistics.falsePass <= 0.05);
  assert.match(r.message, /unchanged process would show this only/);
  assert.equal((await kvs.get('capa-QMS-1')).status, 'effective');
  const report = [...state.pages.values()].find((p) => p.title.startsWith('CAPA Report'));
  assert.match(report.body, /Effectiveness check/);
});

test('a preview before the due date changes nothing', async () => {
  await launched();
  await runEffectivenessCheck('QMS-1', { mode: 'dry-run' });
  assert.equal((await kvs.get('capa-QMS-1')).status, 'launched');
  const skipped = await runEffectivenessCheck('QMS-1', { mode: 'scheduled' });
  assert.equal(skipped.skipped, true);
});

test('a recurrence reopens the CAPA and the next draft starts cycle 2 with history', async () => {
  await launched();
  addIssue({ key: 'QMS-60', summary: 'Cracks at luer thread on catheter housing again, Line 3', labels: ['nonconformance', 'line-3', 'crack'], property: { occurredOn: new Date(Date.now() + 1000).toISOString(), line: 'line-3', defect: 'crack' } });
  const r = await runEffectivenessCheck('QMS-1', { mode: 'now' });
  assert.equal(r.verdict, 'recurrence');
  assert.deepEqual(r.recurrences, ['QMS-60']);
  assert.equal((await kvs.get('capa-QMS-1')).status, 'not-effective');
  const d = await draftFor({ ...DRAFT, rootCause: 'Chiller flow alarm disabled during maintenance [hypothesis]' });
  assert.equal(d.ok, true);
  const rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.cycle, 2);
  assert.equal(rec.history.length, 1);
  assert.equal(rec.status, 'draft');
});

test('a labeling issue on the same line does not fail a crack CAPA', async () => {
  const l = await launched();
  l.subtasks.forEach((s) => (state.issues.get(s.key).fields.status = { name: 'Done', statusCategory: { key: 'done' } }));
  addIssue({ key: 'QMS-61', summary: 'Wrong lot number on catheter housing pouch labels, Line 3', labels: ['nonconformance', 'line-3', 'labeling'], property: { occurredOn: new Date(Date.now() + 1000).toISOString(), line: 'line-3', defect: 'labeling', product: 'catheter-housing' } });
  const r = await runEffectivenessCheck('QMS-1', { mode: 'now', simulateDue: true });
  assert.equal(r.recurrences.length, 0);
  assert.notEqual(r.verdict, 'recurrence');
});

test('a draft written in Russian about English sources is saved without asking the agent to save it again', async () => {
  // Seen live on the Russian-locale site: every claim scored 0% English terms, the agent was told
  // "then save again" and saved the same plan three times.
  const r = await draftFor({
    ...DRAFT,
    problemStatement: 'В партии 2412-B треснули 12 из 480 корпусов, партия заблокирована [QMS-1]',
    fiveWhys: 'Why 1: трещины у резьбы Люэра [QMS-1]\nWhy 2: температура формы ушла после обслуживания чиллера [QMS-11]',
  });
  assert.equal(r.ok, true);
  assert.match(r.message, /another language than their source/);
  assert.match(r.message, /do not save again because of it/);
  assert.doesNotMatch(r.message, /not supported by the source they cite/);
});

test('code fences around a draft field are stripped before it is stored', async () => {
  const { cleanDraftText } = await import('../src/lib/workflow');
  const d = cleanDraftText({ fiveWhys: '```\nWhy 1: cracks [QMS-1]\nWhy 2: drift [hypothesis]\n```', rootCause: 'No verification [SOP-QA-014]' });
  assert.equal(d.fiveWhys, 'Why 1: cracks [QMS-1]\nWhy 2: drift [hypothesis]');
  assert.equal(d.rootCause, 'No verification [SOP-QA-014]');
});

test('the agent sees a person\'s edits and is told when a new draft replaces them', async () => {
  const { confirmCheck } = await import('../src/lib/workflow');
  const { actionGetContext } = await import('../src/index');
  await draftFor();
  await confirmCheck('QMS-1', 'u1', { gateId: 'containment', ok: true, edits: { correctiveAction: 'Quarantine batch 2412-B and verify mold temperature 60-65 C before restart [hypothesis]' } });
  const rec = await kvs.get('capa-QMS-1');
  assert.match(rec.proposed.correctiveAction, /Quarantine batch/, 'the edit is saved with the decision');
  const ctx = await actionGetContext({ issueKey: 'QMS-1' });
  const body = typeof ctx === 'string' ? ctx : JSON.stringify(ctx);
  assert.match(body, /Quarantine batch/);
  assert.match(body, /A person has edited this plan/);
  const again = await draftFor();
  assert.match(again.message, /replaced edits a person had made/);
});
