/**
 * Roll up usage.v1 records, bot-turn proxies from the request log, and Management API actuals.
 * Compare against the estimate when one was recorded. Numbers and IDs only (F1).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { proxyUsageV1, type UsageV1 } from "./record.js";
import { loadUsageHistory, readUsageV1, resolveUsageDir, writeUsageRollup, type SavedRollup } from "./store.js";
import { estimateRequestUsage, type ScopeSize, type UsageCostEstimate } from "./estimate.js";
import { fetchTeamUsage, type TeamUsageResult } from "./management.js";

export const BOT_PROXY_ACTORS = ["lead", "change-analyst", "fde", "standards", "security", "builder"] as const;

const TURN_KIND = /^(stage-handoff|consult|stage-return|consult-return|consult return|gate-ask|gate-decision)\b/i;

export type LogEventLite = {
  requestId?: string;
  actor?: string;
  kind?: string;
  stage?: string;
  atMs: number;
  atIso: string;
};

/** Parse a log timestamp without keeping message text. Accepts ISO, or "YYYY-MM-DD HH:MM[:SS] IST". */
export function parseLogTime(raw: unknown): { ms: number; iso: string } | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const s = raw.trim();
  const isoTry = Date.parse(s);
  if (Number.isFinite(isoTry)) return { ms: isoTry, iso: new Date(isoTry).toISOString() };
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\s*(IST|Asia\/Kolkata|UTC))?$/i);
  if (!m) return null;
  const clock = m[2] ?? "00:00:00";
  const sec = clock.length === 5 ? `${clock}:00` : clock;
  const zone = (m[3] ?? "IST").toUpperCase();
  const suffix = zone === "UTC" ? "Z" : "+05:30";
  const iso = `${m[1]}T${sec}${suffix}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? { ms, iso: new Date(ms).toISOString() } : null;
}

export function parseRequestLog(text: string): LogEventLite[] {
  const out: LogEventLite[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    const t = parseLogTime(obj.timestamp ?? obj.timestampIST ?? obj.at ?? obj.loggedAt);
    if (!t) continue;
    const actor = typeof obj.actor === "string" ? obj.actor : typeof obj.from === "string" ? obj.from : undefined;
    const kind = typeof obj.kind === "string" ? obj.kind : typeof obj.event === "string" ? obj.event : undefined;
    const stage = typeof obj.stage === "string" ? obj.stage : undefined;
    const requestId = typeof obj.requestId === "string" ? obj.requestId : undefined;
    out.push({ requestId, actor, kind, stage, atMs: t.ms, atIso: t.iso });
  }
  out.sort((a, b) => a.atMs - b.atMs);
  return out;
}

export function readRequestLog(
  requestId: string,
  env: Record<string, string | undefined> = process.env,
): LogEventLite[] {
  const dir = resolveUsageDir(env);
  if (!dir) return [];
  try {
    return parseRequestLog(readFileSync(join(dir, `${requestId}.jsonl`), "utf8"));
  } catch {
    return [];
  }
}

export function botProxyRecords(requestId: string, events: LogEventLite[]): UsageV1[] {
  const counts = new Map<string, { messages: number; turns: number; lastAt: string; stage: string | null }>();
  for (const e of events) {
    const actor = (e.actor ?? "").trim();
    if (!BOT_PROXY_ACTORS.includes(actor as (typeof BOT_PROXY_ACTORS)[number])) continue;
    const slot = counts.get(actor) ?? { messages: 0, turns: 0, lastAt: e.atIso, stage: e.stage ?? null };
    slot.messages += 1;
    if (e.kind && TURN_KIND.test(e.kind)) slot.turns += 1;
    slot.lastAt = e.atIso;
    if (e.stage) slot.stage = e.stage;
    counts.set(actor, slot);
  }
  return [...counts.entries()].map(([actor, s]) =>
    proxyUsageV1({
      requestId,
      stage: s.stage,
      actor,
      messages: s.messages,
      turns: s.turns,
      at: s.lastAt,
    }),
  );
}

export type UsageTotals = {
  inputTokens: number | null;
  cachedTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  billedUsd: number | null;
  durationMs: number | null;
  calls: number;
  messages: number;
  turns: number;
};

function add(a: number | null, b: number | null): number | null {
  if (b === null) return a;
  return (a ?? 0) + b;
}

function recordTokens(r: UsageV1): number | null {
  if (r.inputTokens !== null && r.outputTokens !== null) return r.inputTokens + r.outputTokens;
  return null;
}

export function sumUsage(records: UsageV1[]): UsageTotals {
  const t: UsageTotals = {
    inputTokens: null,
    cachedTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
    costUsd: null,
    billedUsd: null,
    durationMs: null,
    calls: 0,
    messages: 0,
    turns: 0,
  };
  for (const r of records) {
    if (r.measurement === "measured") {
      t.calls += 1;
      t.inputTokens = add(t.inputTokens, r.inputTokens);
      t.cachedTokens = add(t.cachedTokens, r.cachedTokens);
      t.outputTokens = add(t.outputTokens, r.outputTokens);
      t.reasoningTokens = add(t.reasoningTokens, r.reasoningTokens);
      t.totalTokens = add(t.totalTokens, recordTokens(r));
      t.costUsd = add(t.costUsd, r.costUsd);
      t.billedUsd = add(t.billedUsd, r.billedUsd);
      t.durationMs = add(t.durationMs, r.durationMs);
    } else if (r.measurement === "proxy") {
      t.messages += r.messages ?? 0;
      t.turns += r.turns ?? 0;
    }
  }
  if (t.costUsd !== null) t.costUsd = Math.round(t.costUsd * 1_000_000) / 1_000_000;
  if (t.billedUsd !== null) t.billedUsd = Math.round(t.billedUsd * 1_000_000) / 1_000_000;
  return t;
}

export function groupBy(records: UsageV1[], key: "stage" | "actor"): Record<string, UsageTotals> {
  const groups: Record<string, UsageV1[]> = {};
  for (const r of records) {
    const k = (key === "stage" ? r.stage : r.actor) ?? "unspecified";
    (groups[k] ??= []).push(r);
  }
  return Object.fromEntries(Object.entries(groups).map(([k, rs]) => [k, sumUsage(rs)]));
}

export type ReconcileResult = {
  managementStatus: TeamUsageResult["status"] | "skipped";
  managementReason?: string;
  httpStatus?: number;
  endpoint?: string;
  acls?: string[];
  managementTokens: number | null;
  managementUsd: number | null;
  measuredTokens: number | null;
  measuredBilledUsd: number | null;
  measuredCostUsd: number | null;
  unattributedTokens: number | null;
  unattributedUsd: number | null;
  byActor: Record<string, { managementTokens: number | null; managementUsd: number | null; measuredTokens: number | null; measuredCostUsd: number | null }>;
  note: string;
};

export function reconcileUsage(input: {
  measured: UsageV1[];
  management: TeamUsageResult;
}): ReconcileResult {
  const measuredOnly = input.measured.filter((r) => r.measurement === "measured");
  const measured = sumUsage(measuredOnly);
  const note =
    "Management API usage is the authoritative actual cost for the team window (hourly IST buckets, grouped by API key). " +
    "Per-call usage.v1 records attribute that spend to this request. " +
    "Tokens used by other requests in the same hour stay in the unattributed remainder. " +
    "Grok Bot turns are a message/turn proxy and are not in these token totals.";
  if (input.management.status !== "ok") {
    return {
      managementStatus: input.management.status,
      managementReason: input.management.reason,
      httpStatus: "httpStatus" in input.management ? input.management.httpStatus : undefined,
      endpoint: "endpoint" in input.management ? input.management.endpoint : undefined,
      acls: "acls" in input.management ? input.management.acls : undefined,
      managementTokens: null,
      managementUsd: null,
      measuredTokens: measured.totalTokens,
      measuredBilledUsd: measured.billedUsd,
      measuredCostUsd: measured.costUsd,
      unattributedTokens: null,
      unattributedUsd: null,
      byActor: {},
      note,
    };
  }
  const m = input.management;
  const unattrT =
    measured.totalTokens === null ? m.totalTokenUnits : Math.round((m.totalTokenUnits - measured.totalTokens) * 1000) / 1000;
  const actualUsd = m.totalUsd;
  const comparedUsd = measured.billedUsd ?? measured.costUsd;
  const unattrUsd =
    actualUsd === null || comparedUsd === null ? null : Math.round((actualUsd - comparedUsd) * 1_000_000) / 1_000_000;
  const byActor: ReconcileResult["byActor"] = {};
  const actors = new Set([...Object.keys(m.byActor), ...measuredOnly.map((r) => r.actor)]);
  for (const actor of actors) {
    const mg = m.byActor[actor];
    const rec = sumUsage(measuredOnly.filter((r) => r.actor === actor));
    byActor[actor] = {
      managementTokens: mg?.tokenUnits ?? null,
      managementUsd: mg?.usd ?? null,
      measuredTokens: rec.totalTokens,
      measuredCostUsd: rec.billedUsd ?? rec.costUsd,
    };
  }
  return {
    managementStatus: "ok",
    managementTokens: m.totalTokenUnits,
    managementUsd: actualUsd,
    measuredTokens: measured.totalTokens,
    measuredBilledUsd: measured.billedUsd,
    measuredCostUsd: measured.costUsd,
    unattributedTokens: unattrT,
    unattributedUsd: unattrUsd,
    byActor,
    note,
  };
}

export type UsageReport = {
  schema: "usage-report.v1";
  requestId: string;
  window: { start: string | null; end: string | null; durationMs: number | null };
  records: UsageV1[];
  proxies: UsageV1[];
  malformed: { line: number; error: string }[];
  byStage: Record<string, UsageTotals>;
  byActor: Record<string, UsageTotals>;
  totals: UsageTotals;
  estimate: UsageCostEstimate | null;
  actualVsEstimate: {
    estimatedTokens: number;
    actualTokens: number | null;
    estimatedCostUsd: number;
    actualCostUsd: number | null;
    actualCostSource: "management-api" | "billed-per-call" | "price-table" | "none";
    tokenDelta: number | null;
    costDeltaUsd: number | null;
  } | null;
  reconcile: ReconcileResult;
};

export async function buildUsageReport(input: {
  requestId: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  scope?: ScopeSize;
  estimate?: UsageCostEstimate | null;
  includeManagement?: boolean;
}): Promise<UsageReport> {
  const env = input.env ?? process.env;
  const stored = readUsageV1(input.requestId, env);
  const events = readRequestLog(input.requestId, env);
  const proxies = botProxyRecords(input.requestId, events);
  const measured = stored.records.filter((r) => r.measurement === "measured");
  const records = [...measured, ...proxies];
  const start = events[0]?.atIso ?? measured[0]?.at ?? null;
  const end = events.length ? events[events.length - 1]!.atIso : measured[measured.length - 1]?.at ?? null;
  const durationMs = start && end ? Date.parse(end) - Date.parse(start) : null;
  const byStage = groupBy(records, "stage");
  const byActor = groupBy(records, "actor");
  const totals = sumUsage(records);

  let management: TeamUsageResult = {
    status: "not-configured",
    reason: "management fetch skipped",
  };
  if (input.includeManagement !== false && start && end) {
    management = await fetchTeamUsage({ startIso: start, endIso: end, env, fetchImpl: input.fetchImpl });
  }
  const reconcile = reconcileUsage({ measured, management });

  const history = resolveUsageDir(env) ? loadUsageHistory(resolveUsageDir(env)!) : [];
  const estimate =
    input.estimate ?? (input.scope ? estimateRequestUsage({ scope: input.scope, history }) : null);
  let actualVsEstimate: UsageReport["actualVsEstimate"] = null;
  if (estimate) {
    const actualCostSource: NonNullable<UsageReport["actualVsEstimate"]>["actualCostSource"] =
      reconcile.managementUsd !== null
        ? "management-api"
        : reconcile.measuredBilledUsd !== null
          ? "billed-per-call"
          : reconcile.measuredCostUsd !== null
            ? "price-table"
            : "none";
    const actualCostUsd =
      actualCostSource === "management-api"
        ? reconcile.managementUsd
        : actualCostSource === "billed-per-call"
          ? reconcile.measuredBilledUsd
          : actualCostSource === "price-table"
            ? reconcile.measuredCostUsd
            : null;
    const actualTokens = totals.totalTokens;
    actualVsEstimate = {
      estimatedTokens: estimate.estimatedTokens,
      actualTokens,
      estimatedCostUsd: estimate.estimatedCostUsd,
      actualCostUsd,
      actualCostSource,
      tokenDelta: actualTokens === null ? null : actualTokens - estimate.estimatedTokens,
      costDeltaUsd: actualCostUsd === null ? null : Math.round((actualCostUsd - estimate.estimatedCostUsd) * 1_000_000) / 1_000_000,
    };
  }

  const dir = resolveUsageDir(env);
  if (dir && (totals.totalTokens !== null || reconcile.managementUsd !== null)) {
    const rollup: SavedRollup = {
      requestId: input.requestId,
      criteriaCount: estimate?.scope.criteriaCount ?? 0,
      waves: estimate?.scope.waves ?? 0,
      files: estimate?.scope.files ?? 0,
      // Tokens and cost must come from the same basis. The Management API window covers the whole team's
      // hour, so pairing its dollars with this request's measured tokens overstated the cost (0.0998 vs 0.0706 billed).
      actualTokens: totals.totalTokens ?? reconcile.managementTokens,
      actualCostUsd:
        totals.totalTokens !== null
          ? (totals.billedUsd ?? totals.costUsd ?? reconcile.managementUsd)
          : (reconcile.managementUsd ?? totals.billedUsd ?? totals.costUsd),
    };
    try {
      writeUsageRollup(dir, rollup);
    } catch {
      // rollup write is best-effort
    }
  }

  return {
    schema: "usage-report.v1",
    requestId: input.requestId,
    window: { start, end, durationMs },
    records: measured,
    proxies,
    malformed: stored.malformed,
    byStage,
    byActor,
    totals,
    estimate,
    actualVsEstimate,
    reconcile,
  };
}

function usd(n: number | null): string {
  if (n === null) return "unreported";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

function count(n: number | null): string {
  return n === null ? "unreported" : String(n);
}

export function formatUsageReportMarkdown(report: UsageReport): string {
  const wall =
    report.window.durationMs === null
      ? "unreported"
      : `${Math.round(report.window.durationMs / 60000)} min (${report.window.start} → ${report.window.end})`;
  const lines: string[] = [
    `# Usage report ${report.requestId}`,
    "",
    `Wall time: ${wall}`,
    `Measured Grok API calls: ${report.totals.calls}`,
    `Tokens (input/cached/output/reasoning): ${count(report.totals.inputTokens)} / ${count(report.totals.cachedTokens)} / ${count(report.totals.outputTokens)} / ${count(report.totals.reasoningTokens)}`,
    `Price-table estimate: ${usd(report.totals.costUsd)} (not a bill)`,
    `Billed (cost_in_usd_ticks): ${usd(report.totals.billedUsd)}`,
    `Grok Bot proxy: ${report.totals.messages} messages, ${report.totals.turns} turns (not token-metered)`,
    "",
    "## By stage",
  ];
  for (const [stage, t] of Object.entries(report.byStage)) {
    lines.push(
      `- ${stage}: tokens ${count(t.totalTokens)}, est ${usd(t.costUsd)}, billed ${usd(t.billedUsd)}, calls ${t.calls}, proxy ${t.messages} messages / ${t.turns} turns`,
    );
  }
  lines.push("", "## By actor");
  for (const [actor, t] of Object.entries(report.byActor)) {
    lines.push(
      `- ${actor}: tokens ${count(t.totalTokens)}, est ${usd(t.costUsd)}, billed ${usd(t.billedUsd)}, calls ${t.calls}, proxy ${t.messages} messages / ${t.turns} turns`,
    );
  }
  if (report.estimate && report.actualVsEstimate) {
    const av = report.actualVsEstimate;
    lines.push(
      "",
      "## Estimate vs actual",
      `Estimated: ${av.estimatedTokens} tokens, ${usd(av.estimatedCostUsd)} (${report.estimate.basis})`,
      `Actual: ${count(av.actualTokens)} tokens, ${usd(av.actualCostUsd)} (source: ${av.actualCostSource})`,
      `Delta: tokens ${count(av.tokenDelta)}, cost ${usd(av.costDeltaUsd)}`,
    );
  }
  const r = report.reconcile;
  lines.push("", "## Management API reconcile", r.note);
  if (r.managementStatus !== "ok") {
    lines.push(`Status: ${r.managementStatus}${r.managementReason ? ` (${r.managementReason})` : ""}`);
    if (r.httpStatus) lines.push(`HTTP ${r.httpStatus} at ${r.endpoint ?? "usage endpoint"}`);
    if (r.acls) lines.push(`Key ACLs: ${r.acls.join(", ") || "none"}`);
  } else {
    lines.push(
      `Management actual: ${count(r.managementTokens)} token units, ${usd(r.managementUsd)}`,
      `Attributed to this request (per-call): ${count(r.measuredTokens)} tokens, billed ${usd(r.measuredBilledUsd)}, est ${usd(r.measuredCostUsd)}`,
      `Unattributed remainder (same-window team usage minus this request): ${count(r.unattributedTokens)} tokens, ${usd(r.unattributedUsd)}`,
    );
  }
  if (report.malformed.length) lines.push("", `Malformed usage lines: ${report.malformed.length}`);
  return lines.join("\n") + "\n";
}
