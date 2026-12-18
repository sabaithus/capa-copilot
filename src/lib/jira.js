/**
 * Thin wrappers around the Jira Cloud REST API.
 *
 * Every function takes an `api` "requester": either `asUser()` (respects the
 * permissions of the person using the app) or `asApp()` (used only by the
 * scheduled trigger, where there is no user).
 */
import api, { route } from '@forge/api';
import { textToAdf } from './util';

export const NC_PROPERTY = 'nevertwice-nc'; // issue property with structured nonconformance data

export const asUser = () => api.asUser();
export const asApp = () => api.asApp();

/** Performs a request and throws a readable error when Jira answers with an error status. */
async function call(requester, path, options = {}) {
  const res = await requester.requestJira(path, {
    ...options,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (res.status === 204) return null;
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) {
    const err = new Error(`Jira ${res.status}: ${text.slice(0, 500)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

const safeJson = (text) => {
  try {
    return JSON.parse(text);
  } catch (e) {
    return { raw: text };
  }
};

const ISSUE_FIELDS = ['summary', 'description', 'labels', 'priority', 'status', 'created', 'resolutiondate', 'project', 'issuetype', 'parent', 'reporter'];

/** Fetches one issue with the fields CAPA Copilot needs plus our structured property. */
export async function getIssue(requester, issueKey) {
  return call(
    requester,
    route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS.join(',')}&properties=${`${NC_PROPERTY},nevertwice-ai`}`
  );
}

/**
 * Runs a JQL search page by page (enhanced search, nextPageToken) up to `limit` issues.
 * `truncated` says the project has more than that, so callers can say the history is partial.
 */
export async function searchAll(requester, jql, { limit = 1000, pageSize = 100 } = {}) {
  const issues = [];
  let nextPageToken;
  for (;;) {
    const body = await call(requester, route`/rest/api/3/search/jql`, {
      method: 'POST',
      body: JSON.stringify({ jql, maxResults: Math.min(pageSize, limit - issues.length), fields: ISSUE_FIELDS, properties: [NC_PROPERTY, 'nevertwice-ai'], ...(nextPageToken ? { nextPageToken } : {}) }),
    });
    issues.push(...(body?.issues || []));
    nextPageToken = body?.nextPageToken;
    if (!nextPageToken || body?.isLast || !(body?.issues || []).length) return { issues, truncated: false };
    if (issues.length >= limit) return { issues, truncated: true };
  }
}

/** Runs a JQL search (enhanced search endpoint) and returns the issues array. */
export async function searchIssues(requester, jql, maxResults = 100) {
  const body = await call(requester, route`/rest/api/3/search/jql`, {
    method: 'POST',
    body: JSON.stringify({ jql, maxResults, fields: ISSUE_FIELDS, properties: [NC_PROPERTY, 'nevertwice-ai'] }),
  });
  return body?.issues || [];
}

/** Reads our structured nonconformance property (null when absent). */
export async function getNcProperty(requester, issueKey) {
  try {
    const body = await call(requester, route`/rest/api/3/issue/${issueKey}/properties/${NC_PROPERTY}`);
    return body?.value || null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function setNcProperty(requester, issueKey, value) {
  return call(requester, route`/rest/api/3/issue/${issueKey}/properties/${NC_PROPERTY}`, {
    method: 'PUT',
    body: JSON.stringify(value),
  });
}

/** Writes any issue property (JSON value). */
export async function setIssueProperty(requester, issueKey, name, value) {
  return call(requester, route`/rest/api/3/issue/${issueKey}/properties/${name}`, { method: 'PUT', body: JSON.stringify(value) });
}

/** Returns the issue types available for creating issues in a project. */
export async function getCreateIssueTypes(requester, projectKey) {
  const body = await call(requester, route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`);
  return body?.issueTypes || body?.values || [];
}

/**
 * Creates an issue. Optional fields (priority, labels) are dropped and the request is
 * retried if Jira rejects them, because team-managed projects do not always expose them.
 */
export async function createIssue(requester, fields, optionalFieldNames = ['priority', 'labels']) {
  try {
    return await call(requester, route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields }) });
  } catch (e) {
    const rejected = Object.keys(e.body?.errors || {});
    const droppable = rejected.filter((name) => optionalFieldNames.includes(name));
    if (e.status === 400 && droppable.length) {
      const retry = { ...fields };
      droppable.forEach((name) => delete retry[name]);
      console.warn(`Jira refused ${droppable.join(', ')} on the new issue; created without them.`);
      const issue = await call(requester, route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields: retry }) });
      return { ...issue, droppedFields: droppable };
    }
    throw e;
  }
}

export async function deleteIssue(requester, issueKey) {
  return call(requester, route`/rest/api/3/issue/${issueKey}?deleteSubtasks=true`, { method: 'DELETE' });
}

export async function addComment(requester, issueKey, text) {
  return call(requester, route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    body: JSON.stringify({ body: textToAdf(text) }),
  });
}

/** Adds a label to an issue (used to opt an issue into CAPA analysis). */
export async function addLabel(requester, issueKey, label) {
  return call(requester, route`/rest/api/3/issue/${issueKey}`, {
    method: 'PUT',
    body: JSON.stringify({ update: { labels: [{ add: label }] } }),
  });
}

/** Links two issues with the standard "Relates" link type. Failures are non-fatal. */
export async function linkIssues(requester, fromKey, toKey) {
  try {
    await call(requester, route`/rest/api/3/issueLink`, {
      method: 'POST',
      body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key: fromKey }, outwardIssue: { key: toKey } }),
    });
    return true;
  } catch (e) {
    console.warn(`Could not link ${fromKey} -> ${toKey}: ${e.message}`);
    return false;
  }
}

/** Moves an issue to the first transition whose target status is in the "done" category. */
export async function transitionToDone(requester, issueKey) {
  try {
    const body = await call(requester, route`/rest/api/3/issue/${issueKey}/transitions`);
    const done = (body?.transitions || []).find((t) => t.to?.statusCategory?.key === 'done');
    if (!done) return false;
    await call(requester, route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ transition: { id: done.id } }),
    });
    return true;
  } catch (e) {
    console.warn(`Could not transition ${issueKey}: ${e.message}`);
    return false;
  }
}

/** Checks whether the current user may edit the issue (used to guard approval). */
export async function canEditIssue(issueKey) {
  const body = await call(asUser(), route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`);
  return Boolean(body?.permissions?.EDIT_ISSUES?.havePermission);
}

/** Checks a global permission (e.g. ADMINISTER) for the current user. */
export async function hasGlobalPermission(permission) {
  const body = await call(asUser(), route`/rest/api/3/mypermissions?permissions=${permission}`);
  return Boolean(body?.permissions?.[permission]?.havePermission);
}

export async function getMyself() {
  return call(asUser(), route`/rest/api/3/myself`);
}

export async function listProjects(requester) {
  const body = await call(requester, route`/rest/api/3/project/search?maxResults=100&orderBy=name`);
  return (body?.values || []).map((p) => ({ key: p.key, name: p.name, id: p.id, style: p.style }));
}

/** Base URL of the site, used to build browse links. */
export async function getSiteUrl(requester) {
  try {
    const body = await call(requester, route`/rest/api/3/serverInfo`);
    return body?.baseUrl || '';
  } catch (e) {
    return '';
  }
}
