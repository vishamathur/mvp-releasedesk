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
import {
  GATE_APPROVER_ROLES,
  extractVerbatimReply,
  hasRequiredGateRole,
  isBotAuthoredVerbatim,
} from "./gate-record.js";

export const HANDOFF_KINDS = [
  "stage-handoff",
  "consult",
  "stage-return",
  "build-result",
] as const;
export const HANDOFF_ACTIONS = ["start", "consult", "return", "remediate", "block"] as const;
export const THREAD_CHANNELS = ["lead-chat"] as const;

/** Owner stage-return note: ISO-8601 time, then the human's verbatim reply. */
export const VERBATIM_NOTE = /^\d{4}-\d{2}-\d{2}T[^|]+\| verbatim: .+/;

/** The reply template on a gate card has these placeholders; a recorded answer never does. */
export const REPLY_TEMPLATE_PLACEHOLDER = /<(?:note|reason|role|gate|requestId)>/;

const STATE_WRITE_KEYS = ["pidState", "writesPidState", "statePatch"] as const;

/** FDE requirements baseline reference: memory:pid.requirements.<requestId>.r<revision>. */
export const REQUIREMENTS_REF = /^memory:pid\.requirements\.(REQ-[A-Za-z0-9-]+)\.r([1-9]\d*)$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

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
    proposedBranch: z.string().min(1).optional(),
    prUrl: z.string().min(1).optional(),
    testsPassed: z.boolean().optional(),
    testsSummary: z.string().min(1).optional(),
    /** Cursor/Builder tokens used by this build round, when the cloud agent reports them. build-result only. */
    buildTokensUsed: z.number().int().nonnegative().nullable().optional(),
    /** Remediation round this message belongs to (1-based; 0 = baseline assessment). Optional. */
    remediationRound: z.number().int().nonnegative().optional(),
    /** Persistent finding-ledger ids (FND-<12 hex>) this message is about. Optional. */
    findingIds: z.array(z.string().regex(/^FND-[0-9a-f]{12}$/)).optional(),
    /** Commit SHA the message refers to (PR head). Optional. */
    commitSha: z.string().regex(/^[0-9a-f]{7,40}$/i).optional(),
    /** Remediation budget snapshot from the ledger. Optional. */
    budget: HandoffBudgetSchema.optional(),
    /** FDE requirements baseline (fde-requirements.v1) this message relies on. Optional; all four or none. */
    requirementsRef: z.string().regex(REQUIREMENTS_REF).optional(),
    /** sha256 of the canonical requirements document revision. */
    requirementsSha256: z.string().regex(SHA256_HEX).optional(),
    requirementsRevision: z.number().int().min(1).optional(),
    /** sha256 of the buildable scope (requirements + acceptance criteria + proposal). Builder is bound to it. */
    scopeSha256: z.string().regex(SHA256_HEX).optional(),
    /** sha256 of the stage skill body the sender expects the receiver to run (hybrid skill loading). Optional; checked against the receiver's skills.manifest.json with skillShaMismatch. */
    skillSha: z.string().regex(SHA256_HEX).optional(),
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
  | "unknown_request"
  | "unknown_stage"
  | "not_waiting_for_human"
  | "decided_by_must_be_human"
  | "wrong_gate"
  | "stalled"
  | "remediation_cap_reached"
  | "fde_only_with_lead";

export type ValidationResult =
  | { ok: true; message: HandoffMessage }
  | { ok: false; code: HandoffCode; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A combined return: the gate owner returns its own stage work and carries the human decision for
 * the gate that directly follows it (for example estimation + finance-approval, both owned by
 * Change Analyst). Every other rule on the decision still applies.
 */
function isCombinedGateStage(process: ProcessDefinition, stage: string, gate: string): boolean {
  const i = process.stages.findIndex((s) => s.id === stage);
  return i >= 0 && process.stages[i + 1]?.id === gate && stageOwner(process, stage) === stageOwner(process, gate);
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
      (gate.gate === message.stage || (process !== undefined && isCombinedGateStage(process, message.stage, gate.gate))) &&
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
    } else if (REPLY_TEMPLATE_PLACEHOLDER.test(gate.note)) {
      code = "bot_cannot_approve";
      errors.push(
        "The gate note holds the card's reply template, not the answer. Record the exact answer text the human gave (for example 'Approve' from a card button, or the typed reply), character for character.",
      );
    } else if ((gate.decidedBy ?? "").trim().startsWith("rule:")) {
      code = "bot_cannot_approve";
      errors.push(
        "Automatic decisions are recorded as rule:<id> by the flow engine, not on a humanGate stage-return. A bot must never author APPROVE text or a rule decision.",
      );
    } else if (!hasRequiredGateRole(gate.decidedBy ?? "", gate.gate)) {
      code = "bot_cannot_approve";
      errors.push(
        `decidedBy must be a human name with the role for ${gate.gate} in parentheses, for example "Vishal Mathur (${GATE_APPROVER_ROLES[gate.gate]})".`,
      );
    } else if (isBotAuthoredVerbatim(extractVerbatimReply(gate.note) ?? "")) {
      code = "bot_cannot_approve";
      errors.push(
        "The verbatim note must be only the human's card reply, character for character. Do not add a relayed APPROVE line, a transcript position, or other bot commentary.",
      );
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
  if (message.buildTokensUsed !== undefined && message.kind !== "build-result") {
    errors.push("buildTokensUsed belongs on build-result only");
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

  const requirementsFields = [
    message.requirementsRef,
    message.requirementsSha256,
    message.requirementsRevision,
    message.scopeSha256,
  ];
  const requirementsCount = requirementsFields.filter((value) => value !== undefined).length;
  if (requirementsCount > 0) {
    if (requirementsCount < requirementsFields.length) {
      errors.push("requirementsRef, requirementsSha256, requirementsRevision and scopeSha256 travel together");
    }
    if (!["stage-handoff", "stage-return", "build-result", "consult"].includes(message.kind)) {
      errors.push("requirements fields belong on stage-handoff, stage-return, build-result or consult");
    }
    const ref = message.requirementsRef ? REQUIREMENTS_REF.exec(message.requirementsRef) : null;
    if (ref && ref[1] !== message.requestId) {
      errors.push(`requirementsRef names ${ref[1]}, not ${message.requestId}`);
    }
    if (ref && message.requirementsRevision !== undefined && Number(ref[2]) !== message.requirementsRevision) {
      errors.push(`requirementsRef is revision ${ref[2]} but requirementsRevision is ${message.requirementsRevision}`);
    }
  }

  // FDE: Lead consults it; it answers Lead. It never hands off, returns a stage, or talks to anyone else.
  if (message.from === "fde" || message.to === "fde") {
    const leadAsks = message.from === "lead" && message.to === "fde" && message.kind === "consult" && message.action === "consult";
    const fdeAnswers = message.from === "fde" && message.to === "lead" && message.kind === "consult" && message.action === "return";
    if (!leadAsks && !fdeAnswers) {
      setCode("fde_only_with_lead");
      errors.push("FDE takes a consult from Lead and answers Lead with a consult return. Nothing else.");
    }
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
    case "fde":
      return "FDE";
    default:
      return id;
  }
}
