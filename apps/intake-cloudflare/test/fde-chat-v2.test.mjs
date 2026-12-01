// One chat path: {action:"start"|"turn"} validated with apps/shared/customer-conversation.mjs, relay owns state + gate.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";
import { testEnv, jsonReq, getReq, call, blockNetwork } from "./helpers.mjs";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

const FDE_URL = "https://releasedesk-fde.example.workers.dev";
const liveEnv = (o = {}) => testEnv({ FRONT_DOOR_MODE: "fde-conversation", FDE_CONVERSATION_URL: FDE_URL, LEAD_WEBHOOK_KEY: "lead-key-for-tests", ...o });
const start = { action: "start", customerId: "cust_test_a", kind: "nc", text: "A Black Friday information website, no logins.", consent: true };

function relay(handler) {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.authorization, body: init?.body ? JSON.parse(init.body) : null });
    const [status, body] = handler(String(url), init);
    return Response.json(body, { status });
  };
  return { seen, done: () => { globalThis.fetch = real; } };
}

test("chat start: forwarded once to the relay with the server bearer; view returned without secrets", async () => {
  const r0 = relay(() => [200, { ok: true, requestId: "REQ-FDE-20261201-abcdef123456", state: "clarifying", token: "t".repeat(64), turns: [{ id: 2, role: "fde", text: "Which standards?", chips: [{ id: "standard-template", label: "Standard template" }], chipKind: "standards" }], cursor: 2, clarifyTurns: 1 }]);
  try {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", start));
    assert.equal(r.status, 200);
    assert.equal(r.json.state, "clarifying");
    assert.equal(r.json.turns[0].chipKind, "standards");
    assert.equal(r.json.token.length, 64);
    assert.equal(r0.seen.length, 1);
    assert.equal(r0.seen[0].url, FDE_URL + "/v1/conversation");
    assert.equal(r0.seen[0].auth, "Bearer lead-key-for-tests");
    assert.deepEqual(Object.keys(r0.seen[0].body).sort(), ["action", "consent", "customerId", "kind", "text"]);
    assert.equal(JSON.stringify(r.json).includes("lead-key-for-tests"), false);
  } finally { r0.done(); }
});

test("chat: empty kind, missing consent, or bad choice is a 400 and never reaches the relay", async () => {
  const r0 = relay(() => [500, {}]);
  try {
    for (const body of [{ ...start, kind: "" }, { ...start, consent: false }, { action: "turn", requestId: "REQ-FDE-1", token: "a".repeat(64), choice: "bogus" }, { action: "turn", requestId: "REQ-FDE-1", token: "a".repeat(64), text: "" }]) {
      const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", body));
      assert.equal(r.status, 400);
    }
    assert.equal(r0.seen.length, 0);
  } finally { r0.done(); }
});

test("chat: relay 403 not_current_customer is passed through; legacy non-probe shapes are refused", async () => {
  const r0 = relay(() => [403, { ok: false, error: "not_current_customer" }]);
  try {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", start));
    assert.equal(r.status, 403);
    assert.equal(r.json.error, "not_current_customer");
    const legacy = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", { requestId: "REQ-FDE-1", messages: [{ role: "customer", text: "hi there friend", at: "2026-12-01T10:00:00Z" }] }));
    assert.equal(legacy.status, 400);
    assert.deepEqual(legacy.json.fields, ["action"]);
  } finally { r0.done(); }
});

test("customer directory: relay only; the Pages store snapshot is not a fallback", async () => {
  const store = JSON.stringify({ version: 1, customers: [{ customerId: "cust_store_only", name: "Store", status: "active" }], requests: [] });
  const r0 = relay(() => [503, {}]);
  try {
    const r = await call(worker, liveEnv({ CUSTOMER_STORE_JSON: store }), getReq("/api/fde-customers.php"));
    assert.deepEqual(r.json.customers, []);
  } finally { r0.done(); }
  const r1 = relay(() => [200, { ok: true, customers: [{ customerId: "cust_test_a", name: "TEST A" }] }]);
  try {
    const r = await call(worker, liveEnv({ CUSTOMER_STORE_JSON: store }), getReq("/api/fde-customers.php"));
    assert.deepEqual(r.json.customers.map((c) => c.customerId), ["cust_test_a"]);
  } finally { r1.done(); }
});
