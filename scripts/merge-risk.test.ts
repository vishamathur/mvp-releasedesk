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
  loadMap,
  matchGlob,
  parseArgs,
  runMergeRisk,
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
