/**
 * Thin wrappers around the Confluence Cloud REST API.
 *
 * Confluence is an optional product for this app (see app.compatibility in the
 * manifest). All callers must handle errors gracefully so the Jira panel keeps
 * working even when Confluence is unavailable.
 */
import api, { route } from '@forge/api';
import { htmlToText } from './util';
import { buildIndex, tokenize } from './retrieval';

async function call(path, options = {}, requester = api.asUser()) {
  const res = await requester.requestConfluence(path, {
    ...options,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Confluence ${res.status}: ${text.slice(0, 500)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

/** Lists team spaces for the setup page (personal spaces are skipped). */
export async function listSpaces() {
  const body = await call(route`/wiki/api/v2/spaces?limit=250&status=current`);
  return (body?.results || [])
    .filter((s) => s.type !== 'personal')
    .map((s) => ({ id: s.id, key: s.key, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Escapes a value for use inside a double-quoted CQL string. */
const cqlString = (value) => String(value).replace(/["\\]/g, ' ');

// Procedure-like page titles: "SOP-QA-014 …", "SOP 12 Molding", "WI-7 …", "Procedure: …", "Work Instruction …".
const SOP_TITLE = /\b(SOP|WI|PROC|QP|procedure|work instruction|instruction|policy)\b/i;
const SOP_ID = /\b(?:SOP|WI|PROC|QP)[-\s]?(?:[A-Z]+-)?\d+\b/i;

/**
 * Finds procedures in a space and ranks them with BM25F (title weighted over body) against
 * the nonconformance. Reads the space's pages directly (no search index lag), so a freshly
 * created or edited SOP is found at once. Each result carries the page version it was read
 * at, so a citation can be traced to the exact revision.
 */
export async function findSopsInSpace({ spaceId, query = '', limit = 3 }) {
  // Up to 300 pages (3 requests); SOP spaces are usually much smaller.
  let pages = [];
  let base = '';
  let next = route`/wiki/api/v2/spaces/${spaceId}/pages?limit=100&status=current&body-format=storage`;
  for (let i = 0; next && i < 3; i += 1) {
    const body = await call(next);
    base = body?._links?.base || base;
    pages = pages.concat(body?.results || []);
    const cursor = (body?._links?.next || '').match(/cursor=([^&]+)/)?.[1];
    next = cursor ? route`/wiki/api/v2/spaces/${spaceId}/pages?limit=100&status=current&body-format=storage&cursor=${decodeURIComponent(cursor)}` : null;
  }
  // In the configured space, prefer procedure-like titles; if none look like that, every
  // page except our own CAPA reports is treated as a procedure.
  const notReport = (p) => !/^CAPA Report /.test(p.title);
  const procedures = pages.filter((p) => SOP_TITLE.test(p.title) && notReport(p));
  const pool = (procedures.length ? procedures : pages.filter(notReport)).map((p) => ({ ...p, text: htmlToText(p.body?.storage?.value || '') }));
  const index = buildIndex(
    pool.map((p) => ({ key: p.id, summary: p.title, description: p.text })),
    { summary: 2, description: 1 }
  );
  const hits = index.search({ summary: query, description: '' });
  const byId = new Map(pool.map((p) => [p.id, p]));
  return hits.slice(0, limit).map((h) => {
    const p = byId.get(h.key);
    const words = h.matched.flatMap((m) => m.split(' '));
    // Excerpt: the sentence that contains the most matched terms.
    const sentences = p.text.split(/(?<=[.!?])\s+|\n/).filter((x) => x.trim());
    const best = sentences
      .map((x) => ({ x, n: words.filter((w) => x.toLowerCase().includes(w)).length }))
      .sort((a, b) => b.n - a.n)[0];
    return {
      id: p.id,
      title: p.title,
      url: base + (p._links?.webui || ''),
      version: p.version?.number || null,
      excerpt: (best?.n ? best.x : p.text).slice(0, 240),
      relevance: Math.round(h.similarity * 100),
      matched: h.matched,
    };
  });
}

/**
 * Fallback when no space is configured: CQL search across the site for SOP pages that
 * match any of the given keywords, or all SOP pages when nothing matches.
 */
export async function searchSops({ spaceKey, query = '', limit = 3 }) {
  const scope = spaceKey ? `space = "${cqlString(spaceKey)}" AND ` : '';
  const base = `${scope}type = page AND title ~ "SOP"`;
  const words = [...new Set(tokenize(query))].slice(0, 8).map(cqlString);

  let results = [];
  if (words.length) {
    const text = words.map((w) => `text ~ "${w}"`).join(' OR ');
    results = await runCql(`${base} AND (${text})`, limit + 2);
  }
  if (!results.length) results = await runCql(base, limit + 2);
  return results.slice(0, limit);
}

async function runCql(cql, limit) {
  const body = await call(route`/wiki/rest/api/search?cql=${cql}&limit=${limit}`);
  const baseUrl = body?._links?.base || '';
  return (body?.results || [])
    .filter((r) => r.content?.id && SOP_TITLE.test(r.content.title || r.title || ''))
    .map((r) => ({
      id: r.content.id,
      title: r.content.title || r.title,
      url: baseUrl + (r.url || r.content?._links?.webui || ''),
      excerpt: htmlToText(r.excerpt || '').replace(/@@@(end)?hl@@@/g, ''),
    }));
}

/** Returns page text (storage format converted to plain text), trimmed to maxChars. */
export async function getPageText(pageId, maxChars = 15000) {
  const body = await call(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  const text = htmlToText(body?.body?.storage?.value || '');
  return text.length > maxChars ? text.slice(0, maxChars) + ' …' : text;
}

/** A page with its version and full text (for the SOP watcher). Runs as the app from triggers. */
export async function getPage(pageId, { asApp = false } = {}) {
  const body = await call(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {}, asApp ? api.asApp() : api.asUser());
  const html = body?.body?.storage?.value || '';
  return { id: body?.id || pageId, title: body?.title || '', version: body?.version?.number || 1, html, text: htmlToText(html).slice(0, 20000), url: (body?._links?.base || '') + (body?._links?.webui || '') };
}

/** Replaces a page body (demo edits of an SOP). */
export async function updatePageHtml(pageId, html, message) {
  const page = await call(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  return call(route`/wiki/api/v2/pages/${pageId}`, {
    method: 'PUT',
    body: JSON.stringify({ id: pageId, status: 'current', title: page.title, body: { representation: 'storage', value: html }, version: { number: (page.version?.number || 1) + 1, message } }),
  });
}

/** Creates a page and returns { id, url }. */
export async function createPage({ spaceId, title, storageHtml, parentId }) {
  const body = await call(route`/wiki/api/v2/pages`, {
    method: 'POST',
    body: JSON.stringify({
      spaceId,
      status: 'current',
      title,
      ...(parentId ? { parentId } : {}),
      body: { representation: 'storage', value: storageHtml },
    }),
  });
  const base = body?._links?.base || '';
  return { id: body?.id, url: base + (body?._links?.webui || '') };
}

/** Finds a current page by exact title in a space (used to make report publishing idempotent). */
export async function findPageByTitle(spaceId, title) {
  const body = await call(route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&status=current&limit=1`);
  const page = body?.results?.[0];
  if (!page) return null;
  return { id: page.id, url: (body?._links?.base || '') + (page._links?.webui || '') };
}

/**
 * Appends storage-format HTML to the end of a page. Runs as the app when called from the
 * scheduled trigger (no user), as the user otherwise.
 */
export async function appendToPage(pageId, html, { asApp = false } = {}) {
  const requester = asApp ? api.asApp() : api.asUser();
  const page = await call(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {}, requester);
  return call(
    route`/wiki/api/v2/pages/${pageId}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        id: pageId,
        status: 'current',
        title: page.title,
        body: { representation: 'storage', value: (page.body?.storage?.value || '') + html },
        version: { number: (page.version?.number || 1) + 1, message: 'Effectiveness check result added by CAPA Copilot' },
      }),
    },
    requester
  );
}

export async function deletePage(pageId) {
  return call(route`/wiki/api/v2/pages/${pageId}`, { method: 'DELETE' });
}

/** Extracts an SOP identifier such as "SOP-QA-014" from a page title. */
export const sopIdFromTitle = (title) => {
  const m = String(title).match(SOP_ID);
  return m ? m[0].toUpperCase().replace(/\s+/, '-') : String(title);
};
