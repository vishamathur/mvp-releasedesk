import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, { resetRelayStateForTests, CLARIFY_TURN_CAP } from "./worker.mjs";
import { MATCH_THRESHOLD, decideEntry } from "./catalogue.mjs";

const envBase = {
  LEAD_WEBHOOK_KEY: "site-bearer-for-tests",
  FDE_ROUTINE_WEBHOOK_URL: "https://api2.cursor.sh/automations/webhook/example",
  FDE_ROUTINE_WEBHOOK_SECRET: "routine-secret-for-tests",
  FDE_REPLY_WAIT_MS: "0",
};
const auth = { authorization: "Bearer site-bearer-for-tests", "content-type": "application/json" };
const axis = (i, n = 8) => Array.from({ length: n }, (_, j) => (j === i ? 1 : 0));

beforeEach(() => resetRelayStateForTests());

function fakeWebhook(ok = true) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(ok ? { success: true, runUuid: "run-1" } : { ok: false }), { status: ok ? 200 : 502, headers: { "content-type": "application/json" } });
  return () => { globalThis.fetch = real; };
}

async function startConv(extra = {}) {
  const restore = fakeWebhook();
  try {
    const r = await worker.fetch(new Request("https://relay.example/v1/conversation", {
      method: "POST", headers: auth,
      body: JSON.stringify({
        requestId: "REQ-FDE-20261130-aaaaaaaaaaaa",
        customerId: "cust_temp_a",
        kind: "er",
        messages: [{ role: "customer", text: "Need a portal login and document upload.", at: "2026-11-30T12:00:00+05:30" }],
        ...extra,
      }),
    }), envBase);
    return { r, d: await r.json() };
  } finally { restore(); }
}

test("conversation: first POST issues a token; PUT reply requires bearer; GET without token is 403", async () => {
  const { r, d } = await startConv();
  assert.equal(r.status, 200);
  assert.equal(d.ok, true);
  assert.equal(typeof d.token, "string");
  assert.equal(d.token.length, 64);
  assert.equal(d.pending, true);

  const noAuth = await worker.fetch(new Request("https://relay.example/v1/conversation-reply", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId: d.requestId, text: "Welcome. What outcome do you need?" }),
  }), envBase);
  assert.equal(noAuth.status, 401);

  const put = await worker.fetch(new Request("https://relay.example/v1/conversation-reply", {
    method: "PUT", headers: auth,
    body: JSON.stringify({ requestId: d.requestId, text: "Welcome. What outcome do you need?" }),
  }), envBase);
  const putBody = await put.json();
  assert.equal(put.status, 200);
  assert.equal(putBody.clarifyCap, CLARIFY_TURN_CAP);

  const noTok = await worker.fetch(new Request("https://relay.example/v1/conversation-reply?requestId=" + d.requestId, { headers: auth }), envBase);
  assert.equal(noTok.status, 403);

  const got = await worker.fetch(new Request("https://relay.example/v1/conversation-reply?requestId=" + encodeURIComponent(d.requestId) + "&token=" + encodeURIComponent(d.token) + "&since=0", { headers: auth }), envBase);
  const body = await got.json();
  assert.equal(got.status, 200);
  assert.equal(body.turns.some((t) => t.role === "fde"), true);
  assert.equal(JSON.stringify(body).includes("site-bearer-for-tests"), false);
});

