import type { AcceptanceReport } from "../acceptance/index.js";
import type { HandoffTrace, TraceLine } from "../handoff/log.js";
import type { FindingLedger } from "../remediation/ledger.js";
import type { ManagementUsageResult } from "./management-usage.js";
import {
  CONSUMPTION_SOURCES,
  CONSUMPTION_SURFACES,
  DEFAULT_SURFACE,
  type ConsumptionSource,
  type ConsumptionSurface,
  type UsageRecord,
} from "./usage.js";
import { buildQuoteGrokCost, type QuoteGrokCost } from "../quote-cost.js";

/**
 * delivery-report.v1: Lead's delivery completion report for one PID-ER or PID-NC request.
 * Built only from records Release Desk already keeps (Release Desk Log trace, finding ledger,
 * acceptance report, delivery-usage.v1 lines, optional Management API window). No LLM call.
 * Every number is labelled measured, estimated or unreported. Nothing is invented.
 */
export const DELIVERY_REPORT_SCHEMA = "delivery-report.v1" as const;
export const DELIVERY_REPORT_FLAG = "RELEASEDESK_DELIVERY_REPORT";

export type Measurement = "measured" | "estimated" | "unreported";

export type TokenFigures = {
  input: number | null;
  output: number | null;
  cached: number | null;
  reasoning: number | null;
  total: number | null;
  apiCalls: number;
  billedUsd: number | null;
  estUsd: number | null;
};

export type ConsumptionLine = TokenFigures & {
  source: ConsumptionSource | "remediation-reviews";
  surface: ConsumptionSurface;
  measurement: Measurement;
  models: string[];
  remediationTotal: number | null;
  retries: number;
  duplicatesDropped: number;
  note: string;
};

export type DeliveryReport = {
  schema: typeof DELIVERY_REPORT_SCHEMA;
  generatedAt: string;
  status: "completed" | "in-progress";
  owner: "lead";
  llmCalls: 0;
  customer: string | null;
  application: string | null;
  requestId: string;
  requestType: "PID-ER" | "PID-NC" | null;
  approvedScope: { refs: string[]; financeApproval: GateView | null };
  acceptanceCriteria: { id: string; status: string }[] | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  durationText: string | null;
  requirements: { total: number; verified: number } | null;
  tests: { passed: boolean | null; summary: string | null; acceptance: AcceptanceReport["totals"] | null; coverage: number | null };
  security: {
    findingsTotal: number | null;
    open: number | null;
    closed: number | null;
    deferred: number | null;
    remediationRounds: number | null;
    bySeverity: Record<string, number> | null;
  };
  risks: string[];
  approvals: GateView[];
  finalPr: string | null;
  finalCommitSha: string | null;
  consumption: {
    lines: ConsumptionLine[];
    bySurface: Record<ConsumptionSurface, { total: number | null; measured: number; estimated: number; billedUsd: number | null; estUsd: number | null }>;
    total: { measured: number; estimated: number; billedUsd: number | null; estUsd: number | null };
    remediation: number | null;
    budget: { tokenBudget: number; used: number; pct: number; basis: string } | null;
    management: ManagementUsageResult | null;
    notes: string[];
    /** Grok/token half of a two-part quote, built from the same recorded usage. */
    grokCost: QuoteGrokCost;
  };
};

export type GateView = { gate: string; status: "approved" | "rejected" | "pending" | "decided"; decidedBy: string | null; at: string | null; verbatim: string | null };

function msg(line: TraceLine): Record<string, unknown> | null {
  return line.message && typeof line.message === "object" ? (line.message as Record<string, unknown>) : null;
}

function gateStatus(line: TraceLine): GateView["status"] {
  const hg = msg(line)?.humanGate as { status?: string } | null | undefined;
  if (hg?.status === "approved" || hg?.status === "rejected") return hg.status;
  const v = (line.verbatim ?? "").trim();
  if (/^approve/i.test(v)) return "approved";
  if (/^reject/i.test(v)) return "rejected";
  return "decided";
}

function gateViews(trace: HandoffTrace): GateView[] {
  return trace.timeline
    .filter((l) => l.event === "gate-decision")
    .map((l) => ({ gate: l.gate ?? l.stage ?? "", status: gateStatus(l), decidedBy: l.decidedBy ?? null, at: l.at, verbatim: l.verbatim ?? null }));
}

