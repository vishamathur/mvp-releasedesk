// Webhook notice + fetch-back (Cloudflare build only). Lead's run sees only the wake text (cut at about 5 KB), so the
// webhook carries a small signed notice and Lead fetches the full envelope from GET api/envelope.php.
// POST /api/intake.php is retired (410) and no longer stores a card; envelope checks that still apply use a seeded outbox row.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker, * as W from "../src/worker.mjs";
import { ORIGIN, testEnv, jsonReq, call, blockNetwork, ER, isRepoHostUrl, liveRepoFetch, purposeSign, count } from "./helpers.mjs";

const HOOK = "https://lead-webhook.invalid/hook";
const FETCH_KEY = "f".repeat(64);
let restore, calls;
beforeEach(() => {
  restore = blockNetwork(); calls = [];
  globalThis.fetch = async (url, init) => {
    if (isRepoHostUrl(url)) return liveRepoFetch(url, init);
    if (url !== HOOK) throw new Error("unexpected url " + url);
    calls.push({ raw: init.body, body: JSON.parse(init.body) });
    return new Response("{}", { status: 202 });
  };
});
afterEach(() => restore());
const envOf = (extra = {}) => testEnv({ LEAD_DELIVERY: "webhook", LEAD_WEBHOOK_URL: HOOK, LEAD_WEBHOOK_KEY: "routine-key-not-real", LEAD_FETCH_KEY: FETCH_KEY, ...extra });
const getEnv = (q, key = FETCH_KEY) => new Request(`${ORIGIN}/api/envelope.php?${q}`, { headers: key === null ? {} : { Authorization: `Bearer ${key}` } });

async function seedEnvelope(env, { requestId, kind = "intake-card", payload = ER, createdAt, state = "sent", id } = {}) {
  const now = createdAt ?? Math.floor(Date.now() / 1000);
  const envelope = await W.deliveryEnvelope(env, kind, requestId, payload, now);
  const json = JSON.stringify(envelope);
  env.DB.raw.prepare("INSERT INTO outbox (id, request_id, kind, envelope_json, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id ?? `${kind}-${requestId}`, requestId, kind, json, state, now, now);
  return json;
}

test("notice: POST /api/intake.php is gone and does not deliver a webhook notice", async () => {
  const env = envOf();
  const r = await call(worker, env, jsonReq("/api/intake.php", ER));
  assert.equal(r.status, 410, r.text);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error, "gone");
  assert.equal(calls.length, 0);
  assert.equal(count(env, "submissions"), 0);
  assert.equal(count(env, "outbox"), 0);
});

test("envelope endpoint: 401 without or with a wrong key, 404 unknown id, 200 returns a seeded envelope byte for byte", async () => {
  const env = envOf();
  const gone = await call(worker, env, jsonReq("/api/intake.php", ER));
  assert.equal(gone.status, 410);
  assert.equal(calls.length, 0);
  const rid = "REQ-20261127-000001";
  const stored = await seedEnvelope(env, { requestId: rid });
  assert.equal((await call(worker, env, getEnv(`requestId=${rid}`, null))).status, 401);
  assert.equal((await call(worker, env, getEnv(`requestId=${rid}`, "wrong"))).status, 401);
  assert.equal((await call(worker, env, getEnv(`requestId=${rid}`, FETCH_KEY + "x"))).status, 401);
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-999999"))).status, 404);
  assert.equal((await call(worker, env, getEnv("requestId=not-an-id"))).status, 404);
  const ok = await call(worker, env, getEnv(`requestId=${rid}`));
  assert.equal(ok.status, 200); assert.equal(ok.headers.get("Cache-Control"), "no-store");
  assert.equal(ok.text, stored);
  const envl = JSON.parse(ok.text);
  assert.equal(envl.signature.hex, purposeSign(env.LEAD_HMAC_SECRET, "envelope", `envelope.v1.${envl.signature.ts}.${envl.payloadJson}`));
  assert.equal(envl.signature.over, 'envelope.v1. + ts + "." + payloadJson');
  assert.ok(!("leadBotId" in envl));
  assert.equal(ok.headers.get("X-Content-Type-Options"), "nosniff");
  assert.ok(ok.headers.get("Content-Security-Policy").includes("default-src 'self'"));
  assert.equal((await call(worker, env, new Request(`${ORIGIN}/api/envelope.php?requestId=${rid}`, { method: "POST", headers: { Authorization: `Bearer ${FETCH_KEY}` } }))).status, 405);
  assert.ok(!JSON.stringify(env.DB.raw.prepare("SELECT event_json FROM events").all()).includes(FETCH_KEY));
});

