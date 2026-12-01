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

