/**
 * The UI Kit frontends mounted for real against the real resolvers on the demo data.
 * A render error in UI Kit leaves the panel blank on the site with nothing in the logs,
 * so every view the demo shows is rendered here: new case, process change record, saved
 * draft, setup page and overview. @forge/react is swapped for host elements (see mocks).
 */
import './helpers/unref-ports';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { reset, state } from './mocks/forge-api';
import { store, kvs } from './mocks/forge-kvs';
import { roots } from './mocks/forge-react';
import { setInvoke } from './mocks/forge-bridge';
import { loadDemoStep, DEMO_BATCHES } from '../src/lib/demo';
import { setPin } from '../src/lib/esign';
import { panelResolverHandler, adminResolverHandler, overviewResolverHandler, actionSaveDraft } from '../src/index';
import '../src/frontend/panel.jsx';
import '../src/frontend/admin.jsx';
import '../src/frontend/overview.jsx';

const [PANEL, ADMIN, OVERVIEW] = roots;

class Boundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    return this.state.error ? null : this.props.children;
  }
}

/** Mounts a frontend root, lets its data load, returns its visible text or throws its render error. */
async function mount(root, handler, extension) {
  setInvoke((functionKey, payload) => handler({ call: { functionKey, payload }, context: { extension } }, { principal: { accountId: 'u1' } }));
  let boundary;
  let renderer;
  const quiet = console.error;
  console.error = () => {};
  try {
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(React.createElement(Boundary, { ref: (b) => (boundary = b) }, root));
    });
    for (let i = 0; i < 10; i++) await TestRenderer.act(() => new Promise((r) => setTimeout(r, 20)));
  } finally {
    console.error = quiet;
  }
  const error = boundary?.state.error;
  const text = [];
  const walk = (n) => {
    if (n == null) return;
    if (typeof n === 'string') return void text.push(n);
    (Array.isArray(n) ? n : n.children || []).forEach(walk);
  };
  walk(renderer.toJSON());
  await TestRenderer.act(async () => renderer.unmount());
  if (error) throw error;
  return text.join(' ');
}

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

test('ui: every component the frontend imports exists in @forge/react', () => {
  const dir = 'node_modules/@forge/react/out/components/';
  const real = new Set(['DynamicTable', 'InlineEdit', 'Popup', 'Comment', 'AdfRenderer', 'xcss']);
  for (const f of ['index.d.ts', 'ui-kit-components.d.ts']) {
    for (const m of readFileSync(dir + f, 'utf8').matchAll(/export declare const (\w+)/g)) real.add(m[1]);
  }
  for (const f of ['panel.jsx', 'admin.jsx', 'overview.jsx']) {
    const names = readFileSync(`src/frontend/${f}`, 'utf8').match(/import ForgeReconciler,\s*\{([^}]*)\}\s*from '@forge\/react'/)[1];
    names.split(',').map((n) => n.trim()).filter(Boolean).forEach((n) => assert.ok(real.has(n), `${f} imports ${n}, which @forge/react does not export`));
  }
});

test('ui: the panel renders on the new demo case with the change analysis and the record form', async () => {
  const text = await mount(PANEL, panelResolverHandler, { issue: { key: newKey } });
  assert.match(text, /What changed before this defect/);
  assert.match(text, /Linked to the defect/);
  assert.match(text, /Record a process change/);
  assert.match(text, /Next step: open Rovo chat/, 'a new case says what to do next');
  assert.match(text, /Audit trail/);
});

test('ui: the panel renders on a process change record', async () => {
  const change = [...state.issues.values()].find((i) => i.fields.labels.includes('process-change'));
  const text = await mount(PANEL, panelResolverHandler, { issue: { key: change.key } });
  assert.match(text, /Type of change/);
  assert.match(text, /Date it happened/);
});

test('ui: the panel renders a saved draft with its citations and effectiveness window', async () => {
  const similar = [...state.issues.values()].find((i) => i.key !== newKey && /crack/i.test(i.fields.summary) && !i.fields.labels.includes('process-change')).key;
  const saved = await actionSaveDraft({
    issueKey: newKey,
    problemStatement: `Cracks at the luer thread [${newKey}]`,
    fiveWhys: `Why 1: mold temperature drift after chiller service [${similar}]\nWhy 2: no startup verification [SOP-QA-014]`,
    rootCause: 'No startup verification after chiller maintenance [SOP-QA-014]',
    correctiveAction: 'Verify mold temperature on Line 3 before restart',
    preventiveAction: 'Add a mandatory post-maintenance startup checklist to SOP-QA-014',
    citations: `${similar}, SOP-QA-014`,
    effectivenessDays: 120,
  });
  assert.equal(saved.ok, true, saved.message);
  await setPin('u1', 'mold-65C');
  const text = await mount(PANEL, panelResolverHandler, { issue: { key: newKey } });
  assert.match(text, /Inspection readiness/);
  assert.match(text, /Effectiveness check after \(days\)/);
  assert.match(text, /Electronic signature/);
  assert.match(text, /Decide each one in Inspection readiness/, 'signing waits for the reviewer decisions');
});

test('ui: the setup page renders with the process change records', async () => {
  const text = await mount(ADMIN, adminResolverHandler, {});
  assert.match(text, /Process change records/);
});

test('ui: the overview page renders', async () => {
  const text = await mount(OVERVIEW, overviewResolverHandler, { project: { key: 'QMS' } });
  assert.ok(text.length > 0);
});
