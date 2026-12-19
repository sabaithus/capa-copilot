/**
 * CAPA workflow: draft -> human approval -> launch -> effectiveness check (-> reopen).
 *
 * The approval gate is enforced HERE, in code, not in the agent prompt: launching
 * checks the stored status, which only an electronic signature in the panel can set.
 * Every write checks the current user's Jira permission on the issue.
 */
import {
  asUser, asApp, getIssue, getCreateIssueTypes, createIssue, linkIssues, addComment, getSiteUrl, canEditIssue, getMyself, searchIssues,
} from './jira';
import { searchSops, findSopsInSpace, getPageText, createPage, findPageByTitle, appendToPage, sopIdFromTitle, getPage } from './confluence';
import { pickWatchedSop, evaluateWatch, decideImplementation } from './sopwatch';
import { analyzeIssue, summarizeCase, prettyLine, isRecurrenceOf, sameProblemDates } from './capa';
import { chainEvents, headOf } from './ledger';
import { checkPin, planHash, validSignatures, dutyConflict, normalizePolicy } from './esign';
import { getConfig, getCapa, saveCapa, audit, acquireLock, releaseLock, withCapaLock, STATUS } from './store';
import { addDays, toIsoDate, escapeHtml, textToAdf, extractCitations, humanErrorWarning } from './util';
import { sourceTexts, verifyPlanEvidence } from './evidence';
import { inspectionReadiness, openReviews, GATES } from './gates';
import { baselineFrom, buildCriterion, withWindow, evaluateWindow, describeCriterion, DEFAULT_EFFECTIVENESS_POLICY } from './stats';

const AI_ACTOR = { actorType: 'ai', actorName: 'CAPA Copilot (AI)' };
const PLAN_FIELDS = ['problemStatement', 'fiveWhys', 'rootCause', 'correctiveAction', 'preventiveAction'];

/** Throws unless the current user may edit the issue. */
export async function requireEdit(issueKey, what = 'change its CAPA') {
  if (!(await canEditIssue(issueKey))) throw new Error(`You need permission to edit ${issueKey} to ${what}.`);
}

/** Finds SOPs relevant to an analysed issue. Never throws: returns { sops, error }. */
export async function findSopsFor(analysis, { extraQuery = '', withText = false } = {}) {
  try {
    const config = await getConfig();
    const t = analysis.target;
    // Query: the failure mode, the component, the process step and the report itself.
    const query = [t.failureMode, t.component, t.processStep, t.summary, String(t.description || '').slice(0, 400), extraQuery]
      .filter(Boolean)
      .join('\n');
    const sops = config.spaceId ? await findSopsInSpace({ spaceId: config.spaceId, query, limit: 3 }) : await searchSops({ query, limit: 3 });
    const enriched = await Promise.all(
      sops.map(async (s) => ({
        sopId: sopIdFromTitle(s.title),
        title: s.title,
        url: s.url,
        excerpt: s.excerpt,
        version: s.version || null,
        pageId: s.id,
        ...(withText ? { content: await getPageText(s.id).catch(() => s.excerpt) } : {}),
      }))
    );
    return { sops: enriched, error: null };
  } catch (e) {
    console.warn(`SOP search failed: ${e.message}`);
    return {
      sops: [],
      error: 'Confluence is not reachable. Open the CAPA Copilot installation link again and install it in Confluence to enable SOP search.',
    };
  }
}

/**
 * Server-side citation check: every [KEY] the agent cites must be the issue itself, one of
 * the similar cases returned by get-capa-context, or an SOP returned by find-sops.
 * A citation the agent made up is rejected before it can reach a human for approval.
 */
export function checkCitations(issueKey, draft, analysis, sops) {
  const allowed = new Set([
    issueKey,
    ...analysis.similar.map((s) => s.key),
    ...(analysis.related || []).map((s) => s.key),
    ...(analysis.events || []).map((e) => e.key),
    ...sops.map((s) => s.sopId.toUpperCase()),
  ]);
  const text = PLAN_FIELDS.map((f) => draft[f]).join('\n') + '\n' + String(draft.citations || '').replace(/([A-Z][A-Z0-9_]*(?:-[A-Z0-9]+)*-\d+)/gi, '[$1]');
  const { sources, hypotheses } = extractCitations(text);
  const unknown = sources.filter((s) => !allowed.has(s));
  return { verified: sources.filter((s) => allowed.has(s)), unknown, hypotheses };
}

/**
 * Saves the AI-proposed draft. Refuses to overwrite an approved or launched plan: once a
 * human has approved, only a human can reject it (in the panel). After a failed
 * effectiveness check the CAPA is reopened and a new draft starts the next cycle.
 */
