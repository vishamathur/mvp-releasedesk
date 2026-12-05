import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  classifyFile,
  classifyFiles,
  formatResult,
  globToRegExp,
  isCiTestOnlyCarveOut,
  loadMap,
  matchGlob,
  parseArgs,
  runMergeRisk,
  workerAuthLineHit,
  workerDiffTouchesAuth,
  type RiskMap,
} from "./merge-risk.ts";

const REPO_MAP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "governance", "merge-risk.json");

function sampleMap(overrides: Partial<RiskMap> = {}): RiskMap {
  return {
    schema: "merge-risk.v1",
    defaultTier: "medium",
    failureRemediationRounds: 2,
    actions: {
      low: "auto-merge on green checks",
      medium: "auto-merge on green checks plus Security review",
      high: "wait for Vishal review",
    },
    rules: [
      {
        id: "tests",
        tier: "low",
        kind: "tests",
        reason: "Tests only",
        patterns: ["**/*.test.ts", "**/test/**"],
      },
      {
        id: "docs",
        tier: "low",
        reason: "Docs",
        patterns: ["docs/**", "*.md"],
      },
      {
        id: "gates",
        tier: "high",
        reason: "Approval-gate and flow-rules gate logic",
        patterns: [
          "governance/**",
          "packages/releasedesk-core/src/handoff/flow-rules.ts",
        ],
      },
      {
        id: "finance",
        tier: "high",
        reason: "Finance, estimates, pricing, and spend",
        patterns: ["packages/releasedesk-core/src/usage/**"],
      },
      {
        id: "skills",
        tier: "medium",
        reason: "Flow and skill wording",
        patterns: ["grok-bots/**"],
      },
    ],
    ...overrides,
  };
}

describe("glob matching", () => {
  it("matches * within a single path segment", () => {
    assert.equal(matchGlob("*.md", "README.md"), true);
    assert.equal(matchGlob("*.md", "docs/README.md"), false);
    assert.equal(globToRegExp("*.md").test("CHANGELOG.md"), true);
  });

  it("matches ** across directories and a trailing /**", () => {
    assert.equal(matchGlob("docs/**", "docs/usage.md"), true);
    assert.equal(matchGlob("docs/**", "docs/sdlc/overview.md"), true);
    assert.equal(matchGlob("docs/**", "docs"), false);
    assert.equal(matchGlob("**/*.test.ts", "gates.test.ts"), true);
    assert.equal(
      matchGlob("**/*.test.ts", "packages/releasedesk-core/src/handoff/flow-engine.test.ts"),
      true,
    );
    assert.equal(matchGlob("**/wrangler.toml", "apps/fde-relay-hosted/wrangler.toml"), true);
    assert.equal(matchGlob("**/wrangler.toml", "wrangler.toml"), true);
  });
});

describe("classifyFile", () => {
  const map = sampleMap();

  it("keeps tests low even when they sit next to gate code", () => {
    const hit = classifyFile(
      "packages/releasedesk-core/src/handoff/flow-engine.test.ts",
      map,
    );
    assert.equal(hit.tier, "low");
    assert.equal(hit.ruleId, "tests");
  });

  it("classifies docs as low and unmatched paths as the default medium", () => {
    assert.equal(classifyFile("docs/usage.md", map).tier, "low");
    assert.equal(classifyFile("README.md", map).tier, "low");
    const unknown = classifyFile("packages/releasedesk-core/src/ids.ts", map);
    assert.equal(unknown.tier, "medium");
    assert.equal(unknown.ruleId, null);
    assert.match(unknown.reason, /default/);
  });

  it("classifies gate logic, finance, and the risk map as high", () => {
    assert.equal(
      classifyFile("packages/releasedesk-core/src/handoff/flow-rules.ts", map).tier,
      "high",
    );
    assert.equal(
      classifyFile("packages/releasedesk-core/src/usage/estimate.ts", map).tier,
      "high",
    );
    assert.equal(classifyFile("governance/merge-risk.json", map).tier, "high");
  });

  it("classifies skill wording as medium", () => {
    assert.equal(
      classifyFile("grok-bots/bots/lead/skills/open-request.md", map).tier,
      "medium",
    );
  });
});

