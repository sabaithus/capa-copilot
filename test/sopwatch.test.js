/** SOP watcher: implementation check, regression guard, and the full path from launch. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { state } from './mocks/forge-api';
import { kvs } from './mocks/forge-kvs';
import { PIN, setup, draftFor } from './helpers/scenario';
import { launchCapa, checkSopWatch, confirmSopImplementation } from '../src/lib/workflow';
import { approvePlan } from './helpers/review';
import { implementationCheck, compareControls, constraintsOf, promiseTerms } from '../src/lib/sopwatch';

const V1 = '<table><tr><td>Mold temperature (catheter housing)</td><td>60-65 C</td></tr><tr><td>Resin moisture before molding</td><td>max 0.02%</td></tr></table><p>Record in the line logbook.</p>';
const PROMISE = 'Add a mandatory post-maintenance startup checklist (mold temperature, resin moisture, first article) to SOP-QA-014';

test('the promise is reduced to its content words, without the SOP id', () => {
  const t = promiseTerms(PROMISE);
  assert.ok(t.includes('checklist') && t.includes('post-maintenance') === false && t.includes('startup'));
  assert.ok(!t.some((w) => /sop|014/.test(w)));
});

test('implementation: an added section carrying the promise counts, a cosmetic edit does not', () => {
  const v2 = V1 + '<h2>Post-maintenance startup checklist</h2><p>After maintenance verify mold temperature and resin moisture and inspect the first article before release.</p>';
  const ok = implementationCheck(V1, v2, PROMISE);
  assert.equal(ok.status, 'implemented');
  assert.ok(ok.coverage >= 0.5);
  const cosmetic = implementationCheck(V1, V1 + '<p>Reviewed by QA, no changes to content.</p>', PROMISE);
  assert.equal(cosmetic.status, 'cosmetic');
  assert.equal(implementationCheck(V1, V1, PROMISE).status, 'not-updated');
});

test('regression: a widened range and a relaxed maximum are flagged, a tightened one is not', () => {
  assert.equal(constraintsOf(V1).length, 2);
  const widened = compareControls(V1, V1.replace('60-65 C', '55-65 C').replace('max 0.02%', 'max 0.05%'));
  assert.deepEqual(widened.map((f) => f.kind), ['limit-widened', 'limit-widened']);
  assert.match(widened[0].after, /55-65 C/);
  assert.deepEqual(compareControls(V1, V1.replace('60-65 C', '61-64 C')), []);
  assert.deepEqual(compareControls(V1, V1.replace(/<tr><td>Resin[\s\S]*?<\/tr>/, '')).map((f) => f.kind), ['limit-removed']);
});

test('regression: deleting the control step that implemented the promise is flagged', () => {
  const v2 = V1 + '<p>Post-maintenance startup checklist: verify mold temperature and resin moisture, inspect the first article.</p>';
  const f = compareControls(v2, V1, PROMISE);
  assert.deepEqual(f.map((x) => x.kind), ['control-removed']);
});

beforeEach(setup);

test('from launch: snapshot, implementation found, then a relaxed limit is caught and commented', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  await launchCapa('QMS-1', { actorType: 'human', actorName: 'Dana QE' });
  let rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.sopWatch.sopId, 'SOP-QA-014');
  assert.equal(rec.sopWatch.launchVersion, 1);

  const page = state.pages.get('p1');
  page.body += '<p>Mandatory post-maintenance startup checklist: verify mold temperature before restart.</p>';
  page.version = 2;
  let r = await checkSopWatch('QMS-1');
  assert.match(r.message, /may carry the promised change/);
  rec = await kvs.get('capa-QMS-1');
  // A word match only proposes it: nothing counts as implemented until a person confirms.
  assert.equal(rec.sopWatch.implemented, null);
  assert.equal(rec.sopWatch.implementation.status, 'found');
  assert.ok(rec.audit.some((a) => a.event === 'Preventive action possibly found in SOP'));
  r = await confirmSopImplementation('QMS-1', { ok: true });
  rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.sopWatch.implemented.version, 2);
  assert.equal(rec.sopWatch.implemented.by, 'Dana QE');
  assert.ok(rec.audit.some((a) => a.event === 'Preventive action confirmed in SOP'));

  page.body = page.body.replace('60-65 C', '55-65 C');
  page.version = 3;
  r = await checkSopWatch('QMS-1');
  assert.match(r.message, /weakens a control/);
  assert.ok(state.comments.some((c) => JSON.stringify(c.body).includes('55-65 C')));
  // Re-checking the same version adds nothing new.
  const again = await checkSopWatch('QMS-1');
  assert.deepEqual(again.news, []);
});

test('limit formats found in real procedures are all read', async () => {
  const { limitOf } = await import('../src/lib/sopwatch');
  const cases = [
    ['Mold temperature 60-65 C', { kind: 'range', lo: 60, hi: 65 }],
    ['Mold temperature: 60–65 °C', { kind: 'range', lo: 60, hi: 65 }],
    ['Mold temperature 60 °C to 65 °C', { kind: 'range', lo: 60, hi: 65 }],
    ['Mold temperature 60°C - 65°C', { kind: 'range', lo: 60, hi: 65 }],
    ['Mold temperature 62.5 ± 2.5 °C', { kind: 'range', lo: 60, hi: 65 }],
    ['Mold temperature 62,5 +/- 2,5 C', { kind: 'range', lo: 60, hi: 65 }],
    ['Keep mold temperature between 60 and 65 °C', { kind: 'range', lo: 60, hi: 65 }],
    ['Resin moisture max. 0.02 %', { kind: 'max', hi: 0.02 }],
    ['Resin moisture ≤ 0.02%', { kind: 'max', hi: 0.02 }],
    ['Resin moisture must not exceed 0.02 %', { kind: 'max', hi: 0.02 }],
    ['Resin moisture < 0.02%', { kind: 'max', hi: 0.02 }],
    ['Drying time at least 4 h', { kind: 'min', lo: 4 }],
    ['Drying time not less than 4 h', { kind: 'min', lo: 4 }],
    ['Hold pressure min 600 bar, max 650 bar', { kind: 'range', lo: 600, hi: 650 }],
    ['Revision 2026-12-18 approved by QA', null],
    ['See SOP-QA-014 section 4', null],
  ];
  for (const [line, want] of cases) assert.deepEqual(limitOf(line), want, line);
});

test('widening is caught in every format', async () => {
  const { compareControls } = await import('../src/lib/sopwatch');
  const pairs = [
    ['Mold temperature 62.5 ± 2.5 °C', 'Mold temperature 62.5 ± 5 °C'],
    ['Keep mold temperature between 60 and 65 °C', 'Keep mold temperature between 55 and 65 °C'],
    ['Resin moisture must not exceed 0.02 %', 'Resin moisture must not exceed 0.05 %'],
    ['Drying time at least 4 h', 'Drying time at least 2 h'],
    ['Hold pressure min 600 bar, max 650 bar', 'Hold pressure min 600 bar, max 700 bar'],
  ];
  for (const [before, after] of pairs) {
    const f = compareControls(before, after);
    assert.equal(f[0]?.kind, 'limit-widened', `${before} -> ${after}`);
    assert.deepEqual(compareControls(before, before), [], before);
  }
  // Tightening is not a regression.
  assert.deepEqual(compareControls('Resin moisture max 0.02 %', 'Resin moisture max 0.015 %'), []);
});

test('a rejected SOP version is not counted, and nothing can be confirmed without a proposal', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  await launchCapa('QMS-1', { actorType: 'human', actorName: 'Dana QE' });
  await assert.rejects(confirmSopImplementation('QMS-1', { ok: true }), /no proposed SOP version/);
  const page = state.pages.get('p1');
  page.body += '<p>Mandatory post-maintenance startup checklist: verify mold temperature before restart.</p>';
  page.version = 2;
  await checkSopWatch('QMS-1');
  await confirmSopImplementation('QMS-1', { ok: false });
  await checkSopWatch('QMS-1');
  const rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.sopWatch.implemented, null);
  assert.equal(rec.sopWatch.implementation.status, 'rejected');
});

test('the scheduled and page-updated runs (as the app) also comment a weakened control (found by the independent review)', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  await launchCapa('QMS-1', { actorType: 'human', actorName: 'Dana QE' });
  const page = state.pages.get('p1');
  page.body += '<p>Mandatory post-maintenance startup checklist: verify mold temperature before restart.</p>';
  page.version = 2;
  await checkSopWatch('QMS-1', { asApp: true, actorName: 'SOP watcher (daily)' });
  await confirmSopImplementation('QMS-1', { ok: true });
  page.body = page.body.replace('60-65 C', '55-65 C');
  page.version = 3;
  const r = await checkSopWatch('QMS-1', { asApp: true, actorName: 'SOP watcher (page updated)' });
  assert.match(r.message, /weakens a control/);
  assert.ok(state.comments.some((c) => JSON.stringify(c.body).includes('55-65 C')), 'the comment is written');
});
