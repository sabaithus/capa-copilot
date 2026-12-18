/** Trend detection: t-chart, rules, EWMA, Laplace test, and no look-ahead in the backtest. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalCdf, intervalsFrom, tChartLimits, ruleSignals, laplaceTest, analyzeTrend, leadTimeDays, chartRows } from '../src/lib/spc';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const ago = (d) => new Date(NOW - d * 864e5).toISOString();
const close = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('normal CDF matches known values', () => {
  close(normalCdf(0), 0.5, 1e-9);
  close(normalCdf(1.959964), 0.975, 1e-6);
  close(normalCdf(-1.644854), 0.05, 1e-6);
});

test('intervals are sorted and same-day events count as half a day', () => {
  const iv = intervalsFrom([ago(0), ago(10), ago(10), ago(30)]);
  assert.deepEqual(iv.map((x) => x.days), [20, 0.5, 10]);
});

test('I-MR limits on transformed intervals follow the textbook formula', () => {
  const days = [62, 38, 71, 45, 58, 33, 63, 75];
  const y = days.map((d) => d ** (1 / 3.6));
  const mean = y.reduce((s, v) => s + v, 0) / y.length;
  const mr = y.slice(1).map((v, i) => Math.abs(v - y[i]));
  const mrBar = mr.reduce((s, v) => s + v, 0) / mr.length;
  const l = tChartLimits(days);
  close(l.center, mean, 1e-12);
  close(l.lcl, mean - 2.66 * mrBar, 1e-12);
  close(l.sigma, mrBar / 1.128, 1e-12);
  close(l.lclDays, (mean - 2.66 * mrBar) ** 3.6, 1e-9);
});

test('rules 1, 2 and 5 fire on constructed series', () => {
  const limits = { center: 0, sigma: 1, lcl: -3, ucl: 3 };
  assert.ok(ruleSignals([0, -3.5], limits)[1].some((s) => s.rule === 1 && s.side === 'low'));
  assert.ok(ruleSignals(Array(8).fill(-0.5), limits)[7].some((s) => s.rule === 2));
  assert.ok(ruleSignals([0, -2.5, -2.2], limits)[2].some((s) => s.rule === 5));
  assert.equal(ruleSignals([-2.5, 1, 1, -2.2], limits)[3].some((s) => s.rule === 5), false);
});

test('Laplace test: even spacing is neutral, late clustering is a rising rate', () => {
  const even = laplaceTest([ago(80), ago(60), ago(40), ago(20)], ago(100), ago(0));
  close(even.u, 0, 1e-9);
  const late = laplaceTest([ago(30), ago(20), ago(10), ago(5), ago(2), ago(1)], ago(365), ago(0));
  assert.ok(late.pRising < 0.001);
});

test('fewer than 8 intervals: insufficient data, no chart limits', () => {
  const t = analyzeTrend([ago(150), ago(75), ago(24), ago(9), ago(0)], { now: new Date(NOW) });
  assert.equal(t.status, 'insufficient-data');
  assert.equal(chartRows(t).length, 0);
});

test('Line 3 history: stable reference period, then the recent cluster signals', () => {
  const dates = [520, 458, 420, 349, 304, 246, 213, 150, 75, 24, 9, 0].map(ago);
  const t = analyzeTrend(dates, { now: new Date(NOW), historyFrom: ago(520) });
  assert.equal(t.status, 'signal');
  assert.ok(t.points.slice(0, 8).every((p) => p.phase === 'reference'));
  assert.deepEqual(t.lastSignals, ['2 of 3 intervals beyond 2 sigma (shorter)']);
  assert.equal(leadTimeDays(t, ago(0)), 0);
  // Randomly spaced history without a cluster stays stable.
  const calm = analyzeTrend([520, 458, 420, 349, 304, 246, 213, 150, 75, 24].map(ago), { now: new Date(NOW), historyFrom: ago(520) });
  assert.equal(calm.status, 'stable');
});

test('no look-ahead: adding later cases never changes an earlier point', () => {
  const base = [520, 458, 420, 349, 304, 246, 213, 150, 75, 24];
  const before = analyzeTrend(base.map(ago), { now: new Date(NOW) }).points;
  const after = analyzeTrend([...base, 9, 4, 1, 0].map(ago), { now: new Date(NOW) }).points;
  before.forEach((p, i) => {
    assert.equal(after[i].at, p.at);
    close(after[i].limits.lcl, p.limits.lcl, 1e-12);
    assert.deepEqual(after[i].signals, p.signals);
  });
});

test('a signal earlier than the case gives a positive lead time', () => {
  const dates = [520, 470, 415, 360, 310, 260, 210, 160, 110, 60, 24, 9, 0].map(ago);
  const t = analyzeTrend(dates, { now: new Date(NOW) });
  assert.ok(t.firstSignal);
  assert.equal(leadTimeDays(t, ago(0)), 24);
});

test('Laplace test on a stable process ending at a case: "rising" about alpha of the time, not double', () => {
  let seed = 987;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let rising = 0;
  const runs = 3000;
  for (let r = 0; r < runs; r++) {
    const days = [0];
    for (let i = 0; i < 9; i++) days.push(days[days.length - 1] + -Math.log(1 - rnd()) * 30);
    const end = days[days.length - 1];
    const dates = days.map((d) => new Date(NOW - (end - d) * 86400000).toISOString());
    const t = analyzeTrend(dates, { now: new Date(NOW), historyFrom: new Date(Date.parse(dates[0]) - 30 * 86400000).toISOString() });
    if (t.rising) rising++;
  }
  assert.ok(rising / runs < 0.07, `rising ${(rising / runs).toFixed(3)}`);
});

test('lead time counts from the current episode, not from an old burst the line recovered from', () => {
  // Old burst (cases 3 days apart, a year ago), a long calm stretch, then a new burst.
  const days = [700, 640, 580, 520, 460, 400, 340, 280, 277, 274, 271, 210, 150, 90, 30, 27, 24, 21];
  const t = analyzeTrend(days.map(ago), { now: new Date(NOW), historyFrom: ago(760) });
  const lead = leadTimeDays(t, ago(21));
  assert.ok(lead !== null && lead <= 10, `lead ${lead}`);
});
