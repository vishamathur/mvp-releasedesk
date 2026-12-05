import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot, nextGate, botStatus, hashId, overallHealth, collectionsBlock, parallelEvidence, BOTS, GATE_ORDER } from "../../../scripts/public-status-snapshot.mjs";
import { build } from "../scripts/build.mjs";

const pub = new URL("../../intake/public/", import.meta.url);
const read = (f) => readFileSync(new URL(f, pub), "utf8");
const FILES = ["how-it-works.html", "how-it-works.css", "how-it-works.js", "how-it-works-data.json"];
const SNAP_KEYS = ["apis", "bots", "collections", "gates", "generatedAt", "health", "healthLabel", "parallel", "recent", "requests", "services", "upWindowMinutes"];
const ENTRY_KEYS = ["nextGate", "process", "stage", "status", "updated"];
const RECENT_KEYS = ["id", ...ENTRY_KEYS];

test("public page is CSP-safe: no inline script or style, no third parties", () => {
  const html = read("how-it-works.html");
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=|<script(?![^>]*\ssrc=)/i);
  assert.doesNotMatch(html + read("how-it-works.js") + read("how-it-works.css"), /https?:\/\/(?!www\.w3\.org)/);
});

test("public page and snapshot expose no costs, keys, transcripts or internals", () => {
  const all = FILES.map(read).join("\n");
  assert.doesNotMatch(all, /finops|\$\d|usd|api[_ -]?key|secret|token|transcript|wrangler|bc-[0-9a-f]{8}/i);
});

