import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FindingLedgerSchema } from "@releasedesk/core";
import { pickReviewComment, runLedgerIngest } from "./ledger-ingest";

const fixtures = path.resolve(__dirname, "../../../../packages/releasedesk-core/src/remediation/fixtures");
const OWASP = readFileSync(path.join(fixtures, "pr69-owasp.md"), "utf8");
const INTEL = readFileSync(path.join(fixtures, "pr69-release-intel.md"), "utf8");
const SHA = "8e69e406287f79d3f483c531fc0ab8871ab5bc78";
const FILES = ["grok-bots/bots/lead/skills/finance-estimate.md", "grok-bots/bots/lead/skills/public-status-update.md"];

/** GitHub REST responses for PR 69 as recorded on 28 Nov 2026 (test transport only). */
function github(comments: Array<{ body: string; login: string; updated_at: string }>, head = SHA): typeof fetch {
  return (async (url: string | URL) => {
    const u = String(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.endsWith("/pulls/69")) return json({ head: { sha: head } });
    if (u.includes("/pulls/69/files")) return json(FILES.map((filename) => ({ filename, status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" })));
    if (u.includes("/issues/69/comments")) return json(comments.map((c) => ({ body: c.body, user: { login: c.login }, updated_at: c.updated_at })));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const BOT = "github-actions[bot]";

describe("ledger ingest from GitHub", () => {
  it("records round 0 from the Actions comments, writes the ledger, and returns the Log entry", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
    const result = await runLedgerIngest({
      requestId: "REQ-PR69",
      pullRequest: 69,
      round: 0,
      tokenBudget: 500_000,
      env: { GH_TOKEN: "test-token-not-a-secret", RELEASEDESK_LEDGER_DIR: dir },
      fetchImpl: github([
        { body: OWASP, login: BOT, updated_at: "2026-11-28T09:11:41Z" },
        { body: INTEL, login: BOT, updated_at: "2026-11-28T09:11:45Z" },
      ]),
    });
    expect(result.headSha).toBe(SHA);
    expect(result.skipped).toEqual([]);
    expect(result.logEntry.round).toBe(0);
    expect(result.logEntry.opened).toHaveLength(1);
    expect(result.logEntry.tokenBudget).toBe(500_000);
    expect(result.logEntry.coverage.map((c) => c.source).sort()).toEqual(["owasp-review", "release-intel"]);
    expect(result.decision.autoPass).toBe(false);
    const saved = FindingLedgerSchema.parse(JSON.parse(readFileSync(result.ledgerPath, "utf8")));
    expect(saved.rounds[0]!.decision?.action).toBe(result.decision.action);
    expect(statSync(result.ledgerPath).mode & 0o777).toBe(0o600);
    await expect(
      runLedgerIngest({ requestId: "REQ-PR69", pullRequest: 69, round: 0, env: { GH_TOKEN: "t", RELEASEDESK_LEDGER_DIR: dir }, fetchImpl: github([]) }),
    ).rejects.toThrow(/already in the ledger/);
  });

  it("ignores review comments not written by GitHub Actions", () => {
    expect(pickReviewComment([{ body: OWASP, user: { login: "someone" }, updated_at: "2026-11-28T10:00:00Z" }], "## owasp-review v1")).toBeNull();
    expect(
      pickReviewComment(
        [
          { body: OWASP.replace("8e69e40", "0000000"), user: { login: BOT }, updated_at: "2026-11-28T08:00:00Z" },
          { body: OWASP, user: { login: BOT }, updated_at: "2026-11-28T09:00:00Z" },
        ],
        "## owasp-review v1",
      ),
    ).toBe(OWASP);
  });

  it("refuses to record a round with no usable review, naming why", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
    await expect(
      runLedgerIngest({
        requestId: "REQ-PR69",
        pullRequest: 69,
        round: 0,
        env: { GH_TOKEN: "t", RELEASEDESK_LEDGER_DIR: dir },
        fetchImpl: github([{ body: OWASP, login: "someone", updated_at: "2026-11-28T09:11:41Z" }]),
      }),
    ).rejects.toThrow(/No review on 8e69e40 to ingest: owasp-review: no owasp-review comment; release-intel: no release-intel comment/);
  });

  it("needs a token and a ledger folder, and round 0 before later rounds", async () => {
    await expect(runLedgerIngest({ requestId: "REQ-1", pullRequest: 69, round: 0, env: {} })).rejects.toThrow(/GH_TOKEN/);
    await expect(runLedgerIngest({ requestId: "REQ-1", pullRequest: 69, round: 0, env: { GH_TOKEN: "t" } })).rejects.toThrow(/RELEASEDESK_LEDGER_DIR/);
    const dir = mkdtempSync(path.join(tmpdir(), "ledger-"));
    await expect(
      runLedgerIngest({ requestId: "REQ-1", pullRequest: 69, round: 1, env: { GH_TOKEN: "t", RELEASEDESK_LEDGER_DIR: dir } }),
    ).rejects.toThrow(/round 0 first/);
    writeFileSync(path.join(dir, "REQ-2.ledger.json"), "{}");
    await expect(
      runLedgerIngest({ requestId: "REQ-2", pullRequest: 69, round: 1, env: { GH_TOKEN: "t", RELEASEDESK_LEDGER_DIR: dir } }),
    ).rejects.toThrow(/corrupt/);
  });
});
