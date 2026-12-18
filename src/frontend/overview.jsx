/**
 * CAPA overview (Jira project page, UI Kit): what a quality lead checks every morning.
 * KPIs, every CAPA in the project with its status, and failure hotspots per line.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Strong, Text, Em, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { AGENT_NAME } from '../lib/brand';

const STATUS = {
  draft: { label: 'Awaiting approval', appearance: 'new' },
  approved: { label: 'Ready to launch', appearance: 'inprogress' },
  launched: { label: 'Checking effectiveness', appearance: 'inprogress' },
  effective: { label: 'Closed – no recurrence', appearance: 'success' },
  'not-effective': { label: 'Reopened – recurrence', appearance: 'removed' },
};

const card = xcss({
  backgroundColor: 'elevation.surface.raised',
  boxShadow: 'elevation.shadow.raised',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
  minWidth: '120px',
});

const Kpi = ({ label, value, tone }) => (
  <Box xcss={card}>
    <Stack space="space.050">
      <Text size="small">{label}</Text>
      <Inline alignBlock="center" space="space.100">
        <Heading size="large">{String(value)}</Heading>
        {tone && value > 0 ? <Lozenge appearance={tone}>attention</Lozenge> : null}
      </Inline>
    </Stack>
  </Box>
);

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = async () => {
    setError(null);
    try {
      setData(await invoke('getOverview'));
    } catch (e) {
      setError(e.message || String(e));
    }
  };
  useEffect(() => {
    load();
  }, []);

  if (error)
    return (
      <SectionMessage appearance="error" title="CAPA overview could not load">
        <Text>{error}</Text>
        <Button onClick={load}>Retry</Button>
      </SectionMessage>
    );
  if (!data) return <Spinner size="large" />;

  const k = data.kpis;
  const maxCount = Math.max(1, ...data.hotspots.map((h) => h.count));
  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center">
        <Text>
          Every CAPA in <Strong>{data.projectKey}</Strong>: AI-drafted, human-approved, verified for effectiveness.
        </Text>
        <Button appearance="subtle" onClick={load}>
          Refresh
        </Button>
      </Inline>

      <Inline space="space.150" shouldWrap>
        <Kpi label="Awaiting approval" value={k.awaitingApproval} tone="new" />
        <Kpi label="Ready to launch" value={k.readyToLaunch} />
        <Kpi label="Checking effectiveness" value={k.inEffectivenessCheck} />
        <Kpi label="Overdue checks" value={k.overdueChecks} tone="removed" />
        <Kpi label="Reopened (recurrence)" value={k.reopened} tone="removed" />
        <Kpi label="Closed – no recurrence" value={k.closedEffective} />
      </Inline>

      <Stack space="space.100">
        <Heading size="small">Failure hotspots, last 90 days</Heading>
        {data.hotspots.length ? (
          <DynamicTable
            head={{ cells: [{ key: 'l', content: 'Location' }, { key: 'd', content: 'Failure mode' }, { key: 'c', content: 'Cases' }, { key: 'o', content: 'Open' }] }}
            rows={data.hotspots.map((h) => ({
              key: `${h.line}-${h.defect}`,
              cells: [
                { key: 'l', content: <Text>{h.line}</Text> },
                { key: 'd', content: <Text>{h.defect}</Text> },
                {
                  key: 'c',
                  content: (
                    <Inline space="space.100" alignBlock="center">
                      <Lozenge appearance={h.count >= 3 ? 'removed' : h.count === 2 ? 'moved' : 'default'} isBold={h.count >= 3}>
                        {'■'.repeat(Math.max(1, Math.round((h.count / maxCount) * 8)))}
                      </Lozenge>
                      <Text>{String(h.count)}</Text>
                    </Inline>
                  ),
                },
                { key: 'o', content: <Text>{String(h.open)}</Text> },
              ],
            }))}
          />
        ) : (
          <Text>No nonconformances in the last 90 days{data.isQualityProject ? '' : ' (issues labelled "nonconformance")'}.</Text>
        )}
      </Stack>

      <Stack space="space.100">
        <Heading size="small">CAPAs</Heading>
        {data.capas.length ? (
          <DynamicTable
            head={{
              cells: [
                { key: 'k', content: 'Issue' },
                { key: 's', content: 'Status' },
                { key: 'r', content: 'Root cause' },
                { key: 'a', content: 'Approved by' },
                { key: 'c', content: 'Effectiveness check' },
              ],
            }}
            rows={data.capas.map((c) => ({
              key: c.key,
              cells: [
                {
                  key: 'k',
                  content: (
                    <Stack space="space.025">
                      <Link href={c.url} openNewTab>
                        {c.key}
                      </Link>
                      <Text size="small">{c.summary}</Text>
                    </Stack>
                  ),
                },
                {
                  key: 's',
                  content: (
                    <Stack space="space.025">
                      <Lozenge appearance={STATUS[c.status]?.appearance}>{STATUS[c.status]?.label || c.status}</Lozenge>
                      {c.cycle > 1 ? <Text size="small">cycle {c.cycle}</Text> : null}
                    </Stack>
                  ),
                },
                { key: 'r', content: <Text size="small">{c.rootCause || '–'}</Text> },
                { key: 'a', content: <Text size="small">{c.approvedBy || '–'}</Text> },
                {
                  key: 'c',
                  content: (
                    <Stack space="space.025">
                      <Text size="small">{c.checkDate || '–'}</Text>
                      {c.overdue ? <Lozenge appearance="removed">overdue</Lozenge> : null}
                      {c.reportUrl ? (
                        <Link href={c.reportUrl} openNewTab>
                          Report
                        </Link>
                      ) : null}
                    </Stack>
                  ),
                },
              ],
            }))}
          />
        ) : (
          <Text>
            <Em>No CAPAs yet. Open a nonconformance and ask the {AGENT_NAME} agent in Rovo: "Help me run a CAPA for this issue".</Em>
          </Text>
        )}
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
