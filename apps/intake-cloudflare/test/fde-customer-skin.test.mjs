// FDE current-customer skin. Uses a TEMP store document, never the real customers.json.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker, * as W from "../src/worker.mjs";
import { testEnv, jsonReq, getReq, call, blockNetwork } from "./helpers.mjs";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

const FDE_URL = "https://releasedesk-fde.example.workers.dev";
const AT = "2026-11-01T00:00:00.000Z";
const TEMP_STORE = {
  version: 1,
  customers: [
    { customerId: "cust_temp_a", name: "Temp A", weight: 1, status: "active", createdAt: AT, updatedAt: AT },
    { customerId: "cust_temp_b", name: "Temp B", weight: 1, status: "active", createdAt: AT, updatedAt: AT },
    { customerId: "cust_temp_pending", name: "Temp Pending", weight: 1, status: "pending", createdAt: AT, updatedAt: AT },
    { customerId: "cust_temp_legacy", name: "Temp Legacy", weight: 1, createdAt: AT, updatedAt: AT },
    { customerId: "cust_temp_demo", name: "Temp Demo", weight: 1, status: "active", createdAt: AT, updatedAt: AT, metadata: { demo: true, source: "DEMO_PORTFOLIO" } },
  ],
  requests: [
    { id: "creq_temp_a1", customerId: "cust_temp_a", title: "Temp A item 1", summary: "Only A should see this", requestedBy: "tester", createdAt: AT, updatedAt: AT },
    { id: "creq_temp_b1", customerId: "cust_temp_b", title: "Temp B item 1", summary: "Only B should see this", requestedBy: "tester", createdAt: AT, updatedAt: AT },
  ],
};

const liveEnv = (o = {}) => testEnv({
  FRONT_DOOR_MODE: "fde-conversation",
  FDE_CONVERSATION_URL: FDE_URL,
  LEAD_WEBHOOK_KEY: "lead-key-for-tests",
  LEAD_WEBHOOK_URL: "https://hooks.example/intake-routine",
  ...o,
});

const form = (extra = {}) => ({
  contactName: "Ada Example",
  email: "ada@example.com",
  company: "Example Ltd",
  need: "We need a customer portal for existing policy holders, with login and document upload.",
  consent: true,
  ...extra,
});

async function withDelivered(fn) {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, requestId: JSON.parse(init.body).requestId }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try { await fn(seen); } finally { globalThis.fetch = real; }
  return seen;
}

test("customer store: unset, empty, or invalid JSON is an empty current list", () => {
  for (const raw of [undefined, "", "{}", "{not-json", JSON.stringify({ version: 2, customers: [], requests: [] })]) {
    const store = W.parseCustomerStore(raw);
    assert.equal(store.customers.length, 0);
    assert.equal(store.requests.length, 0);
    assert.deepEqual(W.listCurrentCustomersPublic(store), []);
  }
});

