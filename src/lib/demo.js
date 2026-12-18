/**
 * One-click demo data: 21 past nonconformances + 1 new one and 16 process change records in a
 * Jira project, and 3 SOP pages in a Confluence space. Everything is tagged so it can be removed.
 *
 * Jira does not allow back-dating "created", so the real occurrence date of each
 * nonconformance is stored in the `nevertwice-nc` issue property (occurredOn).
 */
import { asUser, getCreateIssueTypes, createIssue, setNcProperty, transitionToDone, deleteIssue, searchIssues, addComment } from './jira';
import { createPage, deletePage, getPage, updatePageHtml } from './confluence';
import { escapeHtml } from './util';
import { getConfig, saveConfig, getCapa, deleteCapa } from './store';
import { textToAdf, daysAgo } from './util';
import { registerAttributes } from './taxonomy';
import { PROCESS_EVENT_LABEL } from './changes';

export const DEMO_LABEL = 'nevertwice-demo';
// Seed issues are created in bulk by "Load demo data"; the issue-created trigger ignores them.
// Demo data loaded by versions before the rename carries this label; removal still finds it.
const LEGACY_DEMO_LABEL = 'capa-demo';
export const DEMO_SEED_LABEL = 'nevertwice-demo-seed';

// daysAgo: when it happened. resolved: past cases already closed with a known root cause.
const PAST_CASES = [
  {
    daysAgo: 75, priority: 'High', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2410-A', resolved: true,
    summary: 'Hairline cracks on catheter housing, batch 2410-A, Line 3',
    description: '14 of 500 catheter housings showed hairline cracks near the gate during final visual inspection. Batch quarantined.',
    rootCause: 'Mold temperature drifted to 54 C (spec 60-65 C) after chiller maintenance; parts cooled too fast and developed stress cracks. No startup verification after maintenance.',
  },
  {
    daysAgo: 24, priority: 'High', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2411-C', resolved: true,
    summary: 'Cracked catheter housings found at final inspection, batch 2411-C, Line 3',
    description: '9 cracked housings found in AQL sample. Cracks start at the luer thread root. Line stopped for 4 hours.',
    rootCause: 'Resin moisture 0.04% (limit 0.02%): dryer hopper timer reset after a power outage and drying cycle was cut short.',
  },
  {
    daysAgo: 9, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2412-A', resolved: false,
    summary: 'Stress whitening and micro-cracks at luer thread, batch 2412-A, Line 3',
    description: 'Operator reported stress whitening on several housings; 3 parts with micro-cracks under magnification. Investigation open.',
    rootCause: null,
  },
  {
    daysAgo: 150, priority: 'High', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2407-B', resolved: true,
    summary: 'Cracked catheter housing during sterilization validation',
    description: 'Two housings cracked after ethylene oxide sterilization cycle during process validation.',
    rootCause: 'Wall thickness 0.7 mm at the gate area, below the 0.8 mm design minimum; mold insert re-machined.',
  },
  {
    daysAgo: 80, priority: 'Medium', line: 'line-1', product: 'iv-connector', defect: 'short-shot', batch: '2409-B', resolved: true,
    summary: 'Short shot on IV connector, batch 2409-B, Line 1',
    description: 'Incomplete fill on the connector tip detected by vision system, 2.1% reject rate.',
    rootCause: 'Worn check ring in the injection unit caused inconsistent shot volume.',
  },
  {
    daysAgo: 70, priority: 'Low', line: 'line-2', product: 'syringe-barrel', defect: 'burr', batch: '2409-D', resolved: true,
    summary: 'Burr on syringe barrel flange, batch 2409-D, Line 2',
    description: 'Sharp burr on the finger flange found by customer incoming inspection.',
    rootCause: 'Trim die not sharpened per preventive maintenance schedule.',
  },
  {
    daysAgo: 45, priority: 'Medium', line: 'packaging', product: 'catheter-housing', defect: 'labeling', batch: '2410-F', resolved: true,
    summary: 'Wrong lot number printed on catheter pouch labels',
    description: 'Pouch labels for lot 2410-F printed with lot 2410-E. Detected before shipment.',
    rootCause: 'Operator selected the wrong label template; no second-person verification step.',
  },
  {
    daysAgo: 33, priority: 'High', line: 'line-1', product: 'iv-connector', defect: 'contamination', batch: '2411-A', resolved: true,
    summary: 'Particulate contamination on IV connectors in cleanroom, Line 1',
    description: 'Visible particles on 6 connectors; cleanroom particle count above ISO 7 limit for 2 hours.',
    rootCause: 'HEPA filter differential pressure alarm had been muted during maintenance and not re-enabled.',
  },
  {
    daysAgo: 120, priority: 'Medium', line: 'line-2', product: 'syringe-barrel', defect: 'dimensional', batch: '2408-C', resolved: true,
    summary: 'Syringe barrel inner diameter out of tolerance, Line 2',
    description: 'Inner diameter 0.03 mm above tolerance on cavity 4.',
    rootCause: 'Core pin wear on cavity 4.',
  },
  {
    daysAgo: 15, priority: 'Low', line: 'line-1', product: 'iv-connector', defect: 'cosmetic', batch: '2412-C', resolved: false,
    summary: 'Sink marks on IV connector body, Line 1',
    description: 'Shallow sink marks on the thick section; cosmetic only, within acceptance limits after review.',
    rootCause: null,
  },
  {
    daysAgo: 60, priority: 'Medium', line: 'packaging', product: 'catheter-housing', defect: 'seal', batch: '2410-C', resolved: true,
    summary: 'Seal strength failure on catheter pouch, sealing station 2',
    description: 'Peel test below 1.5 N/15 mm on 3 samples.',
    rootCause: 'Sealing jaw temperature controller out of calibration.',
  },
  {
    daysAgo: 5, priority: 'Low', line: 'line-2', product: 'syringe-barrel', defect: 'cosmetic', batch: '2412-D', resolved: false,
    summary: 'Yellowing of syringe barrels, Line 2',
    description: 'Slight discoloration noticed by operator on start-up parts.',
    rootCause: 'Regrind ratio exceeded the 25% limit.',
  },
  // Older Line 3 crack history: irregular intervals (33 to 75 days) give the trend chart a
  // realistic reference period before the recent cases.
  {
    daysAgo: 520, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2307-C', resolved: true,
    summary: 'Crack at gate area on catheter housings, batch 2307-C, Line 3',
    description: '4 of 500 housings cracked at the gate during final inspection.',
    rootCause: 'Worn gate insert in cavity 2 caused jetting and residual stress. Insert replaced.',
  },
  {
    daysAgo: 458, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2309-A', resolved: true,
    summary: 'Cracked catheter housings after ethylene oxide sterilization, Line 3',
    description: '6 housings cracked after EtO cycle; parts from the start of the shift.',
    rootCause: 'Parts packed before the 24 h conditioning time; internal stress released during sterilization.',
  },
  {
    daysAgo: 420, priority: 'Low', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2310-B', resolved: true,
    summary: 'Single cracked housing found in AQL sample, Line 3',
    description: '1 cracked housing in a sample of 80, crack at the luer thread.',
    rootCause: 'Ejector pin misaligned after mold cleaning; part stressed on ejection.',
  },
  {
    daysAgo: 349, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2312-A', resolved: true,
    summary: 'Stress cracks on catheter housings from the night shift, Line 3',
    description: '5 of 300 housings from the night shift showed stress cracks near the luer.',
    rootCause: 'Hold pressure raised by the night shift to fix sink marks without a change request.',
  },
  {
    daysAgo: 304, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2402-B', resolved: true,
    summary: 'Hairline cracks on catheter housings, new resin lot, Line 3',
    description: '7 housings cracked; first batch on a new resin lot.',
    rootCause: 'Resin lot with lower melt flow index; process window not adjusted at lot change.',
  },
  {
    daysAgo: 246, priority: 'Low', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2404-A', resolved: true,
    summary: 'Cracked catheter housing returned from customer incoming inspection, Line 3',
    description: 'Customer found 2 cracked housings in incoming inspection.',
    rootCause: 'Carton overfilled; housings cracked under compression in transit.',
  },
  {
    daysAgo: 213, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2405-C', resolved: true,
    summary: 'Micro-cracks at luer thread after mold change, Line 3',
    description: '3 of 400 housings with micro-cracks after the mold was reinstalled.',
    rootCause: 'Mold cooling lines connected in the wrong order after the mold change; uneven mold temperature.',
  },
];

