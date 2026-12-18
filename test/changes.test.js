/**
 * The change analysis is a statistical test, so it is tested like one: exact pieces against
 * known values, and the whole method on simulated plants where the truth is known.
 *  - calibration: with no real link, "associated" must not appear more often than alpha allows;
 *  - power: with a real link, it must be found;
 *  - the case under investigation is never counted as evidence for the hypothesis it raised.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChanges, poissonBinomialUpper, holm, testChangeType, describeChangeType, CHANGE_POLICY } from '../src/lib/changes';

const DAY = 86400000;
const T0 = Date.UTC(2025, 0, 1);
const date = (d) => new Date(T0 + d * DAY).toISOString();

// Small deterministic PRNG (mulberry32) so the simulations are reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, n, lo, hi) => Array.from({ length: n }, () => lo + Math.floor(r() * (hi - lo + 1)));

test('poisson-binomial tail equals the binomial tail when all chances are equal', () => {
  // P(X >= 3), X ~ Bin(5, 0.2) = 0.05792
  assert.ok(Math.abs(poissonBinomialUpper([0.2, 0.2, 0.2, 0.2, 0.2], 3) - 0.05792) < 1e-9);
  assert.equal(poissonBinomialUpper([0.3, 0.4], 0), 1);
  assert.ok(Math.abs(poissonBinomialUpper([0.5, 0.1], 2) - 0.05) < 1e-12);
});

test('holm adjustment', () => {
  assert.deepEqual(holm([0.01, 0.04, 0.03]).map((x) => +x.toFixed(4)), [0.03, 0.06, 0.06]);
  assert.deepEqual(holm([0.2]), [0.2]);
});

test('overlapping windows of one change type are merged into one trial', () => {
  const defectDays = new Set([105, 300]);
  const r = testChangeType({ days: [100, 103, 200], defectDays, start: 0, end: 400, windowDays: 7 });
  assert.equal(r.trials, 2); // 100 and 103 share days
  assert.equal(r.followed, 1);
});

test('the case under investigation is not evidence for the change it points at', () => {
  // One chiller service 2 days before the case, no other history linking them.
  const events = [10, 60, 110, 160, 210, 298].map((d, i) => ({ key: `E-${i}`, type: 'chiller-service', occurredOn: date(d) }));
  const defects = [30, 90, 140, 250].map(date);
  const a = analyzeChanges({ defectDates: [...defects, date(300)], events, targetDate: date(300), from: date(0) });
  const t = a.types.find((x) => x.type === 'chiller-service');
  assert.equal(t.followedByDefect, 0);
  assert.equal(t.pending, 1); // the service 2 days before the case is not a trial
  assert.notEqual(t.status, 'associated');
  assert.deepEqual(a.beforeTarget.map((b) => b.daysBefore), [2]);
  assert.equal(a.defectDays, 4); // the case itself is not in the history
});

test('too few records gives "insufficient", not a p-value', () => {
  const events = [50, 150].map((d, i) => ({ key: `E-${i}`, type: 'mold-change', occurredOn: date(d) }));
  const a = analyzeChanges({ defectDates: [52, 152, 250].map(date), events, targetDate: date(400), from: date(0) });
  assert.equal(a.types[0].status, 'insufficient');
  assert.equal(a.types[0].pValue, null);
  assert.match(describeChangeType(a.types[0]), /Too few records/);
});

/** One simulated plant: `days` of history, defects at random, 3 change types. */
function plant(r, { days = 520, defects = 14, eventsPerType = 6, link = 0, clustered = false }) {
  const types = ['chiller-service', 'dryer-service', 'mold-change'];
  const events = [];
  types.forEach((type) => pick(r, eventsPerType, 0, days - 10).forEach((d, i) => events.push({ key: `${type}-${i}`, type, occurredOn: date(d) })));
  let defectDays = clustered
    ? pick(r, Math.ceil(defects / 3), 0, days - 5).flatMap((d) => [d, d + 1 + Math.floor(r() * 3), d + 2 + Math.floor(r() * 4)])
    : pick(r, defects, 0, days - 1);
  if (link) {
    // A real link: after each chiller service, the defect follows within 1-6 days with probability `link`.
    events.filter((e) => e.type === 'chiller-service').forEach((e) => {
      if (r() < link) defectDays.push(Math.round((Date.parse(e.occurredOn) - T0) / DAY) + 1 + Math.floor(r() * 6));
    });
  }
  defectDays = defectDays.filter((d) => d < days);
  return { events, defectDates: defectDays.map(date), targetDate: date(days), from: date(0) };
}

