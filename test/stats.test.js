/** Statistical effectiveness: special functions against known values, then the model. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  logGamma, betaInc, baselineFrom, baselineRate, falsePassProbability, minimumWindowDays, plugInMinimumDays,
  probabilityImproved, buildCriterion, withWindow, evaluateWindow, describeCriterion,
} from '../src/lib/stats';

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('log-gamma matches factorials and Gamma(1/2) = sqrt(pi)', () => {
  close(logGamma(1), 0, 1e-12);
  close(logGamma(5), Math.log(24), 1e-12);
  close(logGamma(0.5), 0.5 * Math.log(Math.PI), 1e-12);
  close(logGamma(10.5), Math.log(1133278.3889487855), 1e-9);
});

test('incomplete beta matches closed forms', () => {
  for (const x of [0.01, 0.3, 0.5, 0.9]) {
    close(betaInc(x, 1, 1), x, 1e-12);
    close(betaInc(x, 2.5, 1), x ** 2.5, 1e-12);
    close(betaInc(x, 1, 3.5), 1 - (1 - x) ** 3.5, 1e-12);
    close(betaInc(x, 3, 4) + betaInc(1 - x, 4, 3), 1, 1e-12);
  }
  close(betaInc(0.5, 2, 3), 0.6875, 1e-12); // 11/16
  close(betaInc(0.4, 5.5, 2.5), 0.0459996404167928, 1e-12); // mpmath reference
});

test('rule of thumb: one case every 28 days needs 84 days, not 73', () => {
  assert.equal(Math.ceil(plugInMinimumDays(1 / 28, 0.05, 1)), 84);
});

test('false-pass probability agrees with the negative binomial sum and with simulation-free integration', () => {
  const base = { events: 4, days: 120 };
  const a0 = 4.5;
  const T = 60;
  const p = base.days / (base.days + T);
  // P(N <= 2) by summing the negative-binomial pmf
  let sum = 0;
  for (let k = 0; k <= 2; k++) sum += Math.exp(logGamma(a0 + k) - logGamma(a0) - logGamma(k + 1)) * p ** a0 * (1 - p) ** k;
  close(falsePassProbability(base, T, 2), sum, 1e-10);
  close(falsePassProbability(base, T, 0), p ** a0, 1e-12);
  // The minimum window brings zero-event false pass exactly to alpha.
  close(falsePassProbability(base, minimumWindowDays(base, 0.05), 0), 0.05, 1e-10);
});

test('baseline uncertainty makes the window longer than the rule of thumb', () => {
  const base = { events: 5, days: 150 };
  const exact = minimumWindowDays(base);
  const naive = plugInMinimumDays(baselineRate(base));
  assert.ok(exact > naive);
  close(exact, 150 * (Math.pow(0.05, -1 / 5.5) - 1), 1e-9);
});

test('posterior probability of improvement matches numeric integration', () => {
  const base = { events: 5, days: 150 };
  const after = { events: 0, days: 90 };
  // P(X < Y), X ~ Gamma(0.5, 90), Y ~ Gamma(5.5, 150): integrate F_X(y) f_Y(y) with Simpson's rule.
  const gpdf = (y, a, b) => Math.exp(a * Math.log(b) + (a - 1) * Math.log(y) - b * y - logGamma(a));
  const gcdf = (x, a, b) => {
    // lower regularized gamma by series
    const z = b * x;
    let term = 1 / a, s = term;
    for (let n = 1; n < 500; n++) { term *= z / (a + n); s += term; }
    return s * Math.exp(-z + a * Math.log(z) - logGamma(a));
  };
  const N = 4000, hi = 0.25, h = hi / N;
  let integral = 0;
  for (let i = 1; i < N; i++) {
    const y = i * h;
    integral += (i % 2 ? 4 : 2) * gcdf(y, 0.5, 90) * gpdf(y, 5.5, 150);
  }
  integral *= h / 3;
  close(probabilityImproved(base, after), integral, 1e-4);
});

test('one rule: the promised minimum window is exactly where the verdict flips', () => {
  for (const events of [2, 4, 5, 7, 9]) {
    const c = buildCriterion({ events, days: 180, from: 'a', to: 'b' }, 30);
    if (!c.feasible) continue;
    assert.equal(evaluateWindow(c, { events: 0, days: c.minDays - 1 }).verdict, 'insufficient-data');
    assert.equal(evaluateWindow(c, { events: 0, days: c.minDays }).verdict, 'effective');
    // The criterion and the verdict carry no second test that could disagree.
    assert.equal(c.plugInDays, undefined);
    assert.equal(evaluateWindow(c, { events: 0, days: c.minDays }).sprt, undefined);
  }
});

test('baseline counts earlier cases inside the covered history only, never the target that started the CAPA', () => {
  const target = '2026-12-17T00:00:00Z';
  const ago = (d) => new Date(Date.parse(target) - d * 86400000).toISOString();
  const b = baselineFrom({ targetDate: target, earlierDates: [ago(9), ago(24), ago(75), ago(150), ago(400)], historyFrom: ago(150) });
  assert.equal(b.events, 4);
  close(b.days, 150, 1e-9);
  const noHistory = baselineFrom({ targetDate: target, earlierDates: [] });
  assert.equal(noHistory.events, 0);
  close(noHistory.days, 180, 1e-9);
});

test('pre-registered criterion: 30 days is flagged as too short, the minimum is enough', () => {
  const c = buildCriterion({ events: 5, days: 150, from: 'a', to: 'b' }, 30);
  assert.equal(c.windowSufficient, false);
  assert.ok(c.falsePassAtWindow > 0.3);
  assert.match(describeCriterion(c), /30 days is too short.*Needs \d+ days/);
  const ok = withWindow(c, c.minDays);
  assert.equal(ok.windowSufficient, true);
  assert.ok(ok.falsePassAtWindow <= 0.05);
});

test('verdicts: recurrence, insufficient data with the days remaining, effective', () => {
  const c = buildCriterion({ events: 5, days: 150, from: 'a', to: 'b' }, 30);
  assert.equal(evaluateWindow(c, { events: 1, days: 20 }).verdict, 'recurrence');
  const early = evaluateWindow(c, { events: 0, days: 30 });
  assert.equal(early.verdict, 'insufficient-data');
  assert.equal(early.extendTo, c.minDays);
  assert.equal(early.daysRemaining, c.minDays - 30);
  const done = evaluateWindow(c, { events: 0, days: c.minDays });
  assert.equal(done.verdict, 'effective');
  assert.ok(done.falsePass <= c.alpha);
});

test('a single past case cannot be proven fixed within a year', () => {
  const c = buildCriterion({ events: 1, days: 180, from: 'a', to: 'b' }, 30);
  assert.equal(c.feasible, false);
  assert.equal(c.weakBaseline, true);
  assert.match(describeCriterion(c), /cannot prove effectiveness/);
});

test('false "effective" rate stays at or below alpha when the baseline leaves out the triggering case', () => {
  // Stable process, one case every 30 days. Seeded LCG so the test is repeatable.
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const expo = (rate) => -Math.log(1 - rnd()) / rate;
  const rate = 1 / 30;
  let passes = 0;
  const runs = 4000;
  for (let r = 0; r < runs; r++) {
    // History: Poisson events in 180 days before the target, the target at day 180.
    const earlier = [];
    for (let t = expo(rate); t < 180; t += expo(rate)) earlier.push(new Date(Date.UTC(2026, 0, 1) + t * 86400000).toISOString());
    const target = new Date(Date.UTC(2026, 0, 1) + 180 * 86400000).toISOString();
    const c = buildCriterion(baselineFrom({ targetDate: target, earlierDates: earlier, historyFrom: new Date(Date.UTC(2026, 0, 1)).toISOString() }), 30);
    if (!c.feasible) continue;
    if (expo(rate) > c.minDays) passes++; // nothing changed, yet no recurrence within the window
  }
  assert.ok(passes / runs <= 0.05, `false-pass rate ${(passes / runs).toFixed(3)}`);
});
