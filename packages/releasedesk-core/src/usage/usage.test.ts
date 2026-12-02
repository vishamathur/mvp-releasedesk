import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  USAGE_SCHEMA,
  UsageV1Schema,
  usageV1FromTelemetry,
  parseUsageV1Jsonl,
  appendUsageV1,
  readUsageV1,
  estimateRequestUsage,
  heuristicV0Tokens,
  HEURISTIC_V0,
  costUsdForTokens,
  DEFAULT_USAGE_LOG_DIR,
  resolveUsageDir,
  excludeMedianOutliers,
  actorFromKeyLabel,
  resolveTeamFromValidationBody,
  fetchTeamUsage,
  buildTeamUsageRequest,
  parseRequestLog,
  botProxyRecords,
  sumUsage,
  groupBy,
  reconcileUsage,
  buildUsageReport,
  formatUsageReportMarkdown,
  type UsageV1,
} from "./index.js";
import { buildGrokTelemetry } from "../grok-telemetry.js";

const REQ = "REQ-2026-0099";

function telemetry(over: Record<string, unknown> = {}) {
  return buildGrokTelemetry({
    requestedModel: "grok-4.3",
    latencyMs: 120,
    body: {
      model: "grok-4.3",
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_tokens_details: { cached_tokens: 100 },
        completion_tokens_details: { reasoning_tokens: 40 },
        cost_in_usd_ticks: 1_250_000_000, // $0.125
        ...over,
      },
    },
  });
}

function measured(over: Partial<UsageV1> = {}): UsageV1 {
  return {
    schema: USAGE_SCHEMA,
    requestId: REQ,
    stage: "estimation",
    actor: "change-analyst",
    model: "grok-4.3",
    inputTokens: 1000,
    cachedTokens: 100,
    outputTokens: 200,
    reasoningTokens: 40,
    costUsd: 0.00163,
    billedUsd: 0.125,
    durationMs: 120,
    at: "2026-12-01T12:00:00.000Z",
    measurement: "measured",
    source: "grok-api",
    ...over,
  };
}

describe("usage.v1 record", () => {
  it("builds a measured record from Grok telemetry (numbers and IDs only)", () => {
    const rec = usageV1FromTelemetry({
      requestId: REQ,
      stage: "estimation",
      actor: "change-analyst",
      telemetry: telemetry(),
      at: "2026-12-01T12:00:00.000Z",
      responseId: "resp-1",
    });
    expect(rec.schema).toBe("usage.v1");
    expect(rec.inputTokens).toBe(1000);
    expect(rec.cachedTokens).toBe(100);
    expect(rec.outputTokens).toBe(200);
    expect(rec.reasoningTokens).toBe(40);
    expect(rec.billedUsd).toBe(0.125);
    expect(rec.costUsd).toBeGreaterThan(0);
    expect(rec.durationMs).toBe(120);
    expect(rec.measurement).toBe("measured");
    expect(JSON.stringify(rec)).not.toMatch(/requirements|customer text|spec/i);
    expect(UsageV1Schema.parse(rec).responseId).toBe("resp-1");
  });

  it("rejects customer prose fields and unknown keys", () => {
    const rec = measured();
    expect(UsageV1Schema.safeParse({ ...rec, customer: "Acme" }).success).toBe(false);
    expect(UsageV1Schema.safeParse({ ...rec, note: "please build a login page" }).success).toBe(false);
  });

  it("skips a bad jsonl line and keeps the good ones", () => {
    const text = `${JSON.stringify(measured())}\n{not json}\n${JSON.stringify(measured({ actor: "lead", stage: "release-gate" }))}\n`;
    const parsed = parseUsageV1Jsonl(text);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.malformed).toHaveLength(1);
  });

  it("appends and reads from the log dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-usage-"));
    const env = { RELEASEDESK_LOG_DIR: dir };
    expect(appendUsageV1(measured(), env).ok).toBe(true);
    const read = readUsageV1(REQ, env);
    expect(read.records).toHaveLength(1);
    expect(read.records[0]?.actor).toBe("change-analyst");
  });

  it("defaults to /workspace/releasedesk-log when no dir env is set", () => {
    expect(resolveUsageDir({})).toBe(DEFAULT_USAGE_LOG_DIR);
    expect(DEFAULT_USAGE_LOG_DIR).toBe("/workspace/releasedesk-log");
  });

  it("prefers RELEASEDESK_LOG_DIR over the default", () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-usage-pref-"));
    expect(resolveUsageDir({ RELEASEDESK_LOG_DIR: dir })).toBe(dir);
  });

  it("skips the write when the dir cannot be created, without throwing", () => {
    // A regular file cannot be used as a directory; mkdir fails and the write is skipped.
    const blocker = join(mkdtempSync(join(tmpdir(), "rd-usage-block-")), "not-a-dir");
    writeFileSync(blocker, "nope");
    expect(appendUsageV1(measured(), { RELEASEDESK_LOG_DIR: blocker }).ok).toBe(false);
  });
});

