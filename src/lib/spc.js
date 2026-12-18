/**
 * Trend detection on rare events: is the same problem on the same line coming back faster?
 *
 * Rare defects give too few counts per week for a p- or c-chart, so the chart is on the time
 * between events (a "t-chart"):
 *   - Times between events are roughly exponential; Y = t^(1/3.6) makes them close to normal
 *     (Nelson's transformation), so an individuals / moving-range chart applies.
 *   - Limits: mean(Y) +- 2.66 x mean moving range (I-MR). Below the lower limit = events came
 *     much faster than usual.
 *   - Western Electric / Nelson rules 1 (beyond a limit), 2 (8 in a row on one side) and
 *     5 (2 of 3 beyond 2 sigma on one side).
 *   - EWMA (lambda 0.2, L 2.7) for small sustained shifts.
 *   - Laplace trend test on the event times for a rising rate over the whole history.
 * Fewer than 8 intervals: no limits, "insufficient data".
 */

export const SPC_POLICY = { minIntervals: 8, power: 1 / 3.6, ewmaLambda: 0.2, ewmaL: 2.7, laplaceAlpha: 0.05 };

const DAY_MS = 86400000;
const D2 = 1.128; // bias constant for a moving range of 2

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 on erf, error < 1.5e-7). */
export function normalCdf(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Sorted event dates -> intervals in days (zero intervals become half a day: same-day events). */
export function intervalsFrom(dates) {
  const ts = dates.map((d) => new Date(d).getTime()).filter(Number.isFinite).sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < ts.length; i++) out.push({ at: new Date(ts[i]).toISOString(), days: Math.max(0.5, (ts[i] - ts[i - 1]) / DAY_MS) });
  return out;
}

/** I-MR limits on transformed intervals. */
export function tChartLimits(days, policy = SPC_POLICY) {
  const y = days.map((d) => Math.pow(d, policy.power));
  const center = mean(y);
  const mrs = y.slice(1).map((v, i) => Math.abs(v - y[i]));
  const mrBar = mean(mrs);
  const sigma = mrBar / D2;
  const back = (v) => (v > 0 ? Math.pow(v, 1 / policy.power) : 0);
  return {
    center,
    sigma,
    lcl: center - 2.66 * mrBar,
    ucl: center + 2.66 * mrBar,
    centerDays: back(center),
    lclDays: back(center - 2.66 * mrBar),
    uclDays: back(center + 2.66 * mrBar),
  };
}

/** Rule violations for each point, given limits. "low" = events coming faster. */
export function ruleSignals(y, limits) {
  const { center, sigma, lcl, ucl } = limits;
  const signals = y.map(() => []);
  y.forEach((v, i) => {
    if (v < lcl) signals[i].push({ rule: 1, side: 'low', text: 'interval far shorter than usual' });
    if (v > ucl) signals[i].push({ rule: 1, side: 'high', text: 'interval far longer than usual' });
    if (i >= 7) {
      const run = y.slice(i - 7, i + 1);
      if (run.every((w) => w < center)) signals[i].push({ rule: 2, side: 'low', text: '8 intervals in a row shorter than average' });
      if (run.every((w) => w > center)) signals[i].push({ rule: 2, side: 'high', text: '8 intervals in a row longer than average' });
    }
    if (i >= 2) {
      const last3 = y.slice(i - 2, i + 1);
      if (last3.filter((w) => w < center - 2 * sigma).length >= 2 && v < center - 2 * sigma) signals[i].push({ rule: 5, side: 'low', text: '2 of 3 intervals beyond 2 sigma (shorter)' });
      if (last3.filter((w) => w > center + 2 * sigma).length >= 2 && v > center + 2 * sigma) signals[i].push({ rule: 5, side: 'high', text: '2 of 3 intervals beyond 2 sigma (longer)' });
    }
  });
  return signals;
}

/** EWMA of transformed intervals with exact (time-varying) limits. */
export function ewma(y, limits, policy = SPC_POLICY) {
  const { ewmaLambda: lam, ewmaL: L } = policy;
  let z = limits.center;
  return y.map((v, i) => {
    z = lam * v + (1 - lam) * z;
    const width = L * limits.sigma * Math.sqrt((lam / (2 - lam)) * (1 - Math.pow(1 - lam, 2 * (i + 1))));
    return { z, lower: limits.center - width, upper: limits.center + width, low: z < limits.center - width };
  });
}

/**
 * Laplace test for a trend in event times observed over [start, end]. U > 0 means events
 * cluster late (rate rising). Returns the one-sided p-value for a rising rate.
 */
