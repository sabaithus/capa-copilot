/**
 * Signing now waits until a reviewer has decided every judgement check. Workflow tests that are
 * about something else sign through this helper, which first confirms every check as a reviewer.
 */
import { approvePlan as sign, confirmCheck } from '../../src/lib/workflow';
import { GATES } from '../../src/lib/gates';

export async function decideAll(issueKey, accountId) {
  for (const g of GATES.filter((x) => x.judgement || x.reviewable)) {
    try {
      await confirmCheck(issueKey, accountId, { gateId: g.id, ok: true });
    } catch (e) {
      // A fact the server found (e.g. a window too short) can only be accepted as a gap, with a reason.
      if (/is a fact the server found/.test(e.message)) await confirmCheck(issueKey, accountId, { gateId: g.id, ok: false, note: 'Accepted for this test' });
      else if (!/no plan to review|does not apply|already/.test(e.message)) throw e;
    }
  }
}

export async function approvePlan(issueKey, accountId, edits, pin) {
  await decideAll(issueKey, accountId);
  const r = await sign(issueKey, accountId, edits, pin);
  if (!r.needsReview) return r;
  // Edits made while signing are saved first; the checks are decided again on the edited plan.
  await decideAll(issueKey, accountId);
  return sign(issueKey, accountId, {}, pin);
}
