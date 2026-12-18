/** Inspection readiness gates on plan evidence. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectionReadiness, controlLevel, overlap } from '../src/lib/gates';

const good = {
  problemStatement: '12 of 480 housings cracked in batch 2412-B; batch on hold [QMS-50]',
  rootCause: 'No startup verification after chiller maintenance [SOP-QA-014]',
  correctiveAction: 'Add a mandatory startup verification step to SOP-QA-014 and record it in the logbook before release',
  preventiveAction: 'Install a mold temperature interlock that blocks cycle start outside 60-65 C; revalidate the molding process to confirm no impact on part performance',
};
const ctx = (plan, extra = {}) => ({
  plan, risk: { level: 'High' }, claims: { supported: 4, unsupported: 0 }, signaturesValid: 1, required: 1,
  criterion: { feasible: true, windowSufficient: true, windowDays: 106, minDays: 106, falsePassAtWindow: 0.05 },
  integrity: { ok: true, length: 12 }, ...extra,
});
// What the checks find: for judgement checks, the word check's proposal (a reviewer confirms it).
const failed = (r) => r.results.filter((x) => !(x.judgement ? x.proposed : x.ok)).map((x) => x.id);

test('hierarchy of controls classifies actions', () => {
  assert.equal(controlLevel('Install an interlock on the chiller').level, 'engineering');
  assert.equal(controlLevel('Update the SOP checklist').level, 'administrative');
  assert.equal(controlLevel('Retrain operators on startup').level, 'training');
  assert.equal(controlLevel('Inspect 100% per SOP-QA-008').level, 'unclear'); // a reference is not a control
});

test('a complete plan passes every gate, counted not scored', () => {
  const r = inspectionReadiness(ctx(good));
  assert.deepEqual(failed(r), []);
  assert.equal(r.total, 11);
  // Judgement checks count only once a reviewer confirms them for this exact plan.
  assert.equal(r.passed, 6);
  const confirmations = Object.fromEntries(r.results.filter((x) => x.judgement).map((x) => [x.id, { ok: true, by: 'Dana', planHash: 'h1' }]));
  const confirmed = inspectionReadiness(ctx(good, { confirmations, planHash: 'h1' }));
  assert.equal(confirmed.passed, confirmed.total);
  // An edit of the plan (new hash) voids the confirmations.
  assert.equal(inspectionReadiness(ctx(good, { confirmations, planHash: 'h2' })).passed, 6);
});

test('the live AI draft is caught: containment as corrective action, no adverse-effect check', () => {
  const live = {
    ...good,
    correctiveAction: 'Perform 100% visual inspection of batch 2412-B per SOP-QA-008 and scrap all units with cracks or stress whitening.',
    preventiveAction: 'Implement a system interlock on Line 3 molding machines to prevent cycle start if mold temperature is outside the 60-65 C range specified in SOP-QA-014.',
  };
  assert.deepEqual(failed(inspectionReadiness(ctx(live))), ['corrective-removes-cause', 'adverse-effects']);
});

test('training-only prevention, human blame, open hypothesis and a short window each fail their gate', () => {
  const bad = { ...good, rootCause: 'Operator error during restart [hypothesis]', preventiveAction: 'Retrain all operators' };
  const r = inspectionReadiness(ctx(bad, { criterion: { feasible: true, windowSufficient: false, windowDays: 30, minDays: 106, falsePassAtWindow: 0.37 }, signaturesValid: 0 }));
  assert.deepEqual(failed(r).sort(), ['adverse-effects', 'cause-confirmed', 'effectiveness-window', 'preventive-strength', 'signed', 'systemic-cause'].sort());
});

test('containment is required at High risk only, and copied actions are caught', () => {
  const noContainment = { ...good, problemStatement: '12 housings cracked [QMS-50]' };
  assert.ok(failed(inspectionReadiness(ctx(noContainment))).includes('containment'));
  assert.ok(!failed(inspectionReadiness(ctx(noContainment, { risk: { level: 'Low' } }))).includes('containment'));
  assert.ok(overlap('Add interlock on mold temperature', 'Add interlock on mold temperature') === 1);
  assert.ok(failed(inspectionReadiness(ctx({ ...good, preventiveAction: good.correctiveAction }))).includes('ca-not-pa'));
});

test('gates without data yet are left out instead of passing', () => {
  const r = inspectionReadiness(ctx(good, { claims: null, criterion: null, integrity: null }));
  assert.equal(r.total, 8);
});

test('claims in another language than their source turn the evidence check into a reviewer check', () => {
  const r = inspectionReadiness(ctx(good, { claims: { supported: 1, unsupported: 0, unchecked: 3 } }));
  const g = r.results.find((x) => x.id === 'claims-backed');
  assert.equal(g.judgement, true);
  assert.equal(g.proposed, true);
  assert.equal(g.ok, false, 'not counted until a reviewer confirms');
  assert.match(g.detail, /3 written in another language/);
  const confirmed = inspectionReadiness(ctx(good, { claims: { supported: 1, unsupported: 0, unchecked: 3 }, planHash: 'h1', confirmations: { 'claims-backed': { ok: true, by: 'Dana QE', planHash: 'h1' } } }));
  assert.equal(confirmed.results.find((x) => x.id === 'claims-backed').ok, true);
  const plain = inspectionReadiness(ctx(good)).results.find((x) => x.id === 'claims-backed');
  assert.equal(plain.judgement, undefined, 'same-language claims stay a machine check');
});

test('claims only partly matched by their source go to a reviewer, not a silent pass', () => {
  // Live 5.5.0 run: 1 claim matched, 3 partly matched, and the gate still said "Pass".
  const g = inspectionReadiness(ctx(good, { claims: { supported: 1, partial: 3, unsupported: 0, unchecked: 0 } })).results.find((x) => x.id === 'claims-backed');
  assert.equal(g.judgement, true);
  assert.equal(g.ok, false, 'not counted until a reviewer confirms');
  assert.match(g.detail, /3 only partly matched/);
});

test('uncited facts and precedent-only facts go to a reviewer before signing', () => {
  const g = inspectionReadiness(ctx(good, { claims: { supported: 2, partial: 0, unsupported: 0, unchecked: 0, precedent: 1, uncited: 2 } })).results.find((x) => x.id === 'claims-backed');
  assert.equal(g.judgement, true);
  assert.equal(g.ok, false);
  assert.match(g.detail, /2 fact\(s\) in the 5 Whys or root cause cite no source/);
  assert.match(g.detail, /1 backed only by an earlier case/);
});
