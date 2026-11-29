import { z } from "zod";
import type { ProcessDefinition } from "./process-defs.js";

export type { ProcessDefinition } from "./process-defs.js";
import { validateHandoffMessage, type HandoffCode } from "./schema.js";
import { RemediationLogEntrySchema, type RemediationLogEntry } from "../remediation/log-entry.js";

export const LOG_EVENTS = [
  "sent",
  "received",
  "reject",
  "gate-ask",
  "gate-decision",
  "transition",
  "note",
  "anomaly",
  /** One remediation round from the finding ledger (remediation-policy.v1). */
  "remediation",
] as const;

export type LogEvent = (typeof LOG_EVENTS)[number];

/** ISO-8601 timestamp with a numeric offset or Z. */
export const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export const LogLineSchema = z
  .object({
    requestId: z.string().regex(/^REQ-[A-Za-z0-9-]+$/),
    seq: z.number().int(),
    at: z.string().regex(ISO_WITH_OFFSET, "ISO-8601 with offset"),
    event: z.enum(LOG_EVENTS),
    pid: z.enum(["PID-ER", "PID-NC"]),
    pidVersion: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
    kind: z.string().min(1).optional(),
    stage: z.string().min(1).optional(),
    action: z.string().min(1).optional(),
    summary: z.string().min(1),
    gate: z.string().min(1).optional(),
    gateOwner: z.string().min(1).optional(),
    decidedBy: z.string().min(1).nullable().optional(),
    verbatim: z.string().optional(),
    rejectCode: z.string().min(1).optional(),
    confirmations: z.array(z.string()).optional(),
    anomalies: z.array(z.string()).optional(),
    message: z.record(z.string(), z.unknown()).optional(),
    /** Remediation round payload. Present on event "remediation" only. Optional: older lines have none. */
    remediation: RemediationLogEntrySchema.optional(),
  })
  .strict()
  .superRefine((line, ctx) => {
    if (line.event === "remediation" && !line.remediation) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["remediation"], message: "event remediation carries a remediation payload" });
    }
    if (line.event !== "remediation" && line.remediation) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["remediation"], message: "remediation payload belongs on event remediation" });
    }
  });

export type LogLine = z.infer<typeof LogLineSchema>;

export type MalformedLogLine = {
  file: string;
  line: number;
  text: string;
  error: string;
};

export type MessageValidation =
  | { ok: true }
  | { ok: false; code: HandoffCode; errors: string[] };

export type TraceLine = LogLine & { messageValidation?: MessageValidation };

export type GateDecisionView = {
  gate: string;
  decidedBy: string | null;
  at: string;
  verbatim: string | null;
  gateOwner: string | null;
};

export type HandoffTrace = {
  requestId: string;
  pid: LogLine["pid"] | null;
  pidVersion: string | null;
  timeline: TraceLine[];
  currentStage: string | null;
  gateDecisions: GateDecisionView[];
  /** Remediation rounds the Log recorded, oldest first (latest copy per batch and round). */
  remediationRounds: RemediationLogEntry[];
  anomalies: string[];
};

export function parseJsonl(
  text: string,
  file = "import.jsonl",
): { lines: LogLine[]; malformed: MalformedLogLine[] } {
  const lines: LogLine[] = [];
  const malformed: MalformedLogLine[] = [];
  const rawLines = text.split(/\r?\n/);
  rawLines.forEach((raw, index) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch (err) {
      malformed.push({
        file,
        line: index + 1,
        text: trimmed.slice(0, 240),
        error: err instanceof Error ? err.message : "Invalid JSON",
      });
      return;
    }
    const result = LogLineSchema.safeParse(parsed);
    if (!result.success) {
      malformed.push({
        file,
        line: index + 1,
        text: trimmed.slice(0, 240),
        error: result.error.issues.map((issue) => `${issue.path.join(".") || "line"}: ${issue.message}`).join("; "),
      });
      return;
    }
    lines.push(result.data);
  });
  return { lines, malformed };
}

export function buildTrace(lines: readonly LogLine[], processes: readonly ProcessDefinition[]): HandoffTrace {
  const sorted = [...lines].sort((a, b) => a.seq - b.seq || a.at.localeCompare(b.at));
  const anomalies: string[] = [];
  const timeline: TraceLine[] = sorted.map((line) => {
    for (const anomaly of line.anomalies ?? []) {
      anomalies.push(`seq ${line.seq}: ${anomaly}`);
    }
    if (!line.message) return { ...line };
    const validated = validateHandoffMessage(line.message, processes);
    if (!validated.ok) {
      anomalies.push(`seq ${line.seq}: ${validated.code}`);
      return {
        ...line,
        messageValidation: { ok: false, code: validated.code, errors: validated.errors },
      };
    }
    return { ...line, messageValidation: { ok: true } };
  });
  const transitions = sorted.filter((line) => line.event === "transition");
  const lastTransition = transitions[transitions.length - 1];
  const gateDecisions: GateDecisionView[] = sorted
    .filter((line) => line.event === "gate-decision")
    .map((line) => ({
      gate: line.gate ?? line.stage ?? "",
      decidedBy: line.decidedBy ?? null,
      at: line.at,
      verbatim: line.verbatim ?? null,
      gateOwner: line.gateOwner ?? null,
    }));
  const byRound = new Map<string, RemediationLogEntry>();
  for (const line of sorted) {
    if (line.event === "remediation" && line.remediation) {
      byRound.set(`${line.remediation.batchId}#${line.remediation.round}`, line.remediation);
    }
  }
  const remediationRounds = [...byRound.values()].sort((a, b) => a.batchId.localeCompare(b.batchId) || a.round - b.round);
  const first = sorted[0];
  return {
    requestId: first?.requestId ?? "",
    pid: first?.pid ?? null,
    pidVersion: first?.pidVersion ?? null,
    timeline,
    currentStage: lastTransition?.stage ?? null,
    gateDecisions,
    remediationRounds,
    anomalies,
  };
}
