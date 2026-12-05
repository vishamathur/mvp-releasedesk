import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "skills-manifest-"));
  mkdirSync(join(dir, "scripts"));
  cpSync(join(ROOT, "grok-bots"), join(dir, "grok-bots"), { recursive: true });
  cpSync(join(ROOT, "scripts", "skills-manifest.mjs"), join(dir, "scripts", "skills-manifest.mjs"));
  return dir;
}
const run = (dir: string, ...args: string[]) =>
  spawnSync("node", [join(dir, "scripts", "skills-manifest.mjs"), ...args], { encoding: "utf8" });

test("the committed manifests, hashes and context-block pins are current", () => {
  const r = spawnSync("node", [join(ROOT, "scripts", "skills-manifest.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("a changed skill body fails the check until the manifest is regenerated", () => {
  const dir = sandbox();
  try {
    const body = join(dir, "grok-bots/bots/security/skills/security-review.md");
    writeFileSync(body, readFileSync(body, "utf8") + "\nextra rule\n");
    const bad = run(dir, "--check");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /security\/skills\.manifest\.(json|md) is stale/);
    assert.equal(run(dir).status, 0);
    assert.equal(run(dir, "--check").status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a skill without a manifest line fails", () => {
  const dir = sandbox();
  try {
    writeFileSync(join(dir, "grok-bots/bots/standards/skills/new-skill.md"), "Skill: new-skill\n");
    const r = run(dir, "--check");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /skill lacks a manifest line: grok-bots\/bots\/standards\/skills\/new-skill\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("editing a shared body fails until the context block is re-read and re-pinned", () => {
  const dir = sandbox();
  try {
    const body = join(dir, "grok-bots/shared/skills/raise-human-gate.md");
    writeFileSync(body, readFileSync(body, "utf8") + "\nextra\n");
    assert.equal(run(dir).status, 1); // regenerate refuses while the pin is stale
    const r = run(dir, "--check");
    assert.match(r.stderr, /context-block\.md pins raise-human-gate/);
    assert.equal(run(dir, "--repin").status, 0);
    assert.equal(run(dir, "--check").status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inline tier is only on the owning bot", () => {
  const fde = JSON.parse(readFileSync(join(ROOT, "grok-bots/bots/fde/skills.manifest.json"), "utf8"));
  const inline = fde.skills.filter((s: { tier: string }) => s.tier === "inline").map((s: { name: string }) => s.name).sort();
  assert.deepEqual(inline, ["customer-conversation", "customer-onboarding", "customer-signup", "validate-handoff", "verify-repo"]);
  for (const bot of ["lead", "builder", "change-analyst", "security", "standards"]) {
    const m = JSON.parse(readFileSync(join(ROOT, `grok-bots/bots/${bot}/skills.manifest.json`), "utf8"));
    for (const s of m.skills) {
      if (s.tier === "inline") assert.equal(s.via, "context-block", `${bot}/${s.name} must be inline only through the shared block`);
      assert.match(s.sha256, /^[0-9a-f]{64}$/);
      assert.ok(s.triggers.length >= 3);
    }
  }
});
