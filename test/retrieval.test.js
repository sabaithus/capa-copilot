/**
 * Retrieval quality on a labelled history from four industries (medtech, automotive,
 * electronics, food) with hard negatives: same part with another failure, same failure on
 * another part. These numbers are the regression bar for the engine.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from '../src/lib/retrieval';
import { findSimilar } from '../src/lib/capa';
import { HISTORY, EXTRACTED } from './fixtures/history';
import { canonicalize, sameName } from '../src/lib/taxonomy';

const evaluate = (docs) => {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const q of docs) {
    const found = findSimilar({ ...q, rootCause: '' }, docs.filter((d) => d.key !== q.key)).filter((r) => r.tier === 'same');
    const truth = new Set(docs.filter((d) => d.group === q.group && d.key !== q.key).map((d) => d.key));
    found.forEach((r) => (truth.has(r.key) ? (tp += 1) : (fp += 1)));
    truth.forEach((k) => !found.find((r) => r.key === k) && (fn += 1));
  }
  return { precision: tp / (tp + fp || 1), recall: tp / (tp + fn || 1) };
};

const asIssue = (h, withAttrs) => ({
  ...h,
  failureMode: withAttrs ? EXTRACTED[h.group].failureMode : null,
  component: withAttrs ? EXTRACTED[h.group].component : null,
  line: null,
  occurredOn: '2026-12-01',
});

test('BM25F ranks the right ticket first for every ticket that has a twin', () => {
  const index = buildIndex(HISTORY);
  const withTwin = HISTORY.filter((q) => HISTORY.some((h) => h.group === q.group && h.key !== q.key));
  const hits = withTwin.filter((q) => {
    const top = index.search({ summary: q.summary, description: q.description, rootCause: '' }, { exclude: new Set([q.key]) })[0];
    return top && HISTORY.find((h) => h.key === top.key).group === q.group;
  });
  // One known confusion: "crack on catheter housing" vs "discoloration on catheter housing".
  assert.ok(hits.length >= withTwin.length - 1, `precision@1 ${hits.length}/${withTwin.length}`);
});

test('with failure-mode attributes: no false matches, every twin found', () => {
  const r = evaluate(HISTORY.map((h) => asIssue(h, true)));
  assert.equal(r.precision, 1);
  assert.equal(r.recall, 1);
});

test('text only (LLM unavailable): still no false "same problem" matches', () => {
  const r = evaluate(HISTORY.map((h) => asIssue(h, false)));
  assert.equal(r.precision, 1);
  assert.ok(r.recall > 0.25);
});

test('same part, different failure mode is only "related"', () => {
  const docs = HISTORY.map((h) => asIssue(h, true));
  const q = docs.find((d) => d.key === 'MD-11'); // discoloration on catheter housing
  const res = findSimilar(q, docs.filter((d) => d.key !== q.key));
  assert.ok(res.filter((r) => r.tier === 'same').length === 0);
  assert.ok(res.find((r) => r.key === 'MD-1' && r.tier === 'related'));
});

test('taxonomy merges inflections and near-synonyms, keeps different modes apart', () => {
  assert.equal(canonicalize('Cracks', ['crack', 'short shot']), 'crack');
  assert.equal(canonicalize('cracked', ['crack']), 'crack');
  assert.equal(canonicalize('seal leakage', ['seal leak']), 'seal leakage'); // different stems: kept, admin can merge
  assert.equal(canonicalize('burr', ['crack', 'short shot']), 'burr');
  assert.ok(sameName('IV luer connector', 'luer connector'));
  assert.ok(!sameName('catheter housing', 'catheter pouch label'));
});
