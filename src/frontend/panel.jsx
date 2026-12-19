/**
 * CAPA Copilot issue panel (UI Kit).
 * Three tabs: Overview (risk, similar cases, SOPs), CAPA plan (review/approve/launch), Audit trail.
 */
import React, { useEffect, useState, useCallback, useRef } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, Heading, Inline, Label, Link, LoadingButton, Lozenge, SectionMessage, Spinner, Stack,
  Strong, Tab, TabList, TabPanel, Tabs, Text, TextArea, Textfield, Em, Tooltip, Badge, LineChart, ProgressBar, DatePicker, Select,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { humanErrorWarning } from '../lib/util';
import { AGENT_NAME } from '../lib/brand';
import { withWindow, describeCriterion, falsePassProbability } from '../lib/stats';

const RISK_APPEARANCE = { High: 'removed', Medium: 'moved', Low: 'success' };
const STATUS_INFO = {
  draft: { label: 'Draft – awaiting approval', appearance: 'new' },
  approved: { label: 'Approved – ready to launch', appearance: 'inprogress' },
  launched: { label: 'Launched – checking effectiveness', appearance: 'inprogress' },
  effective: { label: 'Closed – no recurrence', appearance: 'success' },
  'not-effective': { label: 'Reopened – recurrence', appearance: 'removed' },
};

const POLL_MS = 4000;

/** A link that shows the method behind a number: the first screen stays plain, the detail is one click away. */
const More = ({ label = 'How is this computed?', children }) => {
  const [open, setOpen] = useState(false);
  return (
    <Stack space="space.050">
      <Inline>
        <Button appearance="link" spacing="none" onClick={() => setOpen(!open)}>
          {open ? 'Hide details' : label}
        </Button>
      </Inline>
      {open ? children : null}
    </Stack>
  );
};