test("conversation: POST wait sees a reply written during the FDE forward", async () => {
  const real = globalThis.fetch;
  let tokenHolder = { id: "REQ-FDE-20261130-bbbbbbbbbbbb" };
  globalThis.fetch = async (url, init) => {
    // After the conversation row exists, FDE's HTTP PUT lands before the wait ends.
    const requestId = JSON.parse(init.body).requestId;
    // Seed a reply with the same worker (bearer). Conversation may already be saved.
    await worker.fetch(new Request("https://relay.example/v1/conversation-reply", {
      method: "PUT", headers: auth,
      body: JSON.stringify({ requestId, text: "Here is the advisory and one question." }),
    }), { ...envBase, FDE_REPLY_WAIT_MS: "500" });
    return new Response(JSON.stringify({ success: true, runUuid: "run-wait" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await worker.fetch(new Request("https://relay.example/v1/conversation", {
      method: "POST", headers: auth,
      body: JSON.stringify({
        requestId: tokenHolder.id, customerId: "cust_temp_a",
        messages: [{ role: "customer", text: "Need KYC field changes.", at: "2026-11-30T12:00:00+05:30" }],
      }),
    }), { ...envBase, FDE_REPLY_WAIT_MS: "500" });
    const d = await r.json();
    assert.equal(r.status, 200);
    // The PUT may 404 if it ran before saveConv. Accept either pending with later GET, or immediate FDE turn.
    if (d.pending) {
      // save order: saveConv happens before forward, so PUT should work. If pending, that's a fail.
      assert.equal(d.pending, false, "expected wait to observe the FDE turn");
    }
    assert.equal(d.turns.some((t) => t.role === "fde"), true);
    assert.equal(d.pending, false);
  } finally { globalThis.fetch = real; }
});

test("conversation-reply PUT and GET never require the browser to see the bearer as a query field", async () => {
  const { d } = await startConv();
  const put = await worker.fetch(new Request("https://relay.example/v1/conversation-reply", {
    method: "PUT", headers: auth,
    body: JSON.stringify({ requestId: d.requestId, text: "ok" }),
  }), envBase);
  assert.equal(put.status, 200);
  const got = await worker.fetch(new Request("https://relay.example/v1/conversation-reply?requestId=" + d.requestId + "&token=" + d.token, { headers: auth }), envBase);
  const body = await got.json();
  assert.equal(body.ok, true);
  assert.equal(Object.keys(body).includes("token"), false);
});

test("catalogue: below threshold drafts proposed; only approved matches; decide gate", async () => {
  const env = {
    ...envBase,
    AI: {
      async run(_m, { text }) {
        const k = String(text[0] || "").toLowerCase();
        if (k.includes("quantum") || k.includes("balloon")) return { data: [axis(3)] };
        if (k.includes("kyc") || k.includes("identity")) return { data: [axis(0)] };
        return { data: [axis(7)] };
      },
    },
  };
  const propose = await worker.fetch(new Request("https://relay.example/v1/catalogue-proposals", {
    method: "POST", headers: auth,
    body: JSON.stringify({ text: "quantum weather balloon telemetry grid", workflow: "ingest", scope: "balloons", risks: "radio" }),
  }), env);
  const p = await propose.json();
  assert.equal(propose.status, 200);
  assert.equal(p.unique, true);
  assert.ok(p.confidence < MATCH_THRESHOLD);
  assert.equal(p.entry.status, "proposed");
  assert.match(p.entry.finance.notice, /never an approval/i);
  const id = p.entry.id;

  const again = await worker.fetch(new Request("https://relay.example/v1/catalogue-proposals", {
    method: "POST", headers: auth,
    body: JSON.stringify({ text: "quantum weather balloon telemetry grid" }),
  }), env);
  const a2 = await again.json();
  // still unique while proposed (not used for matching)
  assert.equal(a2.unique, true);

  const noAuth = await worker.fetch(new Request("https://relay.example/v1/catalogue-decide", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, action: "approve" }),
  }), env);
  assert.equal(noAuth.status, 401);

  const dec = await worker.fetch(new Request("https://relay.example/v1/catalogue-decide", {
    method: "POST", headers: auth,
    body: JSON.stringify({ id, action: "approve" }),
  }), env);
  const decBody = await dec.json();
  assert.equal(dec.status, 200);
  assert.equal(decBody.status, "approved");
  assert.equal(decBody.approvedBy, "Vishal Mathur");
  assert.ok(decBody.approvedAt);

  const matched = await worker.fetch(new Request("https://relay.example/v1/catalogue-proposals", {
    method: "POST", headers: auth,
    body: JSON.stringify({ text: "quantum weather balloon telemetry grid" }),
  }), env);
  const m = await matched.json();
  assert.equal(m.unique, false);
  assert.equal(m.bestId, id);

  const twice = await worker.fetch(new Request("https://relay.example/v1/catalogue-decide", {
    method: "POST", headers: auth,
    body: JSON.stringify({ id, action: "approve" }),
  }), env);
  assert.equal(twice.status, 409);
});

test("advisory PUT/GET is bearer-gated and returns text only", async () => {
  const noAuth = await worker.fetch(new Request("https://relay.example/v1/customer-advisory", {
    method: "PUT", body: JSON.stringify({ customerId: "cust_temp_a", text: "Welcome." }),
  }), envBase);
  assert.equal(noAuth.status, 401);
  const put = await worker.fetch(new Request("https://relay.example/v1/customer-advisory", {
    method: "PUT", headers: auth, body: JSON.stringify({ customerId: "cust_temp_a", text: "You're active. Submit on this page." }),
  }), envBase);
  assert.equal(put.status, 200);
  const got = await worker.fetch(new Request("https://relay.example/v1/customer-advisory?customerId=cust_temp_a", { headers: auth }), envBase);
  const body = await got.json();
  assert.equal(body.advisory.text, "You're active. Submit on this page.");
});
