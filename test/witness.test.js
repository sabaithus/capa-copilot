/** External witness: the chain head as a label, checked against the Jira issue history. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { state } from './mocks/forge-api';
import { kvs } from './mocks/forge-kvs';
import { PIN, setup, draftFor } from './helpers/scenario';
import { approvePlan } from './helpers/review';
import { verifyWitness, SEAL_PREFIX } from '../src/lib/witness';
import { chainEvents, verifyChain, headOf } from '../src/lib/ledger';

beforeEach(setup);

test('each new event moves the single seal label; the history keeps every one', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  const issue = state.issues.get('QMS-1');
  assert.equal(issue.fields.labels.filter((l) => l.startsWith(SEAL_PREFIX)).length, 1);
  assert.ok(issue.changelog.length >= 2);
  const rec = await kvs.get('capa-QMS-1');
  const w = await verifyWitness('QMS-1', rec.audit);
  assert.equal(w.status, 'ok');
  assert.equal(w.sealedEvents, rec.audit.length);
});

test('a trail rewritten with recomputed hashes and a new stored seal is caught by the Jira history', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  const rec = await kvs.get('capa-QMS-1');
  // The attacker edits an event, recomputes the whole chain and replaces the stored seal.
  rec.audit.forEach((e) => { delete e.hash; delete e.prevHash; delete e.seq; delete e.sealedLate; });
  rec.audit[0].detail = 'Root cause: something more convenient';
  chainEvents('QMS-1', rec.audit);
  await kvs.set('capa-QMS-1', rec);
  await kvs.set('seal-QMS-1', { ...headOf(rec.audit) });
  assert.equal(verifyChain('QMS-1', rec.audit, await kvs.get('seal-QMS-1')).ok, true);
  const w = await verifyWitness('QMS-1', rec.audit);
  assert.equal(w.status, 'mismatch');
  assert.match(w.detail, /no event of the stored trail produces/);
});