// Two more Line 3 cracks in the last 180 days. With them the baseline is 6 earlier cases in 180
// days (the new case is not counted in its own baseline), so the minimum effectiveness window is
// 106 days: longer than the 30-90 days SOP-QA-021 allows (the statistics, not the SOP, set it). The trend chart
// first flags the line 86 days before the new case.
PAST_CASES.push(
  {
    daysAgo: 86, priority: 'High', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2409-E', resolved: true,
    summary: 'Cracks near the gate on catheter housings after restart, batch 2409-E, Line 3',
    description: '11 of 500 housings cracked near the gate. The line was restarted after the chiller service the day before.',
    rootCause: 'Mold temperature 56 C at restart (spec 60-65 C) after chiller service; the line was released without a temperature check.',
  },
  {
    daysAgo: 94, priority: 'Medium', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2409-C', resolved: true,
    summary: 'Cracked catheter housings at the luer thread, batch 2409-C, Line 3',
    description: '4 cracked housings in the AQL sample, cracks at the luer thread root.',
    rootCause: 'Thread core pin damaged during mold cleaning; sharp edge at the thread root concentrated stress.',
  }
);

/**
 * Process changes on the lines (labelled process-change), for the "what changed before the
 * defect" analysis. Chiller services come before 4 of the Line 3 cracks, but 2 were followed
 * by none: the startup verification was done after those. Dryer services were never followed
 * by a crack. The data is realistic on purpose: the test has to find the pattern, not be told.
 */
