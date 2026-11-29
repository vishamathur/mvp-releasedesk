import { z } from "zod";
import {
  HANDOFF_ACTOR_IDS,
  HUMAN_GATE_IDS,
  isHandoffActor,
  isHumanActor,
  stageOwner,
  type ProcessDefinition,
  type TeammateId,
} from "./process-defs.js";

export const HANDOFF_KINDS = [
  "stage-handoff",
  "consult",
  "stage-return",
  "build-result",
  "intake-request",
  "public-status",
] as const;
export const HANDOFF_ACTIONS = ["start", "consult", "return", "remediate", "block", "request", "status"] as const;
export const THREAD_CHANNELS = ["lead-chat"] as const;

/** Owner stage-return note: ISO-8601 time, then the human's verbatim reply. */
export const VERBATIM_NOTE = /^\d{4}-\d{2}-\d{2}T[^|]+\| verbatim: .+/;

const STATE_WRITE_KEYS = ["pidState", "writesPidState", "statePatch"] as const;

/** Public card reference copied onto an intake-request. */
export const INTAKE_ARTIFACT = /^intake:[^@\s]+@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Approved-scope hash (sha256 hex) and the artifactRefs entry each gate approval contributes. */
export const SCOPE_SHA256 = /^[0-9a-f]{64}$/;
export const SCOPE_GATES = ["finance-approval", "security-compliance-approval"] as const;
/** The human's typed APPROVE line quotes "scope <first 12 hex>" from the card. */
export const SCOPE_QUOTE_HEX = 12;
export function scopeRef(gate: (typeof SCOPE_GATES)[number] | "proposal", sha: string): string {
  return `scope:${gate}:${sha}`;
}

/** Remediation Controller hard ceiling (remediation-policy.v1). */
export const MAX_REMEDIATION_ROUND = 3;

/**
 * Optional remediation budget copied onto remediation handoffs. Lead fills it from
 * the finding ledger; it is evidence, never an approval.
 */
export const HandoffBudgetSchema = z
  .object({
    tokenBudget: z.number().int().positive(),
    tokensUsed: z.number().int().nonnegative().nullable(),
    maxRounds: z.number().int().min(1).max(MAX_REMEDIATION_ROUND),
  })
  .strict();

export const HumanGateSchema = z
  .object({
    gate: z.enum(HUMAN_GATE_IDS),
    status: z.enum(["pending", "approved", "rejected"]),
    decidedBy: z.string().min(1).nullable(),
    note: z.string(),
  })
  .strict();

