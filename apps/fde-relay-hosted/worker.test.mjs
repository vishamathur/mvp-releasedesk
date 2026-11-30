import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.mjs";

const env = {
  LEAD_WEBHOOK_KEY: "site-bearer-for-tests",
  FDE_ROUTINE_WEBHOOK_URL: "https://api2.cursor.sh/automations/webhook/example",
  FDE_ROUTINE_WEBHOOK_SECRET: "routine-secret-for-tests",
};

test("hosted relay (not deployed): health is unauthenticated", async () => {
  const r = await worker.fetch(new Request("https://relay.example/health"), env);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.deployed, false);
});

test("hosted relay (not deployed): missing or wrong site bearer is 401 and does not forward", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  try {
    const noAuth = await worker.fetch(new Request("https://relay.example/v1/conversation", { method: "POST", body: "{}" }), env);
    assert.equal(noAuth.status, 401);
    const bad = await worker.fetch(new Request("https://relay.example/v1/conversation", { method: "POST", headers: { authorization: "Bearer no" }, body: "{}" }), env);
    assert.equal(bad.status, 401);
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 0);
});

test("hosted relay (not deployed): forwards to the hosted URL and translates success to ok", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ success: true, runUuid: "run-1" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await worker.fetch(new Request("https://relay.example/v1/conversation", {
      method: "POST",
      headers: { authorization: "Bearer site-bearer-for-tests", "content-type": "application/json" },
      body: JSON.stringify({ requestId: "REQ-PROBE-RELAY", messages: [{ role: "customer", text: "PROBE-E2E", at: "2026-11-30T09:00:00+05:30" }] }),
    }), env);
    const d = await r.json();
    assert.equal(r.status, 200);
    assert.equal(d.ok, true);
    assert.equal(d.requestId, "REQ-PROBE-RELAY");
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, env.FDE_ROUTINE_WEBHOOK_URL);
  assert.equal(seen[0].auth, "Bearer routine-secret-for-tests");
  assert.equal(seen[0].body.requestId, "REQ-PROBE-RELAY");
});