export function laplaceTest(dates, start, end, { endsAtEvent = false } = {}) {
  const s = new Date(start).getTime();
  let T = (new Date(end).getTime() - s) / DAY_MS;
  let t = dates.map((d) => (new Date(d).getTime() - s) / DAY_MS).filter((x) => x > 0 && x <= T); // an event at the start defines the start, it is not data
  if (endsAtEvent && t.length) {
    // Observation stopped at an event (triage runs when the newest case arrives): condition on
    // its time, T = t_n, and test the other n - 1 events. Counting the last one as data at the
    // very end of the interval pushes the test toward "rising".
    T = Math.max(...t);
    t = t.filter((x) => x < T);
  }
  const n = t.length;
  if (n < 3 || T <= 0) return null;
  const u = (mean(t) - T / 2) / (T * Math.sqrt(1 / (12 * n)));
  return { u, n, pRising: 1 - normalCdf(u) };
}

/**
 * Full trend analysis. Limits for each point use only the intervals before it (no look-ahead),
 * which is also what the backtest reports: the first date a rule would have fired.
 */
export function analyzeTrend(dates, { now = new Date(), historyFrom = null, policy = SPC_POLICY } = {}) {
  const intervals = intervalsFrom(dates);
  const sorted = dates.map((d) => new Date(d).toISOString()).sort();
  // The trend is computed when the newest case arrives, so the interval ends at that event.
  const laplace = sorted.length ? laplaceTest(sorted, historyFrom || sorted[0], sorted[sorted.length - 1], { endsAtEvent: true }) : null;
  const rising = Boolean(laplace && laplace.pRising < policy.laplaceAlpha);

  if (intervals.length < policy.minIntervals) {
    return { status: 'insufficient-data', intervals, needed: policy.minIntervals, laplace, rising, points: [], firstSignal: null };
  }

  const y = intervals.map((x) => Math.pow(x.days, policy.power));
  // Phase I: the first minIntervals intervals set the reference; each later point is judged
  // against limits from everything before it.
  // Points that signalled are left out of later limits, so an out-of-control run cannot widen
  // the limits it is judged against.
  const excluded = new Set();
  const points = intervals.map((x, i) => {
    const ref = i < policy.minIntervals ? intervals.slice(0, policy.minIntervals) : intervals.slice(0, i).filter((_, j) => !excluded.has(j));
    const limits = tChartLimits(ref.map((r) => r.days), policy);
    const yRef = ref.map((r) => Math.pow(r.days, policy.power));
    const series = i < policy.minIntervals ? yRef : [...yRef, y[i]];
    const at = i < policy.minIntervals ? i : series.length - 1;
    const signals = ruleSignals(series, limits)[at].filter((s) => s.side === 'low');
    const ew = ewma(series, limits, policy)[at];
    if (ew.low) signals.push({ rule: 'EWMA', side: 'low', text: 'sustained drift toward shorter intervals (EWMA)' });
    if (signals.length && i >= policy.minIntervals) excluded.add(i);
    return { at: x.at, days: Math.round(x.days * 10) / 10, y: y[i], limits, signals, phase: i < policy.minIntervals ? 'reference' : 'monitoring' };
  });

  const monitored = points.filter((p) => p.phase === 'monitoring');
  // Lead time counts from the start of the latest run of signalling points (the current episode),
  // not from a signal years ago that the process recovered from.
  // An episode ends after 3 calm points in a row (run rules can skip a point inside an episode).
  let firstSignal = null;
  let calm = 0;
  for (let i = monitored.length - 1; i >= 0; i--) {
    if (monitored[i].signals.length) {
      firstSignal = monitored[i];
      calm = 0;
    } else if (firstSignal && ++calm >= 3) break;
  }
  const last = points[points.length - 1];
  return {
    status: last.signals.length ? 'signal' : rising ? 'rising' : 'stable',
    intervals,
    laplace,
    rising,
    points,
    limits: last.limits,
    firstSignal: firstSignal && { at: firstSignal.at, signals: firstSignal.signals.map((s) => s.text) },
    lastSignals: last.signals.map((s) => s.text),
  };
}

/** How much earlier the trend would have been flagged than a given date (the backtest). */
export function leadTimeDays(trend, date) {
  if (!trend?.firstSignal) return null;
  const d = (new Date(date).getTime() - new Date(trend.firstSignal.at).getTime()) / DAY_MS;
  return d > 0 ? Math.round(d) : 0;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Rows for a UI Kit LineChart: interval length per event, with the lower limit. */
export function chartRows(trend) {
  const rows = [];
  for (const p of trend.points || []) {
    const d = new Date(p.at);
    const date = `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, '0')} '${String(d.getUTCFullYear()).slice(2)}`;
    rows.push([date, p.days, 'Days between cases']);
    rows.push([date, Math.round(p.limits.lclDays * 10) / 10, 'Lower limit']);
    rows.push([date, Math.round(p.limits.centerDays * 10) / 10, 'Typical gap']);
  }
  return rows;
}