function rate(seed, n, opts, hit) {
  const r = rng(seed);
  let k = 0;
  for (let i = 0; i < n; i++) if (hit(analyzeChanges(plant(r, opts)))) k++;
  return k / n;
}

const N_SIM = 2000;
const margin = 2 * Math.sqrt((CHANGE_POLICY.alpha * (1 - CHANGE_POLICY.alpha)) / N_SIM);

test(`calibration: no real link, random defects (${N_SIM} simulated plants)`, () => {
  const fwer = rate(1, N_SIM, {}, (a) => a.types.some((t) => t.status === 'associated'));
  console.log(`calibration: false "associated" in ${fwer} of plants`);
  assert.ok(fwer <= CHANGE_POLICY.alpha + margin, `false "associated" in ${fwer} of plants`);
});

test(`calibration: no real link, defects in bursts (${N_SIM} simulated plants)`, () => {
  const fwer = rate(2, N_SIM, { clustered: true }, (a) => a.types.some((t) => t.status === 'associated'));
  console.log(`calibration: false "associated" in ${fwer} of plants`);
  assert.ok(fwer <= CHANGE_POLICY.alpha + margin, `false "associated" in ${fwer} of plants`);
});

test('power: a real link is found', () => {
  const strong = rate(3, 500, { link: 0.8 }, (a) => a.types.find((t) => t.type === 'chiller-service')?.status === 'associated');
  const moderate = rate(4, 500, { link: 0.5 }, (a) => a.types.find((t) => t.type === 'chiller-service')?.status === 'associated');
  const many = rate(5, 500, { link: 0.5, eventsPerType: 12 }, (a) => a.types.find((t) => t.type === 'chiller-service')?.status === 'associated');
  console.log(`power: link 0.8 with 6 events ${strong}; link 0.5 with 6 events ${moderate}; link 0.5 with 12 events ${many}`);
  assert.ok(strong >= 0.6, `strong link found in only ${strong}`);
  assert.ok(many > moderate, 'more records must give more power');
});

test('"never followed" counts against a change only when chance alone would rarely give zero', async () => {
  const { analyzeChanges } = await import('../src/lib/changes');
  const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString();
  // Rare defects (chance per window small): 0 of 4 says little. Frequent defects: 0 of 12 says a lot.
  const defects = [10, 40, 75, 110, 150, 190, 230, 270, 300, 330].map(day);
  const few = analyzeChanges({ defectDates: defects, events: [20, 60, 120, 200].map((d, i) => ({ key: `E${i}`, type: 'x', occurredOn: day(d) })), targetDate: day(360), from: day(0) });
  assert.notEqual(few.types[0].status, 'no-association');
  const dense = Array.from({ length: 120 }, (_, i) => day(i * 3));
  const quiet = [1, 31, 61, 91, 121, 151, 181, 211, 241, 271, 301, 331].map((d, i) => ({ key: `Q${i}`, type: 'y', occurredOn: day(d) }));
  const many = analyzeChanges({ defectDates: dense.filter((d) => !quiet.some((q) => { const a = Date.parse(q.occurredOn), b = Date.parse(d); return b > a && b <= a + 7 * 864e5; })), events: quiet, targetDate: day(365), from: day(0) });
  assert.equal(many.types[0].followedByDefect, 0);
  assert.equal(many.types[0].status, 'no-association');
});
