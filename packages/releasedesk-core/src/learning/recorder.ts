import { createHash } from "node:crypto";
import type { HandoffTrace, TraceLine } from "../handoff/log.js";
import {
  GateOutcomeSchema,
  RequestOutcomeSchema,
  type GateOutcomeV1,
  type OutcomeV1,
  type RequestOutcomeV1,
} from "./schema.js";

/**
 * Pure recorder. failed[] is not a LogLine field. It is copied only when the
 * gate-decision message carries `failed` or `rule-evaluated.failed`. Otherwise
 * failedInputs is [] and evidence.failedInputDetail is "unavailable".
 * Post-release fields stay unknown. Missing usage stays unreported.
 */
export type LearningUsageRecord = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedTokens?: number | null;
  reasoningTokens?: number | null;
  billedUsd?: number | null;
  measurement?: "measured" | "proxy" | "heuristic";
};

export type LearningExtras = {
  ledger?: { rounds?: ReadonlyArray<{ round?: number }> } | null;
  usage?: { records?: readonly LearningUsageRecord[] } | null;
  /** Accepted so a later phase can pass them. P0 does not read them. */
  acceptance?: unknown;
  delivery?: unknown;
};

export function outcomeId(requestId: string, seq: number, event: string, gate: string): string {
  return createHash("sha256").update(`${requestId}|${seq}|${event}|${gate}`).digest("hex");
}

export function buildOutcomes(trace: HandoffTrace, extras?: LearningExtras): OutcomeV1[] {
  if (!trace.requestId || (trace.pid !== "PID-ER" && trace.pid !== "PID-NC")) return [];
  if (trace.timeline.length === 0) return [];
  const pid = trace.pid;
  const pidVersion = trace.pidVersion ?? "unreported";
  const gates = gateOutcomes(trace, pid, pidVersion);
  const request = requestOutcome(trace, pid, pidVersion, gates, extras);
  return [...gates, request];
}

function gateOutcomes(trace: HandoffTrace, pid: "PID-ER" | "PID-NC", pidVersion: string): GateOutcomeV1[] {
  const askedAtByGate = new Map<string, string>();
  const out: GateOutcomeV1[] = [];
  for (const line of trace.timeline) {
    const gate = line.gate ?? line.stage ?? "";
    if (line.event === "gate-ask" && gate) askedAtByGate.set(gate, line.at);
    if (line.event !== "gate-decision" || !gate) continue;
    const decidedBy = (line.decidedBy ?? "").trim();
    if (!decidedBy) continue;
    const decisionKind = decidedBy.startsWith("rule:") ? "rule" : "human";
    const message = isRecord(line.message) ? line.message : undefined;
    const extracted = readFailed(message);
    const evidence = extracted.evidence;
    if (extracted.failed === null && (decisionKind === "rule" || messageResult(message) === "human")) {
      evidence.failedInputDetail = "unavailable";
    }
    const askedAt = askedAtByGate.get(gate);
    const latency = askedAt ? elapsed(askedAt, line.at) : undefined;
    const row: GateOutcomeV1 = {
      schema: "outcome.v1",
      kind: "gate",
      id: outcomeId(line.requestId, line.seq, line.event, gate),
      requestId: line.requestId,
      pid,
      pidVersion,
      gate,
      decidedBy,
      decisionKind,
      result: decisionResult(line, message),
      failedInputs: extracted.failed ?? [],
      evidence,
      decidedAt: line.at,
      flowRulesVersion: typeof message?.flowRulesVersion === "string" ? message.flowRulesVersion : "unreported",
    };
    if (decisionKind === "rule") row.ruleId = decidedBy.slice("rule:".length);
    if (askedAt) row.askedAt = askedAt;
    if (latency !== undefined) row.latencyMs = latency;
    out.push(GateOutcomeSchema.parse(row));
  }
  return out;
}

function requestOutcome(
  trace: HandoffTrace,
  pid: "PID-ER" | "PID-NC",
  pidVersion: string,
  gates: readonly GateOutcomeV1[],
  extras: LearningExtras | undefined,
): RequestOutcomeV1 {
  const timeline = trace.timeline;
  const first = timeline[0];
  const last = timeline[timeline.length - 1];
  if (!first || !last) {
    throw new Error("request outcome needs at least one log line");
  }
  const startedAt = first.at;
  const finalStatus = statusOf(timeline, gates);
  const ledgerProvided = extras?.ledger != null;
  const remediationRounds = ledgerProvided ? countRounds(extras?.ledger) : 0;
  let firstPassGreen: boolean | null = null;
  if (ledgerProvided && remediationRounds > 0) firstPassGreen = false;
  else if (ledgerProvided && finalStatus === "done") firstPassGreen = true;
  const tokens = tokenFigures(extras?.usage?.records);
  const row: RequestOutcomeV1 = {
    schema: "outcome.v1",
    kind: "request",
    id: outcomeId(trace.requestId, 0, "request", ""),
    requestId: trace.requestId,
    pid,
    startedAt,
    finalStatus,
    stageDurationsMs: stageDurations(timeline),
    rejectCount: timeline.filter((line) => line.event === "reject").length,
    anomalyCount: countAnomalies(timeline),
    remediationRounds,
    escalations: countEscalations(timeline),
    firstPassGreen,
    tokens,
    costUsd: measuredCost(extras?.usage?.records),
    post: { deployResult: "unknown", reverted: null, incident: null },
  };
  if (finalStatus !== "open" && last) row.endedAt = last.at;
  return RequestOutcomeSchema.parse(row);
}

