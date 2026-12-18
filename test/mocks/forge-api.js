/**
 * In-memory stand-in for @forge/api: a tiny fake Jira and Confluence that understand the
 * REST calls Never Twice makes. Enough to test the workflow gates end to end.
 */
export const route = (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(values[i]) : ''), '');

export const state = {
  issues: new Map(), // key -> { key, fields, properties }
  comments: [],
  links: [],
  pages: new Map(), // id -> { id, title, spaceId, body, version }
  canEdit: true,
  isAdmin: true,
  me: { displayName: 'Dana QE', accountId: 'u1' },
  seq: 100,
  pageSeq: 1,
  calls: [],
};

export function reset() {
  state.issues.clear();
  state.pages.clear();
  state.comments = [];
  state.links = [];
  state.canEdit = true;
  state.isAdmin = true;
  state.me = { displayName: 'Dana QE', accountId: 'u1' };
  state.seq = 100;
  state.calls = [];
}

const DONE = { name: 'Done', statusCategory: { key: 'done' } };
const TODO = { name: 'To Do', statusCategory: { key: 'new' } };

export function addIssue({ key, summary, description = '', labels = [], priority = 'Medium', property = null, project = 'QMS', parent = null, subtask = false, done = false, reporter = null }) {
  state.issues.set(key, {
    key,
    fields: {
      summary,
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: description }] }] },
      labels,
      priority: { name: priority },
      status: done ? DONE : TODO,
      created: new Date().toISOString(),
      project: { key: project },
      issuetype: { id: subtask ? '2' : '1', subtask },
      parent: parent ? { key: parent } : undefined,
      reporter: reporter ? { accountId: reporter } : undefined,
    },
    properties: property ? { 'nevertwice-nc': property } : {},
    changelog: [],
  });
}

const ok = (body, status = 200) => ({ ok: true, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
const notFound = () => ({ ok: false, status: 404, text: async () => '{"errorMessages":["not found"]}' });

/** Very small JQL subset: project, labels, key != / key in, parent =, subtask exclusion. */
function runJql(jql) {
  let list = [...state.issues.values()];
  const parent = jql.match(/parent = "([^"]+)"/);
  if (parent) return list.filter((i) => i.fields.parent?.key === parent[1]);
  const keyIn = jql.match(/key in \(([^)]+)\)/);
  if (keyIn) {
    const keys = keyIn[1].split(',').map((k) => k.trim().replace(/"/g, ''));
    return list.filter((i) => keys.includes(i.key));
  }
  const project = jql.match(/project = "([^"]+)"/);
  if (project) list = list.filter((i) => i.fields.project.key === project[1]);
  const label = jql.match(/labels = "([^"]+)"/);
  if (label) list = list.filter((i) => i.fields.labels.includes(label[1]));
  const not = jql.match(/key != "([^"]+)"/);
  if (not) list = list.filter((i) => i.key !== not[1]);
  if (/subTaskIssueTypes/.test(jql)) list = list.filter((i) => !i.fields.issuetype.subtask);
  return list.reverse();
}

