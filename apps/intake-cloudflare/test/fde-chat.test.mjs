import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";
import { testEnv, jsonReq, getReq, call, blockNetwork } from "./helpers.mjs";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

const FDE_URL = "https://releasedesk-fde.example.workers.dev";
const liveEnv = (o = {}) => testEnv({
  FRONT_DOOR_MODE: "fde-conversation",
  FDE_CONVERSATION_URL: FDE_URL,
  LEAD_WEBHOOK_KEY: "lead-key-for-tests",
  ...o,
});

test("GET /api/fde-conversation.php polls the relay with the server bearer, not a browser bearer", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.authorization });
    return new Response(JSON.stringify({
      ok: true, requestId: "REQ-FDE-20261130-aaaaaaaaaaaa",
      turns: [{ id: 2, role: "fde", text: "What outcome do you need?", at: "2026-11-30T12:00:00.000Z" }],
      cursor: 2, pending: false, clarifyTurns: 1, clarifyCap: 3,
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const token = "a".repeat(64);
    const r = await call(worker, liveEnv(), getReq("/api/fde-conversation.php?requestId=REQ-FDE-20261130-aaaaaaaaaaaa&token=" + token + "&since=0"));
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.turns[0].role, "fde");
    assert.equal(r.json.turns[0].text, "What outcome do you need?");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url.includes("/v1/conversation-reply?"), true);
    assert.equal(seen[0].url.includes("requestId=REQ-FDE-20261130-aaaaaaaaaaaa"), true);
    assert.equal(seen[0].url.includes("token=" + token), true);
    assert.equal(seen[0].auth, "Bearer lead-key-for-tests");
    assert.equal(JSON.stringify(r.json).includes("lead-key-for-tests"), false);
  } finally { globalThis.fetch = real; }
});

test("GET /api/fde-conversation.php without a live front door is 503", async () => {
  const r = await call(worker, testEnv(), getReq("/api/fde-conversation.php?requestId=REQ-FDE-20261130-aaaaaaaaaaaa&token=" + "b".repeat(64)));
  assert.equal(r.status, 503);
});

test("GET /api/fde-customers.php includes an advisory for a current customer", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/v1/customers") && !u.includes("advisory")) {
      return new Response(JSON.stringify({ ok: true, customers: [{ customerId: "cust_temp_a", name: "Temp A" }] }), { status: 200 });
    }
    if (u.includes("/v1/customer-advisory")) {
      return new Response(JSON.stringify({ ok: true, customerId: "cust_temp_a", advisory: { text: "You're active. Describe what you need.", at: "2026-11-30T12:00:00.000Z" } }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  try {
    const r = await call(worker, liveEnv(), getReq("/api/fde-customers.php?customerId=cust_temp_a"));
    assert.equal(r.status, 200);
    assert.equal(r.json.current, true);
    assert.equal(r.json.advisory.text, "You're active. Describe what you need.");
  } finally { globalThis.fetch = real; }
});