test("envelope endpoint: kind and payloadSha256 pick the right seeded message when a request has several", async () => {
  const env = envOf();
  const gone = await call(worker, env, jsonReq("/api/intake.php", ER));
  assert.equal(gone.status, 410);
  assert.equal(calls.length, 0);
  const rid = "REQ-20261127-000002";
  const cardJson = await seedEnvelope(env, { requestId: rid, kind: "intake-card", id: "card-" + rid, payload: ER });
  const visitorPayload = { v: 1, kind: "visitor-message", requestId: rid, message: "Any update?" };
  const visitorJson = await seedEnvelope(env, { requestId: rid, kind: "visitor-message", id: "msg-" + rid, payload: visitorPayload });
  const visitor = JSON.parse(visitorJson);
  const visitorSha = await W.sha256Hex(visitor.payloadJson);
  const byKind = JSON.parse((await call(worker, env, getEnv(`requestId=${rid}&kind=intake-card`))).text);
  assert.equal(byKind.kind, "intake-card");
  assert.equal(byKind.payloadJson, JSON.parse(cardJson).payloadJson);
  const bySha = JSON.parse((await call(worker, env, getEnv(`requestId=${rid}&payloadSha256=${visitorSha}`))).text);
  assert.equal(bySha.kind, "visitor-message"); assert.equal(JSON.parse(bySha.payloadJson).message, "Any update?");
  assert.equal((await call(worker, env, getEnv(`requestId=${rid}&payloadSha256=${"0".repeat(64)}`))).status, 404);
});

test("envelope endpoint: envelopes expire after 24 h (query cutoff) and cleanup deletes them", async () => {
  const env = envOf();
  const gone = await call(worker, env, jsonReq("/api/intake.php", ER));
  assert.equal(gone.status, 410);
  const rid = "REQ-20261127-000003";
  await seedEnvelope(env, { requestId: rid });
  assert.equal((await call(worker, env, getEnv(`requestId=${rid}`))).status, 200);
  const old = Math.floor(Date.now() / 1000) - W.ENVELOPE_TTL_SEC - 5;
  env.DB.raw.prepare("UPDATE outbox SET created_at = ?, updated_at = ? WHERE request_id = ?").run(old, old, rid);
  assert.equal((await call(worker, env, getEnv(`requestId=${rid}`))).status, 404, "older than 24 h is not served");
  env.DB.raw.prepare("UPDATE meta SET value = 0 WHERE key = 'last_cleanup'").run();
  const c = { env, cfg: W.appConfig(env), now: Math.floor(Date.now() / 1000), ip: "x", request: null };
  assert.equal(await W.intakeCleanup(c), true);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM outbox WHERE request_id = ?").get(rid).n, 0, "cleanup removed the expired sent envelope");
});

test("envelope endpoint: no LEAD_FETCH_KEY is a fixed 503; only failed auth is rate limited", async () => {
  const env0 = envOf({ LEAD_FETCH_KEY: "" });
  const missing = await call(worker, env0, getEnv("requestId=REQ-20261127-000001"));
  assert.equal(missing.status, 503);
  assert.equal(missing.json.message, W.PUBLIC_UNAVAILABLE_MESSAGE);
  assert.ok(!missing.text.includes("LEAD_FETCH_KEY"));
  const env = envOf({ ENVELOPE_RATE_LIMIT_MAX: "2" });
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-000001"))).status, 404);
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-000001"))).status, 404);
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-000001"))).status, 404, "a valid key is not locked out");
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-000001", "wrong-key"))).status, 401);
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-000001", "wrong-key"))).status, 401);
  const r = await call(worker, env, getEnv("requestId=REQ-20261127-000001", "wrong-key"));
  assert.equal(r.status, 429); assert.ok(Number(r.headers.get("Retry-After")) > 0);
  assert.equal((await call(worker, env, getEnv("requestId=REQ-20261127-000001"))).status, 404, "a valid key still passes after the failed-auth limit");
});