describe("heuristic v0 and history estimate", () => {
  it("computes documented heuristic v0 tokens and a price-table cost", () => {
    const scope = { criteriaCount: 4, waves: 2, files: 10 };
    const tokens = heuristicV0Tokens(scope);
    expect(tokens).toBe(40_000 + 4 * 20_000 + 2 * 60_000 + 10 * 6_000); // 280_000
    const est = estimateRequestUsage({ scope });
    expect(est.estimatedTokens).toBe(tokens);
    expect(est.estimatedCostUsd).toBe(costUsdForTokens(tokens));
    expect(est.estimatedCostUsd).toBeGreaterThan(0);
    expect(est.basis).toContain("heuristic v0");
    expect(est.basis).toContain("no historical rollups");
    expect(est.priceTableSource).toBe("https://docs.x.ai/developers/pricing");
  });

  it("blends history with heuristic v0 when n < 3", () => {
    const scope = { criteriaCount: 4, waves: 2, files: 10 };
    const h = heuristicV0Tokens(scope);
    const est = estimateRequestUsage({
      scope,
      history: [{ requestId: "REQ-2026-0005", criteriaCount: 4, waves: 2, files: 10, actualTokens: h * 2, actualCostUsd: 1 }],
    });
    expect(est.estimatedTokens).toBe(Math.round(0.5 * (h * 2) + 0.5 * h));
    expect(est.basis).toContain("history n=1");
    expect(est.basis).toContain("heuristic v0");
  });

  it("uses history alone when n >= 3", () => {
    const scope = { criteriaCount: 2, waves: 1, files: 2 };
    const history = [1, 2, 3].map((i) => ({
      requestId: `REQ-2026-000${i}`,
      criteriaCount: 2,
      waves: 1,
      files: 2,
      actualTokens: 100_000,
      actualCostUsd: 0.5,
    }));
    const est = estimateRequestUsage({ scope, history });
    expect(est.estimatedTokens).toBe(100_000);
    expect(est.estimatedCostUsd).toBe(0.5);
    expect(est.basis).toBe("history n=3; model grok-4.3");
  });

  it("ignores unsized rollups so a huge whole-run total cannot dominate", () => {
    const scope = { criteriaCount: 3, waves: 1, files: 1 };
    const est = estimateRequestUsage({
      scope,
      history: [
        { requestId: "REQ-2026-0001", criteriaCount: 0, waves: 0, files: 0, actualTokens: 6_902_158, actualCostUsd: 8.4387173 },
        { requestId: "REQ-2026-0005", criteriaCount: 0, waves: 0, files: 0, actualTokens: 384_428, actualCostUsd: 0.4950616652 },
        { requestId: "REQ-FDE-20261201-8505cd0cd88b", criteriaCount: 0, waves: 0, files: 0, actualTokens: 604_971, actualCostUsd: 0.7421932764 },
      ],
    });
    // Same scope as the overnight request REQ-FDE-20261201-fa02caacf4b0.
    const heuristic = heuristicV0Tokens(scope);
    expect(heuristic).toBe(166_000);
    expect(est.estimatedTokens).toBe(heuristic);
    expect(est.estimatedTokens).toBeGreaterThanOrEqual(100_000);
    expect(est.estimatedTokens).toBeLessThanOrEqual(300_000);
    expect(est.basis).toContain("heuristic v0");
    expect(est.basis).toContain("no historical rollups");
  });

  it("drops a history point more than 3x the median and uses the rest", () => {
    const scope = { criteriaCount: 2, waves: 1, files: 2 };
    const history = [
      { requestId: "REQ-2026-0002", criteriaCount: 2, waves: 1, files: 2, actualTokens: 90_000, actualCostUsd: 0.2 },
      { requestId: "REQ-2026-0003", criteriaCount: 2, waves: 1, files: 2, actualTokens: 100_000, actualCostUsd: 0.22 },
      { requestId: "REQ-2026-0004", criteriaCount: 2, waves: 1, files: 2, actualTokens: 110_000, actualCostUsd: 0.24 },
      { requestId: "REQ-2026-0001", criteriaCount: 2, waves: 1, files: 2, actualTokens: 6_900_000, actualCostUsd: 8.4 },
    ];
    const est = estimateRequestUsage({ scope, history });
    expect(est.estimatedTokens).toBe(100_000);
    expect(est.estimatedTokens).toBeGreaterThanOrEqual(100_000);
    expect(est.estimatedTokens).toBeLessThanOrEqual(300_000);
    expect(est.basis).toBe("history n=3; model grok-4.3");
    expect(excludeMedianOutliers([90_000, 100_000, 110_000, 6_900_000])).toEqual([90_000, 100_000, 110_000]);
  });
});