const PROCESS_EVENTS = [
  { daysAgo: 2, line: 'line-3', type: 'chiller-service', summary: 'Chiller service on Line 3 (compressor and coolant)', description: 'Planned chiller service. Line restarted at end of shift.' },
  { daysAgo: 11, line: 'line-3', type: 'chiller-service', summary: 'Chiller coolant top-up, Line 3', description: 'Coolant level low alarm; coolant topped up and loop bled.' },
  { daysAgo: 40, line: 'line-3', type: 'chiller-service', summary: 'Chiller filter replacement, Line 3', description: 'Filter replaced. Startup verification done: mold temperature 62 C recorded in the logbook before release.' },
  { daysAgo: 77, line: 'line-3', type: 'chiller-service', summary: 'Chiller maintenance, Line 3', description: 'Quarterly chiller maintenance by external contractor.' },
  { daysAgo: 88, line: 'line-3', type: 'chiller-service', summary: 'Chiller pump repair, Line 3', description: 'Circulation pump seal replaced.' },
  { daysAgo: 200, line: 'line-3', type: 'chiller-service', summary: 'Chiller maintenance, Line 3', description: 'Quarterly chiller maintenance. Startup verification done: mold temperature 61 C recorded before release.' },
  { daysAgo: 26, line: 'line-3', type: 'power-outage', summary: 'Power outage, building B (Line 3 stopped 40 min)', description: 'Utility outage; all equipment on Line 3 restarted.' },
  { daysAgo: 60, line: 'line-3', type: 'dryer-service', summary: 'Resin dryer service, Line 3', description: 'Desiccant replaced, dew point checked.' },
  { daysAgo: 160, line: 'line-3', type: 'dryer-service', summary: 'Resin dryer service, Line 3', description: 'Heater element replaced.' },
  { daysAgo: 330, line: 'line-3', type: 'dryer-service', summary: 'Resin dryer service, Line 3', description: 'Annual dryer service.' },
  { daysAgo: 216, line: 'line-3', type: 'mold-change', summary: 'Mold change on Line 3 (catheter housing mold reinstalled)', description: 'Mold removed for cleaning and reinstalled.' },
  { daysAgo: 120, line: 'line-3', type: 'mold-change', summary: 'Mold change on Line 3', description: 'Mold swapped for a product changeover and back.' },
  { daysAgo: 380, line: 'line-3', type: 'mold-change', summary: 'Mold change on Line 3', description: 'Mold refurbished and reinstalled.' },
  { daysAgo: 307, line: 'line-3', type: 'material-lot-change', summary: 'New resin lot on Line 3', description: 'First use of resin lot PC-2402.' },
  { daysAgo: 180, line: 'line-3', type: 'material-lot-change', summary: 'New resin lot on Line 3', description: 'First use of resin lot PC-2406.' },
  { daysAgo: 50, line: 'line-3', type: 'material-lot-change', summary: 'New resin lot on Line 3', description: 'First use of resin lot PC-2410.' },
];

