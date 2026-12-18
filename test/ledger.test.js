/**
 * Tamper evidence: every kind of edit to a stored audit trail must be detected, and an
 * honest trail must always verify.
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { state } from './mocks/forge-api';
import { store, kvs } from './mocks/forge-kvs';
import { HUMAN, PIN, setup, draftFor } from './helpers/scenario';
import { launchCapa } from '../src/lib/workflow';
import { approvePlan } from './helpers/review';
import { saveCapa, verifyCapa, verifyLedger, sealToday, deleteCapa } from '../src/lib/store';
import {
  canonical, sha256, chainEvents, verifyChain, genesisHash, hashEvent, merkleRoot, merkleProof, verifyProof, makeDailySeal, verifySealChain,
} from '../src/lib/ledger';

const event = (i) => ({ at: `2026-12-0${(i % 9) + 1}T10:00:00.000Z`, actorType: 'human', actorName: `User ${i}`, actorId: `u${i}`, event: `Event ${i}`, detail: `detail ${i}` });
const trail = (n, key = 'QMS-1') => chainEvents(key, Array.from({ length: n }, (_, i) => event(i)));

beforeEach(setup);

test('canonical JSON ignores key order and matches the standard SHA-256', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: null, c: 'x' }] }), '{"a":[2,{"c":"x","d":null}],"b":1}');
  assert.equal(canonical({ a: 1, b: 2 }), canonical({ b: 2, a: 1 }));
  assert.equal(sha256('abc'), createHash('sha256').update('abc').digest('hex'));
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('an honest chain verifies, and each event links to the one before it', () => {
  const a = trail(6);
  const r = verifyChain('QMS-1', a);
  assert.equal(r.ok, true);
  assert.equal(r.length, 6);
  assert.equal(a[0].prevHash, genesisHash('QMS-1'));
  for (let i = 1; i < a.length; i++) assert.equal(a[i].prevHash, a[i - 1].hash);
  assert.equal(r.head.hash, a[5].hash);
});

test('chaining is idempotent: re-saving does not re-hash sealed events', () => {
  const a = trail(3);
  const before = a.map((e) => e.hash);
  chainEvents('QMS-1', a);
  assert.deepEqual(a.map((e) => e.hash), before);
  a.push(event(3));
  chainEvents('QMS-1', a);
  assert.deepEqual(a.slice(0, 3).map((e) => e.hash), before);
  assert.equal(verifyChain('QMS-1', a).ok, true);
});

for (const [name, field, value] of [
  ['detail', 'detail', 'AI: "x" → Human: "y" (quietly rewritten)'],
  ['actor', 'actorName', 'Someone else'],
  ['time', 'at', '2026-11-01T00:00:00.000Z'],
  ['event name', 'event', 'Plan approved'],
  ['actor type', 'actorType', 'ai'],
]) {
  test(`changing the ${name} of any past event is detected at that event`, () => {
    for (let i = 0; i < 5; i++) {
      const a = trail(5);
      a[i][field] = value;
      const r = verifyChain('QMS-1', a);
      assert.equal(r.ok, false);
      assert.equal(r.brokenAt, i);
      assert.match(r.reason, /changed/);
    }
  });
}

test('changing an event and re-hashing it is still caught by the next link', () => {
  const a = trail(5);
  a[2].detail = 'forged';
  a[2].hash = hashEvent('QMS-1', a[2]);
  const r = verifyChain('QMS-1', a);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 3);
  assert.match(r.reason, /does not link/);
});

test('deleting, inserting or swapping events is detected', () => {
  const del = trail(5);
  del.splice(1, 1);
  assert.equal(verifyChain('QMS-1', del).ok, false);

  const ins = trail(5);
  ins.splice(2, 0, { ...ins[2] });
  assert.equal(verifyChain('QMS-1', ins).ok, false);

  const swap = trail(5);
  [swap[1], swap[2]] = [swap[2], swap[1]];
  assert.equal(verifyChain('QMS-1', swap).ok, false);
});

test('a whole chain re-built from scratch after cutting the end is caught by the seal', () => {
  const a = trail(5);
  const seal = { seq: 4, hash: a[4].hash };
  const cut = a.slice(0, 3).map(({ seq, prevHash, hash, ...rest }) => rest);
  chainEvents('QMS-1', cut);
  assert.equal(verifyChain('QMS-1', cut).ok, true, 'a shorter chain is valid on its own');
  const r = verifyChain('QMS-1', cut, seal);
  assert.equal(r.ok, false);
  assert.match(r.reason, /removed/);
});

test('a chain re-built with a forged history of the same length does not match the seal', () => {
  const a = trail(4);
  const seal = { seq: 3, hash: a[3].hash };
  const forged = a.map(({ seq, prevHash, hash, ...rest }) => rest);
  forged[1].detail = 'forged';
  chainEvents('QMS-1', forged);
  const r = verifyChain('QMS-1', forged, seal);
  assert.equal(r.ok, false);
  assert.match(r.reason, /does not match its seal/);
});

test('events cannot be moved to another CAPA: the chain is bound to the issue key', () => {
  const a = trail(3, 'QMS-1');
  assert.equal(verifyChain('QMS-2', a).ok, false);
});

test('Merkle proofs verify for every leaf, for odd and even tree sizes, and fail when altered', () => {
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const leaves = Array.from({ length: n }, (_, i) => ({ issueKey: `QMS-${100 - i}`, seq: i, hash: sha256(`h${i}`) }));
    const root = merkleRoot(leaves);
    assert.equal(merkleRoot([...leaves].reverse()), root, 'root does not depend on input order');
    for (const leaf of leaves) {
      const proof = merkleProof(leaves, leaf.issueKey);
      assert.equal(verifyProof(leaf, proof, root), true, `n=${n} ${leaf.issueKey}`);
      assert.equal(verifyProof({ ...leaf, seq: leaf.seq + 1 }, proof, root), false);
    }
  }
  assert.equal(merkleProof([{ issueKey: 'A', seq: 0, hash: 'x' }], 'B'), null);
});

test('daily seals link day to day, and editing an old seal breaks the chain', () => {
  const leaves = [{ issueKey: 'QMS-1', seq: 2, hash: sha256('a') }];
  const d1 = makeDailySeal('2026-12-15', leaves, null);
  const d2 = makeDailySeal('2026-12-16', [...leaves, { issueKey: 'QMS-2', seq: 0, hash: sha256('b') }], d1);
  const d3 = makeDailySeal('2026-12-17', leaves, d2);
  assert.equal(verifySealChain([d3, d1, d2]).ok, true);

  const edited = { ...d2, leaves: [leaves[0]] };
  assert.equal(verifySealChain([d1, edited, d3]).ok, false);
  const resealed = makeDailySeal('2026-12-16', [leaves[0]], d1);
  const r = verifySealChain([d1, resealed, d3]);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, '2026-12-17');
});

test('end to end: a real CAPA verifies, its report prints the chain head, and tampering in storage is found', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', { rootCause: 'Chiller setpoint not restored after maintenance' }, PIN);
  const launched = await launchCapa('QMS-1', HUMAN);
  assert.equal(launched.ok, true);

  const rec = await kvs.get('capa-QMS-1');
  assert.ok(rec.audit.length >= 4);
  assert.equal((await verifyCapa('QMS-1')).ok, true);

  const report = [...state.pages.values()].find((p) => /CAPA Report/.test(p.title));
  const printed = rec.audit.filter((e) => report.body.includes(e.hash.slice(0, 12)));
  assert.ok(printed.length >= rec.audit.length - 1, 'the report lists the event hashes');
  assert.match(report.body, /SHA-256 hash chain/);

  // Someone with storage access softens the human edit in the trail.
  const edit = rec.audit.findIndex((e) => /Edited/.test(e.event));
  store.get('capa-QMS-1').audit[edit].detail = 'No change';
  const r = await verifyCapa('QMS-1');
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, edit);
});

test('the ledger check covers all records, daily seals and removals', async () => {
  await draftFor();
  await approvePlan('QMS-1', 'u1', {}, PIN);
  const seal = await sealToday('2026-12-17');
  assert.equal(seal.count, 1);
  assert.equal((await sealToday('2026-12-17')).sealHash, seal.sealHash, 'same day, nothing changed: same seal');

  let v = await verifyLedger();
  assert.equal(v.ok, true);
  assert.equal(v.records, 1);
  assert.equal(v.seals.count, 1);

  // Truncating the record AND its head seal together is still caught by the daily seal.
  const rec = store.get('capa-QMS-1');
  const cut = rec.audit.slice(0, 1);
  rec.audit = cut;
  store.set('seal-QMS-1', { seq: 0, hash: cut[0].hash });
  v = await verifyLedger();
  assert.equal(v.ok, false);
  assert.match(v.broken[0].reason, /daily seal/);

  // A record deleted through the app leaves a tombstone; one deleted behind its back does not.
  await deleteCapa('QMS-1', { reason: 'test' });
  v = await verifyLedger();
  assert.deepEqual(v.removed, ['QMS-1']);
  assert.equal(v.ok, true);
  store.delete('removed-QMS-1');
  v = await verifyLedger();
  assert.deepEqual(v.missing, ['QMS-1']);
  assert.equal(v.ok, false);
});

test('records written before the ledger existed are sealed on the next save and flagged', async () => {
  await kvs.set('capa-QMS-9', { issueKey: 'QMS-9', audit: [{ at: '2026-12-01T10:00:00.000Z', actorType: 'ai', actorName: 'Never Twice', event: 'Draft proposed', detail: '' }] });
  const rec = await kvs.get('capa-QMS-9');
  const before = await verifyCapa('QMS-9', rec);
  assert.equal(before.ok, null, 'unsealed events are neither verified nor reported as tampered');
  assert.equal(before.unsealed, true);
  const v = await verifyLedger();
  assert.deepEqual(v.unsealed, ['QMS-9']);
  assert.equal(v.ok, true);
  await saveCapa('QMS-9', rec);
  const saved = await kvs.get('capa-QMS-9');
  assert.ok(saved.audit[0].sealedLate);
  assert.equal((await verifyCapa('QMS-9')).ok, true);
});

test('the daily seal chains records written before the ledger existed', async () => {
  await kvs.set('capa-QMS-8', { issueKey: 'QMS-8', audit: [{ at: '2026-12-01T10:00:00.000Z', actorType: 'human', actorName: 'Dana', event: 'Plan approved', detail: '' }] });
  const seal = await sealToday('2026-12-18');
  assert.equal(seal.count, 1);
  assert.equal((await verifyCapa('QMS-8')).ok, true);
  assert.deepEqual((await verifyLedger()).unsealed, []);
});
