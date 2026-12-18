/**
 * What changed before the defect (Kepner-Tregoe change analysis), tested on the plant's own
 * records instead of asserted.
 *
 * Process changes (maintenance, mold changes, material lot changes, power outages...) are Jira
 * issues labelled `process-change`, with their type and date. The question per type of change:
 * "is this defect more likely in the W days after such a change than in any W days on this line?"
 *
 * Method (all exact, no simulation, no hand-set numbers):
 *  - Only the history BEFORE the case under investigation is used. The case itself suggested the
 *    hypothesis ("the chiller was serviced two days ago"), so it cannot also count as evidence.
 *  - The unit is a change event, not a day: each event either was or was not followed by the
 *    defect within W days. Events of one type whose windows overlap are merged into one trial,
 *    so trials do not share days.
 *  - Chance level per trial: the share of all windows of the same length on this line, outside
 *    the windows after this type of change, that contain the defect. That is the line's own
 *    base rate, clustering included; no Poisson assumption.
 *  - Trials are independent with different chance levels, so the number followed by the defect
 *    has a Poisson-binomial distribution; the p-value is its exact upper tail.
 *  - Several change types are tested on one line, so p-values are Holm-adjusted for their number.
 *  - Too few trials or defects gives "not enough data" instead of a p-value.
 *  - The same test with 3 and 14 day windows is reported, so a result that depends on the
 *    window choice is visible.
 *
 * Counter-examples are kept: changes NOT followed by the defect are listed, because they say
 * what else must be true for the change to cause it.
 *
 * Each 5 Whys line that names a change type gets a status from that test: supported,
 * contradicted (the change happened at least 3 times and was never followed by the defect),
 * weak, or untestable (no records of that change).
 */
export const PROCESS_EVENT_LABEL = 'process-change';
export const CHANGE_POLICY = { windowDays: 7, alpha: 0.05, minTrials: 4, minDefects: 4, minControlWindows: 30, minEventsToContradict: 3, sensitivityWindows: [3, 14] };

const DAY_MS = 86400000;
const dayIndex = (d) => Math.floor(new Date(d).getTime() / DAY_MS);
const GENERIC = new Set(['service', 'serviced', 'change', 'changed', 'maintenance', 'other', 'event', 'after', 'before', 'with', 'from']);

/** Readable name of a change type id: "chiller-service" -> "Chiller service". */
export const changeTypeName = (id) => {
  const s = String(id || '').replace(/[-_]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Change';
};

/** Words that identify a change type in free text ("chiller" for "chiller-service"). */
export const changeTypeTerms = (id) =>
  String(id || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !GENERIC.has(w));

/**
 * Type of a process-change issue: the `eventType` stored with it, or a `change-<type>` label.
 * Issues without either are not classified (they are not guessed from free text).
 */
export function changeTypeOf(labels = [], property = {}) {
  if (property?.eventType) return String(property.eventType).toLowerCase();
  const label = labels.find((l) => /^change-.+/.test(l));
  return label ? label.slice('change-'.length) : null;
}

/** P(X >= k) where X is a sum of independent Bernoulli(p_i): exact, by dynamic programming. */
export function poissonBinomialUpper(ps, k) {
  if (k <= 0) return 1;
  let dist = [1];
  for (const p of ps) {
    const next = new Array(dist.length + 1).fill(0);
    dist.forEach((v, i) => {
      next[i] += v * (1 - p);
      next[i + 1] += v * p;
    });
    dist = next;
  }
  return Math.min(1, dist.slice(k).reduce((a, b) => a + b, 0));
}

/** Holm step-down adjustment; returns adjusted p-values in the input order. */
export function holm(pValues) {
  const order = pValues.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const m = pValues.length;
  const out = new Array(m);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    out[i] = running;
  });
  return out;
}

/**
 * One change type, one window length: trials, chance levels and the exact p-value.
 *   days: event day indexes of this type; defectDays: Set of defect day indexes; [start, end]: history
 */
