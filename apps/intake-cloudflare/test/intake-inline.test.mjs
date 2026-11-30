// Intake-inline path: grok-bots/tools/verify_intake.py (run by the Intake bot) and scripts/intake-inline-e2e.py
// (pre-cutover check) against the real worker over a loopback HTTP server. No Grok, no Cloudflare, no network.
// POST /api/intake.php is retired (410) and no longer stores a card, so tests that needed a stored
// intake notice or envelope were rewritten or dropped.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import worker from "../src/worker.mjs";
import { ORIGIN, testEnv, testCtx, ER } from "./helpers.mjs";

const run = promisify(execFile);
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const VERIFY = join(REPO, "grok-bots", "tools", "verify_intake.py");
const E2E = join(REPO, "scripts", "intake-inline-e2e.py");
const FETCH_KEY = randomBytes(32).toString("hex");

let dir, inbox, env, site, sink, siteUrl, sinkUrl;

function adapt(handler) {
  return http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const out = await handler(req, Buffer.concat(chunks));
    res.writeHead(out.status, out.headers ?? {}); res.end(out.body);
  });
}
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
function closeServer(s) {
  if (!s || !s.listening) return Promise.resolve();
  return new Promise((resolve) => {
    if (typeof s.closeAllConnections === "function") s.closeAllConnections();
    s.close(() => resolve());
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "intake-inline-"));
  inbox = join(dir, "inbox");
  mkdirSync(inbox);
  env = testEnv({ LEAD_FETCH_KEY: FETCH_KEY });
  site = adapt(async (req, body) => {
    const headers = { "CF-Connecting-IP": "203.0.113.7", Origin: ORIGIN };
    if (req.headers["content-type"]) headers["Content-Type"] = req.headers["content-type"];
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    const r = new Request(ORIGIN + req.url, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
    const ctx = testCtx(); const res = await worker.fetch(r, env, ctx); await Promise.all(ctx.pending);
    return { status: res.status, headers: { "Content-Type": res.headers.get("Content-Type") ?? "text/plain" }, body: Buffer.from(await res.arrayBuffer()) };
  });
  siteUrl = await listen(site);
});
after(async () => {
  await closeServer(site);
  await closeServer(sink);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const childEnv = (extra = {}) => {
  const e = {
    PATH: process.env.PATH,
    INTAKE_INBOX_DIR: inbox,
    INTAKE_BASE_URL: siteUrl,
    RELEASEDESK_INTAKE_HMAC_SECRET: env.LEAD_HMAC_SECRET,
    RELEASEDESK_INTAKE_FETCH_KEY: FETCH_KEY,
    ...extra,
  };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e;
};
async function py(args, extra) {
  try { const r = await run("python3", args, { env: childEnv(extra), timeout: 60000 }); return { code: 0, json: JSON.parse(r.stdout.trim().split("\n").pop()), out: r.stdout }; }
  catch (e) { return { code: e.code, json: JSON.parse(String(e.stdout).trim().split("\n").pop() || "{}"), out: String(e.stdout) }; }
}


// Loopback client with a fixed host and the listening port only, so no caller-supplied URL is ever fetched.
function local(path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: site.address().port, path, method, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }); });
    });
    req.on("error", reject); if (body) req.write(body); req.end();
  });
}

async function submitCard(over = {}) {
  const r = await local("/api/intake.php", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...ER, ...over }) });
  assert.equal(r.status, 410);
  assert.equal(r.json().error, "gone");
  return r;
}

test("POST /api/intake.php is gone on the loopback site", async () => {
  const r = await submitCard();
  assert.equal(r.json().ok, false);
});

