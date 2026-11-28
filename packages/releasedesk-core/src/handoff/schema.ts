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
  "public-status",
  "intake-request",
] as const;
/** The only sender Lead accepts for kind intake-request. */
export const INTAKE_SENDER_ID = "ce1f6670-8b51-4478-8f61-42911ea3be41";
export const INTAKE_REQUEST_SENDER_MAX = 10;
export const INTAKE_REQUEST_CONTACT_MAX = 5;
export const INTAKE_REQUEST_WINDOW_SEC = 600;
export const INTAKE_REQUEST_MAX_SUMMARY = 500;
export const INTAKE_REQUEST_MAX_REFS = 8;
/** Inbox file named by an intake-request. No `..`, and only under the releasedesk-state inbox. */
/** Site ids are REQ-YYYYMMDD-NNNNNN. Desk ids are REQ-YYYY-NNNN. Neither form allows free words. */
export const INTAKE_REQUEST_ID = /^REQ-(?:\d{8}-\d{6}|\d{4}-\d{4})$/;
export const INTAKE_PID_VERSION = /^\d+\.\d+\.\d+$/;
export const INTAKE_THREAD_ID_MAX = 32;
export const INTAKE_ENVELOPE_PATH = /^\/workspace\/releasedesk-state\/intake-inbox\/REQ-(?:\d{8}-\d{6}|\d{4}-\d{4})-\d+\.json$/;
export function intakeRequestSummary(pid: "PID-ER" | "PID-NC", requestId: string, contactRef: string): string {
  return `intake-request ${pid} ${requestId} ${contactRef}`;
}
export const INTAKE_REQUEST_MAX_REF = 200;
export const HANDOFF_ACTIONS = ["start", "consult", "return", "remediate", "block", "request", "status"] as const;
export const THREAD_CHANNELS = ["lead-chat"] as const;

/** Owner stage-return note: ISO-8601 time, then the human's verbatim reply. */
export const VERBATIM_NOTE = /^\d{4}-\d{2}-\d{2}T[^|]+\| verbatim: .+/;

const STATE_WRITE_KEYS = ["pidState", "writesPidState", "statePatch"] as const;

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
    proposedBranch: z.string().min(1).optional(),
    prUrl: z.string().min(1).optional(),
    testsPassed: z.boolean().optional(),
    testsSummary: z.string().min(1).optional(),
    senderId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional(),
    nonce: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    ts: z.string().regex(/^\d{10}$/).optional(),
    sig: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    contactRef: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    envelopePath: z.string().optional(),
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
  | "stalled";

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
  if (message.from === "intake" && message.kind !== "intake-request") {
    errors.push("Intake may send only kind intake-request.");
  }
  if (message.kind === "intake-request") {
    if (message.from !== "intake" || message.to !== "lead" || message.action !== "request" || message.stage !== "intake") {
      errors.push("intake-request is sent by Intake to Lead, action request, stage intake.");
    }
    if (message.senderId !== INTAKE_SENDER_ID) {
      setCode("unknown_sender");
      errors.push(`intake-request senderId must be ${INTAKE_SENDER_ID}.`);
    }
    if (message.humanGate !== null) errors.push("intake-request humanGate is null.");
    if (
      !message.contactRef ||
      message.summary !== intakeRequestSummary(message.pid, message.requestId, message.contactRef)
    ) {
      errors.push("intake-request summary must be the fixed template of pid, requestId and contactRef.");
    }
    if (message.v !== 1) errors.push("intake-request v is 1.");
    if (!INTAKE_PID_VERSION.test(message.pidVersion)) {
      errors.push("intake-request pidVersion is a dotted triple, with no extra text.");
    }
    if (!INTAKE_REQUEST_ID.test(message.requestId)) {
      errors.push("intake-request requestId is a fixed site or desk id.");
    }
    const boundId = message.envelopePath?.match(/\/(REQ-(?:\d{8}-\d{6}|\d{4}-\d{4}))-\d+\.json$/)?.[1];
    if (!message.envelopePath || message.envelopePath.includes("..") || !INTAKE_ENVELOPE_PATH.test(message.envelopePath) || boundId !== message.requestId) {
      errors.push("intake-request envelopePath must be an inbox file whose name is that requestId.");
    }
    if (message.artifactRefs.length !== 1 || message.artifactRefs[0] !== message.envelopePath) {
      errors.push("intake-request artifactRefs must be exactly [envelopePath].");
    }
    const threadId = message.thread.threadId;
    if (
      message.thread.channel !== "lead-chat" ||
      threadId.length > INTAKE_THREAD_ID_MAX ||
      threadId !== `thr_${message.requestId.slice(4)}`
    ) {
      errors.push("intake-request threadId is thr_ plus the request id tail, and it is at most 32 characters.");
    }
    for (const field of ["senderId", "nonce", "ts", "sig", "contactRef", "envelopePath"] as const) {
      if (message[field] === undefined) errors.push(`intake-request requires ${field}.`);
    }
  } else if (
    message.senderId !== undefined ||
    message.nonce !== undefined ||
    message.ts !== undefined ||
    message.sig !== undefined ||
    message.contactRef !== undefined ||
    message.envelopePath !== undefined
  ) {
    errors.push("senderId, nonce, ts, sig, contactRef, and envelopePath belong on intake-request only.");
  }
  if (message.kind === "public-status") {
    if (message.from !== "lead" || message.to !== "intake") {
      errors.push("public-status is sent by Lead to Intake.");
    }
    if (message.action !== "status") errors.push("public-status action must be status");
    if (!message.referenceId) errors.push("public-status carries referenceId");
  } else if (message.referenceId !== undefined) {
    errors.push("referenceId belongs on public-status");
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

export type IntakeRateStore = Map<string, number[]>;

/** Sliding window. A full sender bucket does not block another sender. A full contactRef bucket does not block another contactRef. */
export function allowIntakeRequest(
  store: IntakeRateStore,
  senderId: string,
  contactRef: string,
  now: number,
  limits: { senderMax: number; contactMax: number; windowSec: number } = {
    senderMax: INTAKE_REQUEST_SENDER_MAX,
    contactMax: INTAKE_REQUEST_CONTACT_MAX,
    windowSec: INTAKE_REQUEST_WINDOW_SEC,
  },
): { ok: true } | { ok: false; bucket: "sender" | "contactRef" } {
  const fresh = (key: string) => {
    const hits = (store.get(key) ?? []).filter((ts) => now - ts < limits.windowSec);
    store.set(key, hits);
    return hits;
  };
  const senderHits = fresh(`sender:${senderId}`);
  if (senderHits.length >= limits.senderMax) return { ok: false, bucket: "sender" };
  const contactHits = fresh(`contact:${contactRef}`);
  if (contactHits.length >= limits.contactMax) return { ok: false, bucket: "contactRef" };
  senderHits.push(now);
  contactHits.push(now);
  return { ok: true };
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
