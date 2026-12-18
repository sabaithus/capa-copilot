/**
 * Keeps every nonconformance annotated with structured attributes (failure mode, component,
 * location, process step), extracted once by the LLM and stored on the issue itself as the
 * `nevertwice-ai` property, so the history becomes searchable by failure mode in any industry.
 */
import { asApp, searchIssues, setIssueProperty } from './jira';
import { adfToText } from './util';
import { extractAttributes } from './llm';
import { getTaxonomy, registerAttributes, resolveAlias } from './taxonomy';
import { AI_PROPERTY, NC_LABEL, historyJql } from './capa';
import { NC_PROPERTY } from './jira';

const hasAttributes = (raw) => Boolean(raw.properties?.[AI_PROPERTY]?.failureMode || raw.properties?.[NC_PROPERTY]?.defect);

/** Extracts and stores attributes for one raw issue (mutates raw.properties). Never throws. */
export async function ensureAttributes(raw) {
  if (!raw || hasAttributes(raw)) return raw?.properties?.[AI_PROPERTY] || null;
  try {
    const tax = await getTaxonomy();
    const extracted = await extractAttributes(
      { summary: raw.fields?.summary, description: adfToText(raw.fields?.description) },
      { knownFailureModes: Object.keys(tax.failureModes), knownComponents: Object.keys(tax.components) }
    );
    if (!extracted) return null;
    const attrs = await registerAttributes(extracted);
    attrs.failureMode = resolveAlias(tax, attrs.failureMode);
    attrs.at = new Date().toISOString();
    raw.properties = { ...(raw.properties || {}), [AI_PROPERTY]: attrs };
    await setIssueProperty(asApp(), raw.key, AI_PROPERTY, attrs).catch((e) => console.warn(`Could not store attributes on ${raw.key}: ${e.message}`));
    return attrs;
  } catch (e) {
    console.warn(`Attribute extraction failed for ${raw.key}: ${e.message}`);
    return null;
  }
}

/**
 * Annotates up to `batch` history issues that have no attributes yet (admin "Index history").
 * Small batches keep each call far below the function time limit.
 */
export async function backfillAttributes(requester, projectKey, config, batch = 8) {
  const issues = await searchIssues(requester, `${historyJql(projectKey, config)} ORDER BY created DESC`, 200);
  const pending = issues.filter((i) => !hasAttributes(i) && !i.fields?.issuetype?.subtask && !(i.fields?.labels || []).some((l) => l === 'nevertwice-action' || l === 'process-change'));
  const results = await Promise.all(pending.slice(0, batch).map((i) => ensureAttributes(i)));
  return { processed: results.filter(Boolean).length, failed: results.filter((r) => !r).length, remaining: Math.max(0, pending.length - batch), total: issues.length, label: NC_LABEL };
}