function lastField<T>(trace: HandoffTrace, key: string, guard: (v: unknown) => v is T): T | null {
  for (let i = trace.timeline.length - 1; i >= 0; i--) {
    const m = msg(trace.timeline[i]!);
    const v = m?.[key];
    if (guard(v)) return v;
  }
  return null;
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

export function formatDuration(ms: number): string {
  const mins = Math.round(ms / 60_000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return [d ? `${d}d` : "", h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}

function addNullable(a: number | null, b: number | null): number | null {
  if (b === null) return a;
  return (a ?? 0) + b;
}

function repoFromPr(pr: string | null): string | null {
  const m = pr?.match(/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/);
  return m?.[1] ?? null;
}

/** Drop repeated lines for one response id (the same response logged twice is one call). */
function dedupe(records: readonly UsageRecord[]): { kept: UsageRecord[]; dropped: Map<string, number> } {
  const seen = new Set<string>();
  const kept: UsageRecord[] = [];
  const dropped = new Map<string, number>();
  for (const r of records) {
    if (r.responseId) {
      const key = `${r.source}:${r.responseId}`;
      if (seen.has(key)) {
        dropped.set(r.source, (dropped.get(r.source) ?? 0) + 1);
        continue;
      }
      seen.add(key);
    }
    kept.push(r);
  }
  return { kept, dropped };
}

/** total = reported total, else input + output. Cached and reasoning are never added on top. */
function recordTotal(r: UsageRecord): number | null {
  if (r.totalTokens !== null) return r.totalTokens;
  if (r.inputTokens !== null && r.outputTokens !== null) return r.inputTokens + r.outputTokens;
  return null;
}

function emptyLine(source: ConsumptionLine["source"], surface: ConsumptionSurface, note: string): ConsumptionLine {
  return {
    source,
    surface,
    measurement: "unreported",
    models: [],
    input: null,
    output: null,
    cached: null,
    reasoning: null,
    total: null,
    apiCalls: 0,
    billedUsd: null,
    estUsd: null,
    remediationTotal: null,
    retries: 0,
    duplicatesDropped: 0,
    note,
  };
}

function ledgerReviewTokens(ledger: FindingLedger | null): { total: number | null; remediation: number | null } {
  if (!ledger) return { total: null, remediation: null };
  let total: number | null = null;
  let remediation: number | null = null;
  for (const r of ledger.rounds) {
    total = addNullable(total, r.tokensUsed);
    if (r.round > 0) remediation = addNullable(remediation, r.tokensUsed);
  }
  return { total, remediation };
}

/** Builder/Cursor tokens per round: ledger buildTokensUsed, else build-result messages; one value per round. */
function buildTokensByRound(trace: HandoffTrace, ledger: FindingLedger | null): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of ledger?.rounds ?? []) {
    if (typeof r.buildTokensUsed === "number") out.set(r.round, r.buildTokensUsed);
  }
  for (const line of trace.timeline) {
    const m = msg(line);
    if (m?.kind !== "build-result" || typeof m.buildTokensUsed !== "number") continue;
    const round = typeof m.remediationRound === "number" ? m.remediationRound : 0;
    if (!out.has(round)) out.set(round, m.buildTokensUsed);
  }
  return out;
}

export function buildDeliveryReport(input: {
  trace: HandoffTrace;
  ledger?: FindingLedger | null;
  acceptance?: AcceptanceReport | null;
  usage?: readonly UsageRecord[];
  management?: ManagementUsageResult | null;
  customer?: string | null;
  application?: string | null;
  now?: Date;
}): DeliveryReport {
  const { trace } = input;
  const ledger = input.ledger ?? null;
  const acceptance = input.acceptance ?? null;
  const approvals = gateViews(trace);
  const release = [...approvals].reverse().find((g) => g.gate === "release-gate");
  const completed = release?.status === "approved";
  const startedAt = trace.timeline[0]?.at ?? null;
  const completedAt = completed ? release!.at : null;
  const durationMs =
    startedAt && completedAt ? Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)) : null;

  const refs = new Set<string>();
  for (const line of trace.timeline) {
    for (const ref of (msg(line)?.artifactRefs as unknown[] | undefined) ?? []) {
      if (isStr(ref) && /^(scope|fde|requirements|baseline|catalogue|finance):/i.test(ref)) refs.add(ref);
    }
  }
  const finalPr = lastField(trace, "prUrl", isStr);
  const finalSha = lastField(trace, "commitSha", isStr);

  const findings = ledger?.findings ?? null;
  const bySeverity: Record<string, number> | null = findings ? {} : null;
  for (const f of findings ?? []) bySeverity![f.severity] = (bySeverity![f.severity] ?? 0) + 1;
  const openFindings = findings?.filter((f) => f.status === "open" || f.status === "reopened") ?? [];
  const deferredFindings = findings?.filter((f) => f.status === "deferred") ?? [];

  const risks: string[] = [];
  for (const f of openFindings) risks.push(`Open ${f.severity} finding ${f.id}: ${f.title}`);
  for (const f of deferredFindings) {
    risks.push(`Deferred ${f.severity} finding ${f.id}${f.deferral ? ` (by ${f.deferral.decidedBy})` : " (no human deferral record)"}`);
  }
  for (const a of trace.anomalies) risks.push(`Log anomaly ${a}`);
  if (!ledger) risks.push("Finding ledger not available: security findings unreported.");
  if (!completed) risks.push("Release gate not approved yet: interim report.");

  // ---- consumption
  const notes: string[] = [];
  const { kept, dropped } = dedupe(input.usage ?? []);
  const lines: ConsumptionLine[] = [];
  for (const source of CONSUMPTION_SOURCES) {
    const recs = kept.filter((r) => r.source === source);
    const line = emptyLine(source, recs[0]?.surface ?? DEFAULT_SURFACE[source], "no usage recorded for this request");
    line.duplicatesDropped = dropped.get(source) ?? 0;
    if (recs.length) {
      line.measurement = recs.every((r) => r.measurement === "measured") ? "measured" : "estimated";
      line.note = recs.some((r) => r.measurement === "measured") && line.measurement === "estimated" ? "mix of measured and estimated" : "";
      line.models = [...new Set(recs.map((r) => r.model).filter(isStr))];
      for (const r of recs) {
        line.input = addNullable(line.input, r.inputTokens);
        line.output = addNullable(line.output, r.outputTokens);
        line.cached = addNullable(line.cached, r.cachedTokens);
        line.reasoning = addNullable(line.reasoning, r.reasoningTokens);
        line.total = addNullable(line.total, recordTotal(r));
        line.apiCalls += r.apiCalls;
        line.billedUsd = addNullable(line.billedUsd, r.billedUsd);
        line.estUsd = addNullable(line.estUsd, r.estUsd);
        if ((r.remediationRound ?? 0) > 0) line.remediationTotal = addNullable(line.remediationTotal, recordTotal(r));
        if (r.retryOf) line.retries += 1;
      }
    }
    lines.push(line);
  }

  // Ledger review totals are a fallback only: per-call records win so nothing is counted twice.
  const hasReviewRecords = kept.some((r) => r.source === "owasp-review" || r.source === "release-intelligence");
  const ledgerTokens = ledgerReviewTokens(ledger);
  if (!hasReviewRecords && ledgerTokens.total !== null) {
    const l = emptyLine("remediation-reviews", "grok-api", "OWASP + Release Intelligence combined, from finding-ledger rounds (used because no per-call records exist)");
    l.measurement = "estimated";
    l.total = ledgerTokens.total;
    l.remediationTotal = ledgerTokens.remediation;
    lines.push(l);
  } else if (hasReviewRecords && ledgerTokens.total !== null) {
    notes.push("Ledger round tokens ignored: per-call review records exist (no double count).");
  }
  const cursorLine = lines.find((l) => l.source === "cursor-cloud-agent")!;
  const build = buildTokensByRound(trace, ledger);
  if (cursorLine.measurement === "unreported" && build.size) {
    cursorLine.measurement = "estimated";
    cursorLine.note = "Builder-reported buildTokensUsed (one value per round)";
    for (const [round, tokens] of build) {
      cursorLine.total = addNullable(cursorLine.total, tokens);
      if (round > 0) cursorLine.remediationTotal = addNullable(cursorLine.remediationTotal, tokens);
    }
  }

  const bySurface = Object.fromEntries(
    CONSUMPTION_SURFACES.map((s) => [s, { total: null as number | null, measured: 0, estimated: 0, billedUsd: null as number | null, estUsd: null as number | null }]),
  ) as DeliveryReport["consumption"]["bySurface"];
  const total = { measured: 0, estimated: 0, billedUsd: null as number | null, estUsd: null as number | null };
  let remediation: number | null = null;
  for (const l of lines) {
    if (l.total === null) continue;
    const slot = bySurface[l.surface];
    slot.total = addNullable(slot.total, l.total);
    if (l.measurement === "measured") {
      slot.measured += l.total;
      total.measured += l.total;
    } else {
      slot.estimated += l.total;
      total.estimated += l.total;
    }
    slot.billedUsd = addNullable(slot.billedUsd, l.billedUsd);
    slot.estUsd = addNullable(slot.estUsd, l.estUsd);
    total.billedUsd = addNullable(total.billedUsd, l.billedUsd);
    total.estUsd = addNullable(total.estUsd, l.estUsd);
    remediation = addNullable(remediation, l.remediationTotal);
  }
  if (bySurface["grok-bot-app"].total === null) {
    notes.push("Grok Bot app chat usage is not exposed per request: unreported unless a bot records it.");
  }

  const budgetMsg = lastField(trace, "budget", (v): v is { tokenBudget: number } => typeof (v as { tokenBudget?: unknown })?.tokenBudget === "number");
  const budgetUsed = remediation ?? 0;
  const budget = budgetMsg
    ? {
        tokenBudget: budgetMsg.tokenBudget,
        used: budgetUsed,
        pct: Math.round((budgetUsed / budgetMsg.tokenBudget) * 1000) / 10,
        basis: "remediation tokens recorded (measured + estimated) vs the handoff remediation budget",
      }
    : null;

  const criteria = acceptance?.criteria ?? null;
  return {
    schema: DELIVERY_REPORT_SCHEMA,
    generatedAt: (input.now ?? new Date()).toISOString(),
    status: completed ? "completed" : "in-progress",
    owner: "lead",
    llmCalls: 0,
    customer: input.customer ?? kept.find((r) => r.customer)?.customer ?? null,
    application: input.application ?? repoFromPr(finalPr),
    requestId: trace.requestId,
    requestType: trace.pid,
    approvedScope: { refs: [...refs], financeApproval: [...approvals].reverse().find((g) => g.gate === "finance-approval") ?? null },
    acceptanceCriteria: criteria ? criteria.map((c) => ({ id: c.id, status: c.status })) : null,
    startedAt,
    completedAt,
    durationMs,
    durationText: durationMs === null ? null : formatDuration(durationMs),
    requirements: criteria ? { total: criteria.length, verified: criteria.filter((c) => c.status === "passed").length } : null,
    tests: {
      passed: lastField(trace, "testsPassed", isBool),
      summary: lastField(trace, "testsSummary", isStr),
      acceptance: acceptance?.totals ?? null,
      coverage: acceptance?.coverage.linesPct ?? null,
    },
    security: {
      findingsTotal: findings ? findings.length : null,
      open: findings ? openFindings.length : null,
      closed: findings ? findings.filter((f) => f.status === "closed").length : null,
      deferred: findings ? deferredFindings.length : null,
      remediationRounds: ledger ? Math.max(0, ...ledger.rounds.map((r) => r.round)) : null,
      bySeverity,
    },
    risks,
    approvals,
    finalPr,
    finalCommitSha: finalSha,
    consumption: {
      lines,
      bySurface,
      total,
      remediation,
      budget,
      management: input.management ?? null,
      notes,
      grokCost: buildQuoteGrokCost({
        usage: kept,
        builderTokens: [...build.values()].map((tokensUsed) => ({ tokensUsed })),
      }),
    },
  };
}

