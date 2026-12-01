// Public new-customer signup. Uses a temp form body only; never the real customers.json.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, * as W from "../src/worker.mjs";
import { testEnv, jsonReq, getReq, call, blockNetwork } from "./helpers.mjs";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

const FDE_URL = "https://releasedesk-fde.example.workers.dev";
const liveEnv = (o = {}) => testEnv({
  FRONT_DOOR_MODE: "fde-conversation",
  FDE_CONVERSATION_URL: FDE_URL,
  LEAD_WEBHOOK_KEY: "lead-key-for-tests",
  LEAD_WEBHOOK_URL: "https://hooks.example/intake-routine",
  ...o,
});

const signup = (extra = {}) => ({
  legalName: "Temp Signup Co",
  line1: "1 Example Street",
  city: "Exampleton",
  postalCode: "EX1 1AA",
  country: "GB",
  keyName: "Ada Example",
  keyRole: "CEO",
  keyEmail: "ada@example.test",
  financeName: "Casey Example",
  financeEmail: "casey@example.test",
  signupConsent: true,
  ...extra,
});

async function withDelivered(fn) {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try { await fn(seen); } finally { globalThis.fetch = real; }
  return seen;
}

test("proposeCustomerId: slugs a legal name and rejects a name that cannot form cust_*", () => {
  assert.equal(W.proposeCustomerId("Temp Signup Co"), "cust_temp_signup_co");
  assert.equal(W.proposeCustomerId("  Acme Holdings  "), "cust_acme_holdings");
  assert.equal(W.proposeCustomerId("---"), "");
  assert.equal(W.proposeCustomerId(""), "");
});

test("parseCustomerSignupInput: builds a pending public-signup record and ignores client status or id", () => {
  const parsed = W.parseCustomerSignupInput(signup({
    line2: "Suite 1",
    region: "Testshire",
    keyPhone: "+15555550100",
    customerId: "cust_forged",
    status: "active",
    onboardedBy: "attacker",
  }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.record.type, W.FDE_SIGNUP_TYPE);
  assert.equal(parsed.record.customerId, "cust_temp_signup_co");
  assert.equal(parsed.record.name, "Temp Signup Co");
  assert.equal(parsed.record.status, "pending");
  assert.equal(parsed.record.onboardedBy, "public-signup");
  assert.deepEqual(parsed.record.address, {
    line1: "1 Example Street",
    line2: "Suite 1",
    city: "Exampleton",
    region: "Testshire",
    postalCode: "EX1 1AA",
    country: "GB",
  });
  assert.equal(parsed.record.keyPerson.phone, "+15555550100");
  assert.equal(parsed.record.financeApprover.email, "casey@example.test");
});

test("parseCustomerSignupInput: rejects missing required fields and bad emails", () => {
  const parsed = W.parseCustomerSignupInput({ legalName: "Temp Signup Co", signupConsent: true });
  assert.equal(parsed.ok, false);
  assert.ok(parsed.fields.includes("line1"));
  assert.ok(parsed.fields.includes("keyEmail"));
  assert.ok(parsed.fields.includes("financeEmail"));
  const badEmail = W.parseCustomerSignupInput(signup({ keyEmail: "not-an-email" }));
  assert.equal(badEmail.ok, false);
  assert.deepEqual(badEmail.fields, ["keyEmail"]);
  const noConsent = W.parseCustomerSignupInput(signup({ signupConsent: false }));
  assert.equal(noConsent.ok, false);
  assert.deepEqual(noConsent.fields, ["signupConsent"]);
});

test("GET /api/fde-signup.php is 405", async () => {
  const r = await call(worker, testEnv(), getReq("/api/fde-signup.php"));
  assert.equal(r.status, 405);
});

test("POST /api/fde-signup.php: not live is 503, stores nothing, and does not deliver", async () => {
  const seen = await withDelivered(async () => {
    const r = await call(worker, testEnv(), jsonReq("/api/fde-signup.php", signup()));
    assert.equal(r.status, 503);
    assert.equal(r.json.error, W.FDE_CONVERSATION_NOT_LIVE);
  });
  assert.equal(seen.length, 0);
});

test("POST /api/fde-signup.php: invalid body is 400 and does not deliver", async () => {
  const seen = await withDelivered(async () => {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-signup.php", { legalName: "Temp Signup Co", signupConsent: true }));
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "validation");
    assert.ok(Array.isArray(r.json.fields) && r.json.fields.includes("line1"));
    assert.equal(r.json.message == null || !/exist/i.test(r.json.message), true);
  });
  assert.equal(seen.length, 0);
});

