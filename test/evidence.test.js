/** Claim-level citations: numbers and terms of each claim must be in the source it cites. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { numbersIn, splitClaims, verifyClaim, verifyPlanEvidence, sourceTexts, scriptOf } from '../src/lib/evidence';

const analysis = {
  target: { key: 'QMS-50', summary: 'Cracks on catheter housing, batch 2412-B, Line 3', description: 'Reported by operator, Line 3, night shift. 12 of 480 catheter housings in batch 2412-B show cracks starting at the luer thread. Batch placed on hold. Chiller on Line 3 was serviced two days ago.' },
  similar: [
    { key: 'QMS-32', summary: 'Hairline cracks on catheter housing, batch 2410-A, Line 3', description: '14 of 500 catheter housings showed hairline cracks near the gate during final visual inspection.', rootCause: 'Mold temperature drifted to 54 C (spec 60-65 C) after chiller maintenance; parts cooled too fast and developed stress cracks. No startup verification after maintenance.' },
  ],
};
const sops = [{ sopId: 'SOP-QA-014', title: 'SOP-QA-014 Injection Molding Process Control', version: 3, content: 'Mold temperature (catheter housing) 60-65 C. Startup verification after maintenance: after any maintenance on the mold, chiller, dryer or injection unit, the technician shall verify mold temperature and resin moisture and perform a first-article inspection before releasing the line. Record in the line logbook.' }];
const sources = sourceTexts({ analysis, sops });

test('numbers are read as written, ranges give both ends', () => {
  assert.deepEqual(numbersIn('12 of 480, 60-65 C, 0.04%, batch 2412-B'), ['12', '480', '60', '65', '0.04', '2412']);
});

test('the 5 Whys are split into one claim per step', () => {
  const c = splitClaims('Why 1: Cracks at the thread [QMS-50]. -> Parts stressed [hypothesis].\nWhy 2: Mold too cold [SOP-QA-014].');
  assert.deepEqual(c, ['Why 1: Cracks at the thread [QMS-50].', 'Parts stressed [hypothesis].', 'Why 2: Mold too cold [SOP-QA-014].']);
});

test('a faithful claim is supported and quotes the matching sentence', () => {
  const r = verifyClaim('12 of 480 catheter housings in batch 2412-B show cracks at the luer thread [QMS-50].', sources);
  assert.equal(r.status, 'supported');
  assert.equal(r.quote.source, 'QMS-50');
  assert.match(r.quote.text, /12 of 480 catheter housings/);
});

test('a changed number is caught even when the words match', () => {
  const r = verifyClaim('Mold temperature drifted to 50 C after chiller maintenance [QMS-32].', sources);
  assert.equal(r.status, 'unsupported');
  assert.deepEqual(r.missingNumbers, ['50']);
  assert.match(r.reason, /50 not found in QMS-32/);
});

test('a claim the source does not make is flagged (seen live: logbook claim cited to the report)', () => {
  const r = verifyClaim('Why 4: Why was the drift not detected? -> Startup verification required by SOP-QA-014 was not performed or recorded in the logbook [QMS-50].'.split(' -> ')[1], sources);
  assert.equal(r.status, 'unsupported');
  assert.match(r.reason, /QMS-50 does not say this/);
  // The same claim cited to the SOP is backed by its requirement.
  const ok = verifyClaim('Startup verification after maintenance must be recorded in the line logbook [SOP-QA-014].', sources);
  assert.equal(ok.status, 'supported');
  assert.equal(ok.quote.version, 3);
});

test('hypotheses and uncited prose are not judged as evidence', () => {
  assert.equal(verifyClaim('Parts developed internal stress during cooling [hypothesis].', sources).status, 'hypothesis');
  assert.equal(verifyClaim('Scrap all cracked units.', sources).status, 'uncited');
  assert.equal(verifyClaim('Resin was wet [QMS-99].', sources).status, 'unsupported');
});

test('plan summary counts claims and pins the SOP versions it relied on', () => {
  const r = verifyPlanEvidence(
    {
      problemStatement: '12 of 480 housings cracked in batch 2412-B [QMS-50]',
      fiveWhys: 'Why 1: cracks at the luer thread [QMS-50]\nWhy 2: mold temperature below 60-65 C [SOP-QA-014, hypothesis]\nWhy 3: verification was skipped and not logged [QMS-50]',
      rootCause: 'No startup verification after chiller maintenance [SOP-QA-014]',
      correctiveAction: 'Verify mold temperature before restart',
      preventiveAction: 'Interlock on mold temperature',
    },
    sources
  );
  assert.equal(r.unsupported, 1);
  assert.equal(r.claims.find((c) => c.status === 'unsupported').field, 'fiveWhys');
  assert.ok(r.supported >= 3);
  assert.deepEqual(r.sourceVersions, { 'SOP-QA-014': 3 });
});

test('a claim in another language than its source is checked on its numbers and left to the reviewer, not called false', () => {
  assert.equal(scriptOf('Cracks at the luer thread'), 'latin');
  assert.equal(scriptOf('Трещины у резьбы Люэра'), 'other');
  assert.equal(scriptOf('12 / 480'), 'none');
  // Seen live: Rovo in a Russian Jira writes the plan in Russian; every claim had 0% English terms.
  const faithful = verifyClaim('В партии 2412-B обнаружено 12 из 480 корпусов катетеров с трещинами у резьбы Люэра [QMS-50].', sources);
  assert.equal(faithful.status, 'unchecked');
  assert.equal(faithful.quote.source, 'QMS-50');
  assert.match(faithful.quote.text, /12 of 480/);
  assert.match(faithful.reason, /another language/);
  const wrongNumber = verifyClaim('В партии 2412-B обнаружено 15 корпусов с трещинами [QMS-50].', sources);
  assert.equal(wrongNumber.status, 'unsupported');
  assert.match(wrongNumber.reason, /15 not found in QMS-50/);
  const plan = { problemStatement: 'В партии 2412-B обнаружено 12 корпусов с трещинами [QMS-50]. Температура формы была ниже 60-65 C [SOP-QA-014].' };
  const r = verifyPlanEvidence(plan, sources);
  assert.equal(r.claims.length, 2, 'Cyrillic sentences are split into claims too');
  assert.equal(r.unchecked, 2);
  assert.equal(r.unsupported, 0);
});

test('a claim the source only partly says is left to the reviewer with the closest sentence (seen live in 5.5.0)', () => {
  const r = verifyClaim('Mold temperature was likely below the 60-65 C spec [SOP-QA-014].', sources);
  assert.equal(r.status, 'partial');
  assert.match(r.reason, /SOP-QA-014 says only part of this/);
  assert.equal(r.quote.source, 'SOP-QA-014');
});

test('a fact backed only by an earlier case is a precedent, not proof for this case (found by the independent review)', () => {
  const r = verifyClaim('Mold temperature drifted to 54 C after chiller maintenance [QMS-32].', sources);
  assert.equal(r.status, 'precedent');
  assert.match(r.reason, /QMS-32 is an earlier case/);
  assert.equal(r.quote.source, 'QMS-32');
  // The same words cited to the case under investigation or to the SOP are evidence.
  assert.equal(verifyClaim('12 of 480 catheter housings show cracks at the luer thread [QMS-50].', sources).status, 'supported');
});

test('facts in the 5 Whys and root cause that cite nothing are listed; questions and hypotheses are not (found by the independent review)', () => {
  const plan = {
    fiveWhys: 'Why 1: Why did the parts crack? -> The mold was too cold during the night shift.\nWhy 2: Why was it cold? -> Chiller setpoint not restored [hypothesis].',
    rootCause: 'No startup verification after chiller maintenance [SOP-QA-014]',
    correctiveAction: 'Sort the batch',
  };
  const r = verifyPlanEvidence(plan, sources);
  assert.equal(r.uncited, 1);
  const u = r.claims.find((c) => c.status === 'uncited');
  assert.match(u.claim, /mold was too cold/);
  assert.match(u.reason, /cites no source/);
});
