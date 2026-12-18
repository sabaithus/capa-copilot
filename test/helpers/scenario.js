/** Shared scenario: three past crack cases on Line 3, one unrelated burr, one SOP page. */
import { state, reset, addIssue } from '../mocks/forge-api';
import { store, kvs } from '../mocks/forge-kvs';
import { saveDraft } from '../../src/lib/workflow';
import { setPin } from '../../src/lib/esign';
import { analyzeIssue } from '../../src/lib/capa';
import api from '@forge/api';

export const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
/** Signing PIN of the default user u1 (Dana QE). */
export const PIN = 'mold-65C';

export const HUMAN = { actorType: 'human', actorName: 'Dana QE' };

export const DRAFT = {
  problemStatement: '12 of 480 housings cracked in batch 2412-B [QMS-1]',
  fiveWhys: 'Why 1: cracks at luer thread [QMS-1]\nWhy 2: mold temperature drift after chiller service [QMS-11]\nWhy 3: no startup verification [SOP-QA-014]\nWhy 4: checklist missing [hypothesis]',
  rootCause: 'No startup verification after chiller maintenance [SOP-QA-014]',
  correctiveAction: 'Verify mold temperature on Line 3 before restart',
  preventiveAction: 'Add a mandatory post-maintenance startup checklist to SOP-QA-014',
  citations: 'QMS-11, SOP-QA-014',
};

export async function setup() {
  reset();
  store.clear();
  await kvs.set('config', { projectKey: 'QMS', spaceId: 'S1', spaceKey: 'QMS' });
  const nc = (key, summary, days, { rootCause = null, ...extra } = {}) =>
    addIssue({ key, summary, description: summary, labels: ['nonconformance', 'line-3', 'crack'], property: { occurredOn: ago(days), line: 'line-3', defect: 'crack', product: 'catheter-housing', rootCause }, ...extra });
  nc('QMS-11', 'Hairline cracks on catheter housing at luer thread, Line 3', 75, { done: true, rootCause: 'Mold temperature drift after chiller service' });
  nc('QMS-12', 'Cracked catheter housings at luer thread, Line 3', 24, { done: true });
  addIssue({ key: 'QMS-13', summary: 'Burr on syringe barrel flange, Line 2', labels: ['nonconformance'], property: { occurredOn: ago(70), line: 'line-2', defect: 'burr' } });
  nc('QMS-1', 'Cracks on catheter housing at luer thread, batch 2412-B, Line 3', 0, { priority: 'High', description: '12 of 480 housings cracked in batch 2412-B, Line 3. Batch on hold.' });
  state.pages.set('p1', { id: 'p1', title: 'SOP-QA-014 Injection Molding Process Control', spaceId: 'S1', body: '<p>Startup verification after chiller maintenance. Mold temperature 60-65 C. Cracks.</p>', version: 1 });
  await setPin('u1', PIN);
}

export const draftFor = async (draft = DRAFT) => {
  const analysis = await analyzeIssue(api.asUser(), 'QMS-1', '', { config: { projectKey: 'QMS' } });
  const sops = [{ sopId: 'SOP-QA-014', title: 'SOP-QA-014 Injection Molding Process Control', version: 1, content: 'Startup verification after chiller maintenance. Mold temperature 60-65 C. Cracks.' }];
  return saveDraft('QMS-1', draft, { analysis, sops });
};
