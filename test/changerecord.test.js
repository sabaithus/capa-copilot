/** Process change records entered by people: validation, type reuse, and that the analysis sees them. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { state, addIssue } from './mocks/forge-api';
import api from '@forge/api';
import { setup, ago } from './helpers/scenario';
import { slugType, matchKnownType, validateChange, recordProcessChange, updateProcessChange, changeRecordsByLine } from '../src/lib/changerecord';
import { analyzeIssue } from '../src/lib/capa';

beforeEach(setup);
const NOW = new Date('2026-12-18T10:00:00Z');

test('type names become stable slugs and synonyms reuse the known type', () => {
  assert.equal(slugType('Chiller maintenance!'), 'chiller-maintenance');
  assert.equal(matchKnownType('chiller maintenance', ['chiller-service', 'dryer-service']), 'chiller-service');
  assert.equal(matchKnownType('Chiller service', ['chiller-service']), 'chiller-service');
  assert.equal(matchKnownType('hot runner repair', ['chiller-service']), 'hot-runner-repair');
  // Ambiguous: two known types share the words, so nothing is merged silently.
  assert.equal(matchKnownType('chiller', ['chiller-service', 'chiller-maintenance']), 'chiller');
  assert.equal(matchKnownType('chiller', ['chiller-service', 'chiller-repair']), 'chiller-service');
});

test('validation: type, line and a past date are required', () => {
  const bad = validateChange({ type: '', line: 'somewhere', occurredOn: '2027-03-01' }, { now: NOW });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 3);
  const ok = validateChange({ type: 'Chiller service', line: 'Line 3', occurredOn: '2026-12-10' }, { now: NOW });
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.value.type, ok.value.line, ok.value.occurredOn.slice(0, 10)], ['chiller-service', 'line-3', '2026-12-10']);
  assert.equal(ok.value.summary, 'Chiller service on Line 3');
});

test('a recorded change keeps the date it happened and is tested against the next case', async () => {
  const when = ago(3).slice(0, 10);
  const r = await recordProcessChange({ type: 'Chiller service', line: 'Line 3', occurredOn: when, description: 'Compressor replaced' }, { projectKey: 'QMS' });
  assert.equal(r.ok, true);
  const issue = state.issues.get(r.key);
  assert.ok(issue.fields.labels.includes('process-change'));
  assert.ok(issue.fields.labels.includes('change-chiller-service'));
  assert.equal(issue.properties['nevertwice-nc'].occurredOn.slice(0, 10), when);
  const a = await analyzeIssue(api.asUser(), 'QMS-1', '', { config: { projectKey: 'QMS' } });
  assert.deepEqual(a.changes.beforeTarget.map((b) => [b.key, b.type, b.daysBefore]), [[r.key, 'chiller-service', 3]]);
});

test('a second record with another wording reuses the type; the date can be corrected later', async () => {
  const first = await recordProcessChange({ type: 'Chiller service', line: 'Line 3', occurredOn: ago(40).slice(0, 10) }, { projectKey: 'QMS' });
  const second = await recordProcessChange({ type: 'chiller maintenance', line: 'line 3', occurredOn: ago(20).slice(0, 10) }, { projectKey: 'QMS' });
  assert.equal(second.type, 'chiller-service');
  assert.equal(second.reusedType, true);
  const fixed = await updateProcessChange(first.key, { occurredOn: ago(50).slice(0, 10) });
  assert.equal(fixed.ok, true);
  assert.equal(state.issues.get(first.key).properties['nevertwice-nc'].occurredOn.slice(0, 10), ago(50).slice(0, 10));
  const notAChange = await updateProcessChange('QMS-1', { occurredOn: ago(5).slice(0, 10) });
  assert.equal(notAChange.ok, false);
  const rows = await changeRecordsByLine(api.asUser(), 'QMS');
  assert.deepEqual(rows, [{ line: 'Line 3', records: 2, typed: 2 }]);
});

test('nothing is created without a configured project or with a future date', async () => {
  assert.equal((await recordProcessChange({ type: 'x', line: 'Line 3', occurredOn: '2026-01-01' }, {})).ok, false);
  const before = state.issues.size;
  const r = await recordProcessChange({ type: 'Chiller service', line: 'Line 3', occurredOn: '2099-01-01' }, { projectKey: 'QMS' });
  assert.equal(r.ok, false);
  assert.match(r.message, /future/);
  assert.equal(state.issues.size, before);
});

test('history is read page by page and a cut-off is reported', async () => {
  const { searchAll } = await import('../src/lib/jira');
  for (let i = 0; i < 250; i++) addIssue({ key: `QMS-${500 + i}`, summary: `Old burr ${i}`, labels: ['nonconformance'], property: { occurredOn: ago(400 + i), line: 'line-2', defect: 'burr' } });
  const all = await searchAll(api.asUser(), 'project = "QMS"', { limit: 1000, pageSize: 100 });
  assert.equal(all.truncated, false);
  assert.ok(all.issues.length >= 254);
  const cut = await searchAll(api.asUser(), 'project = "QMS"', { limit: 120, pageSize: 100 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.issues.length, 120);
});
