// V2 front door: default is FDE conversation. /api/intake.php is a 410 stub.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker, * as W from "../src/worker.mjs";
import { testEnv, jsonReq, getReq, call, count, blockNetwork, ER } from "./helpers.mjs";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

const fdeBody = {
  contactName: "Ada Example",
  email: "ada@example.com",
  company: "Example Ltd",
  need: "We need a customer portal for existing policy holders, with login and document upload.",
  consent: true,
};

test("front door: defaults to fde-conversation; Intake webhook is not a live destination", () => {
  assert.equal(W.frontDoorMode({}), W.FRONT_DOOR_FDE_CONVERSATION);
  assert.equal(W.frontDoorMode({ FRONT_DOOR_MODE: "FDE-CONVERSATION" }), W.FRONT_DOOR_FDE_CONVERSATION);
  assert.equal(W.frontDoorMode({ FRONT_DOOR_MODE: "lead" }), W.FRONT_DOOR_FDE_CONVERSATION);
  assert.equal(W.frontDoorMode({ FRONT_DOOR_MODE: "intake-webhook" }), W.FRONT_DOOR_INTAKE_WEBHOOK);
  assert.equal(W.fdeConversationLive({ FRONT_DOOR_MODE: "fde-conversation" }), false);
  const pub = W.frontDoorPublic({});
  assert.equal(pub.mode, "fde-conversation");
  assert.equal(pub.liveDestination, null);
  assert.equal(pub.fdeConversationPath, "/api/fde-conversation.php");
  assert.equal(pub.fdeConversationLive, false);
  assert.deepEqual(pub.financeChain, ["fde", "lead", "change-analyst", "lead", "fde"]);
});

test("front door: GET /api/front-door.php is public and does not claim FDE is live", async () => {
  const r = await call(worker, testEnv(), getReq("/api/front-door.php"));
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.mode, "fde-conversation");
  assert.equal(r.json.liveDestination, null);
  assert.equal(r.json.fdeConversationPath, "/api/fde-conversation.php");
  assert.equal(r.json.fdeConversationLive, false);
  assert.equal(r.json.submissionsPaused, false);
  assert.equal((await call(worker, testEnv(), jsonReq("/api/front-door.php", {}))).status, 405);
});

test("front door: POST /api/fde-conversation.php is 503 not live, stores nothing and does not deliver", async () => {
  const env = testEnv({ LEAD_DELIVERY: "webhook", LEAD_WEBHOOK_URL: "https://hooks.example/intake", LEAD_WEBHOOK_KEY: "routine-key-not-real" });
  const r = await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody));
  assert.equal(r.status, 503);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error, W.FDE_CONVERSATION_NOT_LIVE);
  assert.equal(r.json.liveDestination, null);
  assert.equal(count(env, "submissions"), 0);
  assert.equal(count(env, "outbox"), 0);
  const events = env.DB.raw.prepare("SELECT event_json FROM events").all();
  assert.ok(events.some((row) => row.event_json.includes("fde_conversation_rejected")));
  assert.ok(!JSON.stringify(events).includes(fdeBody.need.slice(0, 20)), "visitor text must not be logged");
});

test("front door: FRONT_DOOR_MODE=fde-conversation still fail-closes and intake.php is gone", async () => {
  const env = testEnv({ FRONT_DOOR_MODE: "fde-conversation", CONTACT_REF_SALT: "a".repeat(32) });
  const preview = await call(worker, env, getReq("/api/front-door.php"));
  assert.equal(preview.json.mode, "fde-conversation");
  assert.equal(preview.json.fdeConversationLive, false);
  assert.notEqual(preview.json.rollbackPath, "/api/intake.php");
  const blocked = await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody));
  assert.equal(blocked.status, 503);
  assert.equal(blocked.json.error, W.FDE_CONVERSATION_NOT_LIVE);
  const intake = await call(worker, env, jsonReq("/api/intake.php", ER));
  assert.equal(intake.status, 410);
  assert.equal(intake.json.error, "gone");
});

test("front door: FDE POST rejects a foreign origin and shares the intake rate limit", async () => {
  const env = testEnv({ RATE_LIMIT_MAX: "2" });
  assert.equal((await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody, { Origin: "https://evil.example" }))).status, 403);
  assert.equal((await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody))).status, 503);
  assert.equal((await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody))).status, 503);
  const limited = await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("Retry-After")) > 0);
});

test("front door: paused submissions reject the FDE path without storing or delivering", async () => {
  const env = testEnv({ INTAKE_SUBMISSIONS_PAUSED: "1", LEAD_DELIVERY: "webhook", LEAD_WEBHOOK_URL: "https://hooks.example/intake", LEAD_WEBHOOK_KEY: "k" });
  const r = await call(worker, env, jsonReq("/api/fde-conversation.php", fdeBody));
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "submissions_paused");
  assert.equal(count(env, "submissions"), 0);
  const get = await call(worker, env, getReq("/api/front-door.php"));
  assert.equal(get.json.submissionsPaused, true);
});