test("customer store: temp file lists only active non-demo current customers; each sees only their requests", () => {
  const dir = mkdtempSync(join(tmpdir(), "fde-skin-"));
  const file = join(dir, "customers.json");
  try {
    writeFileSync(file, JSON.stringify(TEMP_STORE));
    const store = W.parseCustomerStore(readFileSync(file, "utf8"));
    const listed = W.listCurrentCustomersPublic(store);
    assert.deepEqual(listed.map((c) => c.customerId), ["cust_temp_a", "cust_temp_b"]);
    assert.equal(listed.some((c) => c.customerId === "cust_temp_demo"), false);
    assert.equal(listed.some((c) => c.customerId === "cust_temp_pending"), false);
    assert.equal(listed.some((c) => c.customerId === "cust_temp_legacy"), false);
    assert.equal(W.isCurrentCustomerId(store, "cust_temp_a"), true);
    assert.equal(W.isCurrentCustomerId(store, "cust_temp_pending"), false);
    assert.equal(W.isCurrentCustomerId(store, "cust_temp_legacy"), false);
    assert.equal(W.isCurrentCustomerId(store, "cust_temp_demo"), false);
    assert.equal(W.isCurrentCustomerId(store, "cust_probe"), false);
    const a = W.listCurrentCustomerRequestsPublic(store, "cust_temp_a");
    const b = W.listCurrentCustomerRequestsPublic(store, "cust_temp_b");
    assert.deepEqual(a.map((r) => r.id), ["creq_temp_a1"]);
    assert.deepEqual(b.map((r) => r.id), ["creq_temp_b1"]);
    assert.deepEqual(Object.keys(a[0]).sort(), ["id", "summary", "title"]);
    assert.deepEqual(W.listCurrentCustomerRequestsPublic(store, "cust_temp_demo"), []);
    assert.deepEqual(W.listCurrentCustomerRequestsPublic(store, "cust_unknown"), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("GET /api/fde-customers.php: empty store => empty dropdown payload", async () => {
  const r = await call(worker, testEnv(), getReq("/api/fde-customers.php"));
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.customers, []);
});

test("GET /api/fde-customers.php: temp store scopes requests to the selected current customer", async () => {
  const env = testEnv({ CUSTOMER_STORE_JSON: JSON.stringify(TEMP_STORE) });
  const list = await call(worker, env, getReq("/api/fde-customers.php"));
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.customers.map((c) => c.customerId), ["cust_temp_a", "cust_temp_b"]);
  const a = await call(worker, env, getReq("/api/fde-customers.php?customerId=cust_temp_a"));
  assert.equal(a.json.current, true);
  assert.deepEqual(a.json.requests.map((r) => r.id), ["creq_temp_a1"]);
  assert.equal(a.json.requests.some((r) => r.id === "creq_temp_b1"), false);
  const pending = await call(worker, env, getReq("/api/fde-customers.php?customerId=cust_temp_pending"));
  assert.equal(pending.json.current, false);
  assert.deepEqual(pending.json.requests, []);
  const demo = await call(worker, env, getReq("/api/fde-customers.php?customerId=cust_temp_demo"));
  assert.equal(demo.json.current, false);
  assert.deepEqual(demo.json.requests, []);
  const missing = await call(worker, env, getReq("/api/fde-customers.php?customerId=cust_unknown"));
  assert.equal(missing.json.current, false);
  assert.deepEqual(missing.json.requests, []);
});

test("POST live: empty store rejects non-probe without current customerId; does not deliver", async () => {
  const seen = await withDelivered(async () => {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", form()));
    assert.equal(r.status, 403);
    assert.equal(r.json.error, W.FDE_NOT_CURRENT_CUSTOMER);
  });
  assert.equal(seen.length, 0);
});

test("POST live: pending, demo, or unknown customerId is rejected", async () => {
  const env = liveEnv({ CUSTOMER_STORE_JSON: JSON.stringify(TEMP_STORE) });
  const seen = await withDelivered(async () => {
    const demo = await call(worker, env, jsonReq("/api/fde-conversation.php", form({ customerId: "cust_temp_demo", kind: "er" })));
    assert.equal(demo.status, 403);
    const pending = await call(worker, env, jsonReq("/api/fde-conversation.php", form({ customerId: "cust_temp_pending", kind: "er" })));
    assert.equal(pending.status, 403);
    const unknown = await call(worker, env, jsonReq("/api/fde-conversation.php", form({ customerId: "cust_unknown", kind: "nc" })));
    assert.equal(unknown.status, 403);
  });
  assert.equal(seen.length, 0);
});

test("POST live: listed non-demo customer can start ER or NC; payload includes customerId and kind", async () => {
  const env = liveEnv({ CUSTOMER_STORE_JSON: JSON.stringify(TEMP_STORE) });
  const seen = await withDelivered(async () => {
    const r = await call(worker, env, jsonReq("/api/fde-conversation.php", form({ customerId: "cust_temp_a", kind: "er" })));
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.destination, "fde-conversation");
    assert.match(r.json.requestId, /^REQ-FDE-\d{8}-[0-9a-f]{12}$/);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, FDE_URL + "/v1/conversation");
  assert.equal(seen[0].auth, "Bearer lead-key-for-tests");
  assert.equal(seen[0].body.customerId, "cust_temp_a");
  assert.equal(seen[0].body.kind, "er");
  assert.equal(seen[0].body.messages[0].role, "customer");
  assert.equal(seen[0].url.includes("46e50097-0409-4972-9be0-6ade37563135"), false);
});

test("POST live: probe-shaped conversation is accepted without a current customerId", async () => {
  const seen = await withDelivered(async () => {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", {
      requestId: "REQ-PROBE-FDEWH-SKIN",
      messages: [{ role: "customer", text: "PROBE-E2E skin path", at: "2026-11-30T09:00:00+05:30" }],
    }));
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.requestId, "REQ-PROBE-FDEWH-SKIN");
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body.requestId, "REQ-PROBE-FDEWH-SKIN");
  assert.equal(seen[0].body.customerId, undefined);
});

