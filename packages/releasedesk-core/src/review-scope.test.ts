import { describe, expect, it } from "vitest";
import {
  decideReviewMode,
  fetchCommitRange,
  parseCarryPaths,
  priorReviewFromComments,
  selectReviewFiles,
  type ReviewScope,
} from "./review-scope.js";
import { addedPatch } from "./owasp-review/diff.js";
import { owaspReviewForPullRequest, withScope } from "./owasp-review/pr.js";
import type { OwaspReviewReport } from "./owasp-review/types.js";
import { createLedger, recordObservation } from "./remediation/ledger.js";

const PRIOR = "1".repeat(40);
const HEAD = "2".repeat(40);

const prFiles = [
  { path: "apps/a.ts", patch: addedPatch(["export const a = 1;", "export const a2 = 2;"]) },
  { path: "apps/b.ts", patch: addedPatch(["export const b = 1;"]) },
  { path: "apps/c.ts", patch: addedPatch(["export const c = 1;"]) },
];

describe("review scope: when a review is full", () => {
  it("is full on opened, reopened, the review-full label, no prior review, or a same-head re-run", () => {
    expect(decideReviewMode({ eventAction: "opened", priorReviewedSha: PRIOR, headSha: HEAD }).mode).toBe("full");
    expect(decideReviewMode({ eventAction: "reopened", priorReviewedSha: PRIOR, headSha: HEAD }).mode).toBe("full");
    expect(decideReviewMode({ eventAction: "synchronize", fullReviewRequested: true, priorReviewedSha: PRIOR, headSha: HEAD }).mode).toBe("full");
    expect(decideReviewMode({ eventAction: "synchronize", priorReviewedSha: "", headSha: HEAD })).toMatchObject({
      mode: "full",
      reason: "no earlier completed review on this pull request",
    });
    expect(decideReviewMode({ eventAction: "synchronize", priorReviewedSha: HEAD, headSha: HEAD }).mode).toBe("full");
    expect(decideReviewMode({ eventAction: "synchronize", priorReviewedSha: "abc1234", headSha: HEAD }).mode).toBe("full");
    expect(decideReviewMode({ eventAction: "synchronize", priorReviewedSha: PRIOR, headSha: null }).mode).toBe("full");
  });

  it("is incremental on a push after a completed review", () => {
    expect(decideReviewMode({ eventAction: "synchronize", priorReviewedSha: PRIOR, headSha: HEAD })).toEqual({
      mode: "incremental",
      reason: `new commits since ${PRIOR.slice(0, 7)}`,
      priorReviewedSha: PRIOR,
    });
  });
});