test("POST live /api/fde-signup.php: delivers customer-signup.v1 as pending via /v1/signup and confirms without an id", async () => {
  const seen = await withDelivered(async () => {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-signup.php", signup({ line2: "Suite 1" })));
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.message, "received, pending review");
    assert.equal(r.json.customerId, undefined);
    assert.equal(r.json.requestId, undefined);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, FDE_URL + "/v1/signup");
  assert.equal(seen[0].auth, "Bearer lead-key-for-tests");
  const body = seen[0].body;
  assert.equal(body.type, "customer-signup.v1");
  assert.equal(body.customerId, "cust_temp_signup_co");
  assert.equal(body.status, "pending");
  assert.equal(body.onboardedBy, "public-signup");
  assert.equal(body.name, "Temp Signup Co");
  assert.equal(body.address.line2, "Suite 1");
  assert.ok(!("signupConsent" in body));
  // Client cannot force activation.
  assert.notEqual(body.status, "active");
});

test("POST live /api/fde-signup.php: response never says whether an id exists when FDE rejects", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: "duplicate_id" }), { status: 409, headers: { "content-type": "application/json" } });
  try {
    const r = await call(worker, liveEnv(), jsonReq("/api/fde-signup.php", signup()));
    assert.equal(r.status, 502);
    assert.equal(r.json.ok, false);
    assert.match(r.json.message, /could not complete this just now/i);
    assert.equal(JSON.stringify(r.json).includes("duplicate"), false);
    assert.equal(r.json.customerId, undefined);
  } finally { globalThis.fetch = real; }
});

test("POST live /api/fde-signup.php: rate limit uses a signup bucket", async () => {
  const env = liveEnv({ RATE_LIMIT_MAX: "1", RATE_LIMIT_WINDOW_SEC: "600" });
  const seen = await withDelivered(async () => {
    const first = await call(worker, env, jsonReq("/api/fde-signup.php", signup()));
    assert.equal(first.status, 200);
    const second = await call(worker, env, jsonReq("/api/fde-signup.php", signup()));
    assert.equal(second.status, 429);
    assert.equal(second.json.error, "rate_limited");
  });
  assert.equal(seen.length, 1);
});

test("front end: New customer is available even when the current list is empty", () => {
  const js = readFileSync(new URL("../../intake/public/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../../intake/public/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="fde-signup-open"') && html.includes("New customer"));
  assert.ok(js.includes("setFdeSignupMode"));
  assert.ok(js.includes("api/fde-signup.php"));
  assert.ok(js.includes("received, pending review"));
  assert.ok(js.includes("frontDoor.fdeConversationLive && !currentCustomers.length"));
  assert.ok(!js.includes("Submit to Release Desk Lead"));
});

test("GET /api/fde-customers.php: uses the relay directory when live and falls back to the store snapshot", async () => {
  const store = {
    version: 1,
    customers: [
      { customerId: "cust_temp_a", name: "Store A", status: "active", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
      { customerId: "cust_temp_pending", name: "Store Pending", status: "pending", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
    ],
    requests: [],
  };
  const fallback = await call(worker, testEnv({ CUSTOMER_STORE_JSON: JSON.stringify(store) }), getReq("/api/fde-customers.php"));
  assert.deepEqual(fallback.json.customers.map((c) => c.customerId), ["cust_temp_a"]);

  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ ok: true, customers: [{ customerId: "cust_temp_b", name: "Relay B" }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await call(worker, liveEnv({ CUSTOMER_STORE_JSON: JSON.stringify(store) }), getReq("/api/fde-customers.php"));
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.customers, [
      { customerId: "cust_temp_a", name: "Store A" },
      { customerId: "cust_temp_b", name: "Relay B" },
    ]);
    assert.equal(r.json.customers.some((c) => c.customerId === "cust_temp_pending"), false);
  } finally { globalThis.fetch = real; }
  assert.deepEqual(seen, [FDE_URL + "/v1/customers"]);
});