test("POST live: form need starting with PROBE-E2E is accepted on the probe path", async () => {
  const seen = await withDelivered(async () => {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", form({ need: "PROBE-E2E form path check" })));
    assert.equal(r.status, 200);
    assert.match(r.json.requestId, /^REQ-PROBE-FDE-/);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body.messages[0].text.startsWith("PROBE-E2E"), true);
  assert.equal(seen[0].body.customerId, undefined);
});

test("front end disable rule: empty current list means ER/NC create is not usable", () => {
  const js = readFileSync(new URL("../../intake/public/app.js", import.meta.url), "utf8");
  assert.match(js, /no current customers/i);
  assert.match(js, /Start an ER or application \(no current customers\)/);
  assert.ok(js.includes('post(path, payload)') && js.includes('customerId, kind,'));
  assert.ok(!js.includes("Submit to Release Desk Lead"));
  assert.ok(js.includes("Use New customer to request to be listed"));
});

test("POST live: empty store accepts a relay-listed customer (invalid kind, no deliver); unknown stays 403", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/v1/customers")) {
      return new Response(JSON.stringify({ ok: true, customers: [{ customerId: "cust_temp_b", name: "Relay B" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.body) seen.push(href);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", form({ customerId: "cust_temp_b", kind: "nope" })));
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "validation");
    assert.deepEqual(r.json.fields, ["kind"]);
    const unknown = await call(worker, liveEnv(), jsonReq("/api/fde-conversation.php", form({ customerId: "cust_unknown", kind: "er" })));
    assert.equal(unknown.status, 403);
    assert.equal(unknown.json.error, W.FDE_NOT_CURRENT_CUSTOMER);
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 0);
});

test("POST live: a current store customer is accepted even when the relay omits them", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/v1/customers")) {
      return new Response(JSON.stringify({ ok: true, customers: [{ customerId: "cust_temp_b", name: "Relay B" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.body) seen.push(href);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const env = liveEnv({ CUSTOMER_STORE_JSON: JSON.stringify(TEMP_STORE) });
    const r = await call(worker, env, jsonReq("/api/fde-conversation.php", form({ customerId: "cust_temp_a", kind: "nope" })));
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "validation");
    assert.deepEqual(r.json.fields, ["kind"]);
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 0);
});

test("POST live: a shaped follow-up omits an empty kind so FDE does not see invalid_shape", async () => {
  const env = liveEnv({ CUSTOMER_STORE_JSON: JSON.stringify(TEMP_STORE) });
  const seen = await withDelivered(async () => {
    const r = await call(worker, env, jsonReq("/api/fde-conversation.php", {
      requestId: "REQ-FDE-20261201-followup1",
      token: "a".repeat(32),
      customerId: "cust_temp_a",
      kind: "",
      messages: [{ role: "customer", text: "Black Friday 2027, and the banking/fintech set.", at: AT }],
    }));
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.requestId, "REQ-FDE-20261201-followup1");
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, FDE_URL + "/v1/conversation");
  assert.equal(seen[0].body.customerId, "cust_temp_a");
  assert.equal(Object.hasOwn(seen[0].body, "kind"), false);
  const withKind = await withDelivered(async () => {
    const r = await call(worker, env, jsonReq("/api/fde-conversation.php", {
      requestId: "REQ-FDE-20261201-followup2",
      token: "b".repeat(32),
      customerId: "cust_temp_a",
      kind: "nc",
      messages: [{ role: "customer", text: "Keep kind when it is nc.", at: AT }],
    }));
    assert.equal(r.status, 200);
  });
  assert.equal(withKind[0].body.kind, "nc");
});
