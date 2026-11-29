import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { HandoffTrace, TraceLine } from "../handoff/log.js";
import { buildGrokTelemetry } from "../grok-telemetry.js";
import { runDeliveryReport } from "../../../../scripts/delivery-report.ts";
import {
  buildDeliveryReport,
  buildManagementUsageRequest,
  fetchManagementUsage,
  loadDeliveryReport,
  parseUsageJsonl,
  renderDeliveryReportMarkdown,
  usageRecordFromTelemetry,
  writeDeliveryReport,
  type UsageRecord,
} from "./index.js";

const REQ = "REQ-20261129-000123";
const SHA = "abcdef1234567";

function line(seq: number, at: string, extra: Partial<TraceLine>): TraceLine {
  return { requestId: REQ, seq, at, event: "note", pid: "PID-ER", pidVersion: "1.1.0", from: "lead", to: "log", summary: "s", ...extra };
}

function trace(released = true): HandoffTrace {
  const timeline: TraceLine[] = [
    line(1, "2026-11-28T10:00:00+05:30", { event: "transition", stage: "intake", message: { artifactRefs: ["scope:sha256-1", "intake:x@2026-11-28T10:00:00+05:30"] } }),
    line(2, "2026-11-28T11:00:00+05:30", { event: "gate-decision", gate: "finance-approval", decidedBy: "Vishal Mathur", verbatim: "APPROVE" }),
    line(3, "2026-11-28T15:00:00+05:30", {
      event: "received",
      message: { kind: "build-result", prUrl: "https://github.com/acme/kyc-ER/pull/7", commitSha: SHA, testsPassed: true, testsSummary: "42 passed", buildTokensUsed: 9000, remediationRound: 1, budget: { tokenBudget: 100000, tokensUsed: 5000, maxRounds: 3 } },
    }),
  ];
  if (released) timeline.push(line(4, "2026-11-29T12:30:00+05:30", { event: "gate-decision", gate: "release-gate", decidedBy: "Vishal Mathur", verbatim: "APPROVE ship it" }));
  return { requestId: REQ, pid: "PID-ER", pidVersion: "1.1.0", timeline, currentStage: "release-gate", gateDecisions: [], anomalies: [] };
}

function rec(over: Partial<UsageRecord>): UsageRecord {
  return {
    schema: "delivery-usage.v1",
    requestId: REQ,
    source: "release-intelligence",
    at: "2026-11-28T15:10:00+05:30",
    measurement: "measured",
    inputTokens: 1000,
    outputTokens: 200,
    cachedTokens: 400,
    reasoningTokens: 50,
    totalTokens: 1250,
    apiCalls: 1,
    billedUsd: null,
    estUsd: 0.002,
    ...over,
  };
}