describe("classifyFiles", () => {
  const map = sampleMap();

  it("takes the highest tier of any changed file and lists only those as driving", () => {
    const result = classifyFiles(
      [
        "docs/usage.md",
        "grok-bots/bots/lead/skills/open-request.md",
        "packages/releasedesk-core/src/handoff/flow-rules.ts",
        "packages/releasedesk-core/src/handoff/flow-engine.test.ts",
      ],
      map,
    );
    assert.equal(result.tier, "high");
    assert.equal(result.action, "wait for Vishal review");
    assert.equal(result.failureRemediationRounds, 2);
    assert.deepEqual(
      result.driving.map((f) => f.path),
      ["packages/releasedesk-core/src/handoff/flow-rules.ts"],
    );
    assert.equal(result.files.length, 4);
  });

  it("formats a human summary and JSON", () => {
    const result = classifyFiles(["docs/usage.md"], map);
    const text = formatResult(result);
    assert.match(text, /^tier: low$/m);
    assert.match(text, /docs\/usage\.md/);
    const json = JSON.parse(formatResult(result, { json: true })) as { tier: string };
    assert.equal(json.tier, "low");
  });
});

describe("parseArgs", () => {
  it("accepts --pr or --files, not both", () => {
    assert.deepEqual(parseArgs(["--pr", "134"]), {
      ok: true,
      pr: 134,
      mapPath: undefined,
      json: false,
    });
    const files = parseArgs(["--files", "a.ts", "b.ts"]);
    assert.equal(files.ok, true);
    if (files.ok) assert.deepEqual(files.files, ["a.ts", "b.ts"]);
    const both = parseArgs(["--pr", "1", "--files", "a.ts"]);
    assert.equal(both.ok, false);
  });

  it("rejects a missing or non-numeric --pr and an empty --files list", () => {
    assert.equal(parseArgs(["--pr"]).ok, false);
    assert.equal(parseArgs(["--pr", "abc"]).ok, false);
    assert.equal(parseArgs(["--files"]).ok, false);
    assert.equal(parseArgs([]).ok, false);
  });
});

describe("runMergeRisk CLI", () => {
  it("prints the PR tier from --files and looks up --pr through the loader", () => {
    let out = "";
    let err = "";
    const code = runMergeRisk(
      ["--files", "packages/releasedesk-core/src/handoff/flow-rules.ts", "--map", REPO_MAP],
      {
        stdout: { write(s) { out += s; } },
        stderr: { write(s) { err += s; } },
      },
      path.dirname(REPO_MAP),
    );
    assert.equal(code, 0);
    assert.equal(err, "");
    assert.match(out, /tier: high/);
    assert.match(out, /flow-rules\.ts/);

    out = "";
    const prCode = runMergeRisk(
      ["--pr", "133", "--json"],
      {
        stdout: { write(s) { out += s; } },
        stderr: { write(s) { err += s; } },
        loadPrFiles: (n) => {
          assert.equal(n, 133);
          return [
            "packages/releasedesk-core/src/handoff/flow-rules.ts",
            "packages/releasedesk-core/src/handoff/flow-engine.test.ts",
          ];
        },
      },
    );
    assert.equal(prCode, 0);
    const payload = JSON.parse(out) as { tier: string; driving: Array<{ path: string }> };
    assert.equal(payload.tier, "high");
    assert.deepEqual(
      payload.driving.map((f) => f.path),
      ["packages/releasedesk-core/src/handoff/flow-rules.ts"],
    );
  });

  it("exits 1 on bad args and never treats a high tier as a failure", () => {
    let err = "";
    const code = runMergeRisk([], {
      stdout: { write() {} },
      stderr: { write(s) { err += s; } },
    });
    assert.equal(code, 1);
    assert.match(err, /Usage:/);
  });
});

