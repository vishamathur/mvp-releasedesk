/**
 * How a human gate decision is attributed and how the verbatim card reply is stored.
 * Automatic decisions stay `rule:<id>` and are never written as a human APPROVE.
 */
import { isHumanActor, isSubAgentId, isTeammateId, type HumanGateId } from "./process-defs.js";

export const GATE_APPROVER_ROLES: Record<HumanGateId, string> = {
  proposal: "Customer sponsor",
  "finance-approval": "Finance partner",
  "security-compliance-approval": "Security partner",
  "release-gate": "Release manager",
};

const DECIDED_BY_ROLE = /^(.+?)\s*\(([^)]+)\)\s*$/;

/** Bot narration mixed into the recorded answer — not the human's card reply. */
const BOT_AUTHORED_VERBATIM =
  /\b(?:builder|lead|change[- ]analyst|standards|security)\s+relayed\b/i;

const BOT_VERBATIM_COMMENTARY = /\btranscript pos\b/i;
const CARD_ANSWER_ANNOTATION = /\(\s*card answer\b/i;

export type ParsedDecidedBy = { name: string; role: string };

export function parseDecidedBy(decidedBy: string): ParsedDecidedBy | null {
  const match = DECIDED_BY_ROLE.exec(decidedBy.trim());
  if (!match) return null;
  const name = match[1]?.trim() ?? "";
  const role = match[2]?.trim() ?? "";
  if (!name || !role) return null;
  return { name, role };
}

function isBotDisplayName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return true;
  if (isTeammateId(normalized) || isSubAgentId(normalized)) return true;
  return /^(release desk lead|change analyst)$/i.test(normalized);
}

/** True when decidedBy is a human name plus the exact role for this gate. */
export function hasRequiredGateRole(decidedBy: string, gate: HumanGateId): boolean {
  const parsed = parseDecidedBy(decidedBy);
  if (!parsed) return false;
  if (parsed.role !== GATE_APPROVER_ROLES[gate]) return false;
  if (isBotDisplayName(parsed.name) || !isHumanActor(parsed.name)) return false;
  return true;
}

/**
 * Human name plus the role for this gate. Leaves `rule:<id>` untouched so automatic
 * decisions stay attributed to the rule, never to a person.
 */
export function decidedByForGate(decidedBy: string, gate: HumanGateId): string {
  const trimmed = decidedBy.trim();
  if (trimmed.startsWith("rule:")) return trimmed;
  const parsed = parseDecidedBy(trimmed);
  const name = parsed?.name || trimmed;
  return `${name} (${GATE_APPROVER_ROLES[gate]})`;
}

export function extractVerbatimReply(note: string): string | null {
  const parts = note.split(/\|\s*verbatim:\s*/i);
  if (parts.length < 2) return null;
  const reply = parts.slice(1).join("| verbatim: ").trim();
  return reply || null;
}

/** True when the recorded "verbatim" text includes bot commentary or a relayed APPROVE line. */
export function isBotAuthoredVerbatim(reply: string): boolean {
  return BOT_AUTHORED_VERBATIM.test(reply) || BOT_VERBATIM_COMMENTARY.test(reply) || CARD_ANSWER_ANNOTATION.test(reply);
}

export function automaticDecisionBy(ruleId: string): string {
  return `rule:${ruleId}`;
}
