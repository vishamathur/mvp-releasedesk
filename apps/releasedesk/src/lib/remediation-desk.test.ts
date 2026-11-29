import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { attachDecision, createLedger, decideRemediation, recordObservation, type FindingLedger } from "@releasedesk/core";
import { GET } from "@/app/api/remediation/route";
import { RemediationTrend } from "@/components/RemediationTrend";
import { listRemediation, remediationView, sparklinePoints } from "./remediation-desk";

function threeRoundLedger(): FindingLedger {
  const high = { title: "A01", severity: "high" as const, ruleId: "A01", path: "x.ts", source: "security-bot" as const };
  const inj = { title: "A03", severity: "high" as const, ruleId: "A03", path: "q.ts", source: "security-bot" as const };
  let ledger = createLedger({ requestId: "REQ-20261129-1", batchId: "B1", tokenBudget: 1000 });
  ledger = recordObservation(ledger, { round: 0, commitSha: "a".repeat(40), findings: [high, inj], coverageComplete: true, tokensUsed: 300 });
  ledger = attachDecision(ledger, decideRemediation({ ledger }));
  ledger = recordObservation(ledger, {
    round: 1,
    commitSha: "b".repeat(40),
    findings: [inj],
    coverageComplete: false,
    reviewers: [
      { source: "security-bot", filesTotal: 2, filesSent: 2, readPaths: ["x.ts", "q.ts"], complete: true, tokensUsed: 400 },
      { source: "release-intel", filesTotal: 56, filesSent: 19, readPaths: [], complete: false, tokensUsed: 350 },
    ],
  });
  ledger = attachDecision(ledger, decideRemediation({ ledger }));
  ledger = recordObservation(ledger, { round: 2, commitSha: "c".repeat(40), findings: [inj], coverageComplete: true, tokensUsed: null });
  return attachDecision(ledger, decideRemediation({ ledger }));
}

function withLedgerDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "releasedesk-ledger-"));
  const previous = process.env.RELEASEDESK_LEDGER_DIR;
  process.env.RELEASEDESK_LEDGER_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (previous === undefined) delete process.env.RELEASEDESK_LEDGER_DIR;
    else process.env.RELEASEDESK_LEDGER_DIR = previous;
  }
}

describe("remediation desk view", () => {
  it("builds the per-round risk trend and token use against budget from a ledger", () => {
    const view = remediationView(threeRoundLedger());
    expect(view.rounds.map((r) => r.blockingScore)).toEqual([8, 4, 4]);
    expect(view.rounds.map((r) => r.trend)).toEqual(["baseline", "down", "flat"]);
    expect(view.tokensTotal).toBe(1050);
    expect(view.tokenBudget).toBe(1000);
    expect(view.budgetPct).toBe(105);
    expect(view.unreportedRounds).toEqual([2]);
    expect(view.latestAction).toBe("escalate");
    expect(view.latestStopReasons).toEqual(expect.arrayContaining(["budget_exhausted", "no_progress"]));
    expect(view.rounds[1]!.coverage.join(" ")).toMatch(/release-intel: read 0 whole, sent 19\/56 \(partial\)/);
    expect(view.sparkline.split(" ")).toHaveLength(3);
  });

  it("renders the trend, the budget bar and the stop reason", () => {
    const view = remediationView(threeRoundLedger());
    const html = renderToStaticMarkup(createElement(RemediationTrend, { list: { source: "ledger", ledgerDirEnv: "RELEASEDESK_LEDGER_DIR", requests: [view], errors: [] } }));
    expect(html).toContain("REQ-20261129-1");
    expect(html).toContain("105%");
    expect(html).toContain("stopped: ");
    expect(html).toContain("never a security pass");
    expect(html).toContain("not reported");
    expect(html).toContain('aria-label="blocking risk by round"');
  });

  it("reads ledgers from RELEASEDESK_LEDGER_DIR and reports a corrupt one instead of hiding it", async () => {
    await withLedgerDir(async (dir) => {
      writeFileSync(path.join(dir, "REQ-20261129-1.ledger.json"), JSON.stringify(threeRoundLedger()));
      writeFileSync(path.join(dir, "REQ-BAD.ledger.json"), JSON.stringify({ schema: "nope" }));
      const list = listRemediation();
      expect(list.source).toBe("ledger");
      expect(list.requests.map((r) => r.requestId)).toEqual(["REQ-20261129-1"]);
      expect(list.errors[0]!.file).toBe("REQ-BAD.ledger.json");
      const res = await GET(new Request("http://localhost/api/remediation"));
      const body = (await res.json()) as { requests: unknown[] };
      expect(body.requests).toHaveLength(1);
    });
  });

  it("says which env var to set when no ledger folder is configured", () => {
    const list = listRemediation({ env: {} });
    expect(list.source).toBe("unset");
    const html = renderToStaticMarkup(createElement(RemediationTrend, { list }));
    expect(html).toContain("RELEASEDESK_LEDGER_DIR");
  });

  it("draws an empty sparkline for no rounds and a flat line for one", () => {
    expect(sparklinePoints([])).toBe("");
    expect(sparklinePoints([0])).toBe("0.0,38.0");
  });
});