// The fresh ticket used in the demo scenario (step 1 of the video).
const NEW_CASE = {
  daysAgo: 0, priority: 'High', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2412-B', resolved: false,
  summary: 'Cracks on catheter housing, batch 2412-B, Line 3',
  description:
    'Reported by operator, Line 3, night shift.\n12 of 480 catheter housings in batch 2412-B show cracks starting at the luer thread. ' +
    'Batch placed on hold. Chiller on Line 3 was serviced two days ago.',
};

const SOPS = [
  {
    title: 'SOP-QA-014 Injection Molding Process Control',
    html: `<p><strong>Purpose:</strong> Define process limits and verification for injection molding of medical components (catheter housings, IV connectors, syringe barrels).</p>
<h2>1. Critical process parameters</h2>
<table><tbody>
<tr><th>Parameter</th><th>Limit</th></tr>
<tr><td>Mold temperature (catheter housing)</td><td>60-65 C</td></tr>
<tr><td>Resin moisture before molding</td><td>max 0.02%</td></tr>
<tr><td>Resin drying</td><td>4 h at 80 C, dryer timer must not be bypassed</td></tr>
<tr><td>Regrind ratio</td><td>max 25%</td></tr>
</tbody></table>
<h2>2. Startup verification after maintenance</h2>
<p>After any maintenance on the mold, chiller, dryer or injection unit, the technician shall verify mold temperature and resin moisture and perform a first-article inspection (5 parts, visual and dimensional) before releasing the line. Record in the line logbook.</p>
<h2>3. Power interruption</h2>
<p>After a power outage, the dryer cycle restarts from zero; material shall not be used until a full drying cycle is completed.</p>`,
  },
  {
    title: 'SOP-QA-021 Nonconformance and CAPA Procedure',
    html: `<p><strong>Purpose:</strong> Describe how nonconformances are recorded, risk-classified and handled through Corrective and Preventive Action (CAPA) per ISO 13485 clause 8.5.</p>
<h2>1. Risk classification</h2>
<p>Risk = severity x recurrence. High risk (repeated or safety-related) requires a full CAPA. Medium risk requires a root cause review. Low risk requires correction and trending.</p>
<h2>2. Root cause analysis</h2>
<p>Use the 5 Whys method. Each answer must be supported by evidence (records, previous nonconformances, procedures). Unsupported statements are marked as hypotheses.</p>
<h2>3. Actions</h2>
<p>Define at least one corrective action (eliminate the cause of the detected nonconformance) and one preventive action (prevent occurrence on other lines or products).</p>
<h2>4. Approval and effectiveness</h2>
<p>The CAPA plan shall be approved by Quality before implementation. Effectiveness shall be verified 30 to 90 days after implementation; criterion: no recurrence of the same failure mode on the affected line.</p>`,
  },
  {
    title: 'SOP-QA-008 Visual Inspection of Molded Components',
    html: `<p><strong>Purpose:</strong> Acceptance criteria for visual inspection of molded medical components.</p>
<h2>1. Critical defects (reject)</h2>
<ul><li>Cracks or micro-cracks of any size, including stress whitening at threads</li><li>Contamination or particles</li><li>Short shots</li></ul>
<h2>2. Sampling</h2>
<p>AQL 0.65 for critical defects. Any critical defect in the sample places the batch on hold and requires a nonconformance record.</p>
<h2>3. Escalation</h2>
<p>Two or more nonconformances with the same failure mode on the same line within 60 days shall be escalated to a full CAPA.</p>`,
  },
];

