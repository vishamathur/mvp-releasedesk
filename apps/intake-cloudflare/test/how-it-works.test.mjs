import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot, nextGate, botStatus, hashId, BOTS } from "../../../scripts/public-status-snapshot.mjs";
import { build } from "../scripts/build.mjs";

const pub = new URL("../../intake/public/", import.meta.url);
const read = (f) => readFileSync(new URL(f, pub), "utf8");
const FILES = ["how-it-works.html", "how-it-works.css", "how-it-works.js", "how-it-works-data.json"];

test("public page is CSP-safe: no inline script or style, no third parties", () => {
  const html = read("how-it-works.html");
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=|<script(?![^>]*\ssrc=)/i);
  assert.doesNotMatch(html + read("how-it-works.js") + read("how-it-works.css"), /https?:\/\/(?!www\.w3\.org)/);
});

test("public page and snapshot expose no costs, keys, transcripts or internals", () => {
  const all = FILES.map(read).join("\n");
  assert.doesNotMatch(all, /finops|\$\d|usd|api[_ -]?key|secret|token|transcript|wrangler|bc-[0-9a-f]{8}/i);
});

test("snapshot data file holds hashed IDs and fixed fields only", () => {
  const d = JSON.parse(read("how-it-works-data.json"));
  assert.deepEqual(Object.keys(d).sort(), ["bots", "generatedAt", "requests", "upWindowMinutes"]);
  assert.deepEqual(Object.keys(d.bots).sort(), [...BOTS].sort());
  for (const v of Object.values(d.bots)) assert.ok(v === "up" || v === "idle");
  for (const [k, v] of Object.entries(d.requests)) {
    assert.match(k, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(v).sort(), ["nextGate", "process", "stage", "status", "updated"]);
  }
});

test("nextGate and botStatus", () => {
  const def = { humanGates: ["finance-approval", "release-gate"], stages: ["intake", "estimation", "finance-approval", "build", "release-gate"].map((id) => ({ id })) };
  assert.equal(nextGate(def, "intake"), "Finance approval");
  assert.equal(nextGate(def, "build"), "Release GO");
  assert.equal(nextGate(def, "done"), null);
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(botStatus("2026-12-01T11:30:00Z", now), "up");
  assert.equal(botStatus("2026-12-01T09:00:00Z", now), "idle");
  assert.equal(botStatus(undefined, now), "idle");
});

test("snapshot() skips probes, never copies summaries or names, and hashes IDs", () => {
  const dir = mkdtempSync(join(tmpdir(), "hiw-"));
  const st = join(dir, "state"), lg = join(dir, "log"); mkdirSync(st); mkdirSync(lg);
  writeFileSync(join(st, "REQ-2026-9001.json"), JSON.stringify({ pid: "PID-NC", stage: "build", status: "working", customerName: "Secret Corp", transitions: [{ at: "2026-12-01T10:00:00+05:30" }] }));
  writeFileSync(join(st, "REQ-PROBE-X.json"), JSON.stringify({ pid: "PID-NC", stage: "intake" }));
  writeFileSync(join(st, "REQ-2026-9001-finance.json"), "{}");
  writeFileSync(join(lg, "REQ-2026-9001.jsonl"), JSON.stringify({ from: "lead", to: "builder", loggedAt: "2026-12-01T11:50:00Z", summary: "Secret Corp wants a page" }) + "\n");
  const s = snapshot({ stateDir: st, logDir: lg, now: new Date("2026-12-01T12:00:00Z") });
  assert.deepEqual(Object.keys(s.requests), [hashId("REQ-2026-9001")]);
  assert.equal(s.requests[hashId("req-2026-9001")].nextGate, "Release GO");
  assert.equal(s.bots.lead, "up");
  assert.equal(s.bots.builder, "up");
  assert.equal(s.bots.fde, "idle");
  assert.doesNotMatch(JSON.stringify(s), /Secret Corp/);
});

test("build copies the public page files", () => {
  const out = mkdtempSync(join(tmpdir(), "hiw-dist-"));
  build(out);
  for (const f of FILES) assert.ok(existsSync(join(out, f)), f);
});