describe("review scope: which files an incremental review reads", () => {
  const decision = decideReviewMode({ eventAction: "synchronize", priorReviewedSha: PRIOR, headSha: HEAD });

  it("sends the new commits' patch for PR files plus carried files with open findings, nothing else", () => {
    const { files, scope } = selectReviewFiles({
      decision,
      headSha: HEAD,
      prFiles,
      range: { ok: true, files: [{ path: "apps/a.ts", patch: "@@ -1,1 +1,1 @@\n+export const a2 = 3;" }, { path: "README.md", patch: "+x" }] },
      carryPaths: ["apps/c.ts", "apps/gone.ts"],
    });
    expect(files.map((f) => f.path)).toEqual(["apps/a.ts", "apps/c.ts"]);
    expect(files[0]!.patch).toContain("a2 = 3"); // only the new commit's change
    expect(files[1]!.patch).toBe(prFiles[2]!.patch); // carried file: its full PR patch
    expect(scope).toMatchObject({
      mode: "incremental",
      newCommitPaths: ["apps/a.ts"],
      carriedPaths: ["apps/c.ts"],
      notReviewedThisRun: 1,
      priorReviewedSha: PRIOR,
    });
  });

  it("falls to a full review, with the reason, when the range is not a clean fast-forward", () => {
    const { files, scope } = selectReviewFiles({ decision, headSha: HEAD, prFiles, range: { ok: false, reason: "head is diverged" } });
    expect(files).toHaveLength(3);
    expect(scope.mode).toBe("full");
    expect(scope.reason).toContain("diverged");
  });

  it("reads the compare API and refuses a force-pushed or oversized range", async () => {
    const at = (body: unknown, status = 200) => async () => Response.json(body, { status });
    const base = { repository: "o/r", token: "t", base: PRIOR, head: HEAD };
    expect(await fetchCommitRange({ ...base, fetchImpl: at({ status: "ahead", files: [{ filename: "x.ts", patch: "+1" }] }) })).toEqual({
      ok: true,
      files: [{ path: "x.ts", patch: "+1" }],
    });
    expect((await fetchCommitRange({ ...base, fetchImpl: at({ status: "diverged", files: [] }) })).ok).toBe(false);
    expect((await fetchCommitRange({ ...base, fetchImpl: at({}, 404) })).ok).toBe(false);
    const many = Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}.ts`, patch: "+1" }));
    expect((await fetchCommitRange({ ...base, fetchImpl: at({ status: "ahead", files: many }) })).ok).toBe(false);
  });

  it("rejects a malformed carry list instead of guessing", () => {
    expect(parseCarryPaths("")).toEqual([]);
    expect(parseCarryPaths('["b","a","a"]')).toEqual(["a", "b"]);
    expect(() => parseCarryPaths("a,b")).toThrow(/JSON array/);
  });
});

describe("review scope: prior review from the PR comments", () => {
  const owaspBody = (status: string, headSha: string, failures: Array<{ path: string }>) =>
    `## owasp-review v1\n\n<!-- owasp-review-json:v1\n${JSON.stringify({ status, risk: status === "completed" ? "assessed" : "not_assessed", headSha, failures, exceptions: [] })}\n-->`;
  const intelBody = (headSha: string, paths: string[]) =>
    `## release-intel v1\n\n<!-- release-intel-json:v1\n${JSON.stringify({ headSha, intel: { groundedBlockers: paths.map((path) => ({ path })) } })}\n-->`;
  const bot = { login: "github-actions[bot]" };

  it("takes the last completed head and carries every file either reviewer still flags", () => {
    const prior = priorReviewFromComments(
      [
        { user: bot, body: owaspBody("completed", PRIOR, [{ path: "apps/c.ts" }]) },
        { user: bot, body: intelBody(HEAD, ["apps/b.ts"]) },
      ],
      "owasp-review",
    );
    expect(prior).toEqual({ priorReviewedSha: PRIOR, carryPaths: ["apps/b.ts", "apps/c.ts"] });
    expect(priorReviewFromComments([{ user: bot, body: intelBody(HEAD, []) }], "release-intel").priorReviewedSha).toBe(HEAD);
  });

  it("ignores a failed review and any comment not written by GitHub Actions", () => {
    expect(priorReviewFromComments([{ user: bot, body: owaspBody("failed", PRIOR, []) }], "owasp-review").priorReviewedSha).toBeNull();
    expect(
      priorReviewFromComments([{ user: { login: "someone" }, body: owaspBody("completed", PRIOR, [{ path: "x" }]) }], "owasp-review"),
    ).toEqual({ priorReviewedSha: null, carryPaths: [] });
  });
});

describe("OWASP review on a push", () => {
  it("sends Grok only the new commits and the carried file, and records the scope", async () => {
    const sentBodies: string[] = [];
    const report = await owaspReviewForPullRequest({
      env: {
        GITHUB_TOKEN: "gh-test-token",
        GITHUB_REPOSITORY: "vishamathur/mvp-releasedesk",
        PR_NUMBER: "67",
        PR_HEAD_SHA: HEAD,
        PR_EVENT_ACTION: "synchronize",
        PRIOR_REVIEWED_SHA: PRIOR,
        REVIEW_CARRY_PATHS: '["apps/c.ts"]',
        RELEASEDESK_GROK_API_KEY_LEAD: "lead-owasp-test-key",
      },
      fetchImpl: async (url, init) => {
        const href = String(url);
        if (href.includes(`/compare/${PRIOR}...${HEAD}`)) {
          return Response.json({ status: "ahead", files: [{ filename: "apps/a.ts", patch: addedPatch(["export const a2 = 3;"]) }] });
        }
        if (href.includes("/pulls/67/files")) return Response.json(prFiles.map((f) => ({ filename: f.path, status: "added", patch: f.patch })));
        if (href.includes("/pulls/67")) return Response.json({ title: "t", head: { sha: HEAD }, labels: [] });
        if (href.includes("/issues/67/comments")) return Response.json([]);
        if (href.includes("api.x.ai")) {
          sentBodies.push(String(init?.body ?? ""));
          const ids = [...String(init?.body ?? "").matchAll(/\b(A\d\d|X\d\d|API\d|LLM\d\d)\b/g)].map((m) => m[1]);
          const controls = [...new Set(ids)].map((id) => ({
            id,
            verdict: "PASS",
            confidence: 0.9,
            path: "",
            line: 0,
            evidence: "",
            severity: "none",
            autoFixable: true,
            suggestedFix: { what: "", where: "", why: "", owaspId: id },
          }));
          return Response.json({
            model: "grok-4.3",
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ controls }) } }],
            usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
          });
        }
        throw new Error(`unexpected ${href}`);
      },
    });
    expect(report.reviewScope).toMatchObject({ mode: "incremental", newCommitPaths: ["apps/a.ts"], carriedPaths: ["apps/c.ts"], notReviewedThisRun: 1 });
    expect(report.filesTotal).toBe(2);
    expect(sentBodies.length).toBeGreaterThan(0);
    const all = sentBodies.join("\n");
    expect(all).not.toContain("apps/b.ts");
  });

  it("keeps consecutive-FAIL counts for controls an incremental run did not select", () => {
    const report = {
      status: "completed",
      selectedControlIds: ["A01"],
      failureRounds: { A01: 1 },
    } as OwaspReviewReport;
    const scope = {
      schema: "review-scope.v1",
      mode: "incremental",
      reason: "new commits",
      priorReviewedSha: PRIOR,
      headSha: HEAD,
      paths: ["apps/a.ts"],
      newCommitPaths: ["apps/a.ts"],
      carriedPaths: [],
      notReviewedThisRun: 1,
    } satisfies ReviewScope;
    const next = withScope(report, scope, { A01: 4, X01: 2 });
    expect(next.failureRounds).toEqual({ X01: 2, A01: 1 });
    expect(next.reviewScope?.mode).toBe("incremental");
    const full = withScope(report, { ...scope, mode: "full" }, { X01: 2 });
    expect(full.failureRounds).toEqual({ A01: 1 });
  });
});