test("status page has plain-language sections and text labels, not colour alone", () => {
  const html = read("how-it-works.html");
  for (const id of ["status", "services", "apis", "parallel", "team", "gates", "runs"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /data-service="intake-site"/);
  assert.match(html, /data-service="fde-worker"/);
  assert.match(html, /data-bot="intake"/);
  for (const bot of BOTS) assert.match(html, new RegExp(`data-bot="${bot}"`));
  const css = read("how-it-works.css");
  assert.match(css, /\.pill\.is-up/);
  assert.match(css, /\.pill\.is-down/);
  const js = read("how-it-works.js");
  assert.match(js, /All services are up/);
  assert.match(js, /Attention needed/);
  assert.match(js, /Not checked yet/);
  assert.match(js, /None waiting/);
  assert.match(html, /id="collections-table"/);
  assert.match(html, /Phase 1 parallel work/);
  assert.match(js, /Overlapped/);
});

test("snapshot data file holds hashed IDs, recent public IDs and fixed fields only", () => {
  const d = JSON.parse(read("how-it-works-data.json"));
  assert.deepEqual(Object.keys(d).sort(), SNAP_KEYS);
  assert.deepEqual(Object.keys(d.bots).sort(), [...BOTS].sort());
  for (const v of Object.values(d.bots)) assert.ok(v === "up" || v === "idle");
  assert.ok(["ok", "attention", "unknown"].includes(d.health));
  assert.equal(typeof d.healthLabel, "string");
  assert.deepEqual(Object.keys(d.services).sort(), ["fde-worker", "intake-site"]);
  for (const s of Object.values(d.services)) {
    assert.ok(["up", "down", "unknown"].includes(s.status));
    assert.equal(typeof s.label, "string");
  }
  assert.deepEqual(Object.keys(d.gates), GATE_ORDER);
  for (const g of Object.values(d.gates)) {
    assert.equal(typeof g.label, "string");
    assert.equal(typeof g.waiting, "number");
  }
  for (const [k, v] of Object.entries(d.requests)) {
    assert.match(k, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(v).sort(), ENTRY_KEYS);
  }
  for (const r of d.recent) {
    assert.deepEqual(Object.keys(r).sort(), RECENT_KEYS.sort());
    assert.match(r.id, /^REQ-[A-Za-z0-9-]+$/);
    assert.ok(d.requests[hashId(r.id)]);
  }
  assert.ok(Array.isArray(d.apis) && d.apis.length >= 8);
  for (const a of d.apis) {
    assert.equal(typeof a.name, "string");
    assert.equal(typeof a.on, "boolean");
    assert.equal(typeof a.healthLabel, "string");
  }
  assert.equal(typeof d.collections.enabled, "boolean");
  for (const c of d.collections.items) {
    assert.equal(typeof c.name, "string");
    assert.match(c.shortId, /^[0-9a-f-]+$/i);
    assert.ok(c.documents === null || typeof c.documents === "number");
    assert.doesNotMatch(JSON.stringify(c), /collection_[0-9a-f-]{36}/i);
  }
  assert.ok(["yes", "no", "partly", "unknown"].includes(d.parallel.verdict));
  assert.equal(d.parallel.phase, 1);
});

test("nextGate, botStatus and overallHealth", () => {
  const def = { humanGates: ["finance-approval", "release-gate"], stages: ["intake", "estimation", "finance-approval", "build", "release-gate"].map((id) => ({ id })) };
  assert.equal(nextGate(def, "intake"), "Finance approval");
  assert.equal(nextGate(def, "build"), "Release GO");
  assert.equal(nextGate(def, "done"), null);
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(botStatus("2026-12-01T11:30:00Z", now), "up");
  assert.equal(botStatus("2026-12-01T09:00:00Z", now), "idle");
  assert.equal(botStatus(undefined, now), "idle");
  assert.equal(overallHealth({ a: { status: "up" }, b: { status: "up" } }).health, "ok");
  assert.equal(overallHealth({ a: { status: "up" }, b: { status: "down" } }).health, "attention");
  assert.equal(overallHealth({ a: { status: "up" }, b: { status: "unknown" } }).health, "unknown");
});

test("snapshot() skips probes, never copies summaries or names, and hashes IDs", () => {
  const dir = mkdtempSync(join(tmpdir(), "hiw-"));
  const st = join(dir, "state"), lg = join(dir, "log"); mkdirSync(st); mkdirSync(lg);
  writeFileSync(join(st, "REQ-2026-9001.json"), JSON.stringify({ pid: "PID-NC", stage: "build", status: "working", customerName: "Secret Corp", transitions: [{ at: "2026-12-01T10:00:00+05:30" }] }));
  writeFileSync(join(st, "REQ-PROBE-X.json"), JSON.stringify({ pid: "PID-NC", stage: "intake" }));
  writeFileSync(join(st, "REQ-2026-9001-finance.json"), "{}");
  writeFileSync(join(st, "REQ-2026-9002.json"), JSON.stringify({ pid: "PID-ER", stage: "security-compliance-approval", status: "ready-for-human", transitions: [{ at: "2026-12-01T11:00:00+05:30" }] }));
  writeFileSync(join(lg, "REQ-2026-9001.jsonl"), [
    JSON.stringify({ from: "lead", to: "builder", loggedAt: "2026-12-01T11:50:00Z", summary: "Secret Corp wants a page" }),
    JSON.stringify({ from: "intake", to: "log", loggedAt: "2026-12-01T11:40:00Z" }),
  ].join("\n") + "\n");
  const s = snapshot({
    stateDir: st,
    logDir: lg,
    now: new Date("2026-12-01T12:00:00Z"),
    services: { "intake-site": { status: "up", label: "Public site" }, "fde-worker": { status: "up", label: "FDE" } },
  });
  assert.deepEqual(Object.keys(s.requests).sort(), [hashId("REQ-2026-9001"), hashId("REQ-2026-9002")].sort());
  assert.equal(s.requests[hashId("req-2026-9001")].nextGate, "Release GO");
  assert.equal(s.bots.lead, "up");
  assert.equal(s.bots.builder, "up");
  assert.equal(s.bots.intake, "up");
  assert.equal(s.bots.fde, "idle");
  assert.equal(s.health, "ok");
  assert.equal(s.healthLabel, "All services are up");
  assert.equal(s.gates["security-compliance-approval"].waiting, 1);
  assert.equal(s.gates.proposal.waiting, 0);
  assert.deepEqual(s.recent.map((r) => r.id), ["REQ-2026-9002", "REQ-2026-9001"]);
  assert.doesNotMatch(JSON.stringify(s), /Secret Corp/);
});


test("collectionsBlock lists names, short IDs and counts only", () => {
  const b = collectionsBlock({
    enabled: true,
    items: [
      { name: "Common Standards", id: "collection_0dadb8b4-ba18-4e69-970c-1fd7dcff8643", documents: 39 },
      { name: "Empty test", id: "collection_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", documents: 0 },
    ],
    managementUsage: { status: 403 },
    map: { org: "collection_0dadb8b4-ba18-4e69-970c-1fd7dcff8643", customers: {} },
  });
  assert.equal(b.enabled, true);
  assert.equal(b.items[0].shortId, "0dadb8b4");
  assert.equal(b.items[0].documents, 39);
  assert.equal(b.items[0].role, "org");
  assert.equal(b.items[1].role, "test");
  assert.match(b.managementUsage.healthLabel, /403/);
  assert.doesNotMatch(JSON.stringify(b), /collection_0dadb8b4-ba18-4e69-970c-1fd7dcff8643|api[_ -]?key|secret|token/i);
});

test("parallelEvidence marks same-minute consults as overlapped", () => {
  const dir = mkdtempSync(join(tmpdir(), "hiw-par-"));
  const lines = [
    { requestId: "REQ-2026-9001", kind: "consult", stage: "estimation", from: "lead", to: "standards", loggedAt: "2026-12-01T12:00:00Z" },
    { requestId: "REQ-2026-9001", kind: "consult", stage: "estimation", from: "lead", to: "security", loggedAt: "2026-12-01T12:00:20Z" },
    { requestId: "REQ-2026-9001", kind: "consult-return", stage: "estimation", from: "standards", to: "lead", loggedAt: "2026-12-01T12:01:00Z" },
    { requestId: "REQ-2026-9001", kind: "consult-return", stage: "estimation", from: "security", to: "lead", loggedAt: "2026-12-01T12:01:00Z" },
  ];
  writeFileSync(join(dir, "REQ-2026-9001.jsonl"), lines.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const p = parallelEvidence(dir, [{ id: "REQ-2026-9001", process: "PID-NC" }]);
  assert.equal(p.phase, 1);
  assert.equal(p.verdict, "yes");
  assert.equal(p.waves[0].overlapped, true);
  assert.deepEqual(p.waves[0].actors.sort(), ["security", "standards"]);
});

test("build copies the public page files", () => {
  const out = mkdtempSync(join(tmpdir(), "hiw-dist-"));
  build(out);
  for (const f of FILES) assert.ok(existsSync(join(out, f)), f);
});