describe("delivery completion report", () => {
  it("builds a completed report from records without inventing values", () => {
    const report = buildDeliveryReport({ trace: trace(), customer: "Acme" });
    expect(report.status).toBe("completed");
    expect(report.llmCalls).toBe(0);
    expect(report.application).toBe("acme/kyc-ER");
    expect(report.finalCommitSha).toBe(SHA);
    expect(report.durationText).toBe("1d 2h 30m");
    expect(report.approvedScope.refs).toEqual(["scope:sha256-1"]);
    expect(report.approvedScope.financeApproval?.status).toBe("approved");
    expect(report.tests).toMatchObject({ passed: true, summary: "42 passed" });
    expect(report.security.findingsTotal).toBeNull();
    expect(report.risks).toContain("Finding ledger not available: security findings unreported.");
    const fde = report.consumption.lines.find((l) => l.source === "fde")!;
    expect(fde).toMatchObject({ measurement: "unreported", total: null, billedUsd: null });
    const cursor = report.consumption.lines.find((l) => l.source === "cursor-cloud-agent")!;
    expect(cursor).toMatchObject({ measurement: "estimated", total: 9000, remediationTotal: 9000, surface: "cursor" });
    expect(report.consumption.budget).toMatchObject({ tokenBudget: 100000, used: 9000 });
  });

  it("is an interim report until the release gate is approved", () => {
    const report = buildDeliveryReport({ trace: trace(false) });
    expect(report.status).toBe("in-progress");
    expect(report.completedAt).toBeNull();
  });

  it("never double-counts duplicates, cached or reasoning tokens, or ledger totals", () => {
    const usage = [
      rec({ responseId: "r1" }),
      rec({ responseId: "r1" }),
      rec({ responseId: "r2", retryOf: "r0", remediationRound: 2, billedUsd: 0.01 }),
    ];
    const ledger = {
      schema: "remediation-ledger.v1" as const,
      requestId: REQ,
      batchId: "b1",
      scope: { rootCauses: [], paths: [] },
      rounds: [{ round: 0, commitSha: SHA, tokensUsed: 77777, changedPaths: [], blockingScore: 0, closed: [], introduced: [], reopened: [], deferred: [] }],
      findings: [],
    };
    const report = buildDeliveryReport({ trace: trace(), usage, ledger });
    const ri = report.consumption.lines.find((l) => l.source === "release-intelligence")!;
    expect(ri).toMatchObject({ total: 2500, cached: 800, reasoning: 100, apiCalls: 2, duplicatesDropped: 1, retries: 1, billedUsd: 0.01, remediationTotal: 1250 });
    expect(report.consumption.lines.some((l) => l.source === "remediation-reviews")).toBe(false);
    expect(report.consumption.notes.join(" ")).toMatch(/no double count/);
    expect(report.consumption.bySurface["grok-api"].measured).toBe(2500);
  });

  it("falls back to ledger review totals as an estimate when no per-call records exist", () => {
    const ledger = {
      schema: "remediation-ledger.v1" as const,
      requestId: REQ,
      batchId: "b1",
      scope: { rootCauses: [], paths: [] },
      rounds: [
        { round: 0, commitSha: SHA, tokensUsed: 1000, changedPaths: [], blockingScore: 0, closed: [], introduced: [], reopened: [], deferred: [] },
        { round: 1, commitSha: SHA, tokensUsed: null, buildTokensUsed: 9000, changedPaths: [], blockingScore: 0, closed: [], introduced: [], reopened: [], deferred: [] },
      ],
      findings: [],
    };
    const report = buildDeliveryReport({ trace: trace(), ledger });
    const lr = report.consumption.lines.find((l) => l.source === "remediation-reviews")!;
    expect(lr).toMatchObject({ measurement: "estimated", total: 1000, remediationTotal: null });
    expect(report.consumption.lines.find((l) => l.source === "cursor-cloud-agent")!.total).toBe(9000);
    expect(report.security.remediationRounds).toBe(1);
  });

  it("maps telemetry to a measured usage record and keeps billed cost null when unreported", () => {
    const telemetry = buildGrokTelemetry({ requestedModel: "grok-4.3", body: { model: "grok-4.3", usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }, latencyMs: 3 });
    const r = usageRecordFromTelemetry({ requestId: REQ, source: "owasp-review", telemetry, at: "2026-11-28T10:00:00+05:30", responseId: "x" });
    expect(r).toMatchObject({ measurement: "measured", totalTokens: 15, billedUsd: null, surface: "grok-api" });
    expect(parseUsageJsonl(`${JSON.stringify(r)}\nnot json\n`)).toMatchObject({ records: [r], malformed: [{ line: 2 }] });
  });

  it("renders Markdown labelled as code-generated", () => {
    const md = renderDeliveryReportMarkdown(buildDeliveryReport({ trace: trace() }));
    expect(md).toContain("No LLM call");
    expect(md).toContain("| fde | grok-bot-app | unreported |");
  });
});

