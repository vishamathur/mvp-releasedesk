// Public Release Desk summary: sanitizer (box side), signed update endpoint, public read endpoint and page.
// The leak tests plant names, prices, findings, paths, emails, URLs and request ids in every state field and prove
// none of them reach the payload, the stored row or the public response.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import worker, * as W from "../src/worker.mjs";
import { testEnv, getReq, call, blockNetwork, purposeSign, ORIGIN, ROOT } from "./helpers.mjs";
import { sanitizeStates, buildPayload, signDesk, publish, STATE_FILE_RE, customerName, readCustomerDirectory, timelineFromLog, readLogTimelines, fitBudget, LOG_FILE_RE } from "../scripts/desk-summary-publish.mjs";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

const NOW = Date.parse("2026-12-05T16:00:00Z");
const nowS = () => Math.floor(Date.now() / 1000);
const iso = (s) => new Date(s * 1000).toISOString().replace(".000Z", "Z");

// Every planted marker below must never appear in any output.
const PLANTED = [
  "Acme Widgets Pvt Ltd", "Jane Q Customer", "Vishal Mathur", "jane@example.com", "offers@example.com", "INR 49,500", "49500", "₹2,69,500",
  "https://github.com/vishamathur/secret-repo", "github.com", "/workspace/releasedesk-state", "C:\\\\Users\\\\x", "B1 critical unauthenticated KYC APIs",
  "M1 repo protection", "REQ-FDE-20261205-b7919a634c7b", "b7919a634c7b", "thr_2026120579196347", "secret-repo", "<script>alert(1)</script>",
  "javascript:alert(1)", "cust_1042", "approved by Vishal", "sk-live-PLANTED",
];
const P = (i) => PLANTED[i % PLANTED.length];

function plantedState(pid = "PID-NC") {
  return {
    requestId: P(14), threadId: P(16), pid, processVersion: P(5), stage: "build", status: "ready-for-human", currentStage: "release-gate",
    owner: P(2), customer: { name: P(3), legalName: P(8), contact: P(1), email: P(3), id: P(20), customerId: P(22) }, openedBy: P(2), openedAt: "2026-12-05T14:22:00+05:30",
    target: { repo: P(17), url: P(8) }, finance: { totalInr: 49500, quote: P(5), bands: [42000, 50000, 62000], note: P(7) },
    pendingGate: { gate: "release-gate", status: "pending", decidedBy: P(2), note: P(21) }, securityBlockers: [P(12), P(13)],
    openSecurityBlockers: [P(12)], testGate: { result: "pass", securityBlockers: 0, openMediums: P(13), refs: [P(8), P(10)] },
    conversation: P(1), evidence: [P(10), P(11)], decisions: [{ by: P(2), verbatim: P(21) }], conditions: [P(18), P(19)],
    secretish: P(22),
    transitions: [
      { fromStage: null, toStage: "intake", at: "2026-12-05T14:22:00+05:30", by: P(2), reason: P(12) },
      { fromStage: "build", toStage: "test-gate", at: "2026-12-05T21:59:00+05:30", actor: "lead", reason: P(13) },
      { fromStage: "test-gate", toStage: "release-gate", at: "2026-12-05T21:59:00+05:30", actor: "lead", reason: P(8), humanDecision: P(21) },
    ],
  };
}

function assertNoLeak(text, where) {
  for (const p of PLANTED) assert.ok(!text.includes(p), `${where} leaked ${JSON.stringify(p)}`);
  assert.ok(!/REQ-|thr_|https?:|@|\/workspace|\\\\|INR|₹|<|>/.test(text), `${where} has a forbidden pattern`);
}

test("sanitizer: planted names, prices, findings, paths, emails, URLs and ids never reach the payload", () => {
  const states = [
    { file: "REQ-FDE-20261205-b7919a634c7b.json", state: plantedState("PID-NC") },
    { file: "REQ-2026-0001.json", state: { ...plantedState("PID-ER"), status: "done", openedAt: "2026-12-06T00:00:00Z" } },
  ];
  const payload = buildPayload(states, NOW);
  const text = JSON.stringify(payload);
  assertNoLeak(text, "payload");
  assert.deepEqual(Object.keys(payload).sort(), ["generatedAt", "requests", "schema", "v"]);
  for (const r of payload.requests) assert.deepEqual(Object.keys(r).sort(), ["daysInStage", "label", "openBlockers", "stage", "status", "type"]);
  assert.deepEqual(payload.requests.map((r) => r.label), ["Request 1", "Request 2"]);
  assert.equal(payload.requests[0].stage, "release-gate");
  assert.equal(payload.requests[0].status, "waiting-on-gate");
  assert.equal(payload.requests[0].openBlockers, 0);
  assert.equal(payload.requests[1].stage, "done");
});