const n = (v: number | null) => (v === null ? "unreported" : v.toLocaleString("en-IN"));
const usd = (v: number | null) => (v === null ? "not reported" : `$${v.toFixed(4)}`);

/** Plain Markdown for Lead's chat or the PR. Same data as the UI. */
export function renderDeliveryReportMarkdown(r: DeliveryReport): string {
  const out: string[] = [];
  out.push(`## Delivery completion report ${r.requestId} (${r.status})`);
  out.push(`Customer: ${r.customer ?? "not recorded"} · Application: ${r.application ?? "not recorded"} · Type: ${r.requestType ?? "unknown"}`);
  out.push(`Started ${r.startedAt ?? "unknown"} · Completed ${r.completedAt ?? "not yet"} · Duration ${r.durationText ?? "n/a"}`);
  out.push(`Approved scope: ${r.approvedScope.refs.join(", ") || "no scope refs recorded"}`);
  out.push(`Requirements verified: ${r.requirements ? `${r.requirements.verified}/${r.requirements.total}` : "unreported"}`);
  out.push(`Tests: ${r.tests.passed === null ? "unreported" : r.tests.passed ? "passed" : "failed"}${r.tests.summary ? ` (${r.tests.summary})` : ""}`);
  out.push(`Security: ${r.security.findingsTotal === null ? "unreported" : `${r.security.findingsTotal} findings, ${r.security.open} open, ${r.security.deferred} deferred, ${r.security.remediationRounds} remediation round(s)`}`);
  out.push(`Approvals: ${r.approvals.map((g) => `${g.gate} ${g.status}${g.decidedBy ? ` by ${g.decidedBy}` : ""}`).join("; ") || "none recorded"}`);
  out.push(`Final PR: ${r.finalPr ?? "none"} @ ${r.finalCommitSha ?? "no SHA"}`);
  if (r.risks.length) out.push(`Risks and exceptions:\n${r.risks.map((x) => `- ${x}`).join("\n")}`);
  out.push("", "| Source | Surface | Basis | Input | Output | Cached | Reasoning | Total | Calls | Model | Billed | Estimate |", "|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const l of r.consumption.lines) {
    out.push(`| ${l.source} | ${l.surface} | ${l.measurement} | ${n(l.input)} | ${n(l.output)} | ${n(l.cached)} | ${n(l.reasoning)} | ${n(l.total)} | ${l.apiCalls} | ${l.models.join(", ") || "-"} | ${usd(l.billedUsd)} | ${l.estUsd === null ? "n/a" : `${usd(l.estUsd)} est.`} |`);
  }
  const t = r.consumption.total;
  out.push("", `Approximate AI consumption: ${n(t.measured)} measured + ${n(t.estimated)} estimated tokens; billed ${usd(t.billedUsd)}; estimate ${t.estUsd === null ? "n/a" : usd(t.estUsd)} (not a bill). Remediation: ${n(r.consumption.remediation)}.`);
  const gc = r.consumption.grokCost;
  if (gc) {
    out.push("", "Grok API token cost (quote part, USD):");
    for (const s of gc.steps) {
      out.push(`- ${s.label}: ${s.status === "not-run" ? "not run" : `${n(s.tokens)} tokens, ${s.status}${s.billedUsd !== null ? `, billed ${usd(s.billedUsd)}` : ""}${s.estUsd !== null ? `, estimate ${usd(s.estUsd)}` : ""}`}`);
    }
    out.push(`Total: ${gc.totalUsd === null ? "n/a" : usd(gc.totalUsd)} (${gc.totalKind}). Prices: ${gc.priceTableSource} (checked ${gc.priceTableChecked}).`);
  }
  if (r.consumption.budget) out.push(`Budget: ${n(r.consumption.budget.used)} of ${n(r.consumption.budget.tokenBudget)} (${r.consumption.budget.pct}%), ${r.consumption.budget.basis}.`);
  const m = r.consumption.management;
  if (m) out.push(m.status === "ok" ? `xAI Management API (team-wide window ${m.window.startTime} to ${m.window.endTime} ${m.window.timezone}, not request-attributed): ${n(m.totalTokenUnits)} token units, ${usd(m.totalUsd)}.` : `xAI Management API: ${m.status} (${m.reason}).`);
  for (const note of r.consumption.notes) out.push(`Note: ${note}`);
  out.push("Generated by code from Release Desk records. No LLM call.");
  return out.join("\n");
}
