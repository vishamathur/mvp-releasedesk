/**
 * Adapter from the host Release Desk Log shape to the canonical LogLine fields.
 *
 * Live JSONL (every current file under the host log dir) uses:
 *   timestampIST, kind, process, version
 * The canonical schema (LogLineSchema, and fixtures in tests) uses:
 *   at, event, pid, pidVersion
 *
 * `parseJsonl` runs this adapter before validation so both shapes load.
 * Canonical fields win when both are present. This does not enable
 * RELEASEDESK_DELIVERY_REPORT or RELEASEDESK_XAI_USAGE_RECONCILE.
 *
 * Live `process` values are `pid-er` / `pid-nc` and are normalized to
 * `PID-ER` / `PID-NC`. Live `kind` values are mapped to `event` as follows;
 * the original `kind` is kept on the line (and copied into `message.kind`
 * when `message` is absent) so delivery can still see `build-result`.
 *
 *   stage-transition          -> transition
 *   gate-ask                  -> gate-ask
 *   gate-decision             -> gate-decision
 *   note, FYI, instruction-note, push-note, copy-merge, gate-reply -> note
 *   REJECT, reject            -> reject
 *   sent, received, transition, anomaly -> themselves
 *   stage-handoff, consult, relay, build-action -> sent
 *   consult-return, stage-return, build-result -> received
 *   any other live kind       -> note (so the timestamp stays on the trace)
 *
 * Host lines also carry fields that are not on LogLineSchema (`thread`,
 * `copies`, `mergesSeq`, …). Those are dropped from the canonical line.
 * Delivery-relevant host fields are copied into `message` when `message`
 * is absent: prUrl, head, commitSha (head is used when commitSha is missing),
 * testsPassed, testsSummary, buildTokensUsed, remediationRound, budget,
 * artifactRefs, humanGate, and kind.
 *
 * verbatim falls back to verbatimReply, then to decision, when `verbatim`
 * is absent.
 *
 * Canonical event names here must match LOG_EVENTS in log.ts (tested).
 */
export const CANONICAL_LOG_EVENTS = [
  "sent",
  "received",
  "reject",
  "gate-ask",
  "gate-decision",
  "transition",
  "note",
  "anomaly",
] as const;

export type CanonicalLogEvent = (typeof CANONICAL_LOG_EVENTS)[number];

export const LIVE_KIND_TO_EVENT: Readonly<Record<string, CanonicalLogEvent>> = {
  "stage-transition": "transition",
  "gate-ask": "gate-ask",
  "gate-decision": "gate-decision",
  note: "note",
  FYI: "note",
  "instruction-note": "note",
  "push-note": "note",
  "copy-merge": "note",
  "gate-reply": "note",
  REJECT: "reject",
  reject: "reject",
  sent: "sent",
  received: "received",
  transition: "transition",
  anomaly: "anomaly",
  "stage-handoff": "sent",
  consult: "sent",
  relay: "sent",
  "build-action": "sent",
  "consult-return": "received",
  "stage-return": "received",
  "build-result": "received",
};

/** Keys allowed on a canonical LogLine (LogLineSchema is `.strict()`). */
export const CANONICAL_LOG_KEYS = [
  "requestId",
  "seq",
  "at",
  "event",
  "pid",
  "pidVersion",
  "from",
  "to",
  "kind",
  "stage",
  "action",
  "summary",
  "gate",
  "gateOwner",
  "decidedBy",
  "verbatim",
  "rejectCode",
  "confirmations",
  "anomalies",
  "message",
] as const;

const MESSAGE_LIFT_KEYS = [
  "prUrl",
  "head",
  "commitSha",
  "testsPassed",
  "testsSummary",
  "buildTokensUsed",
  "remediationRound",
  "budget",
  "artifactRefs",
  "humanGate",
] as const;

function isLogEvent(value: unknown): value is CanonicalLogEvent {
  return typeof value === "string" && (CANONICAL_LOG_EVENTS as readonly string[]).includes(value);
}

function normalizePid(value: unknown): "PID-ER" | "PID-NC" | undefined {
  if (typeof value !== "string") return undefined;
  const upper = value.trim().toUpperCase();
  if (upper === "PID-ER" || upper === "PID-NC") return upper;
  return undefined;
}

/**
 * Return a record ready for LogLineSchema. Non-objects are returned unchanged.
 * Already-canonical records keep `at` / `event` / `pid` / `pidVersion`.
 */
export function adaptLiveLogRecord(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };

  if (typeof out.at !== "string" && typeof src.timestampIST === "string") {
    out.at = src.timestampIST;
  }

  const pid = normalizePid(out.pid) ?? normalizePid(src.process);
  if (pid) out.pid = pid;

  if (typeof out.pidVersion !== "string" && typeof src.version === "string") {
    out.pidVersion = src.version;
  }

  if (!isLogEvent(out.event)) {
    const fromKind = typeof src.kind === "string" ? LIVE_KIND_TO_EVENT[src.kind] : undefined;
    out.event = fromKind ?? (typeof src.kind === "string" ? "note" : out.event);
  }

  if (typeof out.verbatim !== "string") {
    if (typeof src.verbatimReply === "string") out.verbatim = src.verbatimReply;
    else if (typeof src.decision === "string") out.verbatim = src.decision;
  }

  const messageMissing = out.message === undefined || out.message === null || typeof out.message !== "object" || Array.isArray(out.message);
  if (messageMissing) {
    const message: Record<string, unknown> = {};
    if (typeof src.kind === "string") message.kind = src.kind;
    for (const key of MESSAGE_LIFT_KEYS) {
      if (src[key] !== undefined) message[key] = src[key];
    }
    if (message.commitSha === undefined && typeof src.head === "string" && src.head.length > 0) {
      message.commitSha = src.head;
    }
    if (Object.keys(message).length > 0) out.message = message;
  }

  const canonical: Record<string, unknown> = {};
  for (const key of CANONICAL_LOG_KEYS) {
    if (out[key] !== undefined) canonical[key] = out[key];
  }
  return canonical;
}