/** Markdown code fences the agent sometimes wraps a field in: plain text is stored, not ``` lines. */
export function cleanDraftText(draft) {
  const out = { ...draft };
  for (const f of PLAN_FIELDS) {
    if (typeof out[f] === 'string') out[f] = out[f].replace(/^\s*```[\w-]*\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  return out;
}

/** True when the agent sends the draft that is already stored and no person has edited it since. */
export function isSameDraft(existing, draft) {
  if (!existing?.draft || existing.status !== STATUS.DRAFT || existing.proposed) return false;
  const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim();
  const fields = ['problemStatement', 'fiveWhys', 'rootCause', 'correctiveAction', 'preventiveAction'];
  if (fields.some((f) => norm(existing.draft[f]) !== norm(draft[f]))) return false;
  const asked = Number(draft.effectivenessDays) > 0 ? Math.round(Number(draft.effectivenessDays)) : null;
  return asked === null || asked === existing.draft.effectivenessDays;
}

export const saveDraft = (issueKey, rawDraft, opts) => withCapaLock(issueKey, () => saveDraftUnlocked(issueKey, rawDraft, opts));

async function saveDraftUnlocked(issueKey, rawDraft, { analysis, sops }) {
  const draft = cleanDraftText(rawDraft);
  const existing = (await getCapa(issueKey)) || { issueKey, createdAt: new Date().toISOString(), audit: [], cycle: 1 };
  if (existing.status === STATUS.APPROVED) {
    return {
      ok: false,
      message: `The plan for ${issueKey} was already approved by ${existing.approved?.by}. The agent cannot change an approved plan; a human must press "Reject draft" in the panel first.`,
    };
  }
  if ([STATUS.LAUNCHED, STATUS.EFFECTIVE].includes(existing.status)) {
    return { ok: false, message: `CAPA for ${issueKey} is already ${existing.status}; a new draft cannot replace it.` };
  }

  // Rovo can leave its confirmation card on screen after the first click, and a second click
  // sends the same draft again. Saving it twice would add a duplicate audit entry and clear
  // reviewer decisions for no reason, so an unchanged draft is acknowledged, not re-saved.
  if (isSameDraft(existing, draft)) {
    return {
      ok: true,
      unchanged: true,
      message:
        `This exact draft is already saved on ${issueKey} and is waiting for human review in the CAPA Copilot panel; nothing was changed and no new audit entry was written. ` +
        'Tell the engineer the draft is saved and there is no need to confirm it again.',
      effectivenessCriterion: existing.draft.criterion || null,
      humanErrorWarning: existing.draft.humanErrorWarning || null,
    };
  }

  const citations = checkCitations(issueKey, draft, analysis, sops);
  if (citations.unknown.length) {
    return {
      ok: false,
      message:
        `Draft NOT saved: these citations are not in the evidence returned by get-capa-context or find-sops: ${citations.unknown.join(', ')}. ` +
        'Cite only returned issue keys and SOP IDs, or mark the statement [hypothesis].',
    };
  }

  // The effectiveness window must be able to show the fix worked: the agent may not propose a
  // window shorter than the pre-registered minimum (a human can still choose one in the panel,
  // with the false-pass probability shown next to it). No proposal: the minimum is used.
  const policy = (await getConfig()).effectivenessPolicy;
  const minimum = effectivenessCriterion(analysis, 1, policy);
  const minDays = minimum?.feasible ? minimum.minDays : null;
  const asked = Number(draft.effectivenessDays) > 0 ? Math.round(Number(draft.effectivenessDays)) : null;
  if (asked && minDays && asked < minDays) {
    return {
      ok: false,
      message:
        `Draft NOT saved: an effectiveness check of ${asked} days cannot show that the fix worked. ` +
        `${describeCriterion(withWindow(minimum, asked))} Propose effectivenessDays of at least ${minDays} and save again.`,
    };
  }

  const record = existing;
  const proposedDays = asked || minDays || 30;
  const criterion = effectivenessCriterion(analysis, proposedDays, policy);
  const claims = verifyPlanEvidence(draft, sourceTexts({ analysis, sops }));
  // Plan-quality gates the agent can still fix (signatures and the audit trail come later).
  const gaps = inspectionReadiness({ plan: draft, risk: analysis.risk, criterion: null, claims, signaturesValid: 1, required: 1 })
    .results.filter((r) => !(r.judgement ? r.proposed : r.ok) && r.id !== 'claims-backed');
  if (record.status === STATUS.NOT_EFFECTIVE) {
    // Reopen: archive the cycle whose root cause did not hold, start the next one.
    record.history = record.history || [];
    record.history.push({ cycle: record.cycle || 1, final: record.final, approved: record.approved, signatures: record.signatures || [], launch: record.launch, effectiveness: record.effectiveness });
    record.signatures = [];
    record.cycle = (record.cycle || 1) + 1;
    record.launch = null;
    record.effectiveness = null;
    record.final = null;
  }
  const replacedHumanEdits = Boolean(record.proposed && record.status === STATUS.DRAFT);
  voidSignatures(record, 'the agent replaced the draft');
  record.status = STATUS.DRAFT;
  record.approved = null;
  record.proposed = null;
  record.draft = {
    problemStatement: draft.problemStatement,
    fiveWhys: draft.fiveWhys,
    rootCause: draft.rootCause,
    correctiveAction: draft.correctiveAction,
    preventiveAction: draft.preventiveAction,
    effectivenessDays: proposedDays,
    criterion,
    citations: draft.citations || citations.verified.join(', '),
    evidence: { verified: citations.verified, hypotheses: citations.hypotheses, claims },
    humanErrorWarning: humanErrorWarning(draft.rootCause),
    risk: analysis.risk ? { level: analysis.risk.level } : null,
    proposedAt: new Date().toISOString(),
  };
  audit(record, {
    ...AI_ACTOR,
    event: record.cycle > 1 ? `Draft proposed (cycle ${record.cycle}, after failed effectiveness check)` : 'Draft proposed',
    detail: `Root cause: ${draft.rootCause} · Sources verified: ${citations.verified.join(', ') || 'none'} · Hypotheses: ${citations.hypotheses} · Claims supported ${claims.supported}, partly ${claims.partial}, not supported ${claims.unsupported}, earlier case only ${claims.precedent}, uncited facts ${claims.uncited}${claims.unchecked ? `, other language (reviewer checks) ${claims.unchecked}` : ''}`,
  });
  await saveCapa(issueKey, record);
  return {
    ok: true,
    message:
      `Draft saved on ${issueKey} (${citations.verified.length} citations verified, ${citations.hypotheses} hypotheses). It is waiting for human review in the CAPA Copilot panel on the issue: the engineer edits it if needed, decides each inspection check (pass or gap) and then approves it with the "Sign and approve" button. Tell the engineer exactly this.` +
      (replacedHumanEdits ? ' This draft replaced edits a person had made in the panel (they stay in the audit trail); tell the engineer.' : '') +
      (claims.unsupported
        ? ` ${claims.unsupported} claim(s) are not supported by the source they cite: ${claims.claims
            .filter((c) => c.status === 'unsupported')
            .map((c) => `"${c.claim.slice(0, 80)}" (${c.reason})`)
            .join('; ')}. Fix these from the sources (cite the right one, or mark the claim [hypothesis]) and save again once; if the fix is not clear, leave them for the reviewer and say so.`
        : '') +
      (claims.uncited
        ? ` ${claims.uncited} fact(s) in the 5 Whys or root cause cite no source and are not marked [hypothesis]: ${claims.claims
            .filter((c) => c.status === 'uncited')
            .map((c) => `"${c.claim.slice(0, 80)}"`)
            .join('; ')}. The reviewer sees them; add the source or [hypothesis] if you save again for another reason.`
        : '') +
      (claims.unchecked
        ? ` ${claims.unchecked} claim(s) are written in another language than their source: their numbers were checked, their wording will be compared by the reviewer. This is not an error; do not save again because of it.`
        : '') +
      (gaps.length ? ` Inspection gaps a reviewer will see: ${gaps.map((g) => `${g.title} (${g.clause}): ${g.detail}`).join(' | ')}.` : '') +
      (criterion ? ` Effectiveness window: ${describeCriterion(criterion)}` : ''),
    effectivenessCriterion: criterion,
    humanErrorWarning: record.draft.humanErrorWarning,
  };
}

/**
 * Pre-registered effectiveness criterion: baseline rate of the same problem on the same line
 * before this nonconformance, and what the proposed window can prove. Stored in the plan, so
 * the signatures cover it. Null when the analysis has no date for the target.
 */
export function effectivenessCriterion(analysis, days, policy = {}) {
  const target = analysis?.target;
  if (!target?.occurredOn) return null;
  const full = { ...DEFAULT_EFFECTIVENESS_POLICY, ...policy };
  const earlierDates = sameProblemDates(analysis);
  const baseline = baselineFrom({ targetDate: target.occurredOn, earlierDates, historyFrom: analysis.historyFrom, policy: full });
  return buildCriterion(baseline, days, full);
}

const FIELD_LABEL = {
  problemStatement: 'problem statement',
  fiveWhys: '5 Whys',
  rootCause: 'root cause',
  correctiveAction: 'corrective action',
  preventiveAction: 'preventive action',
};

/**
 * Human approval from the panel, as an electronic signature.
 *
 * The signer re-enters their signing PIN. Fields they change are diffed into the audit trail
 * ("AI proposed X, human changed it to Y"); a change voids every earlier signature, because
 * each signature is bound to the SHA-256 of the exact plan it approved. The plan becomes
 * APPROVED once the sign-off policy's number of distinct people have signed the same plan.
 */
export const approvePlan = (issueKey, accountId, edits, pin) => withCapaLock(issueKey, () => approvePlanUnlocked(issueKey, accountId, edits, pin));

async function approvePlanUnlocked(issueKey, accountId, edits, pin) {
  await requireEdit(issueKey, 'approve its CAPA');
  const record = await getCapa(issueKey);
  if (!record?.draft) throw new Error('There is no draft to approve.');
  if (record.status !== STATUS.DRAFT) throw new Error(`CAPA is already ${record.status}.`);

  const [me, raw, config] = await Promise.all([getMyself(), getIssue(asUser(), issueKey), getConfig()]);
  const policy = normalizePolicy(config.signoff);
  const human = { actorType: 'human', actorName: me.displayName, actorId: accountId };
  const conflict = dutyConflict(accountId, { reporterId: raw?.fields?.reporter?.accountId }, policy);
  if (conflict) throw new Error(conflict);
  try {
    await checkPin(accountId, pin);
  } catch (e) {
    // Part 11 §11.300(d): attempts at unauthorised use are recorded.
    audit(record, { ...human, event: 'Signature refused', detail: e.message });
    await saveCapa(issueKey, record);
    throw e;
  }

  record.signatures = record.signatures || [];
  const { final, changed } = applyEdits(record, edits, human, me);

  const hash = planHash(final);
  // Every judgement check must be decided (pass or gap) by a reviewer on this exact plan before anyone signs.
  const undecided = openReviews(
    inspectionReadiness({
      plan: final,
      risk: record.draft.risk || null,
      criterion: final.criterion || null,
      claims: record.draft.evidence?.claims || null,
      edited: changed,
      confirmations: record.confirmations || {},
      planHash: hash,
    })
  );
  if (undecided.length && changed) {
    // Edits made while signing become the plan under review: the checks are decided again on the edited text.
    record.proposed = final;
    audit(record, { ...human, event: 'Plan edited before signing', detail: `Not signed: ${undecided.length} inspection check(s) must be decided again for the edited plan.` });
    await saveCapa(issueKey, record);
    return { ...record, needsReview: undecided.map((r) => r.title) };
  }
  if (undecided.length) {
    throw new Error(`Decide ${undecided.length} inspection check(s) first (Confirm pass or Mark as gap): ${undecided.map((r) => r.title).join('; ')}.`);
  }
  if (validSignatures(record.signatures, final).some((s) => s.accountId === accountId)) {
    throw new Error('You already signed this plan. A different person must add the next signature.');
  }
  const at = new Date().toISOString();
  record.signatures.push({ accountId, name: me.displayName, meaning: 'Approved', at, planHash: hash });
  const valid = validSignatures(record.signatures, final);
  audit(record, {
    ...human,
    event: 'Electronically signed',
    detail: `Meaning: Approved · Plan SHA-256 ${hash} · Signature ${valid.length} of ${policy.requiredSignatures}`,
  });

  final.humanErrorWarning = humanErrorWarning(final.rootCause);
  if (valid.length < policy.requiredSignatures) {
    record.proposed = final;
  } else {
    record.proposed = null;
    record.final = final;
    record.status = STATUS.APPROVED;
    record.approved = { by: valid.map((s) => s.name).join(' and '), accountId, at, planHash: hash, signatures: valid };
    audit(record, {
      ...human,
      event: 'Plan approved',
      detail:
        `Signed by ${record.approved.by}. CAPA can now be launched.` +
        (final.humanErrorWarning ? ' Approved despite human-error warning on the root cause.' : ''),
    });
  }
  await saveCapa(issueKey, record);
  return record;
}

/**
 * Applies a reviewer's edits to the plan under review (mutates the record's audit trail and
 * signatures, not the plan): each changed field is diffed into the audit trail, and any edit
 * voids the signatures already given. Returns the edited plan and whether anything changed.
 */
function applyEdits(record, edits, human, me) {
  record.signatures = record.signatures || [];
  const base = record.proposed || record.draft;
  const from = record.proposed ? 'Before' : 'AI';
  const final = { ...base };
  let changed = false;
  PLAN_FIELDS.forEach((field) => {
    const value = (edits?.[field] ?? '').trim();
    if (value && value !== String(base[field] || '').trim()) {
      audit(record, { ...human, event: `Edited ${FIELD_LABEL[field]}`, detail: `${from}: "${base[field]}" → ${me.displayName}: "${value}"` });
      final[field] = value;
      changed = true;
    }
  });
  if (edits && edits.effectivenessDays !== undefined && edits.effectivenessDays !== null && String(edits.effectivenessDays).trim() !== '') {
    const days = Number(edits.effectivenessDays);
    if (!Number.isInteger(days) || days < 1 || days > 730) throw new Error('The effectiveness check must be a whole number of days between 1 and 730.');
    if (days !== Number(base.effectivenessDays)) {
      audit(record, { ...human, event: 'Edited effectiveness check', detail: `${base.effectivenessDays} → ${days} days` });
      final.effectivenessDays = days;
      if (final.criterion) final.criterion = withWindow(final.criterion, days);
      changed = true;
    }
  }
  if (changed) voidSignatures(record, `${me.displayName} changed the plan after it was signed`);
  return { final, changed };
}

/** Marks every live signature void (mutates) and records why. */
function voidSignatures(record, reason) {
  for (const s of record.signatures || []) {
    if (s.voided) continue;
    s.voided = { at: new Date().toISOString(), reason };
    audit(record, { actorType: 'system', actorName: 'CAPA Copilot', event: 'Signature voided', detail: `${s.name}'s signature no longer applies: ${reason}.` });
  }
}

export const discardDraft = (issueKey, accountId) => withCapaLock(issueKey, () => discardDraftUnlocked(issueKey, accountId));

async function discardDraftUnlocked(issueKey, accountId) {
  await requireEdit(issueKey, 'reject its CAPA plan');
  const record = await getCapa(issueKey);
  if (!record || ![STATUS.DRAFT, STATUS.APPROVED].includes(record.status)) throw new Error('Nothing to reject.');
  const me = await getMyself();
  record.status = record.history?.length ? STATUS.NOT_EFFECTIVE : null;
  record.draft = null;
  record.final = record.history?.length ? record.final : null;
  record.approved = null;
  record.proposed = null;
  voidSignatures(record, 'the draft was rejected');
  audit(record, { actorType: 'human', actorName: me.displayName, actorId: accountId, event: 'Draft rejected', detail: 'Ask the agent for a new analysis.' });
  await saveCapa(issueKey, record);
  return record;
}

const actionKinds = (cycle) => {
  const suffix = cycle > 1 ? ` #${cycle}` : '';
  return { corrective: `Corrective action${suffix}`, preventive: `Preventive action${suffix}`, effectiveness: `Effectiveness check${suffix}` };
};

/**
 * Launches an approved CAPA: sub-tasks, links to similar cases, Confluence report,
 * scheduled effectiveness check. Used by both the agent action and the panel button.
 *
 * Idempotent: a lock blocks parallel launches, and a retry after a partial failure reuses
 * the sub-tasks and report page that already exist instead of creating duplicates.
 */
export async function launchCapa(issueKey, actor) {
  const record0 = await getCapa(issueKey);
  if (!record0 || record0.status !== STATUS.APPROVED || !record0.final) {
    const state = record0?.status || 'no draft';
    return {
      ok: false,
      message:
        `Not launched: this CAPA is not approved (current status: ${state}). ` +
        'A human must review the plan and approve it with the "Sign and approve" button in the CAPA Copilot panel on the issue first.',
    };
  }
  await requireEdit(issueKey, 'launch its CAPA');
  if (!(await acquireLock(`launch-${issueKey}`))) {
    return { ok: false, message: `A launch of the CAPA for ${issueKey} is already in progress. Wait a few seconds and refresh.` };
  }
  try {
    const record = await getCapa(issueKey);
    if (record?.status !== STATUS.APPROVED) return { ok: false, message: `CAPA for ${issueKey} is already ${record?.status}.` };
    // Signature binding: the plan must be byte-for-byte the plan that was signed.
    if (record.approved?.planHash && planHash(record.final) !== record.approved.planHash) {
      audit(record, { actorType: 'system', actorName: 'CAPA Copilot', event: 'Launch blocked', detail: 'The stored plan does not match the SHA-256 its signers approved.' });
      await saveCapa(issueKey, record);
      return { ok: false, message: `Not launched: the approved plan for ${issueKey} was changed after it was signed. Reject it and sign the plan again.` };
    }

    const requester = asUser();
    const config = await getConfig();
    const siteUrl = await getSiteUrl(requester);
    const analysis = await analyzeIssue(requester, issueKey, siteUrl, { config });
    const { target } = analysis;
    const plan = record.final;
    const cycle = record.cycle || 1;
    const checkDate = toIsoDate(addDays(new Date(), plan.effectivenessDays));
    const kinds = actionKinds(cycle);

    // 1) Sub-tasks, reusing any that a previous, interrupted launch already created.
    const existing = await searchIssues(requester, `parent = "${issueKey}" ORDER BY created ASC`, 50).catch(() => []);
    const findExisting = (kind) => existing.find((i) => (i.fields?.summary || '').startsWith(`[${kind}]`));
    const types = await getCreateIssueTypes(requester, target.projectKey);
    const subtaskType = types.find((t) => t.subtask);
    const created = [];
    const actions = [
      { kind: kinds.corrective, role: 'corrective', text: plan.correctiveAction },
      { kind: kinds.preventive, role: 'preventive', text: plan.preventiveAction },
      {
        kind: kinds.effectiveness,
        role: 'effectiveness',
        text: `Verify no recurrence of "${target.defect || target.summary}" on ${prettyLine(target.line) || 'the affected line'} by ${checkDate}.`,
      },
    ];
    for (const a of actions) {
      const found = findExisting(a.kind);
      if (found) {
        created.push({ key: found.key, kind: a.kind, role: a.role, reused: true });
        continue;
      }
      const description = `${a.kind} for CAPA on ${issueKey}.\n\n${a.text}\n\nApproved by ${record.approved.by} on ${record.approved.at.slice(0, 10)}. Created by CAPA Copilot.`;
      const fields = subtaskType
        ? { project: { key: target.projectKey }, parent: { key: issueKey }, issuetype: { id: subtaskType.id } }
        : { project: { key: target.projectKey }, issuetype: { id: types.find((t) => !t.subtask)?.id } };
      const issue = await createIssue(requester, {
        ...fields,
        summary: `[${a.kind}] ${a.text}`.slice(0, 250),
        description: textToAdf(description),
        labels: ['nevertwice-action'],
      });
      if (!subtaskType) await linkIssues(requester, issueKey, issue.key);
      if (issue.droppedFields?.length) {
        audit(record, { ...actor, event: 'Field not accepted by Jira', detail: `${issue.key} was created without ${issue.droppedFields.join(', ')} (not available in this project). It is still recognised as a CAPA action by its summary.` });
      }
      created.push({ key: issue.key, kind: a.kind, role: a.role });
      record.launchProgress = { subtasks: created };
      await saveCapa(issueKey, record);
    }

    // 2) Link the similar past cases used as evidence.
    const linked = [];
    for (const s of analysis.similar.slice(0, 3)) {
      if (await linkIssues(requester, issueKey, s.key)) linked.push(s.key);
    }

    // 3) CAPA report page in Confluence (optional product: failure is reported, not fatal).
    let report = null;
    let reportError = null;
    if (config.spaceId) {
      const title = `CAPA Report ${issueKey}${cycle > 1 ? ` (cycle ${cycle})` : ''}: ${target.summary}`.slice(0, 250);
      try {
        report = await findPageByTitle(config.spaceId, title).catch(() => null);
        if (!report) {
          const { sops } = await findSopsFor(analysis);
          report = await createPage({
            spaceId: config.spaceId,
            title,
            storageHtml: buildReportHtml({ issueKey, target, analysis, record, plan, created, sops, checkDate, siteUrl }),
          });
        }
      } catch (e) {
        console.warn(`Report creation failed: ${e.message}`);
        reportError = 'Could not create the Confluence report (is CAPA Copilot installed in Confluence?).';
      }
    } else {
      reportError = 'No Confluence space configured in CAPA Copilot setup.';
    }

    // 4) Snapshot the SOP the preventive action relies on, for the SOP watcher.
    let sopWatch = null;
    try {
      const { sops } = await findSopsFor(analysis, { extraQuery: plan.preventiveAction });
      const sop = pickWatchedSop(plan, sops);
      if (sop?.pageId) {
        const page = await getPage(sop.pageId);
        sopWatch = { sopId: sop.sopId, pageId: page.id, title: page.title, url: sop.url || page.url, launchVersion: page.version, launchText: page.text, currentVersion: page.version, implemented: null, regression: null, startedAt: new Date().toISOString() };
      }
    } catch (e) {
      console.warn(`SOP snapshot failed: ${e.message}`);
    }

    // 5) Record everything.
    record.status = STATUS.LAUNCHED;
    record.sopWatch = sopWatch;
    record.launchProgress = null;
    record.launch = { at: new Date().toISOString(), subtasks: created, linked, reportUrl: report?.url || null, reportId: report?.id || null, checkDate };
    audit(record, {
      ...actor,
      event: 'CAPA launched',
      detail: `Created ${created.map((c) => c.key).join(', ')}; linked ${linked.join(', ') || 'none'}; report ${report ? 'published' : 'not published'}; effectiveness check on ${checkDate}.${sopWatch ? ` Watching ${sopWatch.sopId} from v${sopWatch.launchVersion}.` : ''}`,
    });
    await saveCapa(issueKey, record);

    await addComment(
      requester,
      issueKey,
      `CAPA launched by CAPA Copilot after approval by ${record.approved.by}.\n` +
        `Root cause: ${plan.rootCause}\n` +
        `Actions: ${created.map((c) => `${c.key} (${c.kind})`).join(', ')}\n` +
        (report ? `Report: ${report.url}\n` : '') +
        `Effectiveness check scheduled for ${checkDate}.`
    ).catch((e) => console.warn(e.message));

    return {
      ok: true,
      message: 'CAPA launched.',
      subtasks: created,
      linkedCases: linked,
      reportUrl: report?.url || null,
      reportError,
      effectivenessCheckDate: checkDate,
    };
  } finally {
    await releaseLock(`launch-${issueKey}`).catch(() => null);
  }
}

/**
 * Evaluates effectiveness without changing anything:
 *   - recurrences: new nonconformances with the SAME failure mode on the SAME line since launch
 *   - actions: are the corrective and preventive sub-tasks done?
 */
export async function evaluateEffectiveness(issueKey, record, requester, { asOf = new Date() } = {}) {
  const config = await getConfig();
  const siteUrl = await getSiteUrl(requester);
  const analysis = await analyzeIssue(requester, issueKey, siteUrl, { config });
  const launchedAt = new Date(record.launch.at);
  const ownActions = new Set((record.launch.subtasks || []).map((s) => s.key));
  const recurrences = analysis.similar.filter(
    (s) => new Date(s.occurredOn) > launchedAt && !ownActions.has(s.key) && isRecurrenceOf(analysis.target, s)
  );

  const subtaskKeys = (record.launch.subtasks || []).filter((s) => s.role !== 'effectiveness' && !/^Effectiveness/.test(s.kind)).map((s) => s.key);
  let actions = [];
  if (subtaskKeys.length) {
    const found = await searchIssues(requester, `key in (${subtaskKeys.map((k) => `"${k}"`).join(',')})`, 10).catch(() => []);
    actions = subtaskKeys.map((key) => {
      const issue = found.find((i) => i.key === key);
      return { key, status: issue?.fields?.status?.name || 'unknown', done: issue?.fields?.status?.statusCategory?.key === 'done' };
    });
  }
  const actionsDone = actions.every((a) => a.done);
  const criterion = record.final?.criterion;
  const statistics = criterion
    ? evaluateWindow(criterion, { events: recurrences.length, days: calendarDays(launchedAt, asOf) })
    : null;
  let verdict;
  if (recurrences.length) verdict = 'recurrence';
  else if (!actionsDone) verdict = 'actions-open';
  else if (statistics && statistics.verdict !== 'effective') verdict = 'insufficient-data';
  else verdict = 'no-recurrence';
  return { verdict, statistics, criterion, recurrences: recurrences.map((r) => r.key), recurrenceDetails: recurrences.map((r) => summarizeCase(r, analysis.target)), actions, actionsDone, target: analysis.target };
}

/** Whole calendar days (UTC) from a to b: a CAPA window of "90 days" is counted in days. */
const calendarDays = (a, b) => Math.round((Date.parse(toIsoDate(b)) - Date.parse(toIsoDate(a))) / 86400000);

const pct = (x) => (x === null || x === undefined ? 'n/a' : x < 0.01 && x > 0 ? '<1%' : `${Math.round(x * 100)}%`);

const VERDICT_TEXT = {
  recurrence: (r) => `Recurrence detected: ${r.recurrences.join(', ')} (same failure mode on the same line after launch). The root cause did not hold: CAPA reopened for a new investigation.`,
  'no-recurrence': (r) =>
    'No recurrence of the same failure mode since launch, and all actions are done. CAPA can be closed.' +
    (r.statistics
      ? ` ${Math.round(r.statistics.observed.days)} days without recurrence: an unchanged process would show this only ${pct(r.statistics.falsePass)} of the time (limit ${pct(r.criterion.alpha)}), so the rate is lower than the baseline. That is not proof the problem is gone for good.`
      : ''),
  'insufficient-data': (r) =>
    `No recurrence in ${Math.round(r.statistics.observed.days)} days and all actions are done, but that is not yet evidence: an unchanged process would show it ${pct(r.statistics.falsePass)} of the time (limit ${pct(r.criterion.alpha)}). ` +
    `Observation extended to ${r.criterion.minDays} days after launch (${r.statistics.daysRemaining} more).`,
  'actions-open': (r) =>
    `No recurrence so far, but actions are not done yet (${r.actions.filter((a) => !a.done).map((a) => `${a.key}: ${a.status}`).join(', ')}). Effectiveness cannot be verified until they are completed.`,
};

/**
 * Effectiveness check.
 *   mode 'scheduled': daily trigger, only when due; may close or reopen the CAPA.
 *   mode 'now':       run immediately (demo data only, or after the due date); may close or reopen.
 *   mode 'dry-run':   preview on real data before the due date; records the result, changes no status.
 */
export async function runEffectivenessCheck(issueKey, { mode = 'scheduled', requester = asApp(), actorName = 'Scheduler', simulateDue = false } = {}) {
  const record = await getCapa(issueKey);
  if (!record || record.status !== STATUS.LAUNCHED) return { skipped: true, reason: 'not launched' };
  const now = new Date();
  const checkAt = new Date(record.launch.checkDate);
  const due = checkAt <= now;
  if (mode === 'scheduled' && !due) return { skipped: true, reason: 'not due' };

  // Demo data: evaluate as of the planned check date, so a judge sees the real statistics
  // without waiting weeks. Labelled in every message.
  const asOf = simulateDue && !due ? checkAt : now;
  const result = await evaluateEffectiveness(issueKey, record, requester, { asOf });
  const detail = VERDICT_TEXT[result.verdict](result);
  const finalize = mode !== 'dry-run' && ['recurrence', 'no-recurrence'].includes(result.verdict);
  const tag =
    mode === 'dry-run' ? '[Preview] ' : asOf !== now ? `[Demo: evaluated as of ${record.launch.checkDate}] ` : mode === 'now' && !due ? '[Run early] ' : '';

  // A scheduled check that keeps finding open actions is recorded once, not every day.
  if (mode === 'scheduled' && result.verdict === 'actions-open' && record.effectivenessPending) return { skipped: true, reason: 'actions open' };

  const entry = {
    at: now.toISOString(),
    asOf: asOf.toISOString(),
    mode,
    verdict: result.verdict,
    recurrences: result.recurrences,
    actions: result.actions,
    statistics: result.statistics,
    final: finalize,
  };
  record.checks = [...(record.checks || []), entry].slice(-10);
  if (finalize) {
    record.status = result.verdict === 'recurrence' ? STATUS.NOT_EFFECTIVE : STATUS.EFFECTIVE;
    record.effectiveness = { ...entry, effective: result.verdict === 'no-recurrence', early: !due };
  } else if (result.verdict === 'insufficient-data' && mode !== 'dry-run') {
    // The window was too short to show anything: move the check to the pre-registered minimum.
    const extended = toIsoDate(addDays(new Date(record.launch.at), record.final.criterion.minDays));
    if (extended > record.launch.checkDate) record.launch.checkDate = extended;
    record.effectivenessPending = false;
  } else if (mode === 'scheduled') {
    record.effectivenessPending = true;
  }
  audit(record, {
    actorType: 'system',
    actorName,
    event: {
      recurrence: 'Effectiveness check failed',
      'no-recurrence': 'Effectiveness verified',
      'actions-open': 'Effectiveness check pending',
      'insufficient-data': 'Observation window extended',
    }[result.verdict],
    detail: tag + detail,
  });
  await saveCapa(issueKey, record);

  if (mode !== 'dry-run') {
    await addComment(requester, issueKey, `CAPA Copilot effectiveness check: ${tag}${detail}`).catch((e) => console.warn(e.message));
    if (finalize && record.launch.reportId) {
      const html =
        `<h2>7. Effectiveness check (${escapeHtml(entry.at.slice(0, 10))})</h2>` +
        `<ac:structured-macro ac:name="${result.verdict === 'recurrence' ? 'warning' : 'tip'}"><ac:rich-text-body><p>${escapeHtml(tag + detail)}</p></ac:rich-text-body></ac:structured-macro>` +
        `<p><small>Audit chain head after this check: event ${record.audit.length}, SHA-256 <code>${escapeHtml(headOf(record.audit).hash)}</code></small></p>`;
      await appendToPage(record.launch.reportId, html, { asApp: mode === 'scheduled' }).catch((e) => console.warn(`Report update failed: ${e.message}`));
    }
  }
  return { skipped: false, ...entry, message: tag + detail };
}

/** The reviewer's decision on each judgement check, gaps with their reason, for the report. */
function reviewTable(record) {
  const e = escapeHtml;
  const rows = GATES.filter((g) => record.confirmations?.[g.id])
    .map((g) => {
      const c = record.confirmations[g.id];
      return `<tr><td>${e(g.title)}<br/><small>${e(g.clause)}</small></td><td><strong>${c.ok ? 'Pass' : 'Gap'}</strong></td><td>${e(c.by)}, ${e(String(c.at).slice(0, 10))}</td><td>${e(c.note || '')}</td></tr>`;
    })
    .join('');
  return rows
    ? `<h3>Inspection checks decided by a reviewer</h3><table><tbody><tr><th>Check</th><th>Decision</th><th>By</th><th>Reason</th></tr>${rows}</tbody></table>`
    : '';
}

/** Confluence storage-format (XHTML) body for the CAPA report. */
function buildReportHtml({ issueKey, target, analysis, record, plan, created, sops, checkDate, siteUrl }) {
  const e = escapeHtml;
  const link = (key) => (siteUrl ? `<a href="${e(siteUrl)}/browse/${e(key)}">${e(key)}</a>` : e(key));
  const whys = String(plan.fiveWhys || '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => `<li>${e(l)}</li>`)
    .join('');
  const similarRows = analysis.similar
    .slice(0, 5)
    .map((s) => {
      const c = summarizeCase(s, target);
      return `<tr><td>${link(c.key)}</td><td>${e(c.summary)}</td><td>${e(c.occurredOn)}</td><td>${e(c.rootCause)}</td></tr>`;
    })
    .join('');
  // Seal the events now, so the page prints the same hashes the record will store.
  chainEvents(issueKey, record.audit || (record.audit = []));
  const head = headOf(record.audit);
  const auditRows = record.audit
    .map((a) => `<tr><td>${e(a.at.replace('T', ' ').slice(0, 16))} UTC</td><td>${e(a.actorName)} (${e(a.actorType)})</td><td>${e(a.event)}</td><td>${e(a.detail)}</td><td><code>${e(a.hash.slice(0, 12))}</code></td></tr>`)
    .join('');
  return `
<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Generated by CAPA Copilot from ${link(issueKey)}. AI-drafted, human-approved by <strong>${e(record.approved.by)}</strong> on ${e(record.approved.at.slice(0, 10))}.</p></ac:rich-text-body></ac:structured-macro>
<h2>1. Problem statement</h2><p>${e(plan.problemStatement)}</p>
<table><tbody>
<tr><th>Nonconformance</th><td>${link(issueKey)}: ${e(target.summary)}</td></tr>
<tr><th>Line / product / batch</th><td>${e(prettyLine(target.line) || '-')} / ${e(target.product || '-')} / ${e(target.batch || '-')}</td></tr>
<tr><th>Risk</th><td><strong>${e(analysis.risk.level)}</strong> (${e(analysis.risk.explanation)})</td></tr>
<tr><th>Recurrence</th><td>${e(analysis.recurrence.headline)}</td></tr>
</tbody></table>
<h2>2. Root cause analysis (5 Whys)</h2><ol>${whys}</ol>
<p><strong>Root cause:</strong> ${e(plan.rootCause)}</p>
<h2>3. Actions</h2>
<table><tbody>
<tr><th>Corrective action</th><td>${e(plan.correctiveAction)}</td><td>${link(created[0]?.key || '')}</td></tr>
<tr><th>Preventive action</th><td>${e(plan.preventiveAction)}</td><td>${link(created[1]?.key || '')}</td></tr>
<tr><th>Effectiveness check</th><td>No recurrence within ${e(plan.effectivenessDays)} days (due ${e(checkDate)})${plan.criterion ? `<br/><small>Pre-registered: ${e(describeCriterion(plan.criterion))} Model: Poisson rate, Jeffreys prior, alpha ${e(plan.criterion.alpha)}.</small>` : ''}</td><td>${link(created[2]?.key || '')}</td></tr>
</tbody></table>
<h2>4. Evidence</h2>
<h3>Similar past nonconformances</h3>
<table><tbody><tr><th>Issue</th><th>Summary</th><th>Occurred</th><th>Root cause</th></tr>${similarRows || '<tr><td colspan="4">None</td></tr>'}</tbody></table>
<h3>Procedures referenced</h3>
<ul>${(sops || []).map((s) => `<li><a href="${e(s.url)}">${e(s.title)}</a></li>`).join('') || '<li>None</li>'}</ul>
<p>Citations provided by the agent: ${e(plan.citations || '-')}</p>
<h2>5. Electronic signatures</h2>
${(record.approved?.signatures || []).length
    ? `<table><tbody><tr><th>Signed by</th><th>Meaning</th><th>Time (UTC)</th><th>Plan SHA-256</th></tr>${record.approved.signatures
        .map((s) => `<tr><td>${e(s.name)}</td><td>${e(s.meaning)}</td><td>${e(s.at.replace('T', ' ').slice(0, 19))}</td><td><code>${e(s.planHash)}</code></td></tr>`)
        .join('')}</tbody></table><p>Each signature was confirmed with the signer's personal signing PIN and is bound to the SHA-256 of the plan above. The controls are modeled on 21 CFR Part 11 §11.50 and §11.70; CAPA Copilot is not a validated Part 11 system.</p>`
    : '<p>Approved before electronic signatures were enabled.</p>'}
${reviewTable(record)}
<h2>6. Audit trail</h2>
<p>Each event is linked to the one before it by a SHA-256 hash chain. Chain head when this report was created: event ${head.seq + 1}, <code>${e(head.hash)}</code>. Confluence page history keeps this value outside the app, so a later change to the stored trail can be detected.</p>
<table><tbody><tr><th>Time</th><th>Actor</th><th>Event</th><th>Detail</th><th>Hash</th></tr>${auditRows}</tbody></table>`;
}

export { AI_ACTOR };

/**
 * SOP watcher run: compares the live SOP page with the launch snapshot (implementation) and with
 * the implemented version (regression). New findings go to the audit trail and, for a weakened
 * control, to a comment on the issue. Runs as the app from triggers.
 */
export const checkSopWatch = (issueKey, opts = {}) => withCapaLock(issueKey, () => checkSopWatchUnlocked(issueKey, opts));

async function checkSopWatchUnlocked(issueKey, { asApp: runAsApp = false, actorName = 'SOP watcher' } = {}) {
  const record = await getCapa(issueKey);
  const watch = record?.sopWatch;
  if (!watch) return { ok: false, message: 'No SOP is watched for this CAPA (it was launched without a matching procedure).' };
  const page = await getPage(watch.pageId, { asApp: runAsApp });
  const promise = record.final?.preventiveAction || '';
  const { watch: next, news } = evaluateWatch(watch, page, promise);
  record.sopWatch = next;
  news.forEach((n) => audit(record, { actorType: 'system', actorName, event: { found: 'Preventive action possibly found in SOP', cosmetic: 'SOP edited without the promised change', regression: 'SOP control weakened' }[n.type], detail: n.detail }));
  await saveCapa(issueKey, record);
  const regression = news.find((n) => n.type === 'regression');
  if (regression) {
    await addComment(runAsApp ? asApp() : asUser(), issueKey, `CAPA Copilot SOP watch: ${regression.detail} This CAPA was closed on that control. Review the SOP change before it reaches the line.`).catch((e) => console.warn(e.message));
  }
  return { ok: true, sopWatch: summarizeWatch(next), news: news.map((n) => n.detail), message: news.length ? news.map((n) => n.detail).join(' ') : `${watch.sopId} v${page.version}: nothing new.` };
}

/** Watch state without the stored page texts, for the panel and the agent. */
export const summarizeWatch = (w) => {
  if (!w) return null;
  const { launchText, implemented, implementation, ...rest } = w;
  return {
    ...rest,
    implementation: implementation ? (({ text, ...p }) => p)(implementation) : null,
    implemented: implemented ? { version: implemented.version, at: implemented.at, coverage: implemented.coverage, by: implemented.by || null } : null,
  };
};

/** A person confirms or rejects that the SOP version found by the watcher carries the preventive action. */
export const confirmSopImplementation = (issueKey, opts) => withCapaLock(issueKey, () => confirmSopImplementationUnlocked(issueKey, opts));

async function confirmSopImplementationUnlocked(issueKey, { ok }) {
  await requireEdit(issueKey, 'confirm the SOP change');
  const record = await getCapa(issueKey);
  if (!record?.sopWatch) throw new Error('No SOP is watched for this CAPA.');
  const me = await getMyself();
  const version = record.sopWatch.implementation?.version;
  record.sopWatch = decideImplementation(record.sopWatch, { ok, by: me.displayName });
  audit(record, {
    actorType: 'human',
    actorName: me.displayName,
    actorId: me.accountId,
    event: ok ? 'Preventive action confirmed in SOP' : 'SOP version rejected as implementation',
    detail: `${record.sopWatch.sopId} v${version}`,
  });
  await saveCapa(issueKey, record);
  return { ok: true, message: ok ? `${record.sopWatch.sopId} v${version} confirmed: later edits are compared with it.` : `${record.sopWatch.sopId} v${version} is not counted as implementation.`, sopWatch: summarizeWatch(record.sopWatch) };
}

/**
 * A reviewer confirms or rejects a judgement check of the readiness list for the current plan.
 * Bound to the plan hash: an edit of the plan voids it.
 */
export async function confirmCheck(issueKey, accountId, { gateId, ok, note = '', edits = null, allProposed = false }) {
  await requireEdit(issueKey, 'review its CAPA');
  const gate = allProposed ? null : GATES.find((g) => g.id === gateId && (g.judgement || g.reviewable));
  if (!allProposed && !gate) throw new Error('Only judgement checks can be confirmed by a reviewer.');
  if (!allProposed && !ok && String(note || '').trim().length < 5) throw new Error(`Say why "${gate.title}" is a gap (a few words), so the record shows the reason.`);
  return withCapaLock(issueKey, async () => {
    const record = await getCapa(issueKey);
    if (!record?.draft) throw new Error('There is no plan to review.');
    if (record.status !== STATUS.DRAFT) throw new Error(`Checks are decided before signing; this CAPA is already ${record.status}.`);
    const me = await getMyself();
    const human = { actorType: 'human', actorName: me.displayName, actorId: accountId };
    // Unsaved edits in the panel are saved first, so the decision is bound to the text the reviewer sees.
    const { final, changed } = applyEdits(record, edits, human, me);
    if (changed) {
      record.proposed = final;
      audit(record, { ...human, event: 'Plan edited during review', detail: 'Edits saved with the review decision; earlier decisions on the old text no longer apply.' });
    }
    const plan = record.proposed || record.draft;
    const hash = planHash(plan);
    const readiness = inspectionReadiness({ plan, risk: record.draft.risk || null, criterion: plan.criterion || null, claims: record.draft.evidence?.claims || null, edited: Boolean(record.proposed), confirmations: record.confirmations || {}, planHash: hash });
    const at = new Date().toISOString();
    const decide = (g, pass, why) => {
      record.confirmations = { ...(record.confirmations || {}), [g.id]: { ok: pass, note: String(why || '').slice(0, 300), by: me.displayName, accountId, at, planHash: hash } };
      audit(record, { ...human, event: pass ? 'Check confirmed' : 'Check rejected', detail: `${g.title} (${g.clause})${why ? `: ${why}` : ''}` });
    };
    let decided = 0;
    if (allProposed) {
      for (const r of openReviews(readiness).filter((x) => x.proposed && !x.gapOnly)) {
        decide(GATES.find((g) => g.id === r.id), true, '');
        decided++;
      }
    } else {
      const result = readiness.results.find((r) => r.id === gateId);
      if (!result) throw new Error(`"${gate.title}" does not apply to this plan yet.`);
      if (ok && result.gapOnly) throw new Error(`"${gate.title}" is a fact the server found, not a judgement: fix the plan, or accept it as a gap with the reason.`);
      decide(gate, Boolean(ok), note);
      decided = 1;
    }
    await saveCapa(issueKey, record);
    return { ok: true, decided, saved: changed };
  });
}
