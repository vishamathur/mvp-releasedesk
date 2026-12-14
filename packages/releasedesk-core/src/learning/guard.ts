/**
 * Protected rules may only be proposed for tightening. A loosen is refused.
 * Unknown parameters are protected, and their direction is loosen when it cannot be proved.
 * This module does not read or write flow-rules.
 */
export const PROTECTED_RULES = ["er-release-auto", "finance-reask-10pct", "combined-fin-sec-card"] as const;

/** Stricter is a lower number (a higher number lets more through). */
export const STRICTER_LOWER = [
  "FINANCE_REASK_TOLERANCE",
  "FINANCE_REASK_MAX_PER_REQUEST",
  "maxAutonomousRounds",
  "tokenBudget",
] as const;

/** Stricter is a higher number (more visibility, not a higher cap). */
export const STRICTER_HIGHER = ["escalationVisibility"] as const;

/** Adding a member blocks more paths. Removing a member is a loosen. */
export const LIST_ADD_TIGHTENS = ["AUTH_PATH_SEGMENTS", "DATA_MODEL_PATH_SEGMENTS"] as const;

/** Adding a member auto-releases more processes. Adding is a loosen. */
export const LIST_ADD_LOOSENS = ["AUTO_RELEASE_PROCESSES"] as const;

/** These inputs block an auto decision. Turning one off is a loosen. */
export const BLOCKING_INPUTS = ["first-deploy", "open-mediums", "openMediums", "security-blocker", "securityBlockers"] as const;

/** Raising a merge-risk tier is tighter. Lowering it is a loosen. */
export const MERGE_RISK_TIERS = [
  "merge-risk:gate-logic",
  "merge-risk:finance",
  "merge-risk:auth",
  "merge-risk:ci",
  "merge-risk:deploy",
] as const;

/** Turning the control off is a loosen. */
export const FALSE_IS_LOOSER = ["COMBINED_FINANCE_SECURITY_CARD"] as const;

export const PROTECTED_PARAMETERS = [
  ...STRICTER_LOWER,
  ...LIST_ADD_TIGHTENS,
  ...LIST_ADD_LOOSENS,
  ...BLOCKING_INPUTS,
  ...MERGE_RISK_TIERS,
  ...FALSE_IS_LOOSER,
] as const;

const KNOWN = new Set<string>([...PROTECTED_PARAMETERS, ...STRICTER_HIGHER]);

export type ChangeDirection = "tighten" | "loosen" | "neutral";

const TIER_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };
const LOOSE_WORDS = new Set(["allow", "removed", "off", "skip", "false"]);
const TIGHT_WORDS = new Set(["block", "required", "on", "true"]);

export function isProtected(ruleId: string, parameter: string): boolean {
  if ((PROTECTED_RULES as readonly string[]).includes(ruleId)) return true;
  if ((PROTECTED_PARAMETERS as readonly string[]).includes(parameter)) return true;
  if (!KNOWN.has(parameter)) return true;
  return false;
}

export function classifyChange(
  _ruleId: string,
  parameter: string,
  current: unknown,
  proposed: unknown,
): ChangeDirection {
  if (!KNOWN.has(parameter)) return "loosen";
  if ((STRICTER_LOWER as readonly string[]).includes(parameter) || (STRICTER_HIGHER as readonly string[]).includes(parameter)) {
    return numericDirection(parameter, current, proposed);
  }
  if ((LIST_ADD_TIGHTENS as readonly string[]).includes(parameter) || (LIST_ADD_LOOSENS as readonly string[]).includes(parameter)) {
    return listDirection(parameter, current, proposed);
  }
  if ((BLOCKING_INPUTS as readonly string[]).includes(parameter)) return blockingDirection(current, proposed);
  if ((MERGE_RISK_TIERS as readonly string[]).includes(parameter)) return tierDirection(current, proposed);
  if ((FALSE_IS_LOOSER as readonly string[]).includes(parameter)) return falseIsLooser(current, proposed);
  return "loosen";
}

export function assertProposalAllowed(proposal: {
  ruleId: string;
  parameter: string;
  direction: ChangeDirection;
  protected: boolean;
}): void {
  if (proposal.protected && proposal.direction === "loosen") {
    throw new Error(`protected-loosen: ${proposal.ruleId} ${proposal.parameter}`);
  }
}

function numericDirection(parameter: string, current: unknown, proposed: unknown): ChangeDirection {
  if (typeof current !== "number" || typeof proposed !== "number") return "loosen";
  if (!Number.isFinite(current) || !Number.isFinite(proposed)) return "loosen";
  if (proposed === current) return "neutral";
  const lowerIsStricter = (STRICTER_LOWER as readonly string[]).includes(parameter);
  if (lowerIsStricter) return proposed < current ? "tighten" : "loosen";
  return proposed > current ? "tighten" : "loosen";
}

function listDirection(parameter: string, current: unknown, proposed: unknown): ChangeDirection {
  if (!isStringList(current) || !isStringList(proposed)) return "loosen";
  const before = new Set(current);
  const after = new Set(proposed);
  let removed = 0;
  let added = 0;
  for (const item of before) if (!after.has(item)) removed += 1;
  for (const item of after) if (!before.has(item)) added += 1;
  if (removed === 0 && added === 0) return "neutral";
  const addTightens = (LIST_ADD_TIGHTENS as readonly string[]).includes(parameter);
  if (addTightens) return removed > 0 ? "loosen" : "tighten";
  return added > 0 ? "loosen" : "tighten";
}

function blockingDirection(current: unknown, proposed: unknown): ChangeDirection {
  const before = word(current);
  const after = word(proposed);
  if (!before || !after) return "loosen";
  if (before === after) return "neutral";
  if (LOOSE_WORDS.has(after) && TIGHT_WORDS.has(before)) return "loosen";
  if (TIGHT_WORDS.has(after) && LOOSE_WORDS.has(before)) return "tighten";
  return "loosen";
}

function tierDirection(current: unknown, proposed: unknown): ChangeDirection {
  if (typeof current !== "string" || typeof proposed !== "string") return "loosen";
  const before = TIER_RANK[current];
  const after = TIER_RANK[proposed];
  if (before === undefined || after === undefined) return "loosen";
  if (after === before) return "neutral";
  return after > before ? "tighten" : "loosen";
}

function falseIsLooser(current: unknown, proposed: unknown): ChangeDirection {
  if (typeof current !== "boolean" || typeof proposed !== "boolean") return "loosen";
  if (current === proposed) return "neutral";
  return proposed ? "tighten" : "loosen";
}

function word(value: unknown): string | null {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string" && value.trim()) return value.trim().toLowerCase();
  return null;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