describe("xAI Management API usage", () => {
  it("builds the documented request with IST day buckets", () => {
    const req = buildManagementUsageRequest({ teamId: "team-1", managementKey: "k", startIso: "2026-11-28T23:50:00+05:30", endIso: "2026-11-29T00:10:00+05:30" });
    expect(req.url).toBe("https://management-api.x.ai/v1/billing/teams/team-1/usage");
    const body = JSON.parse(req.init.body);
    expect(body.analyticsRequest.timeRange).toEqual({ startTime: "2026-11-28 00:00:00", endTime: "2026-11-30 00:00:00", timezone: "Asia/Kolkata" });
    expect(body.analyticsRequest.groupBy).toEqual(["unit_type", "description", "api_key_id"]);
  });

  it("is off by default and when credentials are missing", async () => {
    const fetchImpl = vi.fn();
    expect((await fetchManagementUsage({ startIso: "2026-11-28T10:00:00Z", endIso: "2026-11-28T11:00:00Z", env: {}, fetchImpl })).status).toBe("disabled");
    expect((await fetchManagementUsage({ startIso: "2026-11-28T10:00:00Z", endIso: "2026-11-28T11:00:00Z", env: { RELEASEDESK_XAI_USAGE_RECONCILE: "1" }, fetchImpl })).status).toBe("not-configured");
    expect((await fetchManagementUsage({ startIso: "2026-11-28T10:00:00Z", endIso: "2026-11-28T11:00:00Z", env: { RELEASEDESK_XAI_USAGE_RECONCILE: "1", XAI_MANAGEMENT_API_KEY: "shared", XAI_TEAM_ID: "t" }, fetchImpl })).status).toBe("not-configured");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("parses a recorded response and never throws on failure", async () => {
    const env = { RELEASEDESK_XAI_USAGE_RECONCILE: "1", RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE: "k", XAI_TEAM_ID: "team-1", RELEASEDESK_XAI_KEY_ROLES: "key-a=owasp-review" };
    const recorded = {
      timeSeries: [
        { group: ["Prompt text tokens", "API grok-4.3", "key-a"], dataPoints: [{ values: [1000, 0.00125] }, { values: [500, 0.000625] }] },
        { group: ["Cached prompt text tokens", "API grok-4.3", "key-b"], dataPoints: [{ values: [200, 0.00004] }] },
        { group: ["Images", "API image", "key-b"], dataPoints: [{ values: [2, 0.1] }] },
      ],
      limitReached: false,
    };
    const ok = await fetchManagementUsage({ startIso: "2026-11-28T10:00:00Z", endIso: "2026-11-28T11:00:00Z", env, fetchImpl: (async () => new Response(JSON.stringify(recorded))) as typeof fetch });
    expect(ok.status).toBe("ok");
    if (ok.status === "ok") {
      expect(ok.totalTokenUnits).toBe(1700);
      expect(ok.byRole["owasp-review"]?.tokenUnits).toBe(1500);
      expect(ok.byRole["unmapped key"]?.tokenUnits).toBe(200);
    }
    const down = await fetchManagementUsage({ startIso: "2026-11-28T10:00:00Z", endIso: "2026-11-28T11:00:00Z", env, fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch });
    expect(down).toEqual({ status: "unavailable", reason: "ECONNREFUSED" });
    const http = await fetchManagementUsage({ startIso: "2026-11-28T10:00:00Z", endIso: "2026-11-28T11:00:00Z", env, fetchImpl: (async () => new Response("no", { status: 403 })) as typeof fetch });
    expect(http.status).toBe("unavailable");
  });
});

describe("loadDeliveryReport", () => {
  it("reads the log and data folder, survives Management API failure, and writes the report", async () => {
    const logDir = mkdtempSync(path.join(tmpdir(), "rd-log-"));
    const dataDir = mkdtempSync(path.join(tmpdir(), "rd-data-"));
    const t = trace();
    writeFileSync(path.join(logDir, `${REQ}.jsonl`), t.timeline.map((l) => JSON.stringify(l)).join("\n"));
    writeFileSync(path.join(dataDir, `usage-${REQ}.jsonl`), `${JSON.stringify(rec({ responseId: "r9" }))}\n`);
    writeFileSync(path.join(dataDir, `meta-${REQ}.json`), JSON.stringify({ customer: "Acme Bank" }));
    const env = { RELEASEDESK_XAI_USAGE_RECONCILE: "1", RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE: "k", XAI_TEAM_ID: "t" };
    const result = await loadDeliveryReport({ requestId: REQ, logDir, dataDir, processes: [], env, fetchImpl: (async () => { throw new Error("down"); }) as typeof fetch });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.customer).toBe("Acme Bank");
    expect(result.report.status).toBe("completed");
    expect(result.report.consumption.management?.status).toBe("unavailable");
    const files = writeDeliveryReport(dataDir, result.report);
    expect(JSON.parse(readFileSync(files.json, "utf8")).requestId).toBe(REQ);
    expect(await loadDeliveryReport({ requestId: "../etc", logDir, dataDir, processes: [] })).toEqual({ ok: false, error: "bad requestId" });
  });
});

describe("dataFile", () => {
  it("keeps report files inside the data folder", async () => {
    const { dataFile } = await import("./load.js");
    expect(dataFile("/tmp/d", "ledger-REQ-1.json")).toBe("/tmp/d/ledger-REQ-1.json");
    expect(() => dataFile("/tmp/d", "../x")).toThrow();
  });
});

describe("loadDeliveryReport with live host log fields", () => {
  it("loads timestampIST/kind/process/version lines and stays in-progress without a release approval", async () => {
    const logDir = mkdtempSync(path.join(tmpdir(), "rd-live-log-"));
    const id = "REQ-20261130-LOGADAPT";
    const lines = [
      {
        requestId: id,
        seq: 1,
        timestampIST: "2026-11-26T08:38:31+05:30",
        kind: "stage-transition",
        process: "pid-er",
        version: "1.1.0",
        from: "lead",
        to: "lead",
        stage: "intake",
        summary: "opened",
        copies: [],
        anomalies: [],
      },
      {
        requestId: id,
        seq: 2,
        timestampIST: "2026-11-26T09:00:00+05:30",
        kind: "gate-decision",
        process: "pid-er",
        version: "1.1.0",
        from: "vishal",
        to: "change-analyst",
        stage: "finance-approval",
        gate: "finance-approval",
        decision: "approved",
        summary: "finance decided",
        copies: [],
        anomalies: [],
      },
      {
        requestId: id,
        seq: 3,
        timestampIST: "2026-11-26T10:00:00+05:30",
        kind: "build-result",
        process: "pid-er",
        version: "1.1.0",
        from: "builder",
        to: "lead",
        summary: "build finished",
        prUrl: "https://github.com/acme/kyc-ER/pull/7",
        head: "abcdef1234567890abcdef1234567890abcdef12",
        testsPassed: true,
        copies: [],
        anomalies: [],
      },
    ];
    writeFileSync(path.join(logDir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const result = await loadDeliveryReport({ requestId: id, logDir, dataDir: null, processes: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.status).toBe("in-progress");
    expect(result.report.startedAt).toBe("2026-11-26T08:38:31+05:30");
    expect(result.report.finalPr).toBe("https://github.com/acme/kyc-ER/pull/7");
    expect(result.report.finalCommitSha).toBe("abcdef1234567890abcdef1234567890abcdef12");
    expect(result.report.tests.passed).toBe(true);
    expect(result.report.approvedScope.financeApproval?.status).toBe("approved");
    expect(result.report.completedAt).toBeNull();
  });
});

describe("runDeliveryReport", () => {
  it("prints skipped when the flag is off and does not require a log", async () => {
    const out = await runDeliveryReport(["REQ-20261130-LOGADAPT"], {});
    expect(out).toBe("Delivery report skipped: RELEASEDESK_DELIVERY_REPORT is not 1.");
  });

  it("does not throw when the flag is on and the live-style log cannot produce a report", async () => {
    const logDir = mkdtempSync(path.join(tmpdir(), "rd-empty-log-"));
    const out = await runDeliveryReport(["REQ-20261130-LOGADAPT"], {
      RELEASEDESK_DELIVERY_REPORT: "1",
      RELEASEDESK_LOG_DIR: logDir,
    });
    expect(out.startsWith("Delivery report not produced:")).toBe(true);
  });
});