test("sanitizer: free text planted in the allowlisted fields themselves is mapped to an enum or dropped", () => {
  const evil = (over) => ({ ...plantedState("PID-ER"), transitions: [], ...over });
  const rows = sanitizeStates([
    { file: "REQ-2026-0002.json", state: evil({ stage: P(0), currentStage: P(8), status: P(3) }) },
    { file: "REQ-2026-0003.json", state: evil({ pid: P(18) }) }, // unknown pid: whole row dropped
    { file: "REQ-2026-0004.json", state: evil({ pid: "PID-ER", testGate: { securityOpenBlockers: P(12) }, openSecurityBlockers: P(13) }) },
    { file: "../../etc/passwd", state: evil({}) }, // not a state file name: dropped
    { file: "REQ-2026-0005.json", state: [P(0)] },
    { file: "REQ-2026-0006.json", state: evil({ transitions: [{ toStage: P(0), at: "2026-12-01T00:00:00Z" }, { to: "build", at: P(8) }] }) },
    { file: "REQ-2026-0007.json", state: evil({ testGate: { securityOpenBlockers: 1e9 }, openSecurityBlockers: undefined }) },
  ], NOW);
  assertNoLeak(JSON.stringify(rows), "rows");
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { label: "Request 1", type: "ER", stage: "other", status: "in-progress", daysInStage: null, openBlockers: 0 });
  assert.equal(rows[1].openBlockers, null, "a non-integer count is unknown, never text");
  assert.equal(rows[2].stage, "release-gate", "undated or non-stage transitions are ignored");
  assert.equal(rows[3].openBlockers, null, "out-of-range counts are unknown");
  assert.ok(STATE_FILE_RE.test("REQ-FDE-20261205-b7919a634c7b.json") && !STATE_FILE_RE.test("REQ-FDE-x-estimation.md"));
});

test("sanitizer: labels are ordinal by openedAt, days in stage counts from entry into the stage", () => {
  const a = { pid: "PID-ER", status: "active", openedAt: "2026-12-01T00:00:00Z", transitions: [{ from: "intake", to: "build", at: "2026-12-02T16:00:00Z" }, { from: "build", to: "build", at: "2026-12-04T00:00:00Z" }] };
  const b = { pid: "PID-NC", status: "waiting-requestor", openedAt: "2026-11-01T00:00:00Z", transitions: [] , stage: "intake" };
  const rows = sanitizeStates([{ file: "REQ-2026-0009.json", state: a }, { file: "REQ-2026-0008.json", state: b }], NOW);
  assert.deepEqual(rows.map((r) => [r.label, r.type]), [["Request 1", "NC"], ["Request 2", "ER"]]);
  assert.equal(rows[0].daysInStage, 34); assert.equal(rows[0].status, "waiting-on-requester");
  assert.equal(rows[1].daysInStage, 3, "a build->build re-entry does not reset the clock");
});

test("customer names: a legal or display name passes the strict rule; emails, URLs, ids, numbers and markup never do", () => {
  const dir = { cust_test_synthetic_customer_pvt_ltd: "TEST Synthetic Customer Pvt Ltd", cust_bad: "jane@example.com" };
  assert.equal(customerName({ customer: { name: "Northwind Bank", demo: true, product: "KYC portal" } }), "Northwind Bank");
  assert.equal(customerName({ customer: { legalName: "Vishal Mathur (owner test)", sponsor: P(1), contactRef: P(3), jurisdiction: "India" } }), "Vishal Mathur (owner test)");
  assert.equal(customerName({ customer: { customerId: "cust_test_synthetic_customer_pvt_ltd" } }, dir), "TEST Synthetic Customer Pvt Ltd");
  assert.equal(customerName({ customer: { name: P(3), customerId: "cust_test_synthetic_customer_pvt_ltd" } }, dir), "TEST Synthetic Customer Pvt Ltd", "a bad state name falls back to the directory");
  for (const bad of [P(3), P(8), P(14), P(16), P(20), P(18), "javascript:alert(1)", "Acme 49500", "acme.example", "A", "x".repeat(80), "Acme  Ltd", "Req REQ Ltd", 42, null, ["Acme"], "Acme\nLtd"]) assert.equal(customerName({ customer: { name: bad } }), null, JSON.stringify(bad));
  assert.equal(customerName({ customer: { customerId: "cust_bad" } }, dir), null);
  assert.equal(customerName({}), null); assert.equal(customerName(null), null);
  const rows = sanitizeStates([{ file: "REQ-2026-0001.json", state: { pid: "PID-ER", status: "done", customer: { name: "Northwind Bank", email: P(3), contact: P(1), jurisdiction: "India", product: "KYC" }, finance: { totalInr: 49500 } } }], NOW);
  assert.deepEqual(rows, [{ label: "Request 1", type: "ER", stage: "done", status: "done", daysInStage: null, openBlockers: null, customer: "Northwind Bank" }]);
  const text = JSON.stringify(buildPayload([{ file: "REQ-2026-0001.json", state: { pid: "PID-ER", customer: { name: "Northwind Bank", email: P(3), jurisdiction: "India" } } }], NOW));
  assert.ok(text.includes("Northwind Bank") && !text.includes("@") && !text.includes("India") && !text.includes("example.com"));
});

