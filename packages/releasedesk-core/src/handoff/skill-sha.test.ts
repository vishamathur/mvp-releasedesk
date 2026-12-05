import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { validateHandoffMessage } from "./schema.js";
import { skillForStage, skillShaMismatch, type SkillManifest } from "./skill-sha.js";
import { loadProcessDefinitionsSync } from "./processes.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const A = "a".repeat(64);
const B = "b".repeat(64);
const manifest: SkillManifest = {
  skills: [
    { name: "launch-cursor-build", sha256: A, stages: ["build:start"] },
    { name: "scoped-remediation", sha256: B, stages: ["build:remediate"] },
    { name: "advance-stage", sha256: B, stages: ["*:return"] },
  ],
};

describe("skillSha", () => {
  it("picks the most specific stage:action skill", () => {
    expect(skillForStage(manifest, "build", "remediate")?.name).toBe("scoped-remediation");
    expect(skillForStage(manifest, "estimation", "return")?.name).toBe("advance-stage");
    expect(skillForStage(manifest, "intake", "start")).toBeUndefined();
  });
  it("accepts absent skillSha, a match, and stages without a skill", () => {
    expect(skillShaMismatch({ stage: "build", action: "start" }, manifest)).toBeNull();
    expect(skillShaMismatch({ stage: "build", action: "start", skillSha: A }, manifest)).toBeNull();
    expect(skillShaMismatch({ stage: "intake", action: "start", skillSha: B }, manifest)).toBeNull();
  });
  it("refuses a mismatch", () => {
    expect(skillShaMismatch({ stage: "build", action: "start", skillSha: B }, manifest)).toMatch(/^skill_sha_mismatch/);
  });
  it("is an optional, additive handoff.v1 field", () => {
    const processes = loadProcessDefinitionsSync(root);
    const base = {
      v: 1,
      kind: "stage-handoff",
      pid: "PID-ER",
      pidVersion: "1.1.0",
      requestId: "REQ-2026-0001",
      thread: { channel: "lead-chat", threadId: "thr_2026-0001" },
      from: "lead",
      to: "builder",
      stage: "build",
      action: "start",
      summary: "build",
      artifactRefs: [],
      memoryKey: "pid.state.REQ-2026-0001",
      humanGate: null,
    };
    expect(validateHandoffMessage(base, processes).ok).toBe(true);
    expect(validateHandoffMessage({ ...base, skillSha: A }, processes).ok).toBe(true);
    expect(validateHandoffMessage({ ...base, skillSha: "xyz" }, processes).ok).toBe(false);
  });
  it("matches the generated builder manifest hash for launch-cursor-build", () => {
    const m = JSON.parse(readFileSync(path.join(root, "grok-bots/bots/builder/skills.manifest.json"), "utf8")) as SkillManifest & {
      skills: { name: string; path: string }[];
    };
    const entry = skillForStage(m, "build", "start");
    expect(entry?.name).toBe("launch-cursor-build");
    const body = readFileSync(path.join(root, (entry as unknown as { path: string }).path));
    expect(entry?.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(skillShaMismatch({ stage: "build", action: "start", skillSha: entry!.sha256 }, m)).toBeNull();
  });
});
