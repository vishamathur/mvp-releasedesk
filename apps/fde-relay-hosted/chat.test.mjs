import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, { resetRelayStateForTests, loadChatForTests, webhookHostAllowed } from "./worker.mjs";
import { sanitizeModelJson, clarify, STANDARDS_CHIPS } from "./clarifier.mjs";
import { ccValidateConversationBody, CC_FROZEN_MARKER, CC_CLARIFY_CAP } from "../shared/customer-conversation.mjs";

const env = {
  LEAD_WEBHOOK_KEY: "site-bearer-for-tests",
  FDE_ROUTINE_WEBHOOK_URL: "https://api2.cursor.sh/automations/webhook/example",
  FDE_ROUTINE_WEBHOOK_SECRET: "routine-secret-for-tests",
};
const auth = { authorization: "Bearer site-bearer-for-tests", "content-type": "application/json" };
const CUST = "cust_test_synthetic";
let posts;

beforeEach(async () => {
  resetRelayStateForTests();
  posts = [];
  globalThis.fetch = async (url, init) => {
    posts.push({ url: String(url), body: JSON.parse(init.body) });
    return Response.json({ success: true, runUuid: "run-1" });
  };
  await worker.fetch(new Request("https://relay.example/v1/customers-snapshot", { method: "PUT", headers: auth, body: JSON.stringify({ customers: [{ customerId: CUST, name: "TEST Synthetic", status: "active" }] }) }), env);
});

const post = async (body) => {
  const r = await worker.fetch(new Request("https://relay.example/v1/conversation", { method: "POST", headers: auth, body: JSON.stringify(body) }), env);
  return { status: r.status, d: await r.json() };
};

test("chat: unknown customer is 403 from the one directory", async () => {
  const { status, d } = await post({ action: "start", customerId: "cust_nobody", kind: "nc", text: "A small info website please", consent: true });
  assert.equal(status, 403);
  assert.equal(d.error, "not_current_customer");
});

test("chat: start replies at once (canned, no key), offers standards chips, restore by token", async () => {
  const { status, d } = await post({ action: "start", customerId: CUST, kind: "nc", text: "A Black Friday information website, no logins.", consent: true });
  assert.equal(status, 200);
  assert.equal(d.state, "clarifying");
  assert.equal(d.token.length, 64);
  const fde = d.turns.filter((t) => t.role === "fde");
  assert.equal(fde.length, 1);
  assert.equal(fde[0].chipKind, "standards");
  assert.deepEqual(fde[0].chips.map((c) => c.id), STANDARDS_CHIPS.map((c) => c.id));
  assert.equal(posts.length, 0, "no webhook call before freeze");
  const g = await worker.fetch(new Request(`https://relay.example/v1/conversation?requestId=${d.requestId}&token=${d.token}`, { headers: auth }), env);
  const gd = await g.json();
  assert.equal(gd.turns.length, 2);
  const bad = await worker.fetch(new Request(`https://relay.example/v1/conversation?requestId=${d.requestId}&token=${"0".repeat(64)}`, { headers: auth }), env);
  assert.equal(bad.status, 403);
});

test("chat: three turns max, then one frozen customer-conversation.v1 to FDE; retries are no-ops", async () => {
  const s = (await post({ action: "start", customerId: CUST, kind: "nc", text: "A Black Friday information website, no logins.", consent: true })).d;
  const t = { action: "turn", requestId: s.requestId, token: s.token };
  let r = await post({ ...t, choice: "standard-template" });
  assert.equal(r.d.state, "clarifying");
  assert.equal(r.d.standards, "standard-template");
  r = await post({ ...t, text: "Live by 20 December, shoppers on mobile." });
  assert.equal(r.d.clarifyTurns, CC_CLARIFY_CAP);
  r = await post({ ...t, choice: "submit" });
  assert.equal(r.d.state, "handed_off");
  assert.equal(posts.length, 1);
  const body = posts[0].body;
  assert.equal(ccValidateConversationBody(body).ok, true);
  assert.equal(body.kind, "nc");
  assert.equal(body.customerId, CUST);
  assert.ok(!Object.values(body).includes(""));
  assert.ok(body.messages.at(-1).text.startsWith(CC_FROZEN_MARKER));
  assert.match(body.messages.at(-1).text, /standardsChoice: standard-template/);
  const stored = await loadChatForTests(env, s.requestId);
  assert.equal(stored.customerId, CUST);
  assert.deepEqual(stored.audit.map((a) => a.to), ["clarifying", "clarifying", "clarifying", "clarifying", "frozen", "handed_off"]);
  assert.equal(stored.fdeInvocations, 1);
  assert.ok(stored.audit.every((a) => !JSON.stringify(a).includes("Black Friday")), "audit carries no customer text");
  assert.match(body.messages.at(-1).text, /missing: /);
  r = await post({ ...t, text: "one more thing" });
  assert.equal(r.d.state, "handed_off");
  assert.equal(posts.length, 1, "idempotent: no second hand-off");
});

test("chat: validation never accepts empty kind or bad choice", async () => {
  assert.equal((await post({ action: "start", customerId: CUST, kind: "", text: "A Black Friday information website", consent: true })).status, 400);
  assert.equal((await post({ action: "turn", requestId: "REQ-FDE-1", token: "x".repeat(64), choice: "nope" })).status, 400);
});