export const HandoffMessageSchema = z
  .object({
    v: z.literal(1),
    kind: z.enum(HANDOFF_KINDS),
    pid: z.enum(["PID-ER", "PID-NC"]),
    pidVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    requestId: z.string().regex(/^REQ-[A-Za-z0-9-]+$/),
    thread: z
      .object({
        channel: z.enum(THREAD_CHANNELS),
        threadId: z.string().min(1),
      })
      .strict(),
    from: z.enum(HANDOFF_ACTOR_IDS),
    to: z.enum(HANDOFF_ACTOR_IDS),
    stage: z.string().min(1),
    action: z.enum(HANDOFF_ACTIONS),
    summary: z.string().min(1),
    artifactRefs: z.array(z.string().min(1)),
    memoryKey: z.string().min(1),
    humanGate: HumanGateSchema.nullable(),
    referenceId: z.string().min(1).optional(),
    /** Catalogue option chosen by the visitor. Only on intake-request. */
    catalogueOptionId: z.string().min(1).optional(),
    proposedBranch: z.string().min(1).optional(),
    prUrl: z.string().min(1).optional(),
    testsPassed: z.boolean().optional(),
    testsSummary: z.string().min(1).optional(),
    /** Remediation round this message belongs to (1-based; 0 = baseline assessment). Optional. */
    remediationRound: z.number().int().nonnegative().optional(),
    /** Persistent finding-ledger ids (FND-<12 hex>) this message is about. Optional. */
    findingIds: z.array(z.string().regex(/^FND-[0-9a-f]{12}$/)).optional(),
    /** Commit SHA the message refers to (PR head). Optional. */
    commitSha: z.string().regex(/^[0-9a-f]{7,40}$/i).optional(),
    /** Remediation budget snapshot from the ledger. Optional. */
    budget: HandoffBudgetSchema.optional(),
    /**
     * SHA-256 (64 hex) of the approved scope document (estimate, proposal, or the FDE's
     * requirements). Change Analyst and Security put it on their gate cards; Builder starts a
     * build only when it matches both approvals. Optional: requests that predate it have none.
     */
    scopeSha256: z.string().regex(SCOPE_SHA256).optional(),
    /** Revision of that scope document (1-based). A material scope change = new revision + new approval. */
    scopeRevision: z.number().int().min(1).optional(),
    /** Cursor/Builder tokens used by this build round, when the cloud agent reports them. build-result only. */
    buildTokensUsed: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

export type HandoffMessage = z.infer<typeof HandoffMessageSchema>;
export type HumanGateCard = z.infer<typeof HumanGateSchema>;

export type HandoffCode =
  | "invalid_schema"
  | "unknown_sender"
  | "unknown_recipient"
  | "only_lead_writes_pid_state"
  | "bot_cannot_approve"
  | "gate_owner_mismatch"
  | "return_must_go_to_lead"
  | "only_lead_hands_off_stage"
  | "intake_only_to_lead"
  | "unknown_request"
  | "unknown_stage"
  | "not_waiting_for_human"
  | "decided_by_must_be_human"
  | "wrong_gate"
  | "stalled"
  | "remediation_cap_reached"
  | "scope_not_approved";

export type ValidationResult =
  | { ok: true; message: HandoffMessage }
  | { ok: false; code: HandoffCode; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateHandoffMessage(
  raw: unknown,
  processes: readonly ProcessDefinition[],
): ValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, code: "invalid_schema", errors: ["Message must be an object"] };
  }

  const from = raw.from;
  const stateKeys = STATE_WRITE_KEYS.filter((key) => key in raw);
  if (stateKeys.length > 0) {
    if (typeof from === "string" && from !== "lead") {
      return {
        ok: false,
        code: "only_lead_writes_pid_state",
        errors: [
          `Only Lead writes pid.state. ${from} included ${stateKeys.join(", ")} on a teammate message.`,
        ],
      };
    }
    return {
      ok: false,
      code: "invalid_schema",
      errors: [
        "pid.state is not a field on the handoff message. Lead writes it through the stage record.",
      ],
    };
  }

  if (typeof from === "string" && !isHandoffActor(from)) {
    return {
      ok: false,
      code: "unknown_sender",
      errors: [`Unknown sender "${from}". Handoff actors are ${HANDOFF_ACTOR_IDS.join(", ")}.`],
    };
  }
  if (typeof raw.to === "string" && !isHandoffActor(raw.to)) {
    return {
      ok: false,
      code: "unknown_recipient",
      errors: [`Unknown recipient "${raw.to}". Sub-agents are not handoff recipients.`],
    };
  }

  const parsed = HandoffMessageSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid_schema",
      errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "message"}: ${issue.message}`),
    };
  }

  const message = parsed.data;
  const errors: string[] = [];
  let code: HandoffCode = "invalid_schema";

  const process = processes.find((item) => item.id === message.pid);
  if (!process) {
    errors.push(`Unknown pid ${message.pid}`);
  } else {
    if (message.pidVersion !== process.version) {
      errors.push(`pidVersion ${message.pidVersion} does not match ${process.id} ${process.version}`);
    }
    if (!process.stages.some((stage) => stage.id === message.stage)) {
      errors.push(`Stage "${message.stage}" is not in ${process.id}`);
    }
    if (message.thread.channel !== process.entry.channel) {
      errors.push(`Thread channel must be ${process.entry.channel} for ${process.id}. Chat only.`);
    }
  }

  const expectedKey = `pid.state.${message.requestId}`;
  if (message.memoryKey !== expectedKey) {
    errors.push(`memoryKey must be ${expectedKey}`);
  }

  if (message.humanGate && message.humanGate.status !== "pending") {
    const gate = message.humanGate;
    const owner = stageOwner(process, gate.gate);
    const human = gate.decidedBy !== null && isHumanActor(gate.decidedBy);
    const shapeOk =
      message.kind === "stage-return" &&
      message.action === "return" &&
      message.to === "lead" &&
      gate.gate === message.stage &&
      human &&
      VERBATIM_NOTE.test(gate.note);
    if (message.from === "lead" || !owner) {
      code = "bot_cannot_approve";
      errors.push(
        "A bot never decides a gate. Lead rejects an approved or rejected humanGate that Lead itself sends.",
      );
    } else if (message.from !== owner) {
      code = "gate_owner_mismatch";
      errors.push(`${message.from} does not own ${gate.gate}. The stage owner is ${owner}.`);
    } else if (!shapeOk) {
      code = "bot_cannot_approve";
      errors.push(
        "The stage owner may set approved or rejected only on a stage-return to Lead, for that gate, with a human decidedBy and a note '<ISO-8601 time> | verbatim: <reply>'.",
      );
    }
  }
  if (message.humanGate?.status === "pending" && message.humanGate.decidedBy !== null) {
    errors.push("A pending human gate has decidedBy null. The human reply fills the name.");
  }

  const setCode = (next: HandoffCode) => {
    if (code === "invalid_schema") code = next;
  };

  if (
    (message.kind === "stage-return" || message.kind === "build-result") &&
    message.to !== "lead"
  ) {
    setCode("return_must_go_to_lead");
    errors.push(`${message.kind} comes back to Lead.`);
  }

  if (message.from === "intake" && message.to !== "lead") {
    setCode("intake_only_to_lead");
    errors.push(
      `Intake talks only to Lead. Refusing a message to ${message.to}.`,
    );
  }
  if (message.kind === "intake-request" && (message.from !== "intake" || message.to !== "lead")) {
    setCode("intake_only_to_lead");
    errors.push("intake-request is sent by Intake to Lead only.");
  }
  if (message.from === "intake" && message.kind !== "intake-request") {
    errors.push("Intake sends intake-request only.");
  }
  if (message.kind === "intake-request") {
    if (message.action !== "request") errors.push("intake-request action must be request");
    if (!message.referenceId) errors.push("intake-request carries referenceId");
    if (
      message.artifactRefs.length === 0 ||
      message.artifactRefs.some((ref) => !INTAKE_ARTIFACT.test(ref))
    ) {
      errors.push("intake-request artifactRefs are intake:<ref>@<ISO-8601>");
    }
  }
  if (message.kind === "public-status") {
    if (message.from !== "lead" || message.to !== "intake") {
      errors.push("public-status is sent by Lead to Intake.");
    }
    if (message.action !== "status") errors.push("public-status action must be status");
    if (!message.referenceId) errors.push("public-status carries referenceId");
  } else if (message.referenceId !== undefined && message.kind !== "intake-request") {
    errors.push("referenceId belongs on intake-request and public-status");
  }
  if (message.catalogueOptionId !== undefined && message.kind !== "intake-request") {
    errors.push("catalogueOptionId belongs on intake-request");
  }

  if (message.kind === "stage-handoff" && message.from !== "lead") {
    setCode("only_lead_hands_off_stage");
    errors.push("Only Lead messages the next stage owner.");
  }

  if (message.kind === "stage-handoff" && !["start", "remediate", "block"].includes(message.action)) {
    errors.push("stage-handoff action must be start, remediate, or block");
  }
  if (message.kind === "stage-return" && !["return", "block"].includes(message.action)) {
    errors.push("stage-return action must be return or block");
  }
  if (message.kind === "consult" && !["consult", "return"].includes(message.action)) {
    errors.push("consult action must be consult or return");
  }
  if (message.kind === "build-result") {
    if (message.from !== "builder") errors.push("build-result is sent by Builder");
    if (message.action !== "return") errors.push("build-result action must be return");
    if (message.stage !== "build") errors.push("build-result stage must be build");
    if (!message.proposedBranch || !message.prUrl || message.testsPassed === undefined || !message.testsSummary) {
      errors.push("build-result carries proposedBranch, prUrl, testsPassed, and testsSummary");
    }
  } else if (
    message.proposedBranch !== undefined ||
    message.prUrl !== undefined ||
    message.testsPassed !== undefined ||
    message.testsSummary !== undefined
  ) {
    errors.push("proposedBranch, prUrl, testsPassed, and testsSummary belong on build-result only");
  }

  const remediationFields =
    message.remediationRound !== undefined ||
    message.findingIds !== undefined ||
    message.commitSha !== undefined ||
    message.budget !== undefined;
  if (
    remediationFields &&
    !["stage-handoff", "stage-return", "build-result", "consult"].includes(message.kind)
  ) {
    errors.push("remediationRound, findingIds, commitSha and budget belong on stage-handoff, stage-return, build-result or consult");
  }
  if (
    message.kind === "stage-handoff" &&
    message.action === "remediate" &&
    message.remediationRound !== undefined &&
    message.remediationRound > (message.budget?.maxRounds ?? MAX_REMEDIATION_ROUND)
  ) {
    setCode("remediation_cap_reached");
    errors.push(
      `remediationRound ${message.remediationRound} is over the cap of ${message.budget?.maxRounds ?? MAX_REMEDIATION_ROUND}. Stop and escalate to the human; the cap is never a security pass.`,
    );
  }
  if (message.kind === "stage-handoff" && message.action === "remediate" && message.remediationRound === 0) {
    errors.push("A remediate handoff starts at remediationRound 1. Round 0 is the baseline assessment.");
  }

  // Scope binding (step 16).
  if ((message.scopeSha256 !== undefined || message.scopeRevision !== undefined) && !["stage-handoff", "stage-return", "build-result", "consult"].includes(message.kind)) {
    errors.push("scopeSha256 and scopeRevision belong on stage-handoff, stage-return, build-result or consult");
  }
  if (message.scopeRevision !== undefined && message.scopeSha256 === undefined) {
    errors.push("scopeRevision needs scopeSha256");
  }
  if (message.buildTokensUsed !== undefined && message.kind !== "build-result") {
    errors.push("buildTokensUsed belongs on build-result only");
  }
  const scopeErrors = scopeBindingErrors(message);
  if (scopeErrors.length > 0) {
    setCode("scope_not_approved");
    errors.push(...scopeErrors);
  }

  if (message.kind === "stage-handoff" && process) {
    const stage = process.stages.find((item) => item.id === message.stage);
    if (stage && message.action !== "block" && message.to !== stage.owner) {
      errors.push(`stage-handoff for ${stage.id} goes to owner ${stage.owner}`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, code, errors };
  }
  return { ok: true, message };
}

/**
 * Scope binding rules (backward compatible):
 * - An approved gate stage-return that carries scopeSha256 must have "scope <first 12 hex>" in the
 *   human's verbatim reply (humanGate.note), so the human approved that exact scope on the card.
 * - A build start handoff: if it carries scopeSha256, or any artifactRefs "scope:<gate>:<sha>", then it
 *   must carry scopeSha256 AND scope refs for finance-approval and security-compliance-approval with the
 *   same hash. A build start with neither predates scope binding and passes (Builder reports the gap).
 */
export function scopeBindingErrors(message: HandoffMessage): string[] {
  const errors: string[] = [];
  const gate = message.humanGate;
  if (
    message.kind === "stage-return" &&
    message.scopeSha256 !== undefined &&
    gate &&
    gate.status === "approved" &&
    !gate.note.toLowerCase().includes(`scope ${message.scopeSha256.slice(0, SCOPE_QUOTE_HEX)}`)
  ) {
    errors.push(`approved ${gate.gate} carries scopeSha256 but the human's reply does not quote "scope ${message.scopeSha256.slice(0, SCOPE_QUOTE_HEX)}"`);
  }
  if (message.kind === "stage-handoff" && message.stage === "build" && message.action === "start") {
    const refs = message.artifactRefs.filter((r) => r.startsWith("scope:"));
    if (message.scopeSha256 === undefined && refs.length === 0) return errors;
    if (message.scopeSha256 === undefined) {
      errors.push("build handoff has scope approvals in artifactRefs but no scopeSha256");
      return errors;
    }
    for (const g of SCOPE_GATES) {
      if (!refs.includes(scopeRef(g, message.scopeSha256))) {
        errors.push(`build scope ${message.scopeSha256.slice(0, 12)} is not the scope approved at ${g}`);
      }
    }
    const stray = refs.filter((r) => !r.endsWith(`:${message.scopeSha256}`));
    if (stray.length > 0) errors.push(`artifactRefs approve a different scope: ${stray.join(", ")}`);
  }
  return errors;
}

export function teammateLabel(id: TeammateId): string {
  switch (id) {
    case "lead":
      return "Release Desk Lead";
    case "change-analyst":
      return "Change Analyst";
    case "standards":
      return "Standards";
    case "security":
      return "Security";
    case "builder":
      return "Builder";
    default:
      return id;
  }
}
