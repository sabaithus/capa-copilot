/**
 * Electronic signatures: PIN handling, signature binding, two-person rule and separation
 * of duties, end to end through approval and launch.
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { state, addIssue } from './mocks/forge-api';
import { store, kvs } from './mocks/forge-kvs';
import { HUMAN, PIN, setup, draftFor, ago } from './helpers/scenario';
import { discardDraft, launchCapa, approvePlan as signOnly, confirmCheck } from '../src/lib/workflow';
import { approvePlan } from './helpers/review';
import { setPin, checkPin, resetPin, signerStatus, pinProblem, planHash, validSignatures, dutyConflict, normalizePolicy, MAX_ATTEMPTS } from '../src/lib/esign';
import { verifyCapa } from '../src/lib/store';

const BOB = { displayName: 'Bob QA', accountId: 'u2' };
const BOB_PIN = 'line3-ok';
const as = (who) => {
  state.me = who;
};
const twoPersonRule = (extra = {}) => kvs.set('config', { projectKey: 'QMS', spaceId: 'S1', spaceKey: 'QMS', signoff: { requiredSignatures: 2, ...extra } });

beforeEach(async () => {
  await setup();
  await setPin('u2', BOB_PIN);
});

test('PIN rules reject short, repeated and sequential PINs', () => {
  assert.match(pinProblem('12345'), /6/);
  assert.match(pinProblem('111111'), /repeat/);
  assert.match(pinProblem('123456'), /sequence/);
  assert.match(pinProblem('abcdefg'), /sequence/);
  assert.equal(pinProblem('mold-65C'), null);
});

test('the PIN is stored only as a salted PBKDF2 hash', async () => {
  const stored = await kvs.get('signer-u1');
  assert.ok(!JSON.stringify(stored).includes(PIN));
  assert.equal(stored.hash.length, 64);
  assert.ok(stored.iterations >= 310000);
  await setPin('u3', PIN);
  assert.notEqual((await kvs.get('signer-u3')).hash, stored.hash, 'same PIN, different salt, different hash');
});

test('changing a PIN needs the current one; an admin reset clears it', async () => {
  await assert.rejects(setPin('u1', 'new-pin-9'), /PIN/);
  await assert.rejects(setPin('u1', 'new-pin-9', 'wrong-pin'), /Wrong PIN/);
  await setPin('u1', 'new-pin-9', PIN);
  assert.equal(await checkPin('u1', 'new-pin-9'), true);
  await resetPin('u1');
  assert.equal((await signerStatus('u1')).hasPin, false);
});

test(`${MAX_ATTEMPTS} wrong PINs lock signing, and the right PIN is refused while locked`, async () => {
  for (let i = 1; i < MAX_ATTEMPTS; i++) await assert.rejects(checkPin('u1', 'nope-nope'), new RegExp(`${MAX_ATTEMPTS - i} attempts left`));
  await assert.rejects(checkPin('u1', 'nope-nope'), /locked/);
  await assert.rejects(checkPin('u1', PIN), /locked/);
  assert.ok((await signerStatus('u1')).lockedUntil > Date.now());
});

test('the plan hash covers every signed field and ignores outer whitespace only', () => {
  const plan = { problemStatement: 'p', fiveWhys: 'w', rootCause: 'r', correctiveAction: 'c', preventiveAction: 'v', effectivenessDays: 30 };
  const h = planHash(plan);
  assert.equal(planHash({ ...plan, rootCause: '  r ' }), h);
  for (const f of Object.keys(plan)) assert.notEqual(planHash({ ...plan, [f]: f === 'effectivenessDays' ? 31 : `${plan[f]}!` }), h, f);
  const sigs = [{ accountId: 'a', planHash: h }, { accountId: 'a', planHash: h }, { accountId: 'b', planHash: 'other' }];
  assert.equal(validSignatures(sigs, plan).length, 1, 'one signature per person, only for this plan');
});

test('separation of duties and policy defaults', () => {
  const strict = { requiredSignatures: 1, separateFromReporter: true };
  assert.match(dutyConflict('u1', { reporterId: 'u1' }, strict), /separation of duties/);
  assert.equal(dutyConflict('u1', { reporterId: 'u2' }, strict), null);
  assert.equal(dutyConflict('u1', { reporterId: 'u1' }), null, 'default lets a single evaluator approve the demo');
  assert.match(dutyConflict(null, {}), /signed-in person/);
  assert.deepEqual(normalizePolicy({ requiredSignatures: '7' }), { requiredSignatures: 1, separateFromReporter: false });
});

test('approval needs the right PIN, and a refused attempt is written to the audit trail', async () => {
  await draftFor();
  await assert.rejects(approvePlan('QMS-1', 'u1', {}, 'wrong-pin'), /Wrong PIN/);
  await assert.rejects(approvePlan('QMS-1', 'u1', {}, undefined), /Wrong PIN/);
  const rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.status, 'draft');
  assert.equal(rec.audit.filter((e) => e.event === 'Signature refused').length, 2);
  assert.equal((await verifyCapa('QMS-1')).ok, true);
});

test('a user without a PIN is told to set one', async () => {
  await draftFor();
  as({ displayName: 'Cara', accountId: 'u3' });
  await assert.rejects(approvePlan('QMS-1', 'u3', {}, 'anything'), /Set your signing PIN/);
});

test('one signature approves under the default policy, bound to the plan hash', async () => {
  await draftFor();
  const rec = await approvePlan('QMS-1', 'u1', {}, PIN);
  assert.equal(rec.status, 'approved');
  assert.equal(rec.approved.planHash, planHash(rec.final));
  assert.equal(rec.approved.signatures.length, 1);
  const signed = rec.audit.find((e) => e.event === 'Electronically signed');
  assert.match(signed.detail, new RegExp(rec.approved.planHash));
});

test('the reporter of the nonconformance cannot approve its CAPA', async () => {
  await kvs.set('config', { projectKey: 'QMS', spaceId: 'S1', spaceKey: 'QMS', signoff: { separateFromReporter: true } });
  addIssue({ key: 'QMS-1', summary: 'Cracks on catheter housing at luer thread, Line 3', labels: ['nonconformance', 'line-3'], property: { occurredOn: ago(0), line: 'line-3', defect: 'crack' }, reporter: 'u1' });
  await draftFor();
  await assert.rejects(approvePlan('QMS-1', 'u1', {}, PIN), /separation of duties/);
  as(BOB);
  const rec = await approvePlan('QMS-1', 'u2', {}, BOB_PIN);
  assert.equal(rec.status, 'approved');
});

test('two-person rule: one signer is not enough, the same person cannot sign twice, a second person approves', async () => {
  await twoPersonRule();
  await draftFor();
  let rec = await approvePlan('QMS-1', 'u1', {}, PIN);
  assert.equal(rec.status, 'draft');
  assert.ok(rec.proposed);
  assert.equal((await launchCapa('QMS-1', HUMAN)).ok, false);
  await assert.rejects(approvePlan('QMS-1', 'u1', {}, PIN), /already signed/);

  as(BOB);
  rec = await approvePlan('QMS-1', 'u2', {}, BOB_PIN);
  assert.equal(rec.status, 'approved');
  assert.equal(rec.approved.by, 'Dana QE and Bob QA');
  assert.deepEqual(rec.approved.signatures.map((s) => s.accountId), ['u1', 'u2']);
});

test('an edit by the second signer voids the first signature, and the first person must sign again', async () => {
  await twoPersonRule();
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  as(BOB);
  let rec = await approvePlan('QMS-1', 'u2', { correctiveAction: 'Quarantine batch 2412-B and verify mold temperature' }, BOB_PIN);
  assert.equal(rec.status, 'draft', 'Bob alone has signed the edited plan');
  assert.ok(rec.signatures[0].voided);
  assert.ok(rec.audit.some((e) => e.event === 'Signature voided' && /Dana QE/.test(e.detail)));
  assert.ok(rec.audit.some((e) => e.event === 'Edited corrective action' && /Before:/.test(e.detail)));

  as({ displayName: 'Dana QE', accountId: 'u1' });
  rec = await approvePlan('QMS-1', 'u1', {}, PIN);
  assert.equal(rec.status, 'approved');
  assert.match(rec.final.correctiveAction, /Quarantine/);
  assert.equal(rec.approved.signatures.length, 2);
  assert.ok(rec.approved.signatures.every((s) => s.planHash === planHash(rec.final)));
});

test('a new agent draft or a rejection voids pending signatures', async () => {
  await twoPersonRule();
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  await draftFor();
  let rec = await kvs.get('capa-QMS-1');
  assert.ok(rec.signatures.every((s) => s.voided));
  assert.equal(rec.proposed, null);

  await approvePlan('QMS-1', 'u1', {}, PIN);
  rec = await discardDraft('QMS-1', 'u1');
  assert.ok(rec.signatures.every((s) => s.voided));
});

test('launch refuses a plan that was changed in storage after it was signed', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  store.get('capa-QMS-1').final.correctiveAction = 'Retrain the operator';
  const r = await launchCapa('QMS-1', HUMAN);
  assert.equal(r.ok, false);
  assert.match(r.message, /changed after it was signed/);
  assert.equal([...state.issues.values()].filter((i) => i.fields.parent).length, 0);
  assert.ok((await kvs.get('capa-QMS-1')).audit.some((e) => e.event === 'Launch blocked'));
});

test('the launched report shows every signature with its plan hash', async () => {
  await twoPersonRule();
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  as(BOB);
  await approvePlan('QMS-1', 'u2', {}, BOB_PIN);
  const r = await launchCapa('QMS-1', HUMAN);
  assert.equal(r.ok, true);
  const report = [...state.pages.values()].find((p) => /CAPA Report/.test(p.title));
  const rec = await kvs.get('capa-QMS-1');
  assert.match(report.body, /Electronic signatures/);
  assert.match(report.body, /Dana QE/);
  assert.match(report.body, /Bob QA/);
  assert.ok(report.body.includes(rec.approved.planHash));
  assert.match(report.body, /Inspection checks decided by a reviewer/);
  assert.match(report.body, /Root cause is systemic, not a person/);
});

test('the effectiveness criterion is pre-registered in the draft and covered by the signature', async () => {
  const d = await draftFor();
  assert.equal(d.ok, true);
  assert.match(d.message, /Effectiveness window: Baseline: 2 case\(s\) in 75 days/);
  assert.match(d.message, /Inspection gaps a reviewer will see: .*Action checked for adverse effects/);
  assert.equal((await kvs.get('capa-QMS-1')).draft.evidence.claims.unsupported, 0);
  let rec = await kvs.get('capa-QMS-1');
  const c = rec.draft.criterion;
  assert.equal(c.baseline.events, 2);
  // No window proposed: the draft takes the minimum window that can prove the fix worked.
  assert.equal(c.windowDays, c.minDays);
  assert.equal(c.windowSufficient, true);
  assert.ok(c.falsePassAtWindow <= 0.05);
  // A human may still choose a shorter window; the stored criterion follows the edit and says it is not enough.
  rec = await approvePlan('QMS-1', 'u1', { effectivenessDays: '30' }, PIN);
  assert.equal(rec.final.criterion.windowDays, 30);
  assert.equal(rec.final.criterion.windowSufficient, false);
  assert.ok(rec.final.criterion.falsePassAtWindow > 0.05);
  // Weakening the criterion in storage breaks the signature, so launch refuses.
  const signed = planHash(rec.final);
  rec.final.criterion = { ...rec.final.criterion, alpha: 0.5 };
  assert.notEqual(planHash(rec.final), signed);
  await kvs.set('capa-QMS-1', rec);
  const r = await launchCapa('QMS-1', HUMAN);
  assert.equal(r.ok, false);
  assert.match(r.message, /changed after it was signed/);
});

test('signing waits until a reviewer has decided every judgement check, a gap included (seen live on 5.6.0)', async () => {
  await draftFor();
  await assert.rejects(signOnly('QMS-1', 'u1', {}, PIN), /Decide \d+ inspection check\(s\) first/);
  const before = await kvs.get('capa-QMS-1');
  assert.ok(!(before.signatures || []).length, 'nothing signed while checks are open');
  // A reviewer decides each one; marking a check as a gap is a decision too.
  const { GATES } = await import('../src/lib/gates');
  for (const g of GATES.filter((x) => x.judgement || x.reviewable)) await confirmCheck('QMS-1', 'u1', { gateId: g.id, ok: g.id !== 'adverse-effects', note: g.id === 'adverse-effects' ? 'No revalidation planned yet' : '' });
  const rec = await signOnly('QMS-1', 'u1', {}, PIN);
  assert.equal(rec.status, 'approved');
  assert.ok(rec.audit.some((e) => e.event === 'Check rejected'), 'the gap stays on the record');
});

test('an edit made while signing is not signed on decisions taken for the old text (found by the independent review)', async () => {
  await draftFor();
  const { GATES } = await import('../src/lib/gates');
  for (const g of GATES.filter((x) => x.judgement || x.reviewable)) await confirmCheck('QMS-1', 'u1', { gateId: g.id, ok: true });
  // "Preventive action is stronger than training" was confirmed on the AI text; the signer now swaps it for training.
  const r = await signOnly('QMS-1', 'u1', { preventiveAction: 'Retrain all operators on SOP-QA-014' }, PIN);
  assert.ok(r.needsReview?.length, 'the checks must be decided again');
  assert.notEqual(r.status, 'approved');
  const rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.proposed.preventiveAction, 'Retrain all operators on SOP-QA-014', 'the edit is kept as the plan under review');
  assert.ok(!(rec.signatures || []).some((s) => !s.voided), 'nothing is signed');
  await assert.rejects(signOnly('QMS-1', 'u1', {}, PIN), /Decide \d+ inspection check/);
});

test('a Jira admin resets a locked PIN from Setup; the signer is told who did it; others are refused', async () => {
  const { adminResolverHandler } = await import('../src/index');
  const callAdmin = (payload) => adminResolverHandler({ call: { functionKey: 'resetSigningPin', payload }, context: {} }, { principal: { accountId: 'u1' } });
  await setPin('u4', 'line4-ok');
  for (let i = 0; i < MAX_ATTEMPTS; i++) await checkPin('u4', 'nope-nope').catch(() => {});
  assert.ok((await signerStatus('u4')).lockedUntil, 'locked first');
  state.isAdmin = false;
  await assert.rejects(callAdmin({ accountId: 'u4' }), /Only Jira administrators/);
  state.isAdmin = true;
  await assert.rejects(callAdmin({}), /Choose the person/);
  assert.deepEqual(await callAdmin({ accountId: 'u4' }), { ok: true });
  const s = await signerStatus('u4');
  assert.equal(s.hasPin, false);
  assert.equal(s.lockedUntil, null);
  assert.equal(s.resetByName, 'Dana QE');
  await setPin('u4', 'fresh-pin-7');
  assert.equal(await checkPin('u4', 'fresh-pin-7'), true);
  assert.equal((await signerStatus('u4')).resetAt, null, 'the notice goes away once a new PIN is set');
});

test('a gap needs a short reason, which goes into the audit trail', async () => {
  await draftFor();
  await assert.rejects(confirmCheck('QMS-1', 'u1', { gateId: 'containment', ok: false }), /Say why/);
  await confirmCheck('QMS-1', 'u1', { gateId: 'containment', ok: false, note: 'Parts already shipped, no hold possible' });
  const rec = await kvs.get('capa-QMS-1');
  assert.equal(rec.confirmations.containment.note, 'Parts already shipped, no hold possible');
  assert.ok(rec.audit.some((e) => /Parts already shipped/.test(e.detail)));
});

test('after signing and launch the decided checks stay decided in the panel', async () => {
  const { inspectionReadiness, openReviews } = await import('../src/lib/gates');
  await draftFor();
  await approvePlan('QMS-1', 'u1', { correctiveAction: 'Verify mold temperature 60-65 C before every restart after chiller service [hypothesis]' }, PIN);
  await launchCapa('QMS-1', HUMAN);
  const rec = await kvs.get('capa-QMS-1');
  const plan = rec.final;
  const r = inspectionReadiness({ plan, risk: rec.draft.risk, criterion: plan.criterion, claims: rec.draft.evidence?.claims, confirmations: rec.confirmations, planHash: planHash(plan) });
  assert.deepEqual(openReviews(r).map((x) => x.id), []);
});

test('review decisions: all proposed passes at once, machine-found failures only as gaps, nothing after signing', async () => {
  await draftFor();
  const r = await confirmCheck('QMS-1', 'u1', { allProposed: true });
  assert.ok(r.decided >= 1);
  const rec = await kvs.get('capa-QMS-1');
  assert.ok(Object.values(rec.confirmations).every((c) => c.ok), 'only passes are confirmed in bulk');
  // A window shorter than the statistical minimum is a fact: it cannot be passed, only accepted as a gap.
  await confirmCheck('QMS-1', 'u1', { gateId: 'containment', ok: true, edits: { effectivenessDays: '30' } });
  await assert.rejects(confirmCheck('QMS-1', 'u1', { gateId: 'effectiveness-window', ok: true }), /is a fact the server found/);
  await assert.rejects(confirmCheck('QMS-1', 'u1', { gateId: 'containment', ok: true, edits: { effectivenessDays: '-5' } }), /whole number of days/);
  await approvePlan('QMS-1', 'u1', {}, PIN);
  await assert.rejects(confirmCheck('QMS-1', 'u1', { gateId: 'containment', ok: true }), /already approved/);
});