test("clarifier: grok path used when key+model bound; bad JSON falls back to canned", async () => {
  let calls = 0;
  const first = await clarify({ GROK_API_KEY: "k" }, { turns: [{ id: 1, role: "customer", text: "site" }], clarifyTurns: 0 }, async () => { calls++; return Response.json({}); });
  assert.equal(first.engine, "template");
  assert.equal(calls, 0, "first question is a template: no model call");
  const rec = { turns: [{ id: 1, role: "customer", text: "site" }], clarifyTurns: 1, standards: { choice: "standard-template" } };
  const ok = await clarify({ GROK_API_KEY: "k", GROK_MODEL: "m" }, rec, async () => Response.json({ choices: [{ message: { content: '{"reply":"Who are the users?","missing":["business","bogus"],"readyToFreeze":false}' } }] }));
  assert.equal(ok.engine, "grok");
  assert.deepEqual(ok.missing, ["business"]);
  const bad = await clarify({ GROK_API_KEY: "k", GROK_MODEL: "m" }, rec, async () => Response.json({ choices: [{ message: { content: "not json" } }] }));
  assert.equal(bad.engine, "canned");
  assert.equal((await clarify({}, rec)).engine, "canned");
  let body;
  await clarify({ GROK_API_KEY: "k" }, { ...rec, turns: [...rec.turns, { id: 2, role: "fde", text: "q" }, { id: 3, role: "customer", text: "last answer" }] }, async (u, init) => { body = JSON.parse(init.body); return Response.json({}); });
  assert.equal(body.messages.length, 2, "system prompt + one compact user message only");
  assert.equal(body.max_tokens, 400);
  assert.ok(!("tools" in body));
  assert.equal(body.model, "grok-4-1-fast-non-reasoning");
  assert.match(body.messages[1].content, /^SUMMARY: .*\nLAST CUSTOMER MESSAGE: last answer$/s);
  assert.equal(sanitizeModelJson('{"reply":""}'), null);
});

test("SSRF guard: webhook host allow-list; non-listed host means no hand-off", async () => {
  assert.equal(webhookHostAllowed({}, "api2.cursor.sh"), true);
  assert.equal(webhookHostAllowed({}, "evil.example"), false);
  assert.equal(webhookHostAllowed({ FDE_WEBHOOK_ALLOWED_HOSTS: "sink.example" }, "sink.example"), true);
  const bad = { ...env, FDE_ROUTINE_WEBHOOK_URL: "https://169.254.169.254/latest" };
  const s = await (await worker.fetch(new Request("https://relay.example/v1/conversation", { method: "POST", headers: auth, body: JSON.stringify({ action: "start", customerId: CUST, kind: "nc", text: "A Black Friday information website, no logins.", consent: true }) }), bad)).json();
  const t = { action: "turn", requestId: s.requestId, token: s.token };
  const r = await (await worker.fetch(new Request("https://relay.example/v1/conversation", { method: "POST", headers: auth, body: JSON.stringify({ ...t, choice: "submit" }) }), bad)).json();
  assert.equal(r.state, "frozen");
  assert.equal(posts.length, 0, "no request to a non-allow-listed host");
});

test("GET /v1/conversation-frozen: bearer only; 400 bad id, 404 before freeze, exact fields after", async () => {
  const get = (q, headers = auth) => worker.fetch(new Request("https://relay.example/v1/conversation-frozen?" + q, { headers }), env);
  const s = (await post({ action: "start", customerId: CUST, kind: "nc", text: "A Black Friday information website, no logins.", consent: true })).d;
  assert.equal((await get("requestId=" + s.requestId, {})).status, 401);
  assert.equal((await get("requestId=" + s.requestId, { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await get("requestId=bad id")).status, 400);
  assert.equal((await get("requestId=" + s.requestId)).status, 404);
  assert.equal((await get("requestId=REQ-FDE-unknown")).status, 404);
  await post({ action: "turn", requestId: s.requestId, token: s.token, choice: "submit" });
  const r = await get("requestId=" + s.requestId);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.deepEqual(Object.keys(d).sort(), ["customerId", "frozenBody", "frozenSha256", "kind", "requestId"]);
  assert.equal(d.customerId, CUST);
  assert.equal(d.frozenBody.requestId, s.requestId);
  assert.equal(d.frozenSha256.length, 64);
  assert.ok(!JSON.stringify(d).includes(s.token));
});

test("clarifier: Responses first, one chat-completions fallback, =0 opts out", async () => {
  const rec = { turns: [{ id: 1, role: "customer", text: "site" }], clarifyTurns: 1 };
  const reply = '{"reply":"Who are the users?","missing":[],"readyToFreeze":false}';
  let urls = [];
  const ok = await clarify({ GROK_API_KEY: "k", GROK_MODEL: "m" }, rec, async (u) => { urls.push(String(u)); return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: reply }] }] }); });
  assert.equal(ok.engine, "grok"); assert.deepEqual(urls.map((u) => u.split("/v1")[1]), ["/responses"]);
  urls = [];
  const fb = await clarify({ GROK_API_KEY: "k" }, rec, async (u) => { urls.push(String(u)); return String(u).endsWith("/responses") ? new Response("x", { status: 503 }) : Response.json({ choices: [{ message: { content: reply } }] }); });
  assert.equal(fb.engine, "grok"); assert.deepEqual(urls.map((u) => u.split("/v1")[1]), ["/responses", "/chat/completions"]);
  urls = [];
  await clarify({ GROK_API_KEY: "k", RELEASEDESK_RESPONSES_API: "0" }, rec, async (u) => { urls.push(String(u)); return Response.json({ choices: [{ message: { content: reply } }] }); });
  assert.deepEqual(urls.map((u) => u.split("/v1")[1]), ["/chat/completions"]);
});