describe("management team discovery and usage fetch", () => {
  it("reads the team id from scopeId when the key is SCOPE_TEAM", () => {
    const got = resolveTeamFromValidationBody({
      scope: "SCOPE_TEAM",
      scopeId: "06389b1f-2689-40fb-9bf2-bfc247db1ed3",
      teamId: "06389b1f-2689-40fb-9bf2-bfc247db1ed3",
      acls: ["team-token:endpoint:BillingRead"],
      name: "USAGE",
    });
    expect(got.status).toBe("ok");
    if (got.status === "ok") {
      expect(got.team.source).toBe("scopeId");
      expect(got.team.acls).toEqual(["team-token:endpoint:BillingRead"]);
    }
  });

  it("does not invent a team id for an organization-scoped key", () => {
    const got = resolveTeamFromValidationBody({ scope: "SCOPE_ORGANIZATION", scopeId: "org-1", acls: [] });
    expect(got.status).toBe("unavailable");
    if (got.status === "unavailable") expect(got.reason).toMatch(/organization-scoped/);
  });

  it("maps key labels to actors without storing redacted key tails", () => {
    expect(actorFromKeyLabel("RELEASEDESK_GROK_API_KEY_LEAD (xai-...82Bn)", "id-1", {})).toBe("lead");
    expect(actorFromKeyLabel("RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST (xai-...yf0L)", "id-2", {})).toBe("change-analyst");
    expect(actorFromKeyLabel("RELEASEDESK_GROK_API_KEY_COLLECTIONS", "id-3", {})).toBe("collections");
    expect(actorFromKeyLabel("RELEASEDESK_GROK_API_KEY_NORTHWIND", "id-4", {})).toBe("northwind");
    expect(actorFromKeyLabel("other", "id-5", { "id-5": "lead" })).toBe("lead");
  });

  it("builds an hourly usage URL without requiring XAI_TEAM_ID", () => {
    const req = buildTeamUsageRequest({
      teamId: "06389b1f-2689-40fb-9bf2-bfc247db1ed3",
      managementKey: "k",
      startIso: "2026-12-01T11:00:00.000Z",
      endIso: "2026-12-01T13:00:00.000Z",
    });
    expect(req.url).toBe("https://management-api.x.ai/v1/billing/teams/06389b1f-2689-40fb-9bf2-bfc247db1ed3/usage");
    const body = JSON.parse(req.init.body) as { analyticsRequest: { timeUnit: string; timeRange: { timezone: string } } };
    expect(body.analyticsRequest.timeUnit).toBe("TIME_UNIT_HOUR");
    expect(body.analyticsRequest.timeRange.timezone).toBe("Asia/Kolkata");
    expect(req.init.headers.Authorization).toBe("Bearer k");
  });

  it("fetches usage with no reconcile flag and no XAI_TEAM_ID, discovering the team from validation", async () => {
    const env = { RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE: "k" };
    const fetchImpl = (async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href.endsWith("/auth/management-keys/validation")) {
        return new Response(
          JSON.stringify({
            scope: "SCOPE_TEAM",
            scopeId: "team-1",
            acls: ["team-token:endpoint:BillingRead"],
            name: "USAGE",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          timeSeries: [
            {
              group: ["Prompt text tokens", "API grok-4.3", "key-lead"],
              groupLabels: ["Prompt text tokens", "API grok-4.3", "RELEASEDESK_GROK_API_KEY_LEAD (xai-...abcd)"],
              dataPoints: [{ timestamp: "2026-12-01T11:00:00Z", values: [5000, 0.01] }],
            },
          ],
          limitReached: false,
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const got = await fetchTeamUsage({
      startIso: "2026-12-01T11:00:00.000Z",
      endIso: "2026-12-01T13:00:00.000Z",
      env,
      fetchImpl,
    });
    expect(got.status).toBe("ok");
    if (got.status === "ok") {
      expect(got.teamSource).toBe("scopeId");
      expect(got.totalTokenUnits).toBe(5000);
      expect(got.totalUsd).toBe(0.01);
      expect(got.byActor.lead?.tokenUnits).toBe(5000);
      expect(got.attribution).toBe("management-api");
    }
  });

  it("returns HTTP 403 with the endpoint and ACLs, and does not require the reconcile flag", async () => {
    const env = { RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE: "k" };
    let usageCalls = 0;
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/auth/management-keys/validation")) {
        return new Response(JSON.stringify({ scope: "SCOPE_TEAM", scopeId: "team-1", acls: [] }), { status: 200 });
      }
      if (init?.method === "POST") usageCalls += 1;
      return new Response("forbidden", { status: 403 });
    }) as typeof fetch;
    const got = await fetchTeamUsage({
      startIso: "2026-12-01T11:00:00.000Z",
      endIso: "2026-12-01T13:00:00.000Z",
      env,
      fetchImpl,
    });
    expect(usageCalls).toBe(1);
    expect(got.status).toBe("unavailable");
    if (got.status === "unavailable") {
      expect(got.httpStatus).toBe(403);
      expect(got.endpoint).toBe("https://management-api.x.ai/v1/billing/teams/{team_id}/usage");
      expect(got.reason).toMatch(/HTTP 403/);
      expect(got.reason).toMatch(/BillingRead/);
      expect(got.acls).toEqual([]);
    }
  });

  it("is not-configured when the usage management key is missing", async () => {
    const got = await fetchTeamUsage({
      startIso: "2026-12-01T11:00:00.000Z",
      endIso: "2026-12-01T13:00:00.000Z",
      env: { RELEASEDESK_XAI_USAGE_RECONCILE: "1", XAI_TEAM_ID: "should-not-be-used" },
    });
    expect(got.status).toBe("not-configured");
  });
});

describe("log proxy, rollup and reconcile", () => {
  it("parses IST log times and counts bot messages and turns as a labelled proxy", () => {
    const text = [
      { requestId: REQ, actor: "lead", kind: "stage-handoff", stage: "estimation", timestamp: "2026-12-01 17:00:00 IST" },
      { requestId: REQ, actor: "change-analyst", kind: "stage-return", stage: "estimation", timestamp: "2026-12-01 17:20:00 IST" },
      { requestId: REQ, actor: "lead", kind: "note", stage: "estimation", timestamp: "2026-12-01 17:21:00 IST" },
      { requestId: REQ, actor: "Vishal Mathur", kind: "gate-decision", stage: "finance-approval", timestamp: "2026-12-01 17:30:00 IST" },
    ]
      .map((o) => JSON.stringify(o))
      .join("\n");
    const events = parseRequestLog(text);
    expect(events).toHaveLength(4);
    expect(events[0]?.atIso).toBe("2026-12-01T11:30:00.000Z");
    const proxies = botProxyRecords(REQ, events);
    const lead = proxies.find((p) => p.actor === "lead");
    const ca = proxies.find((p) => p.actor === "change-analyst");
    expect(lead?.measurement).toBe("proxy");
    expect(lead?.source).toBe("grok-bot-app");
    expect(lead?.messages).toBe(2);
    expect(lead?.turns).toBe(1);
    expect(lead?.inputTokens).toBeNull();
    expect(lead?.costUsd).toBeNull();
    expect(ca?.messages).toBe(1);
    expect(ca?.turns).toBe(1);
    expect(proxies.some((p) => p.actor === "Vishal Mathur")).toBe(false);
  });

  it("rolls up by stage and actor, and reconciles management actuals against per-call records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-usage-"));
    const env = { RELEASEDESK_LOG_DIR: dir, RELEASEDESK_XAI_MANAGEMENT_API_KEY_USAGE: "k" };
    appendUsageV1(measured(), env);
    writeFileSync(
      join(dir, `${REQ}.jsonl`),
      `${JSON.stringify({ requestId: REQ, actor: "lead", kind: "stage-handoff", stage: "estimation", timestamp: "2026-12-01 17:00:00 IST" })}\n` +
        `${JSON.stringify({ requestId: REQ, actor: "lead", kind: "note", stage: "estimation", timestamp: "2026-12-01 18:00:00 IST" })}\n`,
    );
    const fetchImpl = (async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/validation")) {
        return new Response(JSON.stringify({ scope: "SCOPE_TEAM", scopeId: "team-1", acls: ["team-token:endpoint:BillingRead"] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          timeSeries: [
            {
              group: ["Prompt text tokens", "API grok-4.3", "key-ca"],
              groupLabels: ["Prompt text tokens", "API grok-4.3", "RELEASEDESK_GROK_API_KEY_CHANGE_ANALYST"],
              dataPoints: [{ timestamp: "2026-12-01T11:30:00Z", values: [5000, 0.2] }],
            },
          ],
          limitReached: false,
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const report = await buildUsageReport({
      requestId: REQ,
      env,
      fetchImpl,
      scope: { criteriaCount: 2, waves: 1, files: 3 },
    });
    expect(report.totals.calls).toBe(1);
    expect(report.totals.totalTokens).toBe(1200);
    expect(report.totals.messages).toBe(2);
    expect(report.totals.turns).toBe(1);
    expect(report.byActor["change-analyst"]?.calls).toBe(1);
    expect(report.byActor.lead?.messages).toBe(2);
    expect(report.byStage.estimation?.calls).toBe(1);
    expect(report.reconcile.managementStatus).toBe("ok");
    expect(report.reconcile.managementTokens).toBe(5000);
    expect(report.reconcile.managementUsd).toBe(0.2);
    expect(report.reconcile.measuredTokens).toBe(1200);
    expect(report.reconcile.unattributedTokens).toBe(3800);
    expect(report.actualVsEstimate?.actualCostSource).toBe("management-api");
    // The saved rollup pairs measured tokens with measured (billed) cost, never the team-wide management dollars.
    const rollup = JSON.parse(readFileSync(join(dir, `usage-rollup-${REQ}.json`), "utf8")) as { actualTokens: number; actualCostUsd: number };
    expect(rollup.actualTokens).toBe(1200);
    expect(rollup.actualCostUsd).toBe(report.totals.billedUsd ?? report.totals.costUsd);
    expect(rollup.actualCostUsd).not.toBe(0.2);
    expect(report.actualVsEstimate?.estimatedTokens).toBe(heuristicV0Tokens({ criteriaCount: 2, waves: 1, files: 3 }));
    expect(report.estimate?.basis).toContain("heuristic v0");
    const md = formatUsageReportMarkdown(report);
    expect(md).toContain("Grok Bot proxy");
    expect(md).toContain("Management API");
    expect(md).toContain("not token-metered");
    expect(md).not.toMatch(/please build|login page/);
  });

  it("reconciles an unavailable management result without inventing numbers", () => {
    const rec = reconcileUsage({
      measured: [measured()],
      management: { status: "unavailable", reason: "Management API returned HTTP 403", httpStatus: 403, endpoint: "https://management-api.x.ai/v1/billing/teams/{team_id}/usage", acls: [] },
    });
    expect(rec.managementStatus).toBe("unavailable");
    expect(rec.managementUsd).toBeNull();
    expect(rec.unattributedUsd).toBeNull();
    expect(rec.measuredBilledUsd).toBe(0.125);
    expect(rec.httpStatus).toBe(403);
  });

  it("sums only measured tokens and leaves proxy tokens unreported", () => {
    const proxies = botProxyRecords(REQ, parseRequestLog(JSON.stringify({ actor: "lead", kind: "note", timestamp: "2026-12-01T12:00:00Z" })));
    const totals = sumUsage([measured(), ...proxies]);
    expect(totals.totalTokens).toBe(1200);
    expect(totals.messages).toBe(1);
    expect(groupBy([measured(), ...proxies], "actor").lead?.totalTokens).toBeNull();
  });
});

describe("parseUsageV1Jsonl with shared usage files", () => {
  it("skips delivery-usage.v1 lines without calling them malformed, and still flags real garbage", () => {
    const row = JSON.stringify({ schema: "usage.v1", requestId: "REQ-1", stage: null, actor: "lead", model: null, inputTokens: 1, cachedTokens: null, outputTokens: 2, reasoningTokens: null, costUsd: null, billedUsd: null, durationMs: null, at: "2026-12-01T00:00:00Z", measurement: "measured", source: "grok-api" });
    const out = parseUsageV1Jsonl([row, JSON.stringify({ schema: "delivery-usage.v1", requestId: "REQ-1" }), "not json"].join("\n"));
    expect(out.records).toHaveLength(1);
    expect(out.malformed).toHaveLength(1);
  });
});