/** What the person should do next, for each CAPA status. */
const NEXT_STEP = {
  none: `Next step: open Rovo chat on this issue, choose the ${AGENT_NAME} agent and ask "Help me run a CAPA for this issue".`,
  draft: 'Next step: open the CAPA plan tab, read the plan, decide each inspection check, then sign.',
  approved: 'Next step: press Launch CAPA in the CAPA plan tab, or ask the agent to launch it.',
  launched: 'Next step: complete the action sub-tasks. The effectiveness check then decides whether the fix held.',
  effective: 'Closed: the actions are done and the defect has not come back within the pre-registered window.',
  'not-effective': 'The defect came back after the fix: ask the agent to investigate again (cycle 2).',
};
const POLL_FOR_MS = 15 * 60 * 1000;

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null); // name of the running operation
  const [message, setMessage] = useState(null); // { appearance, text }

  const [refreshing, setRefreshing] = useState(false);
  const stateRef = useRef(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await invoke('getPanelData');
      stateRef.current = `${d.capa?.status || ''}|${d.capa?.audit?.length || 0}`;
      setData(d);
    } catch (e) {
      setError(e.message || String(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The agent works in the Rovo chat next to the panel: poll a cheap endpoint and reload
  // the panel as soon as the agent saves a draft or launches the CAPA.
  useEffect(() => {
    if (!data?.applicable) return undefined;
    const started = Date.now();
    const timer = setInterval(async () => {
      if (Date.now() - started > POLL_FOR_MS) return clearInterval(timer);
      try {
        const s = await invoke('getCapaState');
        if (`${s.status || ''}|${s.events}` !== stateRef.current) await load();
      } catch (e) {
        // ignore transient polling errors
      }
      return undefined;
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [data?.applicable, load]);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  /** Runs a backend operation, shows the outcome, then refreshes the panel. */
  const run = async (name, fn, successText) => {
    setBusy(name);
    setMessage(null);
    try {
      const result = await fn();
      if (result && result.ok === false) setMessage({ appearance: 'warning', text: result.message });
      else setMessage({ appearance: 'success', text: typeof successText === 'function' ? successText(result) : successText });
      await load();
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message || String(e) });
    } finally {
      setBusy(null);
    }
  };

  if (error) {
    return (
      <SectionMessage appearance="error" title="CAPA Copilot could not load">
        <Text>{error}</Text>
        <Button onClick={load}>Retry</Button>
      </SectionMessage>
    );
  }
  if (!data) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" />
        <Text>Analysing history and procedures…</Text>
      </Inline>
    );
  }

  if (data.processChange) return <ProcessChangeView data={data} run={run} busy={busy} message={message} />;
  if (!data.applicable) return <NotApplicable data={data} run={run} busy={busy} message={message} />;

  const status = data.capa?.status;
  return (
    <Stack space="space.200">
      <Headline data={data} refresh={refresh} refreshing={refreshing} />
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
      <Tabs id="capa-tabs">
        <TabList>
          <Tab>Overview</Tab>
          <Tab>CAPA plan{status ? ' •' : ''}</Tab>
          <Tab>Audit trail ({data.capa?.audit?.length || 0})</Tab>
        </TabList>
        <TabPanel>
          <Overview data={data} run={run} busy={busy} />
        </TabPanel>
        <TabPanel>
          <PlanTab data={data} busy={busy} run={run} message={message} />
        </TabPanel>
        <TabPanel>
          <AuditTab audit={data.capa?.audit || []} integrity={data.integrity} />
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

/** Always-visible header: risk level, recurrence message, CAPA status. */
const Headline = ({ data, refresh, refreshing }) => {
  const status = STATUS_INFO[data.capa?.status];
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" shouldWrap spread="space-between">
        <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text>Risk</Text>
        <Tooltip content={data.risk.explanation}>
          <Lozenge appearance={RISK_APPEARANCE[data.risk.level]} isBold>
            {data.risk.level}
          </Lozenge>
        </Tooltip>
        {status ? <Lozenge appearance={status.appearance}>{status.label}</Lozenge> : <Lozenge>No CAPA yet</Lozenge>}
        {data.capa?.cycle > 1 ? <Lozenge appearance="moved">Cycle {data.capa.cycle}</Lozenge> : null}
        </Inline>
        <LoadingButton appearance="subtle" spacing="compact" isLoading={refreshing} onClick={refresh}>
          Refresh
        </LoadingButton>
      </Inline>
      <Text>
        <Strong>{data.capa?.status ? data.recurrence.headline.replace(/\s*Full CAPA recommended\.?/, '') : data.recurrence.headline}</Strong>
      </Text>
      {data.isNonconformance !== false && (data.capa?.status ? NEXT_STEP[data.capa.status] : data.risk.level !== 'Low' ? NEXT_STEP.none : null) ? (
        <SectionMessage appearance={data.capa?.status === 'effective' ? 'success' : data.capa?.status === 'not-effective' ? 'warning' : 'discovery'}>
          <Text>{data.capa?.status ? NEXT_STEP[data.capa.status] : NEXT_STEP.none}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
};

/** "text match 15%: hous batch, crack catheter" shows search stems; keep only the percentage. */
const plainWhy = (why) => String(why || '').replace(/(text match \d+%):[^;]*/g, '$1');

const Overview = ({ data, run, busy }) => (
  <Stack space="space.200">
    <Box paddingBlockStart="space.100">
      <Stack space="space.050">
        <Heading size="xsmall">Risk classification</Heading>
        <Text>{data.risk.explanation}</Text>
        <Text>
          <Em>{data.risk.recommendation}</Em>
        </Text>
        <Text>
          {[
            data.target.failureMode && `Failure mode: ${data.target.failureMode}`,
            data.target.component,
            data.target.line,
            data.target.processStep,
            data.target.batch && `batch ${data.target.batch}`,
          ]
            .filter(Boolean)
            .join(' · ') || 'Failure mode not identified yet: matching uses the report text only.'}
          {data.target.attributesSource === 'ai' ? ' (extracted by AI)' : ''}
        </Text>
      </Stack>
    </Box>

    {data.historyTruncated && (
      <SectionMessage appearance="warning" title="History is partial">
        <Text>Only the most recent {data.historySize} records of this project were read. Older cases are not in the counts, trend or tests below.</Text>
      </SectionMessage>
    )}

    {data.trend && <TrendSection trend={data.trend} />}

    {data.changes && <ChangesSection changes={data.changes} defect={data.target.failureMode} line={data.target.line} run={run} busy={busy} />}

    {data.target.suspiciousInstructions && (
      <SectionMessage appearance="warning" title="Text addressed to AI found in this report">
        <Text>
          "{data.target.suspiciousInstructions}". CAPA Copilot ignores instructions inside reports. Check who wrote this.
        </Text>
      </SectionMessage>
    )}

    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Heading size="xsmall">Same problem before</Heading>
        <Badge>{data.similar.length}</Badge>
      </Inline>
      {data.similar.length ? (
        <DynamicTable
          head={{ cells: [{ key: 'k', content: 'Issue' }, { key: 's', content: 'Summary & root cause' }, { key: 'w', content: 'Why similar' }] }}
          rows={data.similar.map((s) => ({
            key: s.key,
            cells: [
              { key: 'k', content: <Link href={s.url} openNewTab>{s.key}</Link> },
              {
                key: 's',
                content: (
                  <Stack space="space.025">
                    <Text>{s.summary}</Text>
                    <Text size="small">
                      <Em>{s.daysBefore != null ? `${s.daysBefore} days before · ` : ''}Root cause: {s.rootCause}</Em>
                    </Text>
                  </Stack>
                ),
              },
              { key: 'w', content: <Text size="small">{plainWhy(s.whySimilar)}</Text> },
            ],
          }))}
        />
      ) : (
        <Text>No earlier case of the same problem among {data.historySize} nonconformances in this project.</Text>
      )}
      {data.related?.length ? (
        <Stack space="space.025">
          <Text size="small">
            <Strong>Possibly related</Strong> (same part or same failure mode elsewhere):
          </Text>
          {data.related.map((r) => (
            <Text key={r.key} size="small">
              <Link href={r.url} openNewTab>
                {r.key}
              </Link>{' '}
              {r.summary} · {plainWhy(r.whySimilar)}
            </Text>
          ))}
        </Stack>
      ) : null}
    </Stack>

    <Stack space="space.050">
      <Heading size="xsmall">Related procedures (Confluence)</Heading>
      {data.sopError && (
        <SectionMessage appearance="warning">
          <Text>{data.sopError}</Text>
        </SectionMessage>
      )}
      {data.sops.map((s) => (
        <Stack key={s.url} space="space.025">
          <Link href={s.url} openNewTab>
            {s.title}
          </Link>
          {s.excerpt ? <Text size="small">{s.excerpt.slice(0, 160)}</Text> : null}
        </Stack>
      ))}
      {!data.sopError && !data.sops.length && (
        <Text>No matching procedure found. Pages titled SOP, WI, Procedure or Work Instruction in the configured space are searched.</Text>
      )}
    </Stack>
  </Stack>
);

const PlanTab = ({ data, busy, run, message }) => {
  const capa = data.capa;
  const status = capa?.status;

  if (!status) {
    return (
      <Box paddingBlockStart="space.100">
        <SectionMessage appearance="discovery" title="Start the investigation with Rovo">
          <Text>
            Open Rovo chat on this issue, choose the <Strong>{AGENT_NAME}</Strong> agent and ask: "Help me run a CAPA for this issue". The agent
            uses the similar cases and SOPs shown here, cites every source, and saves a draft plan for your approval. Nothing is created until you
            approve it.
          </Text>
        </SectionMessage>
      </Box>
    );
  }
  if (status === 'draft') {
    // Re-mount (and reset the form) only when the plan itself changes, not on every audit event.
    const key = `${capa.cycle || 1}-${capa.draft?.proposedAt || ''}-${(capa.signatures || []).length}`;
    return (
      <DraftReview key={key} capa={capa} data={data} busy={busy} run={run} />
    );
  }
  if (status === 'not-effective') return <ReopenedView capa={capa} />;
  return (
    <Stack space="space.150">
      <ApprovedView capa={capa} busy={busy} run={run} isDemo={data.isDemo} message={message} actions={data.actions} />
      <More label={`Inspection readiness: ${data.readiness?.passed ?? 0} of ${data.readiness?.total ?? 0} checks (show)`}>
        <Readiness readiness={data.readiness} busy={busy} run={null} />
      </More>
    </Stack>
  );
};

/** "Inspection readiness 8 of 11": the auditor's checks on this plan, each with its clause. */
const Readiness = ({ readiness, busy, run, edits = null }) => {
  const [gapFor, setGapFor] = useState(null); // gate id whose gap reason is being written
  const [gapNote, setGapNote] = useState('');
  const [reopened, setReopened] = useState([]); // decided checks the reviewer chose to change
  if (!readiness) return null;
  const open = readiness.results.filter((r) => !r.ok);
  const passable = readiness.results.filter((r) => r.judgement && !r.confirmed && r.proposed && !r.gapOnly);
  return (
    <Stack space="space.075">
      <Inline space="space.100" alignBlock="center">
        <Heading size="xsmall">Inspection readiness</Heading>
        <Lozenge appearance={open.length ? 'moved' : 'success'}>
          {readiness.passed} of {readiness.total} checks
        </Lozenge>
      </Inline>
      <ProgressBar value={readiness.total ? readiness.passed / readiness.total : 0} appearance={open.length ? 'default' : 'success'} />
      {run && passable.length > 1 ? (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Button isDisabled={Boolean(busy)} onClick={() => run('confirm', () => invoke('confirmCheck', { allProposed: true, edits }), (r) => `${r.decided} check(s) confirmed as pass for this version of the plan.`)}>
            Confirm all {passable.length} proposed passes
          </Button>
          <Text size="small">Only after you have read them. Gaps are decided one by one, with a reason.</Text>
        </Inline>
      ) : null}
      <DynamicTable
        head={{ cells: [{ key: 's', content: '' }, { key: 'c', content: 'Check' }, { key: 'd', content: 'Finding' }] }}
        rows={[
          // Undecided checks first, so the next decision is always at the top; decided ones sink below.
          ...readiness.results.filter((r) => r.judgement && !r.confirmed),
          ...open.filter((r) => !(r.judgement && !r.confirmed)),
          ...readiness.results.filter((r) => r.ok),
        ].map((r) => ({
          key: r.id,
          cells: [
            {
              key: 's',
              content:
                r.judgement && !r.confirmed ? (
                  <Lozenge appearance="moved">{r.proposed ? 'Pass?' : 'Gap?'}</Lozenge>
                ) : (
                  <Lozenge appearance={r.ok ? 'success' : 'removed'}>{r.ok ? 'Pass' : 'Gap'}</Lozenge>
                ),
            },
            {
              key: 'c',
              content: (
                <Stack space="space.0">
                  <Text>{r.title}</Text>
                  <Text size="small">
                    <Em>{r.clause}</Em>
                  </Text>
                </Stack>
              ),
            },
            {
              key: 'd',
              content: (
                <Stack space="space.050">
                  <Text size="small">{r.detail}</Text>
                  {r.judgement && run && r.confirmed && !reopened.includes(r.id) ? (
                    <Button appearance="subtle" spacing="compact" isDisabled={Boolean(busy)} onClick={() => setReopened([...reopened, r.id])}>
                      Change decision
                    </Button>
                  ) : null}
                  {r.judgement && run && (!r.confirmed || reopened.includes(r.id)) && gapFor !== r.id ? (
                    <Inline space="space.100">
                      {r.gapOnly ? null : (
                        <Button appearance="link" spacing="none" isDisabled={Boolean(busy)} onClick={() => run('confirm', async () => { const out = await invoke('confirmCheck', { gateId: r.id, ok: true, edits }); setReopened(reopened.filter((x) => x !== r.id)); return out; }, 'Check confirmed for this version of the plan.')}>
                          Confirm pass
                        </Button>
                      )}
                      <Button appearance="link" spacing="none" isDisabled={Boolean(busy)} onClick={() => { setGapFor(r.id); setGapNote(''); }}>
                        {r.gapOnly ? 'Accept as gap' : 'Mark as gap'}
                      </Button>
                    </Inline>
                  ) : null}
                  {r.judgement && run && gapFor === r.id ? (
                    <Inline space="space.100" alignBlock="end" shouldWrap>
                      <Textfield aria-label="Why is this a gap?" placeholder="Why is this a gap? (recorded with your name)" value={gapNote} onChange={(e) => setGapNote(e.target.value)} />
                      <Button
                        isDisabled={Boolean(busy) || gapNote.trim().length < 5}
                        onClick={() => run('confirm', async () => { const out = await invoke('confirmCheck', { gateId: r.id, ok: false, note: gapNote.trim(), edits }); setGapFor(null); setReopened(reopened.filter((x) => x !== r.id)); return out; }, 'Recorded as a gap, with your reason, for this version of the plan.')}
                      >
                        Record gap
                      </Button>
                      <Button appearance="subtle" onClick={() => setGapFor(null)}>Cancel</Button>
                    </Inline>
                  ) : null}
                </Stack>
              ),
            },
          ],
        }))}
      />
    </Stack>
  );
};

/** Shown on issues that are not nonconformances (sub-tasks, other projects, unlabeled issues). */

const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * Records a process change with the date it HAPPENED (records are often written later).
 * Known change types are offered first, so the same change is not recorded under two names.
 */
const ChangeRecordForm = ({ line, knownTypes, run, busy }) => {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState(null);
  const [other, setOther] = useState('');
  const [date, setDate] = useState(todayIso());
  const [where, setWhere] = useState(line || '');
  const [note, setNote] = useState('');
  if (!open) {
    return (
      <Inline>
        <Button onClick={() => setOpen(true)}>
          Record a process change
        </Button>
      </Inline>
    );
  }
  const options = [...knownTypes.map((t) => ({ label: t.name, value: t.type })), { label: 'Other…', value: '__other' }];
  const chosen = type?.value === '__other' ? other : type?.value || '';
  return (
    <Box padding="space.100" backgroundColor="color.background.neutral.subtle">
      <Stack space="space.075">
        <Label labelFor="changeType">Type of change</Label>
        <Select inputId="changeType" options={options} value={type} onChange={setType} placeholder="Choose a type, or Other... to add a new one" />
        {type?.value === '__other' && <Textfield id="changeOther" value={other} placeholder="e.g. hot runner repair" onChange={(e) => setOther(e.target.value)} />}
        <Label labelFor="changeDate">Date it happened</Label>
        <DatePicker id="changeDate" value={date} maxDate={todayIso()} onChange={setDate} />
        <Label labelFor="changeLine">Line or station</Label>
        <Textfield id="changeLine" value={where} placeholder="Line 3" onChange={(e) => setWhere(e.target.value)} />
        <Label labelFor="changeNote">What was done (optional)</Label>
        <TextArea id="changeNote" value={note} onChange={(e) => setNote(e.target.value)} />
        <Inline space="space.100">
          <LoadingButton
            appearance="primary"
            isLoading={busy === 'recordChange'}
            isDisabled={Boolean(busy) || !chosen || !date || !where}
            onClick={() =>
              run(
                'recordChange',
                () => invoke('recordProcessChange', { type: chosen, occurredOn: date, line: where, description: note }),
                (r) => `Recorded ${r.key}${r.reusedType ? ` under the existing type "${r.type}"` : ''}. It counts in the analysis from now on.`
              ).then(() => setOpen(false))
            }
          >
            Save change record
          </LoadingButton>
          <Button appearance="subtle" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </Inline>
      </Stack>
    </Box>
  );
};

/** Panel on a process change record: what the change analysis reads from it, editable. */
const ProcessChangeView = ({ data, run, busy, message }) => {
  const pc = data.processChange;
  const [date, setDate] = useState((pc.occurredOn || '').slice(0, 10));
  const options = (data.knownTypes || []).map((t) => ({ label: t.name, value: t.type }));
  const [type, setType] = useState(options.find((o) => o.value === pc.type) || null);
  const [where, setWhere] = useState(pc.line || '');
  return (
    <Stack space="space.150">
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
      <SectionMessage appearance="information" title="Process change record">
        <Text>
          CAPA Copilot tests every new nonconformance on {pc.line || 'every line'} against this record: was the same defect seen within days after changes like this one? The date below is when the change happened, not when this issue was created.
        </Text>
      </SectionMessage>
      {!pc.type && (
        <SectionMessage appearance="warning">
          <Text>No type yet: choose one so the record can be tested.</Text>
        </SectionMessage>
      )}
      <Label labelFor="pcType">Type of change</Label>
      <Select inputId="pcType" options={options} value={type} onChange={setType} placeholder="Choose a type" />
      <Label labelFor="pcDate">Date it happened</Label>
      <DatePicker id="pcDate" value={date} maxDate={todayIso()} onChange={setDate} />
      <Label labelFor="pcLine">Line or station</Label>
      <Textfield id="pcLine" value={where} onChange={(e) => setWhere(e.target.value)} />
      <Inline>
        <LoadingButton
          appearance="primary"
          isLoading={busy === 'updateChange'}
          isDisabled={Boolean(busy) || !type || !date}
          onClick={() => run('updateChange', () => invoke('updateProcessChange', { type: type?.value, occurredOn: date, line: where }), 'Change record updated.')}
        >
          Save
        </LoadingButton>
      </Inline>
    </Stack>
  );
};

const NotApplicable = ({ data, run, busy, message }) => (
  <Stack space="space.150">
    {message && (
      <SectionMessage appearance={message.appearance}>
        <Text>{message.text}</Text>
      </SectionMessage>
    )}
    <SectionMessage appearance="information" title="Not a nonconformance">
      <Text>
        {data.isAction
          ? 'This is a CAPA action created by CAPA Copilot. Open its parent issue to see the investigation.'
          : data.isSubtask
          ? 'CAPA Copilot analyses nonconformance issues, not sub-tasks.'
          : `CAPA Copilot analyses issues labelled "nonconformance"${data.configuredProject ? ` and every issue in project ${data.configuredProject}` : ''}.`}
      </Text>
    </SectionMessage>
    {!data.isAction && !data.isSubtask && (
      <Inline>
        <LoadingButton isLoading={busy === 'mark'} isDisabled={Boolean(busy)} onClick={() => run('mark', () => invoke('markAsNonconformance'), 'Marked as nonconformance.')}>
          Treat as nonconformance
        </LoadingButton>
      </Inline>
    )}
  </Stack>
);

/** After a failed effectiveness check: the CAPA is reopened for a new investigation cycle. */
const ReopenedView = ({ capa }) => {
  const eff = capa.effectiveness || {};
  return (
    <Stack space="space.150">
      <SectionMessage appearance="error" title="CAPA reopened: the root cause did not hold">
        <Text>
          New occurrence of the same failure mode after launch: {(eff.recurrences || []).join(', ')}. Ask the {AGENT_NAME} agent to re-investigate. It
          sees the failed root cause and actions of cycle {capa.cycle || 1} and starts cycle {(capa.cycle || 1) + 1}.
        </Text>
      </SectionMessage>
      {capa.final && (
        <Stack space="space.050">
          <Heading size="xsmall">Root cause that did not hold (cycle {capa.cycle || 1})</Heading>
          <Text>{capa.final.rootCause}</Text>
          <Heading size="xsmall">Actions taken</Heading>
          <Text>{capa.final.correctiveAction}</Text>
          <Text>{capa.final.preventiveAction}</Text>
        </Stack>
      )}
      {capa.launch?.reportUrl ? (
        <Link href={capa.launch.reportUrl} openNewTab>
          Open the cycle {capa.cycle || 1} CAPA report
        </Link>
      ) : null}
    </Stack>
  );
};

/** Human review of the AI draft: every field is editable, edits are diffed into the audit trail. */
const DraftReview = ({ capa, data, busy, run }) => {
  const d = capa.proposed || capa.draft;
  const ev = capa.draft.evidence;
  const [edits, setEdits] = useState({
    problemStatement: d.problemStatement,
    fiveWhys: d.fiveWhys,
    rootCause: d.rootCause,
    correctiveAction: d.correctiveAction,
    preventiveAction: d.preventiveAction,
    effectivenessDays: String(d.effectivenessDays),
  });
  const set = (field) => (e) => setEdits({ ...edits, [field]: e.target.value });
  const warning = humanErrorWarning(edits.rootCause);

  return (
    <Stack space="space.150">
      <SectionMessage
        appearance="information"
        title={capa.proposed ? 'Signed plan waiting for the next signature' : `AI-drafted plan${capa.cycle > 1 ? ` (cycle ${capa.cycle})` : ''}: review before approving`}
      >
        <Text>
          Edit anything you disagree with. Your changes are recorded in the audit trail next to the {capa.proposed ? 'signed version' : 'AI proposal'}
          {capa.proposed ? ', and they void the signatures already given.' : '.'}
        </Text>
      </SectionMessage>
      {ev && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="success">{ev.verified.length} sources verified</Lozenge>
          <Lozenge appearance={ev.hypotheses ? 'moved' : 'default'}>{ev.hypotheses} hypotheses</Lozenge>
          <Text size="small">
            <Em>{ev.verified.join(', ')}</Em>
          </Text>
        </Inline>
      )}
      {ev?.claims && <ClaimEvidence report={ev.claims} />}
      {data.changes?.whys?.some((w) => w.status !== 'untestable') && <WhysTest whys={data.changes.whys} />}
      <Stack space="space.050">
        <Label labelFor="problem">Problem statement</Label>
        <TextArea id="problem" value={edits.problemStatement} onChange={set('problemStatement')} resize="vertical" />
        <Label labelFor="whys">5 Whys (facts cite a source, the rest is marked [hypothesis])</Label>
        <TextArea id="whys" value={edits.fiveWhys} onChange={set('fiveWhys')} resize="vertical" minimumRows={5} />
        <Label labelFor="rootCause">Root cause</Label>
        <TextArea id="rootCause" value={edits.rootCause} onChange={set('rootCause')} resize="vertical" />
        {warning && (
          <SectionMessage appearance="warning" title="Root cause blames a person">
            <Text>{warning}</Text>
          </SectionMessage>
        )}
        <Label labelFor="corrective">Corrective action</Label>
        <TextArea id="corrective" value={edits.correctiveAction} onChange={set('correctiveAction')} resize="vertical" />
        <Label labelFor="preventive">Preventive action</Label>
        <TextArea id="preventive" value={edits.preventiveAction} onChange={set('preventiveAction')} resize="vertical" />
        <Label labelFor="days">Effectiveness check after (days)</Label>
        <Textfield id="days" type="number" value={edits.effectivenessDays} onChange={set('effectivenessDays')} />
        {d.criterion && (
          <WindowCheck criterion={d.criterion} days={edits.effectivenessDays} onUse={(n) => setEdits({ ...edits, effectivenessDays: String(n) })} />
        )}
      </Stack>
      <Readiness readiness={data.readiness} busy={busy} run={run} edits={edits} />
      <SignPanel capa={capa} data={data} edits={edits} busy={busy} run={run} />
    </Stack>
  );
};

const CLAIM_ICON = { supported: '✓', partial: '~', unsupported: '✗', unchecked: '?', precedent: '↺', uncited: '!' };

/** Each cited claim of the AI draft with the source sentence that backs it, or why nothing does. */
const ClaimEvidence = ({ report }) => {
  const judged = report.claims.filter((c) => c.status !== 'hypothesis');
  if (!judged.length) return null;
  const weak = judged.filter((c) => c.status !== 'supported');
  return (
    <SectionMessage
      appearance={report.unsupported || report.uncited ? 'warning' : weak.length ? 'information' : 'success'}
      title={
        report.unsupported
          ? `${report.unsupported} cited claim(s) not backed by their source`
          : report.uncited
          ? `${report.uncited} fact(s) cite no source and are not marked [hypothesis]`
          : weak.length
          ? `${report.supported} of ${judged.length} facts backed by their sources; check the other ${weak.length} against the quotes`
          : `All ${report.supported} cited facts are backed by their sources`
      }
    >
      <Stack space="space.075">
        {[...weak, ...judged.filter((c) => c.status === 'supported')].slice(0, 8).map((c, i) => (
          <Stack key={i} space="space.0">
            <Text>
              {CLAIM_ICON[c.status]} {c.claim}
            </Text>
            <Text size="small">
              <Em>
                {c.status === 'supported'
                  ? `${c.quote?.source}${c.quote?.version ? ` v${c.quote.version}` : ''}: "${c.quote?.text}"`
                  : (c.status === 'unchecked' || c.status === 'partial' || c.status === 'precedent') && c.quote
                  ? `${c.reason}. ${c.quote.source}${c.quote.version ? ` v${c.quote.version}` : ''}: "${c.quote.text}"`
                  : c.reason}
              </Em>
            </Text>
          </Stack>
        ))}
      </Stack>
    </SectionMessage>
  );
};

const CHANGE_APPEARANCE = { associated: 'removed', 'no-association': 'default', inconclusive: 'default', insufficient: 'default' };
const CHANGE_LABEL = { associated: 'Linked to the defect', 'no-association': 'No link found', inconclusive: 'Not proven', insufficient: 'Too few records' };
const fmtP = (p) => (p < 0.001 ? '<0.001' : p);

/**
 * What changed before this defect, and whether that kind of change has been followed by the
 * same defect before: exact test on the history before this case, against the line's own base
 * rate, Holm-adjusted across change types. Counter-examples and window sensitivity shown.
 */
const ChangesSection = ({ changes, defect, line, run, busy }) => {
  const record = <ChangeRecordForm line={line} knownTypes={changes.types || []} run={run} busy={busy} />;
  if (changes.status !== 'ok') {
    return (
      <Stack space="space.050">
        <Heading size="xsmall">What changed before this defect</Heading>
        <Text size="small">
          No process change records on this line yet. Record maintenance, mold changes, material lot changes or outages with the date they happened, and every new case is tested against them.
        </Text>
        {record}
      </Stack>
    );
  }
  const tested = changes.types;
  return (
    <Stack space="space.050">
      <Heading size="xsmall">What changed before this defect</Heading>
      {changes.beforeTarget.length ? (
        changes.beforeTarget.map((b) => (
          <Inline key={b.key} space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={CHANGE_APPEARANCE[b.status]}>{CHANGE_LABEL[b.status]}</Lozenge>
            <Text>
              {b.key}: {b.summary}, {b.daysBefore} day(s) before
            </Text>
          </Inline>
        ))
      ) : (
        <Text>No recorded process change in the {changes.windowDays} days before this case.</Text>
      )}
      <DynamicTable
        head={{ cells: [{ key: 't', content: 'Change' }, { key: 'r', content: `Followed by ${defect || 'the defect'} within ${changes.windowDays} days` }, { key: 's', content: 'Test' }] }}
        rows={tested.map((t) => ({
          key: t.type,
          cells: [
            { key: 't', content: <Text>{t.name}</Text> },
            {
              key: 'r',
              content: (
                <Stack space="space.0">
                  <Text>
                    {t.followedByDefect} of {t.events}
                    {t.expected !== null ? ` · expected by chance ${t.expected}` : ''}
                    {t.pending ? ` · ${t.pending} too recent to count` : ''}
                  </Text>
                  {t.notFollowed.length ? <Text size="small"><Em>Not followed: {t.notFollowed.join(', ')}</Em></Text> : null}
                </Stack>
              ),
            },
            {
              key: 's',
              content: (
                <Stack space="space.0">
                  <Lozenge appearance={CHANGE_APPEARANCE[t.status]}>{CHANGE_LABEL[t.status]}</Lozenge>
                  {t.pValue !== null ? <Text size="small">p = {fmtP(t.pValue)}{changes.testedTypes > 1 ? ' (adjusted)' : ''}</Text> : null}
                  {t.robust === false ? (
                    <Text size="small">
                      <Em>Holds on {changes.windowDays} days only: a hypothesis to check, not proof.</Em>
                    </Text>
                  ) : null}
                </Stack>
              ),
            },
          ],
        }))}
      />
      <More>
        <Text size="small">
          History before this case: {changes.days} days, {changes.defectDays} earlier cases of this defect. This case is not counted: it raised the question. Each change is one trial (followed by the defect within {changes.windowDays} days or not), tested exactly against how often any {changes.windowDays} days on this line contain it
          {changes.testedTypes > 1 ? `, Holm-adjusted for ${changes.testedTypes} change types` : ''}. The counts are the evidence; the AI does not set them.
        </Text>
        {tested.filter((t) => t.sensitivity?.length).map((t) => (
          <Text key={t.type} size="small">
            {t.name}, other windows: {t.sensitivity.map((x) => `${x.windowDays} days p = ${x.pValue === null ? 'n/a' : fmtP(x.pValue)}`).join(', ')}
          </Text>
        ))}
      </More>
      {record}
    </Stack>
  );
};

const WHY_ICON = { supported: '✓', contradicted: '✗', weak: '~', untestable: '·' };
const WHY_LABEL = { supported: 'Supported by the change records', contradicted: 'Not supported by these records', weak: 'Not proven either way', untestable: 'Not testable' };

/** Each 5 Whys line that names a recorded change, tested against the change records. */
const WhysTest = ({ whys }) => (
  <SectionMessage appearance={whys.some((w) => w.status === 'contradicted') ? 'warning' : 'information'} title="5 Whys tested against process change records">
    <Stack space="space.075">
      {whys.filter((w) => w.status !== 'untestable').map((w, i) => (
        <Stack key={i} space="space.0">
          <Text>
            {WHY_ICON[w.status]} {WHY_LABEL[w.status]}: {w.line}
          </Text>
          <Text size="small">
            <Em>{w.reason}</Em>
          </Text>
        </Stack>
      ))}
    </Stack>
  </SectionMessage>
);

const TREND_APPEARANCE = { signal: 'removed', rising: 'moved', stable: 'success', 'insufficient-data': 'default' };
const TREND_LABEL = { signal: 'Out of control', rising: 'Rate rising', stable: 'Stable', 'insufficient-data': 'Not enough history' };

/** Time-between-cases chart (t-chart) with its lower control limit and a plain summary. */
const TrendSection = ({ trend }) => (
  <Stack space="space.050">
    <Inline space="space.100" alignBlock="center">
      <Heading size="xsmall">Trend on this line</Heading>
      <Lozenge appearance={TREND_APPEARANCE[trend.status]}>{TREND_LABEL[trend.status]}</Lozenge>
    </Inline>
    <Text>{trend.summary}</Text>
    {trend.rows?.length ? (
      <LineChart
        data={trend.rows}
        xAccessor={0}
        yAccessor={1}
        colorAccessor={2}
        height={220}
        title="Days between cases of the same problem"
        subtitle="Points below the lower limit: the defect is coming back faster than its history explains"
      />
    ) : null}
    <More>
      <Text size="small">
        t-chart of the days between cases (Nelson transform, I-MR limits, Western Electric rules 1, 2 and 5, EWMA). Each point is judged only on the data before it.
        {trend.laplace ? ` Laplace trend test over ${trend.cases} cases: U = ${trend.laplace.u}, one-sided p = ${trend.laplace.pRising}.` : ''}
      </Text>
    </More>
  </Stack>
);

/**
 * What the chosen window can prove: the chance that an unchanged process shows zero
 * recurrences for that long, from the pre-registered baseline. Recomputed as the user types.
 */
const WindowCheck = ({ criterion, days, onUse }) => {
  const c = withWindow(criterion, Number(days) || 0);
  const ok = c.windowSufficient && c.feasible;
  return (
    <Stack space="space.100">
      <SectionMessage appearance={ok ? 'success' : 'warning'} title={ok ? 'This window can show the fix worked' : 'This window cannot show the fix worked'}>
        <Text>{describeCriterion(c)}</Text>
        {!ok && c.feasible && onUse && (
          <Button appearance="link" spacing="none" onClick={() => onUse(c.minDays)}>
            Use {c.minDays} days
          </Button>
        )}
      </SectionMessage>
      <FalsePassChart criterion={c} />
    </Stack>
  );
};

/** False-pass probability against window length, with the accepted limit. */
const FalsePassChart = ({ criterion: c }) => {
  const end = Math.min(c.feasible ? Math.max(c.minDays, c.windowDays) * 1.3 : 365, 400);
  const step = Math.max(1, Math.round(end / 40));
  const rows = [];
  for (let day = 0; day <= end; day += step) {
    rows.push([day, Math.round(falsePassProbability(c.baseline, day, 0, c.rho) * 1000) / 10, 'Unchanged process still passes (%)']);
    rows.push([day, c.alpha * 100, `Accepted limit (${Math.round(c.alpha * 100)}%)`]);
  }
  return (
    <LineChart
      data={rows}
      xAccessor={0}
      yAccessor={1}
      colorAccessor={2}
      height={220}
      title="Chance of a false success, by days without recurrence"
      subtitle={`Baseline ${c.baseline.events} case(s) in ${Math.round(c.baseline.days)} days`}
    />
  );
};

/** Days observed against the pre-registered minimum. */
const EvidenceProgress = ({ criterion, statistics }) => {
  const observed = statistics?.observed?.days ?? 0;
  return (
    <Stack space="space.050">
      <Text size="small">
        Evidence window: {Math.round(observed)} of {criterion.minDays} days without recurrence
        {statistics ? ` · false-pass ${pct(statistics.falsePass)} (limit ${pct(criterion.alpha)})` : ''}
      </Text>
      <ProgressBar value={Math.min(1, observed / criterion.minDays)} appearance={statistics?.verdict === 'effective' ? 'success' : 'default'} />
    </Stack>
  );
};

const pct = (x) => (x === null || x === undefined ? 'n/a' : x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`);

/** Approved / launched / verified plan with the next action. */
const VERDICT = {
  'no-recurrence': { appearance: 'success', title: 'Effectiveness verified' },
  'insufficient-data': { appearance: 'information', title: 'Not enough evidence yet' },
  recurrence: { appearance: 'error', title: 'Recurrence detected' },
  'actions-open': { appearance: 'warning', title: 'Actions not done yet' },
};


/**
 * Electronic signature: the signer confirms with their own signing PIN. Shows who has signed
 * so far, and blocks the reporter from approving their own nonconformance.
 */
const SignPanel = ({ capa, data, edits, busy, run }) => {
  const [pin, setPin] = useState('');
  const [newPin, setNewPin] = useState({ pin: '', confirm: '' });
  const required = data.signoff?.requiredSignatures || 1;
  const signed = (capa.signatures || []).filter((s) => !s.voided);
  const blocked = data.reportedByMe && data.signoff?.separateFromReporter;
  const nextNumber = signed.length + 1;
  // Judgement checks still waiting for a reviewer's pass or gap: signing waits for them.
  const undecided = (data.readiness?.results || []).filter((r) => r.judgement && !r.confirmed);

  const reject = (
    <LoadingButton appearance="subtle" isLoading={busy === 'discard'} isDisabled={Boolean(busy)} onClick={() => run('discard', () => invoke('discardDraft'), 'Draft rejected.')}>
      Reject draft
    </LoadingButton>
  );

  return (
    <Stack space="space.100">
      <Heading size="xsmall">
        Electronic signature{required > 1 ? ` (${signed.length} of ${required})` : ''}
      </Heading>
      {signed.map((s) => (
        <Inline key={s.accountId + s.at} space="space.100" alignBlock="center">
          <Lozenge appearance="success">Signed</Lozenge>
          <Text size="small">
            {s.name}, {s.at.replace('T', ' ').slice(0, 16)} UTC, plan <Em>{s.planHash.slice(0, 12)}</Em>
          </Text>
        </Inline>
      ))}
      {blocked ? (
        <SectionMessage appearance="warning" title="Someone else must approve">
          <Text>You reported this nonconformance. Separation of duties requires a different person to sign its CAPA.</Text>
        </SectionMessage>
      ) : !data.signer?.hasPin ? (
        <Stack space="space.050">
          {data.signer?.resetAt && (
            <Text>Your signing PIN was reset by {data.signer.resetByName} on {String(data.signer.resetAt).slice(0, 10)}. Set a new one to sign.</Text>
          )}
          <Text>Set a personal signing PIN once. You will enter it every time you sign. Only a salted hash is stored.</Text>
          <Inline space="space.100" alignBlock="end" shouldWrap>
            <Stack space="space.025">
              <Label labelFor="newPin">New signing PIN (6+ characters)</Label>
              <Textfield id="newPin" type="password" value={newPin.pin} onChange={(e) => setNewPin({ ...newPin, pin: e.target.value })} />
            </Stack>
            <Stack space="space.025">
              <Label labelFor="confirmPin">Repeat PIN</Label>
              <Textfield id="confirmPin" type="password" value={newPin.confirm} onChange={(e) => setNewPin({ ...newPin, confirm: e.target.value })} />
            </Stack>
            <LoadingButton
              isLoading={busy === 'pin'}
              isDisabled={Boolean(busy) || !newPin.pin || newPin.pin !== newPin.confirm}
              onClick={() => run('pin', () => invoke('setSigningPin', { pin: newPin.pin }), 'Signing PIN set. You can sign now.')}
            >
              Set PIN
            </LoadingButton>
          </Inline>
          {newPin.confirm && newPin.pin !== newPin.confirm && <Text size="small">The two PINs differ.</Text>}
          <Inline>{reject}</Inline>
        </Stack>
      ) : (
        <Stack space="space.050">
          <Text size="small">
            Signing records your name, the time, the meaning <Strong>Approved</Strong> and the SHA-256 of this exact plan. Any later change voids the
            signature.
          </Text>
          {undecided.length > 0 && (
            <SectionMessage appearance="warning" title={`Decide ${undecided.length} inspection check(s) before signing`}>
              <Text>
                Decide each one in Inspection readiness just above (Confirm pass, Mark as gap or Accept as gap): {undecided.map((r) => r.title).join('; ')}.
              </Text>
            </SectionMessage>
          )}
          <Inline space="space.100" alignBlock="end" shouldWrap>
            <Stack space="space.025">
              <Label labelFor="pin">Your signing PIN</Label>
              <Textfield id="pin" type="password" value={pin} onChange={(e) => setPin(e.target.value)} />
            </Stack>
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'approve'}
              isDisabled={Boolean(busy) || !pin || undecided.length > 0}
              onClick={() =>
                run('approve', () => invoke('approvePlan', { edits, pin }), (r) =>
                  r.needsReview ? `Your edits are saved but not signed: decide these checks again for the edited plan, then sign. ${r.needsReview.join('; ')}.` : r.status === 'approved' ? 'Plan signed and approved. Ask the agent to launch it, or press "Launch CAPA".' : `Signed (${nextNumber} of ${required}). Waiting for another person to sign.`
                )
              }
            >
              {required > 1 ? `Sign (${nextNumber} of ${required})` : 'Sign and approve'}
            </LoadingButton>
            {reject}
          </Inline>
        </Stack>
      )}
    </Stack>
  );
};

const ApprovedView = ({ capa, busy, run, isDemo, message, actions }) => {
  const p = capa.final;
  const launch = capa.launch;
  const due = Boolean(launch?.checkDate && new Date(launch.checkDate) <= new Date());
  return (
    <Stack space="space.150">
      <Text>
        Approved by <Strong>{capa.approved?.by}</Strong> on {capa.approved?.at?.slice(0, 10)}
      </Text>
      {capa.approved?.planHash && (
        <Text size="small">
          Electronically signed. Plan SHA-256 <Em>{capa.approved.planHash.slice(0, 16)}</Em>
        </Text>
      )}
      <Stack space="space.050">
        <Heading size="xsmall">Root cause</Heading>
        <Text>{p.rootCause}</Text>
        <Heading size="xsmall">Corrective action</Heading>
        <Text>{p.correctiveAction}</Text>
        <Heading size="xsmall">Preventive action</Heading>
        <Text>{p.preventiveAction}</Text>
        {p.criterion && (
          <>
            <Heading size="xsmall">Pre-registered effectiveness criterion</Heading>
            <Text size="small">{describeCriterion(p.criterion)}</Text>
          </>
        )}
      </Stack>

      {capa.status === 'approved' && (
        <Inline space="space.100" alignBlock="center">
          <LoadingButton appearance="primary" isLoading={busy === 'launch'} isDisabled={Boolean(busy)} onClick={() => run('launch', () => invoke('launchCapa'), (r) => `CAPA launched: ${r.subtasks?.map((s) => s.key).join(', ')}${r.reportError ? '. ' + r.reportError : ''}`)}>
            Launch CAPA
          </LoadingButton>
          <Text size="small">Creates sub-tasks, links similar cases and publishes the report.</Text>
          <LoadingButton appearance="subtle" isLoading={busy === 'discard'} isDisabled={Boolean(busy)} onClick={() => run('discard', () => invoke('discardDraft'), 'Approved plan rejected. Ask the agent for a new draft.')}>
            Reject plan
          </LoadingButton>
        </Inline>
      )}

      {launch && (
        <Stack space="space.050">
          <Heading size="xsmall">Launched {launch.at.slice(0, 10)}</Heading>
          <Inline space="space.100" shouldWrap alignBlock="center">
            <Text>Actions:</Text>
            {launch.subtasks.map((s) => {
              const a = (actions || []).find((x) => x.key === s.key);
              return (
                <Inline key={s.key} space="space.050" alignBlock="center">
                  <Text>
                    {s.key} ({s.kind})
                  </Text>
                  {a ? <Lozenge appearance={a.done ? 'success' : 'default'}>{a.status}</Lozenge> : null}
                </Inline>
              );
            })}
          </Inline>
          {launch.linked?.length ? <Text>Linked cases: {launch.linked.join(', ')}</Text> : null}
          {launch.reportUrl ? (
            <Link href={launch.reportUrl} openNewTab>
              Open CAPA report in Confluence
            </Link>
          ) : null}
          <Text>Effectiveness check due: {launch.checkDate}</Text>
        </Stack>
      )}

      {capa.status === 'launched' && (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <LoadingButton isLoading={busy === 'check'} isDisabled={Boolean(busy)} onClick={() => run('check', () => invoke('runCheck'), (r) => r.message)}>
              {isDemo || due ? 'Run effectiveness check now' : 'Preview effectiveness check'}
            </LoadingButton>
            <Text size="small">
              {isDemo
                ? `Demo data: runs the check scheduled for ${launch?.checkDate} now. It can close or reopen the CAPA.`
                : due
                ? `The check was due on ${launch?.checkDate}. Running it now is the real check: it can close or reopen the CAPA.`
                : `The real check runs automatically on ${launch?.checkDate}. A preview changes nothing.`}
            </Text>
          </Inline>
          <Text size="small">
            Passes only if the corrective and preventive actions are done, the same failure mode has not recurred on the same line
            {p.criterion ? `, and the window is long enough to rule out chance (at least ${p.criterion.minDays} days)` : ''}.
          </Text>
          {p.criterion && <EvidenceProgress criterion={p.criterion} statistics={(capa.checks || []).slice(-1)[0]?.statistics} />}
          {isDemo && (
            <Inline space="space.100" shouldWrap>
              <LoadingButton isLoading={busy === 'demoDone'} isDisabled={Boolean(busy)} onClick={() => run('demoDone', () => invoke('demoCompleteActions'), (r) => (r.completed.length ? `Moved ${r.completed.join(', ')} to Done. Now press "Run effectiveness check now".` : 'No action was moved: they are already done, or the workflow has no transition to Done.'))}>
                Demo: complete actions
              </LoadingButton>
              <LoadingButton isLoading={busy === 'demoRec'} isDisabled={Boolean(busy)} onClick={() => run('demoRec', () => invoke('demoRecurrence'), (r) => `Created ${r.key}: the same crack on Line 3, after the launch.`)}>
                Demo: new crack on Line 3
              </LoadingButton>
            </Inline>
          )}
          {message && (
            <SectionMessage appearance={message.appearance}>
              <Text>{message.text}</Text>
            </SectionMessage>
          )}
        </Stack>
      )}

      {capa.sopWatch && ['launched', 'effective'].includes(capa.status) && <SopWatch watch={capa.sopWatch} busy={busy} run={run} isDemo={isDemo} />}

      {(capa.checks || []).slice(-1).map((c) => (
        <SectionMessage key={c.at} appearance={VERDICT[c.verdict].appearance} title={`${VERDICT[c.verdict].title}${c.final ? '' : ' (preview)'}`}>
          <Text>
            {c.verdict === 'recurrence'
              ? `Same failure mode on the same line after launch: ${c.recurrences.join(', ')}.`
              : c.verdict === 'actions-open'
              ? `Still open: ${c.actions.filter((a) => !a.done).map((a) => `${a.key} (${a.status})`).join(', ')}.`
              : c.verdict === 'insufficient-data'
              ? `No recurrence in ${Math.round(c.statistics.observed.days)} days, but an unchanged process would show that ${pct(c.statistics.falsePass)} of the time. Check moved to ${launch?.checkDate}.`
              : `Actions done and no recurrence since launch${c.statistics ? `: an unchanged process would show this only ${pct(c.statistics.falsePass)} of the time` : ''}. The CAPA can be closed.`}{' '}
            Checked {c.at.slice(0, 10)}{c.asOf && c.asOf.slice(0, 10) !== c.at.slice(0, 10) ? ` (demo: as of ${c.asOf.slice(0, 10)})` : ''}.
          </Text>
        </SectionMessage>
      ))}
    </Stack>
  );
};

/**
 * SOP watcher: is the preventive action really in the procedure, and has anyone weakened the
 * control since? Compared with the snapshot taken at launch.
 */
const SopWatch = ({ watch, busy, run, isDemo }) => {
  const impl = watch.implemented;
  const reg = watch.regression;
  const pending = watch.implementation;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading size="xsmall">SOP watch: {watch.sopId}</Heading>
        <Lozenge appearance={reg ? 'removed' : impl ? 'success' : 'moved'}>
          {reg ? 'Control weakened' : impl ? `Implemented in v${impl.version}` : pending?.status === 'found' ? 'Change found: confirm' : 'Not implemented yet'}
        </Lozenge>
      </Inline>
      {!impl && pending?.status === 'found' ? (
        <SectionMessage appearance="information" title={`v${pending.version} may carry the preventive action`}>
          <Stack space="space.050">
            <Text size="small">
              Lines added since launch ({pending.found.length} of {pending.terms.length} terms of the preventive action: {pending.found.join(', ')}). A word match is not proof: read them and decide.
            </Text>
            {(pending.added || []).map((l, i) => (
              <Text key={i}>+ {l}</Text>
            ))}
            <Inline space="space.100">
              <LoadingButton appearance="primary" isLoading={busy === 'sopYes'} isDisabled={Boolean(busy)} onClick={() => run('sopYes', () => invoke('confirmSopImplementation', { ok: true }), (r) => r.message)}>
                Confirm: this implements it
              </LoadingButton>
              <LoadingButton appearance="subtle" isLoading={busy === 'sopNo'} isDisabled={Boolean(busy)} onClick={() => run('sopNo', () => invoke('confirmSopImplementation', { ok: false }), (r) => r.message)}>
                Not this version
              </LoadingButton>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}
      {reg ? (
        <SectionMessage appearance="error" title={`v${reg.version} weakens a control this CAPA relies on`}>
          <Stack space="space.050">
            {reg.findings.map((f, i) => (
              <Text key={i}>
                {f.after ? `"${f.before}" → "${f.after}"` : `Removed: "${f.before}"`}
              </Text>
            ))}
            <Text size="small">Compared with v{reg.referenceVersion}. The issue got a comment; the audit trail records it.</Text>
          </Stack>
        </SectionMessage>
      ) : null}
      <Text size="small">
        Snapshot v{watch.launchVersion} taken at launch · now v{watch.currentVersion}
        {impl ? ` · confirmed${impl.by ? ` by ${impl.by}` : ''}; the added text carries ${Math.round(impl.coverage * 100)}% of the preventive action's terms` : ''}
        {!impl && pending?.status === 'rejected' ? ` · v${pending.version} was rejected as implementation${pending.rejectedBy ? ` by ${pending.rejectedBy}` : ''}` : ''}
        {!impl && pending?.status === 'cosmetic' ? ` · v${pending.version} was edited without the promised change (${Math.round(pending.coverage * 100)}% of its terms)` : ''}
        {watch.checkedAt ? ` · checked ${watch.checkedAt.slice(0, 16).replace('T', ' ')}` : ''}.{' '}
        {watch.url ? (
          <Link href={watch.url} openNewTab>
            Open SOP
          </Link>
        ) : null}
      </Text>
      <Inline space="space.100" shouldWrap>
        <LoadingButton appearance="subtle" isLoading={busy === 'sop'} isDisabled={Boolean(busy)} onClick={() => run('sop', () => invoke('recheckSop'), (r) => r.message)}>
          Re-check SOP now
        </LoadingButton>
        {isDemo && !impl && pending?.status !== 'found' && (
          <LoadingButton isLoading={busy === 'sopImpl'} isDisabled={Boolean(busy)} onClick={() => run('sopImpl', () => invoke('demoImplementSop'), (r) => r.check?.message || `${r.sopId} updated.`)}>
            Demo: add the preventive action to the SOP
          </LoadingButton>
        )}
        {isDemo && impl && !reg && (
          <LoadingButton isLoading={busy === 'sopWeak'} isDisabled={Boolean(busy)} onClick={() => run('sopWeak', () => invoke('demoWeakenSop'), (r) => r.check?.message || `${r.sopId}: ${r.changed}`)}>
            Demo: relax a limit in the SOP
          </LoadingButton>
        )}
      </Inline>
    </Stack>
  );
};

const ACTOR_APPEARANCE = { ai: 'new', human: 'success', system: 'default' };

/** Shows whether the hash chain re-computes to the stored seal. */
const IntegrityBanner = ({ integrity }) => {
  if (!integrity) return null;
  if (integrity.unsealed) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Lozenge>Not sealed yet</Lozenge>
        <Text size="small">{integrity.reason}</Text>
      </Inline>
    );
  }
  const witness = integrity.witness;
  if (witness?.status === 'mismatch') {
    return (
      <SectionMessage appearance="error" title="Audit trail does not match the Jira issue history">
        <Text>{witness.detail}</Text>
      </SectionMessage>
    );
  }
  if (!integrity.ok) {
    return (
      <SectionMessage appearance="error" title="Audit trail integrity check failed">
        <Text>{integrity.reason} Events from number {integrity.brokenAt + 1} on cannot be trusted. Ask your Jira admin to run Verify all records in CAPA Copilot setup.</Text>
      </SectionMessage>
    );
  }
  return (
    <Inline space="space.100" alignBlock="center">
      <Lozenge appearance="success">Chain verified</Lozenge>
      <Tooltip content={`SHA-256 head: ${integrity.head?.hash || '-'}`}>
        <Text size="small">
          {integrity.length} events, SHA-256 linked. Head <Em>{(integrity.head?.hash || '').slice(0, 12)}</Em>
          {witness?.status === 'ok' ? `. ${witness.detail}` : ''}
        </Text>
      </Tooltip>
    </Inline>
  );
};

const AuditTab = ({ audit, integrity }) => (
  <Stack space="space.100">
    <Box paddingBlockStart="space.100">
      <IntegrityBanner integrity={integrity} />
    </Box>
    <AuditTable audit={audit} />
  </Stack>
);

const AuditTable = ({ audit }) =>
  audit.length ? (
    <DynamicTable
      head={{ cells: [{ key: 't', content: 'When (UTC)' }, { key: 'a', content: 'Who' }, { key: 'e', content: 'What' }] }}
      rows={[...audit].reverse().map((a, i) => ({
        key: String(i),
        cells: [
          { key: 't', content: <Text size="small">{a.at.replace('T', ' ').slice(0, 16)}</Text> },
          {
            key: 'a',
            content: (
              <Stack space="space.025">
                <Lozenge appearance={ACTOR_APPEARANCE[a.actorType]}>{a.actorType === 'ai' ? 'AI' : a.actorType}</Lozenge>
                <Text size="small">{a.actorName}</Text>
              </Stack>
            ),
          },
          {
            key: 'e',
            content: (
              <Stack space="space.025">
                <Text><Strong>{a.event}</Strong></Text>
                {a.detail ? <Text size="small">{a.detail}</Text> : null}
              </Stack>
            ),
          },
        ],
      }))}
    />
  ) : (
    <Box paddingBlockStart="space.100">
      <Text>No events yet. Every AI proposal, human edit, approval and launch is recorded here.</Text>
    </Box>
  );

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