describe("repo merge-risk map", () => {
  it("loads, records a 2-round failure threshold, and rates real repo paths", () => {
    const map = loadMap(REPO_MAP);
    assert.equal(map.failureRemediationRounds, 2);
    assert.equal(map.defaultTier, "medium");

    const cases: Array<[string, string]> = [
      ["docs/sdlc/overview.md", "low"],
      ["CHANGELOG.md", "low"],
      ["apps/intake/public/app.js", "low"],
      ["apps/releasedesk/src/app/delivery/[requestId]/page.tsx", "low"],
      ["packages/releasedesk-core/src/handoff/flow-engine.test.ts", "low"],
      ["grok-bots/bots/lead/skills/open-request.md", "medium"],
      ["scripts/customer-request.ts", "medium"],
      ["package.json", "medium"],
      ["packages/releasedesk-core/src/ids.ts", "medium"],
      ["packages/releasedesk-core/src/handoff/flow-rules.ts", "high"],
      ["packages/releasedesk-core/src/gates.ts", "high"],
      ["packages/releasedesk-lead/src/approval.ts", "high"],
      ["packages/releasedesk-core/src/usage/estimate.ts", "high"],
      ["packages/releasedesk-core/src/quote-cost.ts", "high"],
      ["packages/releasedesk-core/src/handoff/dispatch-key.ts", "high"],
      [".github/workflows/ci.yml", "high"],
      ["apps/intake-cloudflare/src/worker.mjs", "medium"],
      ["apps/fde-relay-hosted/worker.mjs", "medium"],
      ["apps/fde-relay-hosted/wrangler.toml", "high"],
      ["apps/intake-cloudflare/static/_headers", "high"],
      ["governance/merge-risk.json", "high"],
      ["scripts/merge-risk.ts", "high"],
      ["apps/intake/public/api/finance-estimate.php", "high"],
    ];
    for (const [file, tier] of cases) {
      assert.equal(classifyFile(file, map).tier, tier, file);
    }
  });

  it("round-trips a written map from a temp directory", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "merge-risk-"));
    const filePath = path.join(dir, "merge-risk.json");
    const source = await readFile(REPO_MAP, "utf8");
    await writeFile(filePath, source);
    const map = loadMap(filePath);
    assert.equal(map.schema, "merge-risk.v1");
    assert.equal(classifyFile("scripts/merge-risk.ts", map).tier, "high");
  });
});

const CI_TEST_ONLY_PATCH = `@@ -24,6 +24,8 @@ jobs:
       - run: npm ci
       - name: Customer activate tests
         run: npm run test:customers-activate
+      - name: Customer request CLI tests
+        run: npm run test:customer-request
       - name: Catalogue decide tests
         run: npm run test:catalogue-decide
       - name: FDE frozen-sync tests
`;

const CI_OTHER_JOB_PATCH = `@@ -24,6 +24,8 @@ jobs:
       - run: npm ci
       - name: Customer activate tests
         run: npm run test:customers-activate
+      - name: Catalogue decide tests
+        run: npm run test:catalogue-decide
       - run: npm test
@@ -55,5 +57,7 @@ jobs:
         run: git diff --exit-code -- apps/intake-cloudflare/src/catalogue-data.mjs
       - name: Cloudflare intake tests
         run: node --test "apps/intake-cloudflare/test/*.test.mjs"
+      - name: FDE relay tests
+        run: node --test apps/fde-relay-hosted/*.test.mjs
       - name: Python intake extract and verifier tests
`;

const CI_NODE_VERSION_PATCH = `@@ -19,7 +19,7 @@ jobs:
           fi
       - uses: actions/setup-node@v7
         with:
-          node-version: "20"
+          node-version: "22"
           cache: npm
`;

describe("ci.yml test-only carve-out", () => {
  it("treats adding a test step to the existing test job as a carve-out", () => {
    assert.equal(isCiTestOnlyCarveOut(CI_TEST_ONLY_PATCH), true);
    assert.equal(
      isCiTestOnlyCarveOut(`@@ -26,6 +26,8 @@ jobs:
         run: npm run test:customers-activate
       - name: Catalogue decide tests
         run: npm run test:catalogue-decide
+      - name: FDE frozen-sync tests
+        run: npm run test:fde-frozen-sync
       - run: npm test
       - run: npm run lint
`),
      true,
    );
  });

  it("rejects a test step added to another job, a node-version bump, deletions, and non-test runs", () => {
    assert.equal(isCiTestOnlyCarveOut(CI_OTHER_JOB_PATCH), false);
    assert.equal(isCiTestOnlyCarveOut(CI_NODE_VERSION_PATCH), false);
    assert.equal(isCiTestOnlyCarveOut(""), false);
    assert.equal(
      isCiTestOnlyCarveOut(`@@ -24,6 +24,8 @@ jobs:
       - run: npm test
+      - uses: actions/setup-node@v7
+        with:
+          node-version: "22"
`),
      false,
    );
    assert.equal(
      isCiTestOnlyCarveOut(`@@ -24,6 +24,8 @@ jobs:
       - run: npm test
+      - name: Publish
+        run: npm publish
`),
      false,
    );
  });

  it("downgrades ci.yml to medium only when --pr diffs show a test-only add", () => {
    const map = loadMap(REPO_MAP);
    const pathOnly = classifyFile(".github/workflows/ci.yml", map);
    assert.equal(pathOnly.tier, "high");

    const carved = classifyFile(".github/workflows/ci.yml", map, {
      hasDiffs: true,
      diffs: { ".github/workflows/ci.yml": CI_TEST_ONLY_PATCH },
    });
    assert.equal(carved.tier, "medium");
    assert.equal(carved.ruleId, "ci-test-only-carve-out");

    const stillHigh = classifyFile(".github/workflows/ci.yml", map, {
      hasDiffs: true,
      diffs: { ".github/workflows/ci.yml": CI_NODE_VERSION_PATCH },
    });
    assert.equal(stillHigh.tier, "high");

    const pr = classifyFiles(
      [".github/workflows/ci.yml", "scripts/customer-request.ts", "docs/customer-intake.md"],
      map,
      { hasDiffs: true, diffs: { ".github/workflows/ci.yml": CI_TEST_ONLY_PATCH } },
    );
    assert.equal(pr.tier, "medium");
  });
});