function statusOf(timeline: readonly TraceLine[], gates: readonly GateOutcomeV1[]): RequestOutcomeV1["finalStatus"] {
  if (gates.some((gate) => gate.gate === "release-gate" && gate.result === "approved")) return "done";
  if (timeline.some((line) => line.event === "reject") || gates.some((gate) => gate.result === "rejected")) return "rejected";
  if (timeline.some((line) => isRecord(line.message) && line.message.status === "stopped")) return "stopped";
  return "open";
}

function stageDurations(timeline: readonly TraceLine[]): Record<string, number> {
  const transitions = timeline.filter((line) => line.event === "transition");
  const durations: Record<string, number> = {};
  for (let i = 0; i < transitions.length - 1; i += 1) {
    const current = transitions[i];
    const next = transitions[i + 1];
    if (!current || !next) continue;
    const ms = elapsed(current.at, next.at);
    if (ms === undefined) continue;
    const stage = current.stage ?? "unknown";
    durations[stage] = (durations[stage] ?? 0) + ms;
  }
  return durations;
}

function countAnomalies(timeline: readonly TraceLine[]): number {
  let n = 0;
  for (const line of timeline) {
    if (line.event === "anomaly") n += 1;
    n += line.anomalies?.length ?? 0;
  }
  return n;
}

function countEscalations(timeline: readonly TraceLine[]): number {
  let n = 0;
  for (const line of timeline) {
    const message = line.message;
    if (!isRecord(message)) continue;
    if (message.action === "escalate" || message.type === "escalate") n += 1;
  }
  return n;
}

function countRounds(ledger: LearningExtras["ledger"]): number {
  const rounds = ledger?.rounds ?? [];
  return rounds.filter((round) => typeof round.round === "number" && round.round >= 1).length;
}

function tokenFigures(records: readonly LearningUsageRecord[] | undefined): RequestOutcomeV1["tokens"] {
  if (!records || records.length === 0) return { total: null, measurement: "unreported" };
  let total = 0;
  let any = false;
  let estimated = false;
  for (const record of records) {
    if (record.measurement && record.measurement !== "measured") estimated = true;
    for (const value of [record.inputTokens, record.outputTokens, record.cachedTokens, record.reasoningTokens]) {
      if (typeof value === "number" && Number.isFinite(value)) {
        total += value;
        any = true;
      }
    }
  }
  if (!any) return { total: null, measurement: "unreported" };
  return { total, measurement: estimated ? "estimated" : "measured" };
}

/** Billed USD only. A price-table estimate is not a cost. */
function measuredCost(records: readonly LearningUsageRecord[] | undefined): number | null {
  if (!records) return null;
  let sum = 0;
  let any = false;
  for (const record of records) {
    if (record.measurement !== "measured") continue;
    if (typeof record.billedUsd === "number" && Number.isFinite(record.billedUsd)) {
      sum += record.billedUsd;
      any = true;
    }
  }
  return any ? sum : null;
}

function decisionResult(line: TraceLine, message: Record<string, unknown> | undefined): GateOutcomeV1["result"] {
  const marked = messageResult(message);
  if (marked === "human") return "human-required";
  if (marked === "approved" || marked === "rejected") return marked;
  const humanGate = isRecord(message?.humanGate) ? message.humanGate : undefined;
  if (humanGate?.status === "approved") return "approved";
  if (humanGate?.status === "rejected") return "rejected";
  const verbatim = (line.verbatim ?? "").trim();
  if (/^approve/i.test(verbatim)) return "approved";
  if (/^reject/i.test(verbatim)) return "rejected";
  if (marked === "auto") return "approved";
  return "human-required";
}

function messageResult(message: Record<string, unknown> | undefined): string | null {
  const value = message?.result ?? message?.decision;
  return typeof value === "string" ? value : null;
}

function readFailed(message: Record<string, unknown> | undefined): {
  failed: string[] | null;
  evidence: Record<string, unknown>;
} {
  const evidence = isRecord(message?.evidence) ? { ...message.evidence } : {};
  const direct = stringList(message?.failed);
  if (direct) return { failed: direct, evidence };
  const nested = isRecord(message?.["rule-evaluated"]) ? message["rule-evaluated"] : undefined;
  const fromNested = stringList(nested?.failed);
  if (fromNested) return { failed: fromNested, evidence };
  return { failed: null, evidence };
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value;
}

function elapsed(start: string, end: string): number | undefined {
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return ms;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
