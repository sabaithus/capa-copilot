/**
 * Statistical effectiveness of a CAPA, from the dates of nonconformances alone.
 *
 * Model: the same failure mode on the same line occurs as a Poisson process.
 *   Baseline rate before the CAPA, with a Jeffreys prior: lambda_b ~ Gamma(n0 + 1/2, T0).
 *   "Not effective" means the rate after launch is still at least rho * lambda_b.
 *
 * Seeing n1 events in T1 days under "not effective" is negative binomial (the Poisson rate
 * is averaged over the baseline posterior), so the false-pass probability of a window is
 * exact and accounts for how little history the baseline rests on:
 *   P(N <= n1) = I_p(a0, n1 + 1),  p = T0 / (T0 + rho * T1),  a0 = n0 + 1/2.
 * The CAPA is shown effective when that probability is at most alpha. No Monte Carlo.
 *
 * One rule decides, everywhere: the minimum window, the panel, the report, the agent and the
 * daily check all use this false-pass probability with the same alpha and rho. The minimum
 * window is exactly the shortest zero-event window where the verdict flips to "effective",
 * so the number promised at signature and the verdict at the check can never disagree.
 */

export const DEFAULT_EFFECTIVENESS_POLICY = {
  alpha: 0.05, // accepted chance of calling an unchanged process "effective"
  rho: 1, // rule out a rate of at least rho x the baseline (1 = "nothing changed")
  baselineDays: 180, // history used for the baseline rate
  minBaselineDays: 30, // never assume less exposure than this, even in a new project
  maxDays: 365, // longest window we would propose
  minBaselineEvents: 3, // below this the baseline is flagged as weak
};

const DAY_MS = 86400000;

// ---------- special functions ----------

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln Gamma(x) for x > 0 (Lanczos, g = 7). */
export function logGamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let s = LANCZOS[0];
  for (let i = 1; i < 9; i++) s += LANCZOS[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(s);
}

/** Continued fraction for the incomplete beta function (modified Lentz). */
function betaContinuedFraction(x, a, b) {
  const TINY = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a, b). */
export function betaInc(x, a, b) {
  if (!(a > 0 && b > 0)) throw new Error('betaInc: a and b must be positive');
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaContinuedFraction(x, a, b)) / a : 1 - (front * betaContinuedFraction(1 - x, b, a)) / b;
}

// ---------- the model ----------

/**
 * Baseline from event dates: earlier cases of the same problem on the same line within
 * `baselineDays`, over the time actually covered by the history. The target itself is left out:
 * it sits at the end of the window because it is the case that started the CAPA, and counting
 * it would overstate the rate (and so make "effective" easier than the promised alpha).
 */
export function baselineFrom({ targetDate, earlierDates = [], historyFrom = null, policy = DEFAULT_EFFECTIVENESS_POLICY }) {
  const end = new Date(targetDate).getTime();
  const lookbackStart = end - policy.baselineDays * DAY_MS;
  const floorStart = end - (policy.minBaselineDays ?? 30) * DAY_MS;
  const start = historyFrom ? Math.min(floorStart, Math.max(lookbackStart, new Date(historyFrom).getTime())) : lookbackStart;
  const days = Math.max(1, (end - start) / DAY_MS);
  const events = earlierDates.filter((d) => {
    const t = new Date(d).getTime();
    return t >= start && t < end;
  }).length;
  return { events, days: round(days, 2), from: new Date(start).toISOString(), to: new Date(end).toISOString() };
}

/** Posterior mean rate (Jeffreys) in events per day. */
export const baselineRate = ({ events, days }) => (events + 0.5) / days;

/** Probability of seeing at most n events in `days` if nothing changed (negative binomial). */
export function falsePassProbability(baseline, days, n = 0, rho = 1) {
  const a0 = baseline.events + 0.5;
  const p = baseline.days / (baseline.days + rho * days);
  return n === 0 ? Math.pow(p, a0) : betaInc(p, a0, n + 1);
}

/** Shortest window with zero events that brings the false-pass probability down to alpha. */
export function minimumWindowDays(baseline, alpha = 0.05, rho = 1) {
  const a0 = baseline.events + 0.5;
  return (baseline.days * (Math.pow(alpha, -1 / a0) - 1)) / rho;
}