describe("worker auth-line diff check", () => {
  it("matches webhook-key, Bearer, and secret handling, not storage keys or generic secret comments", () => {
    assert.ok(workerAuthLineHit("headers: { authorization: \"Bearer \" + secret }"));
    assert.ok(workerAuthLineHit("return unauthorized();"));
    assert.ok(workerAuthLineHit("const expected = siteBearer(env);"));
    assert.ok(workerAuthLineHit("const key = String(cfg.LEAD_WEBHOOK_KEY ?? \"\");"));
    assert.equal(workerAuthLineHit("Do not put secrets in this file."), null);
    assert.equal(workerAuthLineHit("function convKey(id) { return \"conv:\" + id; }"), null);
    assert.equal(workerAuthLineHit("const extra = String(env?.FDE_WEBHOOK_ALLOWED_HOSTS ?? \"\");"), null);
  });

  it("upgrades a worker to high only when the --pr diff touches auth lines", () => {
    const map = loadMap(REPO_MAP);
    const worker = "apps/fde-relay-hosted/worker.mjs";
    assert.equal(classifyFile(worker, map).tier, "medium");

    const feature = `@@ -100,6 +100,8 @@ function listChats() {
+    ok: true, requestId,
+    turns: Array.isArray(d.turns) ? d.turns.slice(0, 50) : [],
   }
`;
    assert.equal(workerDiffTouchesAuth(feature), false);
    assert.equal(
      classifyFile(worker, map, { hasDiffs: true, diffs: { [worker]: feature } }).tier,
      "medium",
    );

    const auth = `@@ -60,6 +60,8 @@ function authorized(env, request) {
+      if (!authorized(env, request)) return unauthorized();
       return handle(request);
`;
    assert.equal(workerDiffTouchesAuth(auth), true);
    const upgraded = classifyFile(worker, map, { hasDiffs: true, diffs: { [worker]: auth } });
    assert.equal(upgraded.tier, "high");
    assert.equal(upgraded.ruleId, "worker-auth-lines");

    const omitted = classifyFile(worker, map, { hasDiffs: true, diffs: {} });
    assert.equal(omitted.tier, "high");
    assert.equal(omitted.ruleId, "worker-auth-lines");

    const contextOnly = `@@ -250,6 +250,8 @@ function postWebhook() {
        headers: { "content-type": "application/json", authorization: "Bearer " + secret },
+  const requestId = payload.requestId;
+  return { ok: true, requestId };
`;
    assert.equal(workerDiffTouchesAuth(contextOnly), false);
  });

  it("applies both diff checks on --pr through loadPrChanges", () => {
    let out = "";
    const code = runMergeRisk(
      ["--pr", "134", "--json"],
      {
        stdout: { write(s) { out += s; } },
        stderr: { write() {} },
        loadPrChanges: (n) => {
          assert.equal(n, 134);
          return [
            { path: ".github/workflows/ci.yml", patch: CI_TEST_ONLY_PATCH },
            { path: "scripts/customer-request.ts" },
            { path: "CHANGELOG.md" },
          ];
        },
      },
    );
    assert.equal(code, 0);
    const payload = JSON.parse(out) as {
      tier: string;
      driving: Array<{ path: string; ruleId: string | null }>;
    };
    assert.equal(payload.tier, "medium");
    assert.ok(payload.driving.some((f) => f.path === "scripts/customer-request.ts"));
  });
});