export function testChangeType({ days, defectDays, start, end, windowDays: W, minControlWindows = CHANGE_POLICY.minControlWindows }) {
  const sorted = [...days].sort((a, b) => a - b);
  const hasDefect = (from, to) => {
    for (const d of defectDays) if (d >= from && d <= to) return true;
    return false;
  };
  // Days after any change of this type (complete or not): not part of the chance level.
  const exposed = new Set();
  sorted.forEach((d) => {
    for (let x = d + 1; x <= Math.min(end, d + W); x++) exposed.add(x);
  });
  // Trials: events whose window ended before the case; overlapping windows merged.
  const trials = [];
  sorted
    .filter((d) => d + W <= end)
    .forEach((d) => {
      const last = trials[trials.length - 1];
      if (last && d + 1 <= last.to) last.to = d + W;
      else trials.push({ from: d + 1, to: d + W });
    });
  const chanceCache = new Map();
  const chance = (L) => {
    if (chanceCache.has(L)) return chanceCache.get(L);
    let n = 0;
    let hit = 0;
    for (let s = start; s + L - 1 <= end; s++) {
      let clean = true;
      for (let x = s; x < s + L; x++) if (exposed.has(x)) { clean = false; break; }
      if (!clean) continue;
      n++;
      if (hasDefect(s, s + L - 1)) hit++;
    }
    const value = n >= minControlWindows ? { p: hit / n, windows: n } : null;
    chanceCache.set(L, value);
    return value;
  };
  const levels = trials.map((t) => chance(t.to - t.from + 1));
  if (!trials.length || levels.some((l) => !l)) return { trials: trials.length, followed: 0, expected: null, pValue: null };
  const followed = trials.filter((t) => hasDefect(t.from, t.to)).length;
  const ps = levels.map((l) => l.p);
  return {
    trials: trials.length,
    followed,
    expected: ps.reduce((a, b) => a + b, 0),
    chance: ps.reduce((a, b) => a + b, 0) / ps.length,
    pValue: poissonBinomialUpper(ps, followed),
  };
}

/**
 * Change analysis for one target defect.
 *   defectDates: dates of the same defect on the same line (the target may be included; it is
 *                never used as evidence)
 *   events: [{ key, type, occurredOn, summary }] process changes on the same line
 *   targetDate: date of the case under investigation; from: start of the records
 */
export function analyzeChanges({ defectDates = [], events = [], targetDate, from = null, policy = CHANGE_POLICY }) {
  const W = policy.windowDays;
  const target = dayIndex(targetDate);
  const end = target - 1; // the history before this case
  const all = [...defectDates, ...events.map((e) => e.occurredOn)].map(dayIndex).filter((d) => Number.isFinite(d) && d <= end);
  if (!events.length) return { status: 'no-records', windowDays: W, types: [], beforeTarget: [] };
  const start = Math.min(from ? dayIndex(from) : Infinity, ...(all.length ? all : [end]));
  const N = Math.max(0, end - start + 1);
  const defectDays = new Set(defectDates.map(dayIndex).filter((d) => d >= start && d <= end));
  const K = defectDays.size;

  const byType = new Map();
  events
    .filter((e) => e.type && dayIndex(e.occurredOn) >= start && dayIndex(e.occurredOn) <= end)
    .forEach((e) => byType.set(e.type, [...(byType.get(e.type) || []), e]));

  const types = [...byType.entries()].map(([type, list]) => {
    const days = list.map((e) => dayIndex(e.occurredOn));
    const followedBy = (e) => [...defectDays].some((d) => d > dayIndex(e.occurredOn) && d <= dayIndex(e.occurredOn) + W);
    const complete = list.filter((e) => dayIndex(e.occurredOn) + W <= end);
    const main = testChangeType({ days, defectDays, start, end, windowDays: W, minControlWindows: policy.minControlWindows });
    const enough = main.pValue !== null && main.trials >= policy.minTrials && K >= policy.minDefects;
    const sensitivity = enough
      ? policy.sensitivityWindows.map((w) => {
          const r = testChangeType({ days, defectDays, start, end, windowDays: w, minControlWindows: policy.minControlWindows });
          return { windowDays: w, followed: r.followed, trials: r.trials, pValue: r.pValue === null ? null : round(r.pValue, 4) };
        })
      : [];
    return {
      type,
      name: changeTypeName(type),
      events: complete.length,
      pending: list.length - complete.length,
      followedByDefect: complete.filter(followedBy).length,
      notFollowed: complete.filter((e) => !followedBy(e)).map((e) => e.key),
      trials: main.trials,
      trialsFollowed: main.followed,
      expected: main.expected === null ? null : round(main.expected, 2),
      chance: main.chance === undefined ? null : round(main.chance, 3),
      rawP: enough ? main.pValue : null,
      enough,
      sensitivity,
    };
  });

  // Holm adjustment over the types that could be tested on this line.
  const tested = types.filter((t) => t.enough);
  const adjusted = holm(tested.map((t) => t.rawP));
  tested.forEach((t, i) => {
    t.pValue = round(adjusted[i], 4);
    t.pRaw = round(t.rawP, 4);
  });
  types.forEach((t) => {
    if (!t.enough) t.pValue = null;
    if (t.enough && t.pValue < policy.alpha && t.trialsFollowed >= 2) t.status = 'associated';
    // "Never followed" only counts against the change when chance alone would rarely give zero:
    // 0 of 3 at a chance of 0.17 per window happens 57% of the time and says nothing.
    else if (t.followedByDefect === 0 && t.events >= policy.minEventsToContradict && t.chance !== null && Math.pow(1 - t.chance, t.trials) < policy.alpha) t.status = 'no-association';
    else if (!t.enough) t.status = 'insufficient';
    else t.status = 'inconclusive';
    t.robust = t.status === 'associated' ? t.sensitivity.every((s) => s.pValue !== null && s.pValue < policy.alpha) : null;
    t.testedTypes = tested.length;
    delete t.rawP;
    delete t.enough;
  });
  types.sort((a, b) => (a.pValue ?? 2) - (b.pValue ?? 2) || b.events - a.events);

  // Changes in the W days before this defect: the Kepner-Tregoe question, with each type's track record.
  const beforeTarget = events
    .filter((e) => dayIndex(e.occurredOn) < target && dayIndex(e.occurredOn) >= target - W)
    .map((e) => ({ key: e.key, type: e.type, name: changeTypeName(e.type), daysBefore: target - dayIndex(e.occurredOn), summary: e.summary, test: types.find((t) => t.type === e.type) || null }));

  return { status: 'ok', windowDays: W, days: N, defectDays: K, testedTypes: tested.length, types, beforeTarget };
}

