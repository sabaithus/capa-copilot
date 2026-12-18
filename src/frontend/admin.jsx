/**
 * CAPA Copilot setup page (Jira admin page, UI Kit).
 * Choose the Jira project and the Confluence SOP space, load or remove demo data.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, Checkbox, Em, Heading, Inline, Label, Link, List, ListItem, LoadingButton, Select, SectionMessage, Spinner, Stack, Strong, Text, Textfield, Lozenge, UserPicker,
} from '@forge/react';
import { DEMO_BATCHES } from '../lib/demo-batches';
import { invoke } from '@forge/bridge';
import { AGENT_NAME } from '../lib/brand';

const App = () => {
  const [data, setData] = useState(null);
  const [project, setProject] = useState(null);
  const [space, setSpace] = useState(null);
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);

  const load = async () => {
    try {
      const d = await invoke('getAdminData');
      setData(d);
      const p = d.projects.find((x) => x.key === d.config.projectKey);
      const s = d.spaces.find((x) => x.key === d.config.spaceKey);
      if (p) setProject({ label: `${p.name} (${p.key})`, value: p.key });
      if (s) setSpace({ label: `${s.name} (${s.key})`, value: s.id, key: s.key });
      setSignoff((prev) => prev || d.signoff);
      setPolicy((prev) => prev || Object.fromEntries(['windowDays', 'escalationWindowDays', 'highAt', 'mediumAt'].map((k) => [k, String(d.riskPolicy[k])])));
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message || String(e) });
    }
  };
  useEffect(() => {
    load();
  }, []);

  const payload = () => ({ projectKey: project?.value, spaceId: space?.value, spaceKey: space?.key });
  const [progress, setProgress] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [merge, setMerge] = useState({ from: null, to: '' });
  const [ledger, setLedger] = useState(null);
  const [signoff, setSignoff] = useState(null);
  const [pinUser, setPinUser] = useState(null);

  /** Index history with AI: small batches until nothing is left. */
  const indexHistory = async () => {
    let total = 0;
    for (let i = 0; i < 30; i += 1) {
      const r = await invoke('backfillAttributes');
      total += r.processed;
      setProgress(`Indexed ${total} nonconformances, ${r.remaining} left…`);
      if (!r.remaining || (!r.processed && r.failed)) {
        setProgress(null);
        return { ...r, total };
      }
    }
    setProgress(null);
    return { total, remaining: 'some' };
  };

  /** Demo data is created in four short steps so no backend call approaches the time limit. */
  const loadDemo = async () => {
    const steps = [
      ['Creating SOP pages…', { step: 'start', ...payload() }],
      ...DEMO_BATCHES.map((_, i) => [`Creating past nonconformances (${i + 1}/${DEMO_BATCHES.length})…`, { step: 'cases', batch: i }]),
      ['Creating process change records (1/2)…', { step: 'events', batch: 0 }],
      ['Creating process change records (2/2)…', { step: 'events', batch: 1 }],
      ['Creating the new nonconformance…', { step: 'finish' }],
    ];
    let last;
    for (const [label, body] of steps) {
      setProgress(label);
      last = await invoke('loadDemoStep', body);
    }
    setProgress(null);
    return last;
  };

  const run = async (name, fn, toText) => {
    setBusy(name);
    setMessage(null);
    try {
      const result = await fn();
      const text = toText(result);
      setMessage(text ? { appearance: 'success', text } : null);
      await load();
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message || String(e) });
      setProgress(null);
    } finally {
      setBusy(null);
    }
  };

  if (!data && !message) return <Spinner size="large" />;

  const demo = data?.config?.demo;
  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Text>
          CAPA Copilot helps quality engineers run Corrective and Preventive Action on manufacturing nonconformances, using past cases in Jira and SOPs
          in Confluence. The AI proposes, a human approves, and every step is recorded.
        </Text>
      </Stack>

      {message && (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}

      {data && (
        <Stack space="space.150">
          <Heading size="medium">1. Where your quality data lives</Heading>
          <Label labelFor="project">Jira project for nonconformances</Label>
          <Select
            inputId="project"
            options={data.projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }))}
            value={project}
            onChange={setProject}
            placeholder="Choose a project"
          />
          <Label labelFor="space">Confluence space with SOPs (CAPA reports are published here too)</Label>
          {data.spaceError ? (
            <SectionMessage appearance="warning">
              <Text>{data.spaceError}</Text>
            </SectionMessage>
          ) : (
            <Select
              inputId="space"
              options={data.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id, key: s.key }))}
              value={space}
              onChange={setSpace}
              placeholder="Choose a space"
            />
          )}
          <Inline>
            <LoadingButton isLoading={busy === 'save'} isDisabled={!project || Boolean(busy)} onClick={() => run('save', () => invoke('saveConfig', payload()), () => 'Settings saved.')}>
              Save settings
            </LoadingButton>
          </Inline>
          <Heading size="small">Process change records</Heading>
          <Text>
            What changed before a defect is tested against records of maintenance, mold changes, material lot changes and outages. Record them from the issue panel ("Record a process change") with the date they happened; they are ordinary Jira issues labelled process-change.
          </Text>
          {data.changeRecords?.length ? (
            <List type="unordered">
              {data.changeRecords.map((r) => (
                <ListItem key={r.line}>
                  {r.line}: {r.records} record(s){r.typed < r.records ? `, ${r.records - r.typed} without a type (not tested)` : ''}
                </ListItem>
              ))}
            </List>
          ) : (
            <Text>
              <Em>No process change records in this project yet.</Em>
            </Text>
          )}
        </Stack>
      )}

      {data && (
        <Stack space="space.150">
          <Heading size="medium">2. Demo data</Heading>
          {demo ? (
            <Stack space="space.100">
              <SectionMessage appearance="success" title="Demo data is loaded">
                <Text>
                  {demo.issues.length - (demo.events || []).length} nonconformances{(demo.events || []).length ? `, ${demo.events.length} process change records` : ''} in {data.config.projectKey} and {demo.pages.length} SOP pages. Start the demo here:{' '}
                  <Link href={`${data.siteUrl}/browse/${demo.newIssueKey}`} openNewTab>
                    {demo.newIssueKey}
                  </Link>
                </Text>
              </SectionMessage>
              <Text>
                <Strong>Try it:</Strong>
              </Text>
              <List type="ordered">
                <ListItem>Open {demo.newIssueKey}: read the automatic triage comment, then the CAPA Copilot panel (trend, what changed before the defect, similar cases).</ListItem>
                <ListItem>Open Rovo chat, choose the {AGENT_NAME} agent and ask "Help me run a CAPA for this issue". When it offers to save the draft, say yes.</ListItem>
                <ListItem>In the panel's CAPA plan tab: read the plan, press Confirm pass or Mark as gap on each inspection check, set your signing PIN once, then Sign and approve.</ListItem>
                <ListItem>Press "Launch CAPA" (or ask the agent to launch it): sub-tasks, linked cases and a Confluence report are created.</ListItem>
                <ListItem>
                  Close the loop: press "Demo: complete actions", then "Run effectiveness check now" for a passing check. Or press "Demo: new crack on Line 3" first:
                  the CAPA is reopened and the agent investigates again.
                </ListItem>
                <ListItem>Open the project's "CAPA overview" page for KPIs and failure hotspots.</ListItem>
              </List>
              <Inline>
                <LoadingButton appearance="danger" isLoading={busy === 'remove'} isDisabled={Boolean(busy)} onClick={() => run('remove', () => invoke('removeDemo'), (r) => `Removed ${r.deleted} issues and ${r.pagesDeleted} pages.`)}>
                  Remove demo data
                </LoadingButton>
              </Inline>
            </Stack>
          ) : (
            <Stack space="space.100">
              <Text>
                Creates 22 realistic nonconformances and 16 process change records from a medical device molding plant (labelled nevertwice-demo) in the chosen project and 3 SOP pages in the
                chosen space. Takes about 20 seconds. Can be removed with one click (CAPA reports created during the demo are removed too).
              </Text>
              <Inline space="space.100" alignBlock="center">
                <LoadingButton
                  appearance="primary"
                  isLoading={busy === 'demo'}
                  isDisabled={!project || !space || Boolean(busy)}
                  onClick={() =>
                    run('demo', loadDemo, (r) => `Created ${r.issues} issues and ${r.pages} SOP pages. Open ${r.newIssueKey} to start.${r.pageError ? ' ' + r.pageError : ''}`)
                  }
                >
                  Load demo data
                </LoadingButton>
                {progress ? <Text>{progress}</Text> : null}
                {!progress && (!project || !space) ? <Text size="small">Choose a Jira project and a Confluence space in step 1 first.</Text> : null}
              </Inline>
            </Stack>
          )}
        </Stack>
      )}

      {data && (
        <Stack space="space.150">
          <Heading size="medium">3. Failure-mode taxonomy</Heading>
          <Text>
            Built from your own reports: CAPA Copilot extracts the failure mode and the part from each nonconformance with an Atlassian-hosted
            model and merges names that mean the same thing. Nothing is predefined.
          </Text>
          <Inline space="space.050" shouldWrap>
            {Object.entries(data.taxonomy?.failureModes || {})
              .sort((a, b) => b[1] - a[1])
              .slice(0, 40)
              .map(([name, n]) => (
                <Lozenge key={name}>{`${name} · ${n}`}</Lozenge>
              ))}
            {!Object.keys(data.taxonomy?.failureModes || {}).length && <Text>Empty: index your history or load the demo data.</Text>}
          </Inline>
          <Inline space="space.100" alignBlock="center">
            <LoadingButton isLoading={busy === 'index'} isDisabled={!data.config?.projectKey || Boolean(busy)} onClick={() => run('index', indexHistory, (r) => `Indexed ${r.total} nonconformances.${r.failed ? ' The AI model was not available for some; matching falls back to text for them.' : ''}`)}>
              Index history with AI
            </LoadingButton>
            {busy === 'index' && progress ? <Text>{progress}</Text> : null}
          </Inline>
          {Object.keys(data.taxonomy?.failureModes || {}).length > 1 && (
            <Inline space="space.100" alignBlock="end" shouldWrap>
              <Stack space="space.050">
                <Label labelFor="mergeFrom">Merge failure mode</Label>
                <Select
                  inputId="mergeFrom"
                  options={Object.keys(data.taxonomy.failureModes).map((n) => ({ label: n, value: n }))}
                  value={merge.from}
                  onChange={(v) => setMerge({ ...merge, from: v })}
                />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="mergeTo">into</Label>
                <Textfield id="mergeTo" value={merge.to} onChange={(e) => setMerge({ ...merge, to: e.target.value })} />
              </Stack>
              <LoadingButton isLoading={busy === 'merge'} isDisabled={!merge.from || !merge.to || Boolean(busy)} onClick={() => run('merge', () => invoke('mergeFailureModes', { from: merge.from.value, to: merge.to }), () => 'Failure modes merged.')}>
                Merge
              </LoadingButton>
            </Inline>
          )}
        </Stack>
      )}

      {data && policy && (
        <Stack space="space.150">
          <Heading size="medium">4. Risk policy</Heading>
          <Text>Risk = severity (1-3) × recurrence (1-3). Set the windows and the thresholds your quality manual uses.</Text>
          <Inline space="space.200" shouldWrap>
            {[
              ['windowDays', 'Recurrence window (days)'],
              ['escalationWindowDays', 'Escalation window (days)'],
              ['highAt', 'High risk at score ≥'],
              ['mediumAt', 'Medium risk at score ≥'],
            ].map(([k, label]) => (
              <Stack key={k} space="space.050">
                <Label labelFor={k}>{label}</Label>
                <Textfield id={k} type="number" value={policy[k]} onChange={(e) => setPolicy({ ...policy, [k]: e.target.value })} />
              </Stack>
            ))}
          </Inline>
          <Inline>
            <LoadingButton isLoading={busy === 'policy'} isDisabled={Boolean(busy)} onClick={() => run('policy', () => invoke('saveRiskPolicy', policy), () => 'Risk policy saved. It applies to every analysis from now on.')}>
              Save risk policy
            </LoadingButton>
          </Inline>
        </Stack>
      )}

      {data && signoff && (
        <Stack space="space.150">
          <Heading size="medium">5. Electronic sign-off</Heading>
          <Text>
            Approvers sign with a personal PIN. Each signature records name, time and meaning, and is bound to the SHA-256 of the plan, so any later
            change voids it.
          </Text>
          <Inline space="space.200" alignBlock="end" shouldWrap>
            <Stack space="space.050">
              <Label labelFor="required">Signatures needed to approve</Label>
              <Select
                inputId="required"
                options={[1, 2, 3].map((n) => ({ label: n === 1 ? '1 person' : `${n} different people`, value: n }))}
                value={{ label: signoff.requiredSignatures === 1 ? '1 person' : `${signoff.requiredSignatures} different people`, value: signoff.requiredSignatures }}
                onChange={(o) => setSignoff({ ...signoff, requiredSignatures: o.value })}
              />
            </Stack>
            <Checkbox
              label="The person who reported a nonconformance cannot approve its CAPA"
              isChecked={signoff.separateFromReporter}
              onChange={(e) => setSignoff({ ...signoff, separateFromReporter: e.target.checked })}
            />
          </Inline>
          <Inline>
            <LoadingButton isLoading={busy === 'signoff'} isDisabled={Boolean(busy)} onClick={() => run('signoff', () => invoke('saveSignoffPolicy', signoff), () => 'Sign-off policy saved.')}>
              Save sign-off policy
            </LoadingButton>
          </Inline>
          <Text>
            <Strong>Forgotten or locked PIN.</Strong> Reset it here; the person sets a new PIN before signing again and is told who reset it.
            Signatures already made stay valid.
          </Text>
          <Inline space="space.100" alignBlock="end" shouldWrap>
            <UserPicker
              label="Person whose signing PIN to reset"
              name="pinUser"
              placeholder="Find a person"
              onChange={(u) => setPinUser(Array.isArray(u) ? u[0] || null : u || null)}
            />
            <LoadingButton
              isLoading={busy === 'resetPin'}
              isDisabled={Boolean(busy) || !pinUser?.id}
              onClick={() => run('resetPin', () => invoke('resetSigningPin', { accountId: pinUser.id }), () => `Signing PIN of ${pinUser?.name || 'that person'} reset. They set a new one in the CAPA Copilot panel before signing.`)}
            >
              Reset signing PIN
            </LoadingButton>
          </Inline>
        </Stack>
      )}

      {data && (
        <Stack space="space.150">
          <Heading size="medium">6. Audit trail integrity</Heading>
          <Text>
            Every audit event is linked to the one before it by a SHA-256 hash chain. Once a day all chains are sealed into one Merkle root, chained to
            the day before. Verifying re-computes everything, so a changed, reordered or deleted event shows up here.
          </Text>
          <Inline space="space.100">
            <LoadingButton isLoading={busy === 'verify'} isDisabled={Boolean(busy)} onClick={() => run('verify', async () => setLedger(await invoke('verifyLedger', {})), () => null)}>
              Verify all records
            </LoadingButton>
            <LoadingButton appearance="subtle" isLoading={busy === 'seal'} isDisabled={Boolean(busy)} onClick={() => run('seal', async () => setLedger(await invoke('verifyLedger', { sealNow: true })), () => null)}>
              Seal today and verify
            </LoadingButton>
          </Inline>
          {ledger && (
            <SectionMessage appearance={ledger.ok ? 'success' : 'error'} title={ledger.ok ? 'All records verified' : 'Integrity problem found'}>
              <Text>
                {ledger.records} CAPA records, {ledger.events} events. Daily seals: {ledger.seals.count}
                {ledger.seals.last ? `, last ${ledger.seals.last.date} (root ${ledger.seals.last.root.slice(0, 16)}…, ${ledger.seals.last.count} records)` : ', none yet'}.
              </Text>
              {ledger.broken.map((b) => (
                <Text key={b.issueKey}>
                  <Strong>{b.issueKey}</Strong>: {b.reason}
                </Text>
              ))}
              {!ledger.seals.ok && <Text>Daily seals: {ledger.seals.reason}</Text>}
              {ledger.missing.length > 0 && <Text>Sealed records that are now missing with no removal record: {ledger.missing.join(', ')}</Text>}
              {ledger.removed.length > 0 && <Text>Removed with a recorded reason: {ledger.removed.join(', ')}</Text>}
              {ledger.unsealed?.length > 0 && <Text>Recorded before the ledger, sealed by "Seal today and verify": {ledger.unsealed.join(', ')}</Text>}
            </SectionMessage>
          )}
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