// A recurrence used to demonstrate a failed effectiveness check (same failure mode, same line).
const RECURRENCE_CASE = {
  daysAgo: 0, priority: 'High', line: 'line-3', product: 'catheter-housing', defect: 'crack', batch: '2412-F', resolved: false,
  summary: 'Cracks at luer thread on catheter housing again, batch 2412-F, Line 3',
  description:
    'Reported by QC, Line 3, day shift.\n7 of 480 catheter housings in batch 2412-F show cracks at the luer thread. ' +
    'Mold temperature and resin moisture were within limits at startup. Batch placed on hold.',
};

const issueFields = (projectKey, issueTypeId, c, seed) => ({
  project: { key: projectKey },
  issuetype: { id: issueTypeId },
  summary: c.summary,
  description: textToAdf(c.description),
  priority: { name: c.priority },
  labels: ['nonconformance', DEMO_LABEL, ...(seed ? [DEMO_SEED_LABEL] : []), c.line, c.product, c.defect],
});

const pickStandardType = (types) => {
  // Prefer a standard-level type (not an epic, not a sub-task). Names are localised, so use hierarchyLevel.
  const standardLevel = types.filter((t) => !t.subtask && (t.hierarchyLevel === 0 || t.hierarchyLevel === undefined) && !/epic|эпик/i.test(t.name));
  return standardLevel.find((t) => /task|задача/i.test(t.name)) || standardLevel[0] || types.find((t) => !t.subtask);
};

/** Creates one demo nonconformance with its structured property (labels are required here). */
async function createCase(requester, projectKey, typeId, c, { isNew = false, seed = true } = {}) {
  const issue = await createIssue(requester, issueFields(projectKey, typeId, c, seed), ['priority']);
  await setNcProperty(requester, issue.key, {
    occurredOn: daysAgo(c.daysAgo).toISOString(),
    line: c.line, product: c.product, defect: c.defect, batch: c.batch, severity: c.priority,
    rootCause: c.rootCause || null, demo: true,
  });
  if (!isNew && c.rootCause) await addComment(requester, issue.key, `Root cause (confirmed): ${c.rootCause}`);
  if (!isNew && c.resolved) await transitionToDone(requester, issue.key);
  return issue.key;
}

/** Creates one process-change record (closed, with its date and type in the issue property). */
async function createEvent(requester, projectKey, typeId, e) {
  const issue = await createIssue(
    requester,
    {
      project: { key: projectKey },
      issuetype: { id: typeId },
      summary: e.summary,
      description: textToAdf(e.description),
      labels: [PROCESS_EVENT_LABEL, DEMO_LABEL, DEMO_SEED_LABEL, e.line, `change-${e.type}`],
    },
    []
  );
  await setNcProperty(requester, issue.key, { occurredOn: daysAgo(e.daysAgo).toISOString(), line: e.line, eventType: e.type, demo: true });
  await transitionToDone(requester, issue.key);
  return issue.key;
}

export { DEMO_BATCHES } from './demo-batches';
import { DEMO_BATCHES } from './demo-batches';

/**
 * Demo data is created in steps (start → cases batch 1 → cases batch 2 → finish), each a
 * separate resolver call, so no single call comes near the Forge function time limit.
 */