/** One sentence per change type, for people and for the agent. */
export function describeChangeType(t, { defect = 'the defect', windowDays = CHANGE_POLICY.windowDays } = {}) {
  const name = t.name.toLowerCase();
  const fmt = (p) => (p < 0.001 ? '<0.001' : p);
  const counts = `Before this case, ${t.followedByDefect} of ${t.events} ${name} event(s) were followed by ${defect} within ${windowDays} days`;
  if (t.status === 'insufficient' || t.pValue === null || t.pValue === undefined) {
    if (t.status === 'no-association') return `${counts}. Never followed by it: the records do not support this change as a cause of ${defect}.`;
    return `${counts}. Too few records to test (at least ${CHANGE_POLICY.minTrials} independent events and ${CHANGE_POLICY.minDefects} earlier cases are needed).`;
  }
  const trials = t.trials !== t.events ? ` (${t.trials} independent windows)` : '';
  const test = `${counts}${trials}; expected by chance ${t.expected}. Exact test against this line's base rate, this case not counted${t.testedTypes > 1 ? `, adjusted for ${t.testedTypes} change types` : ''}: p = ${fmt(t.pValue)}.`;
  if (t.status === 'associated') {
    const robust = t.robust === false ? ` The result depends on the ${windowDays}-day window (${t.sensitivity.map((x) => `${x.windowDays} days: p = ${x.pValue === null ? 'n/a' : fmt(x.pValue)}`).join('; ')}).` : '';
    return `${test} Associated.${robust}${t.notFollowed.length ? ` Not followed by it: ${t.notFollowed.join(', ')}, so the change alone is not enough; something else must also fail.` : ''}`;
  }
  if (t.status === 'no-association') return `${test} Never followed by it, and chance alone would rarely give that: the records do not support this change as a cause of ${defect}.`;
  if (t.followedByDefect === 0) return `${test} Never followed by it, but with this few events that could be chance (${Math.round(Math.pow(1 - (t.chance || 0), t.trials) * 100)}%): not evidence either way.`;
  return `${test} Not enough evidence either way.`;
}

/** One line for the automatic triage comment: the counts and the verdict, no method text. */
export function describeChangeShort(t, { defect = 'the defect', windowDays = CHANGE_POLICY.windowDays } = {}) {
  if (!t) return 'No earlier records of this kind of change.';
  const counts = `Earlier: ${t.followedByDefect} of ${t.events} followed by ${defect} within ${windowDays} days`;
  if (t.pValue === null || t.pValue === undefined) return t.status === 'no-association' ? `${counts}; not supported as a cause.` : `${counts}; too few records to test.`;
  const verdict = { associated: 'associated', 'no-association': 'not supported as a cause', inconclusive: 'not proven' }[t.status] || 'not proven';
  return `${counts} (expected by chance ${t.expected} of ${t.events}, p = ${t.pValue < 0.001 ? '<0.001' : t.pValue}): ${verdict}${t.robust === false ? ', sensitive to the window length' : ''}.`;
}

/**
 * Status of each 5 Whys line against the change records: a line that names a change type
 * ("after the chiller service") is supported, contradicted or weak by that type's test.
 */
export function testWhys(fiveWhys, analysis) {
  const lines = String(fiveWhys || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const types = analysis?.types || [];
  return lines.map((line) => {
    const lower = line.toLowerCase();
    const hits = types.filter((t) => changeTypeTerms(t.type).some((w) => lower.includes(w)));
    if (!hits.length) return { line, status: 'untestable', reason: 'Names no recorded process change.' };
    const best = hits.find((t) => t.status === 'associated') || hits.find((t) => t.status === 'no-association') || hits[0];
    const status = { associated: 'supported', 'no-association': 'contradicted', inconclusive: 'weak', insufficient: 'weak' }[best.status];
    return { line, status, type: best.type, reason: describeChangeType(best) };
  });
}

function round(x, digits) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