test("customer directory: reads only customerId to a valid name, a missing or broken file is empty", () => {
  const d = mkdtempSync(join(tmpdir(), "desk-dir-"));
  try {
    const f = join(d, "dir.json");
    writeFileSync(f, JSON.stringify({ version: 1, customers: [{ customerId: "cust_a", name: "Acme Pvt Ltd", email: P(3) }, { customerId: "cust_b", name: P(3) }, { customerId: 5, name: "Zed" }, "x"] }));
    assert.deepEqual({ ...readCustomerDirectory(f) }, { cust_a: "Acme Pvt Ltd" });
    assert.deepEqual({ ...readCustomerDirectory(join(d, "missing.json")) }, {});
    writeFileSync(f, "{not json"); assert.deepEqual({ ...readCustomerDirectory(f) }, {});
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- endpoint

function deskReq(body, secret, { ts = nowS(), purpose = "desk-summary", sig } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const label = purpose === "desk-summary" ? "desk-summary.v1" : "lead-to-site.v1";
  return new Request(ORIGIN + "/api/desk-update.php", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Intake-Timestamp": String(ts), "X-Intake-Signature": sig ?? purposeSign(secret, purpose, `${label}.${ts}.${raw}`), "CF-Connecting-IP": "198.51.100.20" },
    body: raw,
  });
}
const good = (over = {}) => ({ v: 1, schema: "desk-summary.v1", generatedAt: iso(nowS() - 5),
  requests: [{ label: "Request 1", type: "NC", stage: "release-gate", status: "waiting-on-gate", daysInStage: 0, openBlockers: 0 },
    { label: "Request 2", type: "ER", stage: "done", status: "done", daysInStage: 3, openBlockers: null }], ...over });

test("desk-update: signed payload stored; public GET serves only allowlisted fields with server-computed totals", async () => {
  const env = testEnv();
  assert.equal((await call(worker, env, getReq("/api/desk-summary.json"))).status, 404);
  const r = await call(worker, env, deskReq(good(), env.LEAD_HMAC_SECRET));
  assert.equal(r.status, 200, r.text); assert.equal(r.json.requests, 2);
  const g = await call(worker, env, getReq("/api/desk-summary.json"));
  assert.equal(g.status, 200);
  assert.equal(g.headers.get("Cache-Control"), "public, max-age=30");
  assert.equal(g.headers.get("Access-Control-Allow-Origin"), null);
  assert.ok(g.headers.get("Content-Security-Policy").includes("default-src 'self'"));
  assert.equal(g.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(Object.keys(g.json).sort(), ["generatedAt", "ok", "requests", "schema", "totals", "v"]);
  assert.equal(g.json.totals.requests, 2); assert.equal(g.json.totals.open, 1); assert.equal(g.json.totals.closed, 1);
  assert.equal(g.json.totals.byStage["release-gate"], 1); assert.equal(g.json.totals.blockersUnknown, 1);
  const post = await call(worker, env, new Request(ORIGIN + "/api/desk-summary.json", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } }));
  assert.equal(post.status, 405);
  const getUpd = await call(worker, env, getReq("/api/desk-update.php"));
  assert.equal(getUpd.status, 405); assert.equal(getUpd.headers.get("Access-Control-Allow-Origin"), null);
});

test("desk-update: auth: unsigned, wrong key, stale timestamp and a lead-to-site signature are all 401", async () => {
  const env = testEnv();
  const body = good();
  const unsigned = new Request(ORIGIN + "/api/desk-update.php", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.21" }, body: JSON.stringify(body) });
  assert.equal((await call(worker, env, unsigned)).status, 401);
  assert.equal((await call(worker, env, deskReq(body, "x".repeat(64)))).status, 401);
  assert.equal((await call(worker, env, deskReq(body, env.LEAD_HMAC_SECRET, { ts: nowS() - 301 }))).status, 401);
  assert.equal((await call(worker, env, deskReq(body, env.LEAD_HMAC_SECRET, { purpose: "lead-to-site" }))).status, 401, "domain separated from lead-update");
  assert.equal((await call(worker, env, deskReq(body, env.LEAD_HMAC_SECRET, { sig: "zz" }))).status, 401);
  assert.equal((await call({ fetch: worker.fetch }, { ...env, LEAD_HMAC_SECRET: "" }, deskReq(body, "y".repeat(64)))).status, 401);
  assert.equal((await call(worker, env, getReq("/api/desk-summary.json"))).status, 404, "nothing stored");
});

test("desk-update: schema is strict: extra fields, ids, free text, bad enums and out-of-range numbers are 400", async () => {
  const env = testEnv();
  const row = good().requests[0];
  const bad = [
    good({ extra: P(0) }),
    good({ requests: [{ ...row, customer: P(3) }] }),
    good({ requests: [{ ...row, customer: P(8) }] }),
    good({ requests: [{ ...row, customer: "Acme 49500" }] }),
    good({ requests: [{ ...row, customer: "<b>Acme</b>" }] }),
    good({ requests: [{ ...row, customer: "a".repeat(80) }] }),
    good({ requests: [{ ...row, customer: "" }] }),
    good({ requests: [{ ...row, customer: null }] }),
    good({ requests: [{ ...row, customer: "acme.example" }] }),
    good({ requests: [{ ...row, customer: "Acme", email: P(3) }] }),
    good({ requests: [{ ...row, label: P(14) }] }),
    good({ requests: [{ ...row, label: "Request 1 " + P(0) }] }),
    good({ requests: [{ ...row, stage: P(0) }] }),
    good({ requests: [{ ...row, status: P(8) }] }),
    good({ requests: [{ ...row, type: "PID-NC" }] }),
    good({ requests: [{ ...row, daysInStage: "3" }] }),
    good({ requests: [{ ...row, openBlockers: -1 }] }),
    good({ requests: [{ ...row, openBlockers: 1.5 }] }),
    good({ requests: [row, row] }),
    good({ schema: "desk-summary.v2" }),
    good({ generatedAt: "2026-12-05T16:00:00+05:30" }),
    good({ generatedAt: iso(nowS() + 3600) }),
    good({ requests: Array.from({ length: 201 }, (_, i) => ({ ...row, label: `Request ${i + 1}` })) }),
    { ...good(), totals: { requests: 999 } },
  ];
  for (const b of bad) {
    const r = await call(worker, env, deskReq(b, env.LEAD_HMAC_SECRET));
    assert.ok(r.status === 400 || r.status === 413, `${r.status} ${JSON.stringify(b).slice(0, 120)}`);
    assertNoLeak(r.text, "error response");
  }
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM desk_summary").get().n, 0);
});

test("desk-update: replay and rollback: same payload is a duplicate, an older one is 409, a newer one replaces", async () => {
  const env = testEnv();
  const first = good({ generatedAt: iso(nowS() - 60) });
  assert.equal((await call(worker, env, deskReq(first, env.LEAD_HMAC_SECRET))).status, 200);
  const dup = await call(worker, env, deskReq(first, env.LEAD_HMAC_SECRET));
  assert.equal(dup.status, 200); assert.equal(dup.json.duplicate, true);
  const older = await call(worker, env, deskReq(good({ generatedAt: iso(nowS() - 120), requests: [] }), env.LEAD_HMAC_SECRET));
  assert.equal(older.status, 409);
  const sameTimeDifferent = await call(worker, env, deskReq(good({ generatedAt: first.generatedAt, requests: [] }), env.LEAD_HMAC_SECRET));
  assert.equal(sameTimeDifferent.status, 409);
  assert.equal((await call(worker, env, deskReq(good({ generatedAt: iso(nowS() - 1), requests: [] }), env.LEAD_HMAC_SECRET))).status, 200);
  assert.equal((await call(worker, env, getReq("/api/desk-summary.json"))).json.totals.requests, 0);
});

test("desk-update: size cap 413 and rate limit 429", async () => {
  const env = testEnv();
  const big = JSON.stringify(good()).replace('"requests"', `"pad":"${"a".repeat(17000)}","requests"`);
  assert.equal((await call(worker, env, deskReq(big, env.LEAD_HMAC_SECRET))).status, 413);
  let last;
  for (let i = 0; i < W.DESK_UPDATE_RATE_MAX + 1; i++) last = await call(worker, env, deskReq(good({ generatedAt: iso(nowS() - 200 + i) }), env.LEAD_HMAC_SECRET));
  assert.equal(last.status, 429); assert.ok(Number(last.headers.get("Retry-After")) >= 1);
});

test("desk-summary GET: a tampered stored row is never served; missing table is 503", async () => {
  const env = testEnv();
  env.DB.raw.prepare("INSERT INTO desk_summary (id, summary_json, generated_at, updated_at) VALUES (1, ?, ?, ?)")
    .run(JSON.stringify({ ...good(), requests: [{ ...good().requests[0], label: P(14), note: P(0) }] }), nowS(), nowS());
  const r = await call(worker, env, getReq("/api/desk-summary.json"));
  assert.equal(r.status, 503); assertNoLeak(r.text, "tampered GET");
  env.DB.raw.exec("DROP TABLE desk_summary");
  assert.equal((await call(worker, env, getReq("/api/desk-summary.json"))).status, 503);
});

test("publisher: signs exactly as the site verifies, end to end, and a dry run builds without a key or network", async () => {
  const env = testEnv();
  const states = [{ file: "REQ-FDE-20261205-b7919a634c7b.json", state: plantedState("PID-NC") }];
  const payload = buildPayload(states);
  const fetchImpl = (url, init) => worker.fetch(new Request(url, { ...init, headers: { ...init.headers, "CF-Connecting-IP": "198.51.100.30" } }), env, { waitUntil() {} });
  const r = await publish(payload, { url: ORIGIN, env: { RELEASEDESK_INTAKE_HMAC_SECRET: env.LEAD_HMAC_SECRET }, fetchImpl });
  assert.deepEqual(r, { status: 200, ok: true, error: null });
  const g = await call(worker, env, getReq("/api/desk-summary.json"));
  assertNoLeak(g.text, "public GET");
  assertNoLeak(env.DB.raw.prepare("SELECT summary_json FROM desk_summary").get().summary_json, "stored row");
  await assert.rejects(publish(payload, { url: ORIGIN, env: {}, fetchImpl }), /signing key missing/);
  await assert.rejects(publish(payload, { url: "http://intake.vishalmathur.org", env: { RELEASEDESK_INTAKE_HMAC_SECRET: env.LEAD_HMAC_SECRET }, fetchImpl }), /https/);
  assert.equal(signDesk("k".repeat(32), "1700000000", "{}").length, 64);
});

// ---------------------------------------------------------------- page

test("desk page: same-origin assets only, no inline script or style, textContent rendering, every id exists", () => {
  const html = readFileSync(join(ROOT, "static", "desk.html"), "utf8");
  const js = readFileSync(join(ROOT, "static", "desk.js"), "utf8");
  const css = readFileSync(join(ROOT, "static", "desk.css"), "utf8");
  assert.ok(!/https?:\/\/|\/\/[a-z]/i.test(html + css), "no third-party URLs or fonts");
  assert.ok(!/<script(?![^>]*\bsrc="\/desk\.js")/.test(html), "only the same-origin desk.js script");
  assert.ok(!/<style|\sstyle=|\son[a-z]+=/i.test(html), "no inline style or handlers (CSP style-src/script-src 'self')");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|setTimeout\(\s*["']/.test(js), "no HTML-string sinks");
  assert.ok(!/@import|url\(/.test(css));
  const fetches = [...js.matchAll(/fetch\(\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(fetches, ["/api/desk-summary.json"]);
  for (const id of [...js.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1])) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /textContent/);
  assert.equal(W.inlineStaticFile("/desk", { "/desk.html": { type: "text/html", body: "d" } }).body, "d");
});

test("desk-update: an optional customer display name is stored and served; rows without one still validate", async () => {
  const env = testEnv();
  const withName = good({ requests: [{ ...good().requests[0], customer: "Northwind Bank" }, good().requests[1]] });
  const r = await call(worker, env, deskReq(withName, env.LEAD_HMAC_SECRET));
  assert.equal(r.status, 200, r.text);
  const g = await call(worker, env, getReq("/api/desk-summary.json"));
  assert.equal(g.json.requests[0].customer, "Northwind Bank");
  assert.equal(Object.prototype.hasOwnProperty.call(g.json.requests[1], "customer"), false);
  assert.equal(g.json.totals.requests, 2);
});

// ---------------------------------------------------------------- dashboard page

test("dashboard page: same-origin script and style, no inline code, textContent rendering, every id exists, links are allowlisted", () => {
  const html = readFileSync(join(ROOT, "static", "dashboard.html"), "utf8");
  const js = readFileSync(join(ROOT, "static", "dashboard.js"), "utf8");
  const css = readFileSync(join(ROOT, "static", "dashboard.css"), "utf8");
  assert.ok(!/<script(?![^>]*\bsrc="\/dashboard\.js")/.test(html), "only the same-origin dashboard.js script");
  assert.ok(!/<style|\sstyle=|\son[a-z]+=/i.test(html), "no inline style or handlers (CSP)");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|setTimeout\(\s*["']/.test(js), "no HTML-string sinks");
  assert.ok(!/@import|url\(|https?:/.test(css));
  assert.deepEqual([...js.matchAll(/fetch\(\s*"([^"]+)"/g)].map((m) => m[1]), ["/api/desk-summary.json"]);
  for (const id of [...js.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1])) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /textContent/);
  assert.match(js, /Asia\/Kolkata/); assert.match(js, /Live · updated/);
  const GH = "https://github.com/vishamathur/mvp-releasedesk/";
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h !== "/dashboard.css");
  assert.ok(hrefs.length > 30);
  for (const h of hrefs) assert.ok(h.startsWith(GH) || h === GH.slice(0, -1) || h === "/desk" || h === "/api/desk-summary.json" || h.startsWith("https://www.figma.com/design/kqafrt7x0AvRvoeaCeh1n5") || h.startsWith("https://cursor.com/canvas/"), h);
  for (const m of html.matchAll(/<a [^>]*href="[^"]+"[^>]*>/g)) assert.match(m[0], /target="_blank" rel="noopener noreferrer"/, m[0]);
  for (const n of [36, 71, 74, 106, 107, 119, 131, 132, 136, 141, 144]) assert.ok(html.includes(`${GH}pull/${n}"`), `PR ${n}`);
  assert.ok(!/zscaler/i.test(html + js + css));
  assert.ok(!/OIDC[^<]{0,40}\b(is live|fully live|live now)\b/i.test(html));
  assert.equal(W.inlineStaticFile("/dashboard", { "/dashboard.html": { type: "text/html", body: "d" } }).body, "d");
});

// ---------------------------------------------------------------- audit-log timeline

const L = (over) => ({ requestId: "REQ-FDE-20261205-b7919a634c7b", process: "PID-NC 1.1.0", loggedAt: "2026-12-05T14:24:00+05:30", copies: ["lead"], ...over });
const LOG = [
  L({ seq: 1, at: "2026-12-05T14:22:00+05:30", from: "fde", to: "lead", kind: "consult return", stage: "intake", summary: "see jane@example.com INR 49,500 https://github.com/vishamathur/secret-repo", anomalies: [] }),
  L({ seq: 2, at: "2026-12-05T14:23:00+05:30", from: "lead", to: "change-analyst", kind: "stage-handoff (finance re-ask)", stage: "estimation", anomalies: ["out-of-order note with jane@example.com"] }),
  L({ seq: 3, at: "2026-12-05T14:23:30+05:30", from: "lead", to: "change-analyst", kind: "stage-handoff", stage: "estimation", anomalies: [] }),
  L({ seq: 4, from: "change-analyst", to: "lead", kind: "stage-return receipt (copy-merge)", stage: "estimation", mergesSeq: 3 }),
  L({ seq: 5, at: "~2026-12-05T14:25+05:30", timestamp: "before 2026-12-05T14:25+05:30", from: "Vishal Mathur", to: "lead", kind: "consult", stage: "build" }),
  L({ seq: 6, at: "2026-12-05T14:36:00+05:30", from: "lead", to: "log", kind: "gate-decision", gate: "proposal", decision: "APPROVE (button)", decidedBy: "Vishal Mathur (Customer sponsor)", verbatim: "Approve, sk-live-PLANTED", mergesSeq: 2 }),
  L({ seq: 7, at: "2026-12-05T14:40:00+05:30", from: "lead", to: "log", kind: "gate-decision", gate: "finance-approval + security-compliance-approval (combined)", decision: "approved", decidedBy: "rule:er-release-auto" }),
  L({ seq: 8, at: "2026-12-05T14:41:00+05:30", from: "lead", to: "log", kind: "gate-decision", gate: "release-gate", decision: "REJECT", decidedBy: null, anomalies: ["x"] }),
  L({ seq: 9, at: "2026-12-05T15:00:00+05:30", from: "github", to: "log", kind: "merge", mergedBy: "x@example.com", prUrl: "https://github.com/x" }),
  L({ seq: 10, at: "2026-12-05T15:00:00+05:30", from: "github", to: "log", kind: "merge-fact" }),
  L({ seq: 11, at: "2026-12-05T15:10:00+05:30", from: "cloudflare", to: "log", kind: "deploy" }),
  L({ seq: 12, at: "2026-12-05T15:11:00+05:30", from: "lead", to: "log", kind: "correction", refersToSeq: 8, summary: "Correction" }),
  L({ seq: 13, at: "2026-12-05T15:12:00+05:30", from: "lead", to: "log", kind: "milestone", summary: "ignored" }),
  L({ seq: 3, at: "2026-12-05T14:24:00+05:30", from: "lead", to: "change-analyst", kind: "stage-handoff (corrected)", stage: "estimation", anomalies: [] }),
];

test("timeline: distinct hops, gate decisions by Vishal or rule, merges and deploys, anomaly count; corrections and copy-merge receipts applied", () => {
  const t = timelineFromLog(LOG);
  assert.equal(t.handoverCount, 4, "copy-merge receipts and milestones are not handovers; a later seq replaces an earlier one");
  assert.deepEqual(t.handovers.map((h) => h.slice(1, 5).join(" ")), ["fde lead consult-return intake", "lead change-analyst stage-handoff estimation", "human lead consult build"]);
  assert.equal(t.handovers[1][5], 2, "two stage-handoffs with the same hop count once as a hop, twice as occurrences");
  assert.equal(t.handovers[0][0], "2026-12-05T08:52Z", "IST to UTC, minute precision");
  assert.equal(t.handovers[2][0], "2026-12-05T08:54Z", "an approximate event time falls back to the log time (loggedAt)");
  assert.equal(timelineFromLog([{ seq: 1, kind: "consult", from: "lead", to: "fde", at: "~2026-12-05T14:25+05:30" }]).handovers[0][0], null, "nothing usable is null");
  assert.deepEqual(t.gates.map((g) => g.slice(1)), [["proposal", "approved", "Vishal"], ["combined", "approved", "rule:er-release-auto"], ["release-gate", "rejected", "Other"]]);
  assert.deepEqual(t.events, [["2026-12-05T09:30Z", "merge"], ["2026-12-05T09:40Z", "deploy"]], "merge and merge-fact on the same minute collapse");
  assert.equal(t.anomalies, 1, "seq 2 flagged, seq 8 flag resolved by the correction at seq 12, seq 3 replaced by a clean line");
  assert.deepEqual(Object.keys(t).sort(), ["anomalies", "events", "gates", "handoverCount", "handovers", "remediationRounds"]);
  assertNoLeak(JSON.stringify(t), "timeline");
  assert.ok(!/secret|sk-live|Approve,|Customer sponsor|Release manager/.test(JSON.stringify(t)));
});

test("timeline: only REQ-*.jsonl files are read (probe, usage, no-request and odd names are not); bad lines are skipped; fits the publish budget", () => {
  const d = mkdtempSync(join(tmpdir(), "desk-log-"));
  try {
    const ok = "REQ-FDE-20261205-b7919a634c7b";
    writeFileSync(join(d, ok + ".jsonl"), LOG.map((x) => JSON.stringify(x)).join("\n") + "\nnot json\n\n");
    for (const f of ["REQ-PROBE-FDEWH-20261130.jsonl", "usage-REQ-2.jsonl", "_no-request.jsonl", "usage-rollup-REQ-2026-0001.json", "REQ-2026-0001.jsonl.bak"]) writeFileSync(join(d, f), JSON.stringify(L({ seq: 1, kind: "consult", from: "lead", to: "fde" })));
    const m = readLogTimelines(d);
    assert.deepEqual(Object.keys(m), [ok]); assert.equal(m[ok].handoverCount, 4);
    assert.deepEqual({ ...readLogTimelines(join(d, "missing")) }, {});
    assert.ok(LOG_FILE_RE.test("REQ-2026-0001.jsonl") && !LOG_FILE_RE.test("REQ-PROBE-X.jsonl") && !LOG_FILE_RE.test("usage-REQ-2.jsonl") && !LOG_FILE_RE.test("SEC-INTAKE-20261128.jsonl"));
    const big = { handoverCount: 500, anomalies: 0, gates: [], events: [], handovers: Array.from({ length: 14 }, (_, i) => ["2026-12-05T08:52Z", "lead", "change-analyst", "stage-handoff", "estimation", i + 1]) };
    const rows = Array.from({ length: 40 }, (_, i) => ({ label: `Request ${i + 1}`, type: "ER", stage: "done", status: "done", daysInStage: 1, openBlockers: null, timeline: structuredClone(big) }));
    fitBudget(rows);
    assert.ok(Buffer.byteLength(JSON.stringify(rows)) + 400 <= 15000);
    const states = [{ file: ok + ".json", state: { pid: "PID-NC", status: "done", openedAt: "2026-12-05T14:22:00+05:30" } }];
    const payload = buildPayload(states, NOW, {}, m);
    assert.equal(payload.requests[0].timeline.handoverCount, 4);
    assert.equal(buildPayload([{ file: "REQ-2026-0002.json", state: { pid: "PID-ER" } }], NOW, {}, m).requests[0].timeline, undefined, "no log file, no timeline");
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("desk-update: timeline schema is strict and served; free text, bad enums, long lists and extra keys are 400", async () => {
  const env = testEnv();
  const tl = { handoverCount: 3, anomalies: 2, handovers: [["2026-12-05T08:52Z", "fde", "lead", "consult-return", "intake", 2], [null, "lead", "other", "reject", null, 1]],
    gates: [["2026-12-05T09:06Z", "release-gate", "approved", "Vishal"], [null, "combined", "approved", "rule:er-release-auto"]], events: [["2026-12-05T09:30Z", "merge"]] };
  const row = good().requests[0];
  const r = await call(worker, env, deskReq(good({ requests: [{ ...row, timeline: tl }] }), env.LEAD_HMAC_SECRET));
  assert.equal(r.status, 200, r.text);
  const g = await call(worker, env, getReq("/api/desk-summary.json"));
  assert.deepEqual(g.json.requests[0].timeline, tl);
  const bad = [
    { ...tl, extra: 1 }, { ...tl, handoverCount: -1 }, { ...tl, anomalies: 1.5 }, { ...tl, handovers: Array(15).fill(tl.handovers[0]) },
    { ...tl, handovers: [["2026-12-05T08:52Z", "fde", "lead", "consult-return", "intake"]] },
    { ...tl, handovers: [["2026-12-05T08:52Z", "jane@example.com", "lead", "consult", "intake", 1]] },
    { ...tl, handovers: [["2026-12-05T08:52Z", "fde", "lead", "free text", "intake", 1]] },
    { ...tl, handovers: [["2026-12-05T08:52Z", "fde", "lead", "consult", "REQ-FDE-20261205-b7919a634c7b", 1]] },
    { ...tl, handovers: [["2026-12-05T08:52:10+05:30", "fde", "lead", "consult", "intake", 1]] },
    { ...tl, handovers: [["2026-13-45T25:61Z", "fde", "lead", "consult", "intake", 1]] },
    { ...tl, handovers: [["2026-12-05T08:52Z", "fde", "lead", "consult", "intake", 0]] },
    { ...tl, gates: [["2026-12-05T09:06Z", "release-gate", "approved", "Vishal Mathur (Release manager)"]] },
    { ...tl, gates: [["2026-12-05T09:06Z", "release-gate", "approved", "jane@example.com"]] },
    { ...tl, gates: [["2026-12-05T09:06Z", "release-gate", "Approve, INR 49,500", "Vishal"]] },
    { ...tl, gates: [["2026-12-05T09:06Z", "release-gate", "approved", "rule:UPPER space"]] },
    { ...tl, gates: Array(9).fill(tl.gates[0]) }, { ...tl, events: [["2026-12-05T09:30Z", "milestone"]] }, { ...tl, events: Array(7).fill(tl.events[0]) },
    "text", null, [], { ...tl, handovers: "x" },
  ];
  for (const t of bad) {
    const res = await call(worker, testEnv(), deskReq(good({ requests: [{ ...row, timeline: t }] }), env.LEAD_HMAC_SECRET));
    assert.ok(res.status === 400 || res.status === 401, `${res.status} ${JSON.stringify(t).slice(0, 100)}`);
    assert.notEqual(res.status, 200, JSON.stringify(t).slice(0, 100));
  }
});

test("desk-update: optional consult spans, repair rounds and usage are served; bad shapes are 400", async () => {
  const env = testEnv();
  const row = good().requests[0];
  const base = { handoverCount: 1, anomalies: 0, handovers: [["2026-12-05T08:52Z", "fde", "lead", "consult-return", "intake", 1]], gates: [], events: [] };
  const tl = { ...base, consults: [["security", "2026-12-05T08:51Z", null], ["standards", "2026-12-05T08:51Z", "2026-12-05T08:55Z"]], remediationRounds: 1 };
  const ok = await call(worker, env, deskReq(good({ requests: [{ ...row, timeline: tl, usage: [61030, 70584] }] }), env.LEAD_HMAC_SECRET));
  assert.equal(ok.status, 200, ok.text);
  const g = await call(worker, env, getReq("/api/desk-summary.json"));
  assert.deepEqual(g.json.requests[0].timeline.consults, tl.consults);
  assert.equal(g.json.requests[0].timeline.remediationRounds, 1);
  assert.deepEqual(g.json.requests[0].usage, [61030, 70584]);
  const bad = [
    { timeline: { ...base, consults: [["lead", "2026-12-05T08:51Z", null]] } },
    { timeline: { ...base, consults: [["security", "free text", null]] } },
    { timeline: { ...base, consults: Array(9).fill(["security", "2026-12-05T08:51Z", null]) } },
    { timeline: { ...base, consults: [["security", "2026-12-05T08:51Z"]] } },
    { timeline: { ...base, remediationRounds: -1 } }, { timeline: { ...base, remediationRounds: 10 } },
    { timeline: { ...base, extra: 1 } },
    { usage: [1.5, 2] }, { usage: [1] }, { usage: ["a", 2] }, { usage: [1, 2, 3] }, { usage: [-1, 2] },
  ];
  for (const b of bad) {
    const res = await call(worker, testEnv(), deskReq(good({ requests: [{ ...row, timeline: base, ...b }] }), env.LEAD_HMAC_SECRET));
    assert.notEqual(res.status, 200, JSON.stringify(b).slice(0, 100));
  }
});

test("timeline: consult spans pair a Lead consult with the specialist return; repair rounds are the highest logged round", () => {
  const t = timelineFromLog([
    { seq: 1, kind: "consult", from: "lead", to: "security", at: "2026-12-05T14:21+05:30" },
    { seq: 2, kind: "consult", from: "lead", to: "standards", at: "2026-12-05T14:21+05:30" },
    { seq: 3, kind: "consult-return", from: "standards", to: "lead", at: "2026-12-05T14:25+05:30" },
    { seq: 4, kind: "stage-handoff", from: "lead", to: "builder", remediationRound: 2, at: "2026-12-05T14:30+05:30" },
  ]);
  assert.deepEqual(t.consults, [["security", "2026-12-05T08:51Z", null], ["standards", "2026-12-05T08:51Z", "2026-12-05T08:55Z"]]);
  assert.equal(t.remediationRounds, 2);
});
