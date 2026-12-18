/**
 * Small, dependency-free helpers shared by the backend.
 */

// Words that carry no meaning for similarity matching.
const STOPWORDS = new Set(
  (
    'the a an and or of on in at to for with from by is are was were be been this that these those ' +
    'it its as into after before during found batch line lot issue nonconformance during per not no ' +
    'have has had during while than then there their them they our your about over under found ' +
    'new case cases part parts during final some more most very also which when where what who ' +
    'report reported operator start starting show shows placed hold shift night found detected noticed several'
  ).split(/\s+/)
);

/**
 * Turns free text into a set of normalised keywords:
 * lowercase, letters/digits only, no stopwords, naive stemming ("cracks" -> "crack").
 */
export function keywords(text) {
  const out = new Set();
  (text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/[\s-]+/)
    .forEach((raw) => {
      if (raw.length < 4 || STOPWORDS.has(raw) || /^\d+$/.test(raw)) return;
      let w = raw;
      if (w.endsWith('ies')) w = w.slice(0, -3) + 'y';
      else if (w.endsWith('ed') && w.length > 5) w = w.slice(0, -2);
      else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
      out.add(w);
    });
  return out;
}

/** Flattens an Atlassian Document Format (ADF) node tree into plain text. */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  const children = (node.content || []).map(adfToText).join(node.type === 'doc' ? '\n' : '');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? children + '\n' : children;
}

/** Builds a simple ADF document from plain text (one paragraph per line). */
export function textToAdf(text) {
  const lines = String(text || '').split('\n');
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) =>
      line.trim()
        ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
        : { type: 'paragraph', content: [] }
    ),
  };
}

/** Strips HTML (Confluence storage format) down to readable text. */
export function htmlToText(html) {
  return (html || '')
    .replace(/<\/(p|li|h[1-6]|tr|div)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Escapes text for safe insertion into Confluence storage format (XHTML). */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Date helpers working in whole days. */
export const DAY_MS = 24 * 60 * 60 * 1000;
export const daysAgo = (n) => new Date(Date.now() - n * DAY_MS);
export const addDays = (date, n) => new Date(new Date(date).getTime() + n * DAY_MS);
export const toIsoDate = (date) => new Date(date).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / DAY_MS);

/** Reads the issue key for a Rovo action: trusted context first, LLM input second. */
export function issueKeyFromAction(payload) {
  return payload?.context?.jira?.issueKey || (payload?.issueKey || '').trim().toUpperCase() || null;
}

/**
 * Extracts citation tokens such as [QMS-14], [SOP-QA-014] or [QMS-14, SOP-QA-021] from text.
 * Returns { sources: [...upper-case ids], hypotheses: count }.
 */
export function extractCitations(text) {
  const sources = new Set();
  let hypotheses = 0;
  for (const m of String(text || '').matchAll(/\[([^\]]{1,200})\]/g)) {
    m[1].split(/[,;]|\s+and\s+/).forEach((raw) => {
      const token = raw.trim().replace(/[§\s].*$/, '');
      if (!token) return;
      if (/^hypothes[ie]s$/i.test(token)) hypotheses += 1;
      else if (/^[A-Z][A-Z0-9_]*(-[A-Z0-9]+)*-\d+$/i.test(token)) sources.add(token.toUpperCase());
    });
  }
  return { sources: [...sources], hypotheses };
}

/**
 * Flags root causes that blame people instead of the process. FDA investigators and ISO 13485
 * auditors routinely reject "operator error / retrain" as a root cause: the system that allowed
 * the error is the cause.
 */
const HUMAN_ERROR = /\b(human error|operator error|operator mistake|worker error|carelessness|careless|inattention|not paying attention|forgot|negligence|retrain(ing)?|re-train(ing)?|lack of training)\b/i;
export function humanErrorWarning(text) {
  const m = String(text || '').match(HUMAN_ERROR);
  return m
    ? `"${m[0]}" blames a person, not the process. Auditors expect the systemic cause: why did the process allow this error (missing check, unclear SOP, no interlock)?`
    : null;
}

/** Reads the account id of the user who is chatting with the agent. */
export function accountIdFromAction(payload) {
  return payload?.context?.accountId || payload?.context?.principal?.accountId || null;
}
