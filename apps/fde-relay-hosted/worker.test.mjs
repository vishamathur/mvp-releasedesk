import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.mjs";

const env = {
  LEAD_WEBHOOK_KEY: "site-bearer-for-tests",
  FDE_ROUTINE_WEBHOOK_URL: "https://api2.cursor.sh/automations/webhook/example",
  FDE_ROUTINE_WEBHOOK_SECRET: "routine-secret-for-tests",
  FDE_REPLY_WAIT_MS: "0",
};

test("hosted relay (not deployed): health is unauthenticated", async () => {
  const r = await worker.fetch(new Request("https://relay.example/health"), env);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.endpoint, "fde-hosted-relay");
  assert.equal(d.downstream, "hosted-routine");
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

test("hosted relay: POST /v1/signup forwards a typed signup body and does not require requestId", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ success: true, runUuid: "run-signup-1" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const body = {
      type: "customer-signup.v1",
      customerId: "cust_temp_signup_co",
      name: "Temp Signup Co",
      address: { line1: "1 Example Street", city: "Exampleton", postalCode: "EX1 1AA", country: "GB" },
      keyPerson: { name: "Ada Example", role: "CEO", email: "ada@example.test" },
      financeApprover: { name: "Casey Example", email: "casey@example.test" },
      status: "pending",
      onboardedBy: "public-signup",
    };
    const r = await worker.fetch(new Request("https://relay.example/v1/signup", {
      method: "POST",
      headers: { authorization: "Bearer site-bearer-for-tests", "content-type": "application/json" },
      body: JSON.stringify(body),
    }), env);
    const d = await r.json();
    assert.equal(r.status, 200);
    assert.equal(d.ok, true);
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, env.FDE_ROUTINE_WEBHOOK_URL);
  assert.equal(seen[0].auth, "Bearer routine-secret-for-tests");
  assert.equal(seen[0].body.type, "customer-signup.v1");
  assert.equal(seen[0].body.status, "pending");
  assert.equal(seen[0].body.onboardedBy, "public-signup");
});

test("hosted relay: unknown path is 404 and does not forward", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  try {
    const r = await worker.fetch(new Request("https://relay.example/v1/unknown", {
      method: "POST",
      headers: { authorization: "Bearer site-bearer-for-tests" },
      body: "{}",
    }), env);
    assert.equal(r.status, 404);
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 0);
});

test("hosted relay: POST /v1/signup without a site bearer is 401 and does not forward", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  try {
    const r = await worker.fetch(new Request("https://relay.example/v1/signup", { method: "POST", body: "{}" }), env);
    assert.equal(r.status, 401);
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 0);
});

test("public directory: GET starts empty; PUT publishes only active non-demo id and name", async () => {
  const { resetPublicDirectoryForTests, toPublicDirectory } = await import("./worker.mjs");
  resetPublicDirectoryForTests();
  const empty = await worker.fetch(new Request("https://relay.example/v1/customers"), env);
  const emptyBody = await empty.json();
  assert.equal(empty.status, 200);
  assert.deepEqual(emptyBody.customers, []);

  const noAuth = await worker.fetch(new Request("https://relay.example/v1/customers-snapshot", { method: "PUT", body: "{}" }), env);
  assert.equal(noAuth.status, 401);

  const raw = {
    version: 1,
    customers: [
      { customerId: "cust_temp_a", name: "Temp A", status: "active", address: { line1: "secret" }, keyPerson: { email: "hidden@example.test" } },
      { customerId: "cust_temp_pending", name: "Temp Pending", status: "pending" },
      { customerId: "cust_temp_demo", name: "Temp Demo", status: "active", metadata: { demo: true } },
    ],
  };
  assert.deepEqual(toPublicDirectory(raw).customers, [{ customerId: "cust_temp_a", name: "Temp A" }]);
  const put = await worker.fetch(new Request("https://relay.example/v1/customers-snapshot", {
    method: "PUT",
    headers: { authorization: "Bearer site-bearer-for-tests", "content-type": "application/json" },
    body: JSON.stringify(raw),
  }), env);
  const putBody = await put.json();
  assert.equal(put.status, 200);
  assert.equal(putBody.count, 1);
  const list = await worker.fetch(new Request("https://relay.example/v1/customers"), env);
  const listed = await list.json();
  assert.deepEqual(listed.customers, [{ customerId: "cust_temp_a", name: "Temp A" }]);
  assert.equal(JSON.stringify(listed).includes("secret"), false);
  assert.equal(JSON.stringify(listed).includes("hidden@"), false);
  resetPublicDirectoryForTests();
});