export async function loadDemoStep({ step, projectKey, spaceId, spaceKey, batch }) {
  const requester = asUser();
  const config = await getConfig();
  if (step === 'start') {
    if (config.demo?.issues?.length) throw new Error('Demo data is already loaded. Remove it first.');
    if (!projectKey) throw new Error('Choose a Jira project first.');
    if (!spaceId) throw new Error('Choose the Confluence space for SOPs first: the demo needs its 3 SOP pages, and CAPA reports are published there.');
    const standard = pickStandardType(await getCreateIssueTypes(requester, projectKey));
    if (!standard) throw new Error(`No usable issue type found in project ${projectKey}.`);
    const pages = [];
    let pageError = null;
    if (spaceId) {
      try {
        const created = await Promise.all(SOPS.map((sop) => createPage({ spaceId, title: sop.title, storageHtml: sop.html })));
        created.forEach((page) => pages.push(page.id));
      } catch (e) {
        console.warn(`SOP creation failed: ${e.message}`);
        pageError = 'SOP pages could not be created (do they already exist, and is CAPA Copilot installed in Confluence?).';
      }
    }
    await saveConfig({ projectKey, spaceId, spaceKey, demo: null, demoProgress: { typeId: standard.id, issues: [], pages, pageError } });
    return { ok: true, pages: pages.length, pageError };
  }

  const progress = config.demoProgress;
  if (!progress) throw new Error('Demo loading was not started.');
  if (step === 'cases') {
    const [from, to] = DEMO_BATCHES[batch];
    const keys = await Promise.all(PAST_CASES.slice(from, to).map((c) => createCase(requester, config.projectKey, progress.typeId, c)));
    await saveConfig({ demoProgress: { ...progress, issues: [...progress.issues, ...keys] } });
    return { ok: true, created: keys.length };
  }
  if (step === 'events') {
    const half = Math.ceil(PROCESS_EVENTS.length / 2);
    const slice = batch ? PROCESS_EVENTS.slice(half) : PROCESS_EVENTS.slice(0, half);
    const keys = await Promise.all(slice.map((e) => createEvent(requester, config.projectKey, progress.typeId, e)));
    await saveConfig({ demoProgress: { ...progress, issues: [...progress.issues, ...keys], events: [...(progress.events || []), ...keys] } });
    return { ok: true, created: keys.length };
  }
  if (step === 'finish') {
    const newIssueKey = await createCase(requester, config.projectKey, progress.typeId, NEW_CASE, { isNew: true, seed: false });
    // Seed the plant's taxonomy with the demo history, as an indexed history would.
    for (const c of [...PAST_CASES, NEW_CASE]) await registerAttributes({ failureMode: c.defect, component: c.product.replace(/-/g, ' ') });
    const demo = { issues: [...progress.issues, newIssueKey], events: progress.events || [], pages: progress.pages, newIssueKey, loadedAt: new Date().toISOString() };
    await saveConfig({ demo, demoProgress: null });
    return { ok: true, issues: demo.issues.length, pages: demo.pages.length, newIssueKey, pageError: progress.pageError };
  }
  throw new Error(`Unknown step ${step}`);
}

/** True when the issue was created by the demo loader (demo shortcuts are allowed on it). */
export async function isDemoIssue(issueKey) {
  const config = await getConfig();
  return Boolean(config.demo?.issues?.includes(issueKey));
}

/** Demo shortcut: moves the corrective and preventive sub-tasks of a launched CAPA to Done. */
export async function completeDemoActions(issueKey) {
  if (!(await isDemoIssue(issueKey))) throw new Error('Demo shortcuts only work on demo data.');
  const record = await getCapa(issueKey);
  const keys = (record?.launch?.subtasks || []).filter((s) => s.role !== 'effectiveness' && !/^Effectiveness/.test(s.kind)).map((s) => s.key);
  const results = await Promise.all(keys.map((k) => transitionToDone(asUser(), k)));
  return { ok: true, completed: keys.filter((k, i) => results[i]) };
}

/** Demo shortcut: records a new crack on Line 3 after the launch, i.e. a recurrence. */
export async function simulateDemoRecurrence(issueKey) {
  if (!(await isDemoIssue(issueKey))) throw new Error('Demo shortcuts only work on demo data.');
  const config = await getConfig();
  const types = await getCreateIssueTypes(asUser(), config.projectKey);
  const key = await createCase(asUser(), config.projectKey, pickStandardType(types).id, RECURRENCE_CASE, { isNew: true, seed: false });
  const fresh = await getConfig();
  await saveConfig({ demo: { ...fresh.demo, issues: [...(fresh.demo?.issues || []), key] } });
  return { ok: true, key };
}