async function jira(path, opts = {}) {
  const method = opts.method || 'GET';
  const body = opts.body ? JSON.parse(opts.body) : null;
  state.calls.push(`${method} ${path}`);
  const [p] = path.split('?');
  let m;
  if (p === '/rest/api/3/mypermissions') {
    const perm = decodeURIComponent(path).match(/permissions=(\w+)/)[1];
    const have = perm === 'ADMINISTER' ? state.isAdmin : state.canEdit;
    return ok({ permissions: { [perm]: { havePermission: have } } });
  }
  if (p === '/rest/api/3/myself') return ok({ ...state.me });
  if (p === '/rest/api/3/project/search') return ok({ values: [{ id: '10000', key: 'QMS', name: 'Quality', style: 'next-gen' }], isLast: true });
  if (p === '/rest/api/3/serverInfo') return ok({ baseUrl: 'https://example.atlassian.net' });
  if (p === '/rest/api/3/search/jql') {
    const all = runJql(body.jql);
    const from = Number(body.nextPageToken || 0);
    const page = all.slice(from, from + body.maxResults).map((i) => structuredClone(i));
    const next = from + page.length;
    return ok({ issues: page, ...(next < all.length ? { nextPageToken: String(next) } : { isLast: true }) });
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/createmeta\/[^/]+\/issuetypes$/)))
    return ok({ issueTypes: [{ id: '1', name: 'Task', hierarchyLevel: 0 }, { id: '2', name: 'Subtask', subtask: true, hierarchyLevel: -1 }] });
  if (p === '/rest/api/3/issue' && method === 'POST') {
    const f = body.fields;
    const key = `${f.project.key}-${state.seq++}`;
    addIssue({ key, summary: f.summary, labels: f.labels || [], project: f.project.key, parent: f.parent?.key, subtask: f.issuetype.id === '2' });
    return ok({ key }, 201);
  }
  if (p === '/rest/api/3/issueLink') {
    state.links.push(body);
    return ok(undefined, 201);
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/))) {
    state.comments.push({ key: decodeURIComponent(m[1]), body });
    return ok({ id: 'c' }, 201);
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/))) {
    const issue = state.issues.get(decodeURIComponent(m[1]));
    if (method === 'GET') return ok({ transitions: [{ id: '31', to: DONE }] });
    issue.fields.status = DONE;
    return ok(undefined, 204);
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/))) {
    const issue = state.issues.get(decodeURIComponent(m[1]));
    if (method === 'PUT') {
      issue.properties[decodeURIComponent(m[2])] = body;
      return ok(undefined, 200);
    }
    const v = issue?.properties[decodeURIComponent(m[2])];
    return v ? ok({ value: v }) : notFound();
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/changelog$/))) {
    const issue = state.issues.get(decodeURIComponent(m[1]));
    return issue ? ok({ values: issue.changelog, isLast: true }) : notFound();
  }
  if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)$/))) {
    const issue = state.issues.get(decodeURIComponent(m[1]));
    if (!issue) return notFound();
    if (method === 'PUT') {
      const before = issue.fields.labels.join(' ');
      (body.update?.labels || []).forEach((op) => {
        if (op.add) issue.fields.labels.push(op.add);
        if (op.remove) issue.fields.labels = issue.fields.labels.filter((l) => l !== op.remove);
      });
      const after = issue.fields.labels.join(' ');
      if (before !== after) issue.changelog.push({ created: new Date().toISOString(), items: [{ field: 'labels', fromString: before, toString: after }] });
      return ok(undefined, 204);
    }
    if (method === 'DELETE') {
      state.issues.delete(issue.key);
      return ok(undefined, 204);
    }
    return ok(structuredClone(issue));
  }
  throw new Error(`Fake Jira: unhandled ${method} ${path}`);
}

const pageJson = (pg) => ({ id: pg.id, title: pg.title, version: { number: pg.version }, body: { storage: { value: pg.body } }, _links: { webui: `/pages/${pg.id}` } });

async function confluence(path, opts = {}) {
  const method = opts.method || 'GET';
  const body = opts.body ? JSON.parse(opts.body) : null;
  const [p, q = ''] = path.split('?');
  const params = new URLSearchParams(q);
  let m;
  if ((m = p.match(/^\/wiki\/api\/v2\/spaces\/([^/]+)\/pages$/))) {
    const results = [...state.pages.values()].filter((pg) => pg.spaceId === decodeURIComponent(m[1])).map(pageJson);
    return ok({ results, _links: { base: 'https://example.atlassian.net/wiki' } });
  }
  if (p === '/wiki/api/v2/pages' && method === 'GET') {
    const results = [...state.pages.values()].filter((pg) => pg.spaceId === params.get('space-id') && pg.title === params.get('title')).map(pageJson);
    return ok({ results, _links: { base: 'https://example.atlassian.net/wiki' } });
  }
  if (p === '/wiki/api/v2/pages' && method === 'POST') {
    if ([...state.pages.values()].some((pg) => pg.title === body.title && pg.spaceId === body.spaceId))
      return { ok: false, status: 400, text: async () => '{"message":"A page with this title already exists"}' };
    const id = String(state.pageSeq++);
    state.pages.set(id, { id, title: body.title, spaceId: body.spaceId, body: body.body.value, version: 1 });
    return ok({ ...pageJson(state.pages.get(id)), _links: { base: 'https://example.atlassian.net/wiki', webui: `/pages/${id}` } });
  }
  if ((m = p.match(/^\/wiki\/api\/v2\/pages\/([^/]+)$/))) {
    const pg = state.pages.get(decodeURIComponent(m[1]));
    if (!pg) return notFound();
    if (method === 'PUT') {
      pg.body = body.body.value;
      pg.version = body.version.number;
      return ok(pageJson(pg));
    }
    if (method === 'DELETE') {
      state.pages.delete(pg.id);
      return ok(undefined, 204);
    }
    return ok(pageJson(pg));
  }
  throw new Error(`Fake Confluence: unhandled ${method} ${path}`);
}

const requester = { requestJira: jira, requestConfluence: confluence };
const api = { asUser: () => requester, asApp: () => requester };
export default api;
