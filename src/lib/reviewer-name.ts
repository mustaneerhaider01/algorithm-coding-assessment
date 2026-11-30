/** Reviewer-name rules, shared by the API (`x-reviewer`) and the browser form so they can't drift. */

/** decided_by / audit actor when the policy, not a human, approves an action. */
export const AUTO_APPROVER = "auto-policy";

/** Names a human may not use: they would impersonate the agent or the automatic approver. */
const RESERVED = new Set(["agent", AUTO_APPROVER]);

export const REVIEWER_NAME_MAX = 60;

/** Why a name is not acceptable, or null if it is. Expects an already-trimmed name. */
export function reviewerNameError(name: string): string | null {
  if (!name) return "Enter your name";
  if (name.length > REVIEWER_NAME_MAX) return `Use at most ${REVIEWER_NAME_MAX} characters`;
  if (RESERVED.has(name.toLowerCase())) return `"${name}" is reserved; use your own name`;
  return null;
}