/** Deletes every issue labelled nevertwice-demo (plus their sub-tasks) and the SOP pages. */
export async function removeDemoData() {
  const requester = asUser();
  const config = await getConfig();
  const keys = new Set([...(config.demo?.issues || []), ...(config.demoProgress?.issues || [])]);
  if (config.projectKey) {
    const found = await searchIssues(requester, `project = "${config.projectKey}" AND labels in ("${DEMO_LABEL}", "${LEGACY_DEMO_LABEL}")`, 100).catch(() => []);
    found.forEach((i) => keys.add(i.key));
  }
  // CAPA report pages published for demo issues (all cycles) are removed too.
  const reportIds = [];
  await Promise.all(
    [...keys].map(async (key) => {
      const record = await getCapa(key).catch(() => null);
      [record?.launch, ...(record?.history || []).map((h) => h.launch)].forEach((l) => l?.reportId && reportIds.push(l.reportId));
      await deleteCapa(key, { reason: 'Demo data removed by an admin', by: 'admin' }).catch(() => null);
    })
  );
  const issueResults = await Promise.all(
    [...keys].map((key) => deleteIssue(requester, key).then(() => true, (e) => console.warn(`Could not delete ${key}: ${e.message}`)))
  );
  const pageResults = await Promise.all(
    [...(config.demo?.pages || []), ...(config.demoProgress?.pages || []), ...reportIds].map((id) => deletePage(id).then(() => true, (e) => console.warn(`Could not delete page ${id}: ${e.message}`)))
  );
  const deleted = issueResults.filter(Boolean).length;
  const pagesDeleted = pageResults.filter(Boolean).length;
  await saveConfig({ demo: null, demoProgress: null });
  return { deleted, pagesDeleted };
}

/**
 * Demo shortcut: a quality engineer implements the preventive action in the watched SOP
 * (a new section carrying the promised change).
 */
export async function demoImplementSop(issueKey) {
  if (!(await isDemoIssue(issueKey))) throw new Error('Demo shortcuts only work on demo data.');
  const record = await getCapa(issueKey);
  if (!record?.sopWatch) throw new Error('No SOP is watched for this CAPA.');
  const page = await getPage(record.sopWatch.pageId);
  const html = `${page.html}<h2>Post-maintenance release (CAPA ${escapeHtml(issueKey)})</h2><p>${escapeHtml(record.final?.preventiveAction || '')}</p>`;
  await updatePageHtml(page.id, html, `Preventive action of ${issueKey}`);
  return { ok: true, sopId: record.sopWatch.sopId, version: page.version + 1 };
}

/**
 * Demo shortcut: someone later relaxes a limit in the watched SOP (the first range loses 5
 * units at its lower end, e.g. 60-65 C becomes 55-65 C), as happens in real plants.
 */
export async function demoWeakenSop(issueKey) {
  if (!(await isDemoIssue(issueKey))) throw new Error('Demo shortcuts only work on demo data.');
  const record = await getCapa(issueKey);
  if (!record?.sopWatch) throw new Error('No SOP is watched for this CAPA.');
  const page = await getPage(record.sopWatch.pageId);
  let changed = null;
  const html = page.html.replace(/(\d+)\s*-\s*(\d+)(\s*C\b)/, (m, lo, hi, unit) => {
    changed = `${lo}-${hi}${unit} → ${Number(lo) - 5}-${hi}${unit}`;
    return `${Number(lo) - 5}-${hi}${unit}`;
  });
  if (!changed) throw new Error('The SOP has no temperature range to relax.');
  await updatePageHtml(page.id, html, 'Relaxed mold temperature limit');
  return { ok: true, sopId: record.sopWatch.sopId, changed, version: page.version + 1 };
}