test("front door: path override must stay an /api/ name; anything else falls back", () => {
  assert.equal(W.fdeConversationPath({ FDE_CONVERSATION_PATH: "/api/fde-conversation.php" }), "/api/fde-conversation.php");
  assert.equal(W.fdeConversationPath({ FDE_CONVERSATION_PATH: "https://evil.example/x" }), "/api/fde-conversation.php");
  assert.equal(W.fdeConversationPath({ FDE_CONVERSATION_PATH: "/lead" }), "/api/fde-conversation.php");
});

// ---- live FDE delivery (FRONT_DOOR_MODE=fde-conversation + FDE_CONVERSATION_URL + existing bearer)
const FDE_URL = "https://releasedesk-fde.example.workers.dev";
// Temp FileCustomerStore document for tests only. Not the real store, not committed as data.
function tempStoreJson() {
  return JSON.stringify({
    version: 1,
    customers: [
      { customerId: "cust_temp_a", name: "Temp A", weight: 1, status: "active", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
      { customerId: "cust_temp_b", name: "Temp B", weight: 1, status: "active", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
      { customerId: "cust_temp_pending", name: "Temp Pending", weight: 1, status: "pending", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
      { customerId: "cust_temp_demo", name: "Temp Demo", weight: 1, status: "active", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", metadata: { demo: true, source: "DEMO_PORTFOLIO" } },
    ],
    requests: [
      { id: "creq_temp_a1", customerId: "cust_temp_a", title: "Temp A item 1", summary: "Only A should see this", requestedBy: "tester", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
      { id: "creq_temp_b1", customerId: "cust_temp_b", title: "Temp B item 1", summary: "Only B should see this", requestedBy: "tester", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
    ],
  });
}
const liveEnv = (o = {}) => testEnv({ FRONT_DOOR_MODE: "fde-conversation", FDE_CONVERSATION_URL: FDE_URL, LEAD_WEBHOOK_KEY: "lead-key-for-tests", LEAD_WEBHOOK_URL: "https://hooks.example/intake-routine", ...o });

test("front door live: refuses Lead-looking or non-https FDE URLs", () => {
  const base = { FRONT_DOOR_MODE: "fde-conversation", LEAD_WEBHOOK_KEY: "k", LEAD_BOT_ID: "46e50097-0409-4972-9be0-6ade37563135", LEAD_WEBHOOK_URL: "https://hooks.example/x" };
  assert.equal(W.fdeConversationLive({ ...base, FDE_CONVERSATION_URL: FDE_URL }), true);
  assert.equal(W.fdeConversationLive({ ...base, FDE_CONVERSATION_URL: "http://insecure.example" }), false);
  assert.equal(W.fdeConversationLive({ ...base, FDE_CONVERSATION_URL: "https://hooks.example/x" }), false);
  assert.equal(W.fdeConversationLive({ ...base, FDE_CONVERSATION_URL: "https://x.example/46e50097-0409-4972-9be0-6ade37563135" }), false);
  assert.equal(W.fdeConversationLive({ ...base, FDE_CONVERSATION_URL: "https://x.example/routines/public-intake" }), false);
  assert.equal(W.fdeConversationLive({ ...base, LEAD_WEBHOOK_KEY: "", FDE_CONVERSATION_URL: FDE_URL }), false);
  assert.equal(W.fdeConversationBearer({ INTAKE_WEBHOOK_KEY: "i", LEAD_WEBHOOK_KEY: "l" }), "i");
  assert.equal(W.fdeConversationBearer({ LEAD_WEBHOOK_KEY: "l" }), "l");
  assert.equal(W.frontDoorPublic({ ...base, FDE_CONVERSATION_URL: FDE_URL }).liveDestination, "fde-conversation");
});

test("front door live: empty store rejects a non-probe form without a current customerId and does not deliver", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push(String(url)); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  try {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", fdeBody));
    assert.equal(r.status, 403);
    assert.equal(r.json.error, W.FDE_NOT_CURRENT_CUSTOMER);
  } finally { globalThis.fetch = real; }
  assert.deepEqual(seen, [FDE_URL + "/v1/customers"]);
  assert.equal(seen.some((u) => String(u).includes("/v1/conversation")), false);
});

test("front door live: FDE failure returns 502 and does not advertise intake.php", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false }), { status: 401 });
  try {
    const r = await call(worker, liveEnv({ CUSTOMER_STORE_JSON: tempStoreJson() }), jsonReq("/api/fde-conversation.php", { ...fdeBody, customerId: "cust_temp_a", kind: "er" }));
    assert.equal(r.status, 502);
    assert.equal(r.json.error, "fde_rejected");
    assert.equal(r.json.rollbackPath, undefined);
  } finally { globalThis.fetch = real; }
});