/**
 * The textbook rule of thumb with the rate taken as known: ln(1/alpha) / (rho * lambda0).
 * Not used for any decision: it ignores how few cases the baseline rests on, so it is shorter
 * than minimumWindowDays. Kept for tests that show the difference.
 */
export const plugInMinimumDays = (lambda0, alpha = 0.05, rho = 1) => Math.log(1 / alpha) / (rho * lambda0);

/** Posterior probability that the rate after launch is below rho x the baseline rate (not used for the verdict). */
export function probabilityImproved(baseline, { events, days }, rho = 1) {
  if (days <= 0) return null;
  const a1 = events + 0.5;
  const a0 = baseline.events + 0.5;
  const z = (rho * days) / (rho * days + baseline.days);
  return betaInc(z, a1, a0);
}

/**
 * The pre-registered criterion, fixed in the plan and covered by the signatures. Every input
 * is stored, so anyone can recompute it.
 */
export function buildCriterion(baseline, proposedDays, policy = DEFAULT_EFFECTIVENESS_POLICY) {
  const { alpha, rho, maxDays, minBaselineEvents } = { ...DEFAULT_EFFECTIVENESS_POLICY, ...policy };
  const rate = baselineRate(baseline);
  const needed = minimumWindowDays(baseline, alpha, rho);
  const minDays = Math.ceil(needed);
  return withWindow(
    {
      model: 'poisson-gamma-jeffreys',
      alpha,
      rho,
      baseline: { events: baseline.events, days: baseline.days, from: baseline.from, to: baseline.to },
      ratePerDay: round(rate, 6),
      meanDaysBetween: round(1 / rate, 1),
      minDays,
      feasible: minDays <= maxDays,
      weakBaseline: baseline.events < minBaselineEvents,
    },
    proposedDays
  );
}

/** The same criterion with another window length (a human edit of the plan). */
export function withWindow(criterion, days) {
  const d = Number(days) || 0;
  return { ...criterion, windowDays: d, falsePassAtWindow: round(falsePassProbability(criterion.baseline, d, 0, criterion.rho), 4), windowSufficient: d >= criterion.minDays };
}

/**
 * Verdict for an observation window after launch.
 *   recurrence         at least one event: the root cause did not hold
 *   effective          no event, and the false-pass probability is at most alpha
 *   insufficient-data  no event yet, window too short; extendTo says how long in total
 */
export function evaluateWindow(criterion, { events, days }) {
  const observed = { events, days: round(Math.max(0, days), 2) };
  const falsePass = falsePassProbability(criterion.baseline, observed.days, events, criterion.rho);
  let verdict;
  if (events > 0) verdict = 'recurrence';
  else if (falsePass <= criterion.alpha) verdict = 'effective';
  else verdict = 'insufficient-data';
  return {
    verdict,
    observed,
    falsePass: round(falsePass, 4),
    extendTo: verdict === 'insufficient-data' ? criterion.minDays : null,
    daysRemaining: verdict === 'insufficient-data' ? Math.max(0, Math.ceil(criterion.minDays - observed.days)) : 0,
  };
}

/** One line for people: what the window can and cannot show. */
export function describeCriterion(c) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const base = `Baseline: ${c.baseline.events} case(s) in ${Math.round(c.baseline.days)} days (about one every ${Math.round(c.meanDaysBetween)} days).`;
  if (!c.feasible) return `${base} Zero recurrences cannot prove effectiveness within ${c.minDays > 365 ? 'a year' : `${c.minDays} days`}; add a process measure.`;
  const window = c.windowSufficient
    ? `${c.windowDays} days without recurrence is enough (false-pass ${pct(c.falsePassAtWindow)}).`
    : `${c.windowDays} days is too short: an unchanged process would pass ${pct(c.falsePassAtWindow)} of the time. Needs ${c.minDays} days.`;
  return `${base} ${window}${c.weakBaseline ? ' The baseline rests on few cases.' : ''}`;
}

function round(x, digits) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