describe("finding ledger and incremental reviews", () => {
  const finding = {
    title: "A01 at apps/c.ts",
    severity: "high" as const,
    ruleId: "A01",
    path: "apps/c.ts",
    rootCause: "A01",
    source: "owasp-review" as const,
  };

  it("never closes a finding because an incremental review did not mention it, even on a file it re-read", () => {
    let ledger = recordObservation(createLedger({ requestId: "REQ-INC-1", batchId: "B1" }), {
      round: 0,
      commitSha: PRIOR,
      findings: [finding],
      coverageComplete: true,
    });
    ledger = recordObservation(ledger, {
      round: 1,
      commitSha: HEAD,
      findings: [],
      changedPaths: ["apps/c.ts"],
      coveredPaths: ["apps/c.ts"],
      coverageComplete: true,
      scope: "incremental",
    });
    expect(ledger.findings[0]!.status).toBe("open");
    expect(ledger.rounds[1]!.closed).toEqual([]);
    expect(ledger.rounds[1]!.scope).toBe("incremental");
    // A coverage list that claims the file was read does not close it when the scope is incremental.
    const forged = recordObservation(ledger, {
      round: 2,
      commitSha: "3".repeat(40),
      findings: [],
      coveredPaths: ["apps/a.ts", "apps/b.ts", "apps/c.ts"],
      coverageComplete: true,
      scope: "incremental",
    });
    expect(forged.findings[0]!.status).toBe("open");
    expect(forged.rounds[2]!.closed).toEqual([]);
    // A full review that covered the file and no longer reports it still closes it.
    const closed = recordObservation(ledger, {
      round: 2,
      commitSha: "4".repeat(40),
      findings: [],
      coverageComplete: true,
    });
    expect(closed.findings[0]!.status).toBe("closed");
    expect(closed.rounds[2]!.closed).toEqual([ledger.findings[0]!.id]);
  });
});