test("verify_intake: missing secrets fail closed with missing_secret and never print values", async () => {
  const rid = "REQ-20261128-000001";
  const dummy = [VERIFY, rid, "1".repeat(10), "a".repeat(64), "b".repeat(64), "intake-card"];
  const unsetBoth = await py(dummy, { RELEASEDESK_INTAKE_HMAC_SECRET: undefined, RELEASEDESK_INTAKE_FETCH_KEY: undefined });
  assert.equal(unsetBoth.json.ok, false);
  assert.equal(unsetBoth.json.error, "missing_secret:RELEASEDESK_INTAKE_HMAC_SECRET");
  assert.equal(unsetBoth.code, 0);
  const unsetFetch = await py(dummy, { RELEASEDESK_INTAKE_FETCH_KEY: undefined });
  assert.equal(unsetFetch.json.ok, false);
  assert.equal(unsetFetch.json.error, "missing_secret:RELEASEDESK_INTAKE_FETCH_KEY");
  const emptyHmac = await py(dummy, { RELEASEDESK_INTAKE_HMAC_SECRET: "" });
  assert.equal(emptyHmac.json.ok, false);
  assert.equal(emptyHmac.json.error, "missing_secret:RELEASEDESK_INTAKE_HMAC_SECRET");
  const missingFile = await py([VERIFY, "--file", join(inbox, "REQ-20261128-000001-1.json")], { RELEASEDESK_INTAKE_HMAC_SECRET: undefined });
  assert.equal(missingFile.json.ok, false);
  assert.equal(missingFile.json.error, "missing_secret:RELEASEDESK_INTAKE_HMAC_SECRET");
});

test("verify_intake: bad ids, a non-loopback base url, and a path outside the inbox fail closed", async () => {
  assert.equal((await py([VERIFY, "REQ-1", "1", "x", "y"])).json.ok, false);
  const dummy = [VERIFY, "REQ-20261128-000001", "1".repeat(10), "a".repeat(64), "b".repeat(64), "intake-card"];
  assert.equal((await py(dummy, { INTAKE_BASE_URL: "https://evil.example" })).json.error, "bad base url");
  assert.equal((await py([VERIFY, "--file", join(dir, "outside.json")])).json.error, "path is not an inbox file");
});

function startSink(secretEnv = {}) {
  // Stands in for Intake's webhook routine: it runs the same verifier the Intake bot runs, with the secrets it was given.
  sink = adapt(async (req, body) => {
    const auth = req.headers.authorization === "Bearer sink-key-for-test";
    if (!auth) return { status: 401, body: "no" };
    const n = JSON.parse(body.toString());
    execFile("python3", [VERIFY, n.requestId, n.ts, n.payloadSha256, n.sig, n.kind], { env: childEnv(secretEnv) }, () => {});
    return { status: 202, body: "{}" };
  });
  return listen(sink);
}
const webhookEnv = (url) => ({ INTAKE_WEBHOOK_URL: url, INTAKE_WEBHOOK_KEY: "sink-key-for-test", INTAKE_WEBHOOK_AUTH: "bearer" });

test("e2e script: FAIL at submit because intake.php is gone; no secret in its output", async () => {
  sinkUrl = await startSink();
  const r = await py([E2E, "--wait", "30"], webhookEnv(sinkUrl));
  assert.equal(r.code, 1, r.out); assert.equal(r.json.result, "FAIL");
  assert.equal(r.json.steps.at(-1).step, "submit");
  assert.equal(r.json.steps.at(-1).pass, false);
  assert.equal(r.json.steps.at(-1).http, 410);
  assert.ok(!r.out.includes(env.LEAD_HMAC_SECRET) && !r.out.includes(FETCH_KEY) && !r.out.includes("sink-key-for-test"));
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM outbox").get().n, 0);
  await closeServer(sink);
});

test("verify_intake: millisecond ts is rejected", async () => {
  const ms = await py([VERIFY, "REQ-20261128-000001", "1700000000000", "ab".repeat(32), "cd".repeat(32), "intake-card"]);
  assert.equal(ms.json.ok, false);
  assert.equal(ms.json.error, "bad notice fields");
});

test("e2e script: FAIL at submit when intake.php is gone, and --dry-run posts nothing", async () => {
  sinkUrl = await startSink({ RELEASEDESK_INTAKE_HMAC_SECRET: randomBytes(32).toString("hex") });
  const before = readdirSync(inbox).length;
  const r = await py([E2E, "--wait", "4"], webhookEnv(sinkUrl));
  assert.equal(r.code, 1); assert.equal(r.json.result, "FAIL");
  assert.equal(r.json.steps.at(-1).step, "submit");
  assert.equal(r.json.steps.at(-1).pass, false);
  assert.equal(readdirSync(inbox).length, before);
  await closeServer(sink);
  const n = env.DB.raw.prepare("SELECT COUNT(*) AS n FROM outbox").get().n;
  const d = await py([E2E, "--dry-run"], webhookEnv("https://example.invalid/hook"));
  assert.equal(d.json.result, "PASS"); assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM outbox").get().n, n);
});
