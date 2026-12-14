import type { GateOutcomeV1, RequestOutcomeV1 } from "./schema.js";

/** Small deny-list for first-person and blame wording. The renderer stays on the system. */
export const BLAME_DENY = [/\bI\b/, /\bme\b/, /\bmy\b/, /\bwe\b/, /\bour\b/, /\bblame\b/, /\bfault\b/, /\bnegligent\b/];

export type RetroTrigger = "gate-reject-after-auto-approve" | "remediation-cap" | "revert" | "anomaly" | "human-override";

const DEFAULT_REMEDIATION_CAP = 2;

export function retroTriggers(
  requests: readonly RequestOutcomeV1[],
  gates: readonly GateOutcomeV1[],
): RetroTrigger[] {
  const fired = new Set<RetroTrigger>();
  for (const request of requests) {
    if (request.remediationRounds >= DEFAULT_REMEDIATION_CAP) fired.add("remediation-cap");
    if (request.post.reverted === true) fired.add("revert");
    if (request.anomalyCount > 0) fired.add("anomaly");
  }
  const byRequest = new Map<string, GateOutcomeV1[]>();
  for (const gate of gates) {
    const bucket = byRequest.get(gate.requestId) ?? [];
    bucket.push(gate);
    byRequest.set(gate.requestId, bucket);
  }
  for (const rows of byRequest.values()) {
    const ordered = [...rows].sort((a, b) => a.decidedAt.localeCompare(b.decidedAt));
    let sawAuto = false;
    for (const row of ordered) {
      if (row.decisionKind === "rule" && row.result === "approved") sawAuto = true;
      if (sawAuto && row.result === "rejected") fired.add("gate-reject-after-auto-approve");
      const rule = ordered.find((other) => other.gate === row.gate && other.decisionKind === "rule");
      if (row.decisionKind === "human" && rule && rule.result !== row.result) fired.add("human-override");
    }
  }
  return [...fired];
}

export function renderRetro(
  requests: readonly RequestOutcomeV1[],
  gates: readonly GateOutcomeV1[],
  opts?: { proposalIds?: readonly string[] },
): string {
  const request = requests[0];
  const triggers = retroTriggers(requests, gates);
  const lines: string[] = [
    "# Post-release retro",
    "",
    "## Summary",
    "",
    request
      ? `Request ${request.requestId} (${request.pid}) ended ${request.finalStatus}. Triggers: ${triggers.length ? triggers.join(", ") : "none"}.`
      : "No request outcome was recorded.",
    "",
    "## Impact",
    "",
    impactLine(request),
    "",
    "## Timeline (IST)",
    "",
  ];
  if (request) lines.push(`- start ${toIst(request.startedAt)}`);
  for (const gate of gates) lines.push(`- ${toIst(gate.decidedAt)} ${gate.gate} ${gate.result} decided by ${gate.decidedBy}`);
  if (request?.endedAt) lines.push(`- end ${toIst(request.endedAt)}`);
  if (!request && gates.length === 0) lines.push("- no timeline recorded");
  lines.push("", "## Gates and who or what decided", "");
  if (gates.length === 0) lines.push("- none recorded");
  for (const gate of gates) {
    const inputs = gate.failedInputs.length ? ` failed inputs: ${gate.failedInputs.join(", ")}` : "";
    lines.push(`- ${gate.gate}: ${gate.result} by ${gate.decidedBy}${inputs}`);
  }
  lines.push("", "## Root causes (system, blameless)", "");
  const causes = gates.flatMap((gate) => gate.failedInputs.map((input) => `${gate.gate} stayed with a human because input ${input} failed the rule check`));
  lines.push(causes.length ? causes.map((cause) => `- ${cause}`).join("\n") : "- No system cause recorded in the outcome rows.");
  lines.push("", "## What worked", "");
  const approved = gates.filter((gate) => gate.result === "approved");
  lines.push(approved.length ? approved.map((gate) => `- ${gate.gate} approved by ${gate.decidedBy}`).join("\n") : "- No approval recorded in these rows.");
  lines.push("", "## Follow-ups (owner, due, rule or eval or skill reference)", "");
  lines.push("- [ ] owner: unassigned. due: unset. ref: none");
  lines.push("", "## Proposed rule changes", "");
  const ids = opts?.proposalIds ?? [];
  lines.push(ids.length ? ids.map((id) => `- proposal \`${id}\` status proposed (never applied automatically)`).join("\n") : "- none");
  lines.push("", "## Regression case to add", "");
  lines.push("- [ ] add a regression case when an escaped defect is recorded");
  lines.push("");
  return lines.join("\n");
}

function impactLine(request: RequestOutcomeV1 | undefined): string {
  if (!request) return "Impact unreported.";
  const cost = request.costUsd === null ? "unreported" : String(request.costUsd);
  const tokens = request.tokens.total === null ? "unreported" : String(request.tokens.total);
  const deploy = request.post.deployResult;
  return `Tokens ${tokens} (${request.tokens.measurement}). Cost USD ${cost}. Deploy result ${deploy}. Reverted ${label(request.post.reverted)}. Incident ${label(request.post.incident)}.`;
}

function label(value: boolean | null): string {
  if (value === null) return "unknown";
  return value ? "yes" : "no";
}

/** Formats an instant in IST (+05:30) from its epoch. Does not guess a missing timestamp. */
export function toIst(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const shifted = new Date(ms + 5.5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+05:30`;
}
