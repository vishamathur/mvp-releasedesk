// Relay: POST /v1/conversation and /v1/signup to FDE's hosted webhook;
// GET /v1/customers is the public current-customer directory (id + name only).
// Conversation replies and catalogue proposals use the same Worker and CUSTOMERS_KV.
// Do not put secrets in this file.
import {
  matchCatalogue, draftProposal, decideEntry, isValidCatalogueId, anonymize,
} from "./catalogue.mjs";
import {
  CC_CLARIFY_CAP, ccValidateChatInput, ccValidateConversationBody, ccBuildFrozenBody, ccStandardsFor, CC_STANDARDS_CHOICES,
} from "../shared/customer-conversation.mjs";
import { clarify, SUBMIT_CHIP } from "./clarifier.mjs";

const INTAKE_BEARER_VARS = ["INTAKE_WEBHOOK_KEY", "LEAD_WEBHOOK_KEY"];
const CUSTOMER_ID_RE = /^cust_[a-z0-9][a-z0-9_-]*$/;
const REQUEST_ID_RE = /^REQ-[A-Za-z0-9-]+$/;
const DIRECTORY_KEY = "public-customer-directory";
const CATALOGUE_KEY = "catalogue-entries";
const KV_TTL_SEC = 604800;
const TEXT_MAX = 4000;
const TURNS_MAX = 80;
const DEFAULT_REPLY_WAIT_MS = 8000;
const CLARIFY_TURN_CAP = 3;

let memoryDirectory = { version: 1, customers: [] };
const memoryConv = new Map();
const memoryAdvisory = new Map();
let memoryCatalogue = { version: 1, entries: [], vectors: {} };

export function resetPublicDirectoryForTests() {
  memoryDirectory = { version: 1, customers: [] };
}
export function resetRelayStateForTests() {
  resetPublicDirectoryForTests();
  memoryConv.clear();
  memoryChatIdx.clear();
  memoryAdvisory.clear();
  memoryCatalogue = { version: 1, entries: [], vectors: {} };
}
export { CLARIFY_TURN_CAP, KV_TTL_SEC, DEFAULT_REPLY_WAIT_MS };

function siteBearer(env) {
  for (const name of INTAKE_BEARER_VARS) {
    const v = String(env[name] ?? "").trim();
    if (v) return v;
  }
  return "";
}
function bearerOf(request) {
  const raw = request.headers.get("authorization") ?? "";
  const m = raw.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}
function sameSecret(a, b) {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
function authorized(env, request) {
  const expected = siteBearer(env);
  const got = bearerOf(request);
  return !!(expected && got && sameSecret(got, expected));
}
function json(status, body, headers = {}) {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}
function unauthorized() { return json(401, { ok: false, error: "unauthorized" }); }

function isDemoOrSeed(row) {
  if (!row || typeof row !== "object") return true;
  if (row.demo === true) return true;
  const md = row.metadata;
  if (!md || typeof md !== "object") return false;
  if (md.demo === true) return true;
  const bits = [md.source, md.note, md.seed, md.origin];
  for (const b of bits) {
    const s = typeof b === "string" ? b : "";
    if (/DEMO_PORTFOLIO/i.test(s) || /^DEMO\b/i.test(s) || /seeded from DEMO/i.test(s)) return true;
  }
  return false;
}

/** Only id + display name. Pending, suspended, demo, and any other fields are dropped. */
export function toPublicDirectory(input) {
  const rows = Array.isArray(input?.customers) ? input.customers : [];
  const seen = new Set();
  const customers = [];
  for (const c of rows) {
    if (!c || !CUSTOMER_ID_RE.test(String(c.customerId ?? ""))) continue;
    const storeShaped = c.status !== undefined || c.metadata !== undefined || c.address !== undefined || c.keyPerson !== undefined || c.weight !== undefined || c.onboardedBy !== undefined;
    if (storeShaped && c.status !== "active") continue;
    if (isDemoOrSeed(c)) continue;
    if (seen.has(c.customerId)) continue;
    seen.add(c.customerId);
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 200) : String(c.customerId);
    customers.push({ customerId: c.customerId, name });
  }
  customers.sort((a, b) => a.customerId.localeCompare(b.customerId));
  return { version: 1, customers };
}

async function loadDirectory(env) {
  if (env?.CUSTOMERS_KV) {
    try {
      const raw = await env.CUSTOMERS_KV.get(DIRECTORY_KEY, "json");
      if (raw) return toPublicDirectory(raw);
    } catch { /* fall through to memory */ }
  }
  return memoryDirectory;
}
async function saveDirectory(env, dir) {
  memoryDirectory = dir;
  if (env?.CUSTOMERS_KV) await env.CUSTOMERS_KV.put(DIRECTORY_KEY, JSON.stringify(dir));
}

// SSRF guard (OWASP A10): the webhook destination must be on an allow-listed host.
// api2.cursor.sh is FDE's hosted routine webhook; FDE_WEBHOOK_ALLOWED_HOSTS adds exact hosts (preview stand-in only).
const FDE_WEBHOOK_HOSTS = ["api2.cursor.sh"];
export function webhookHostAllowed(env, host) {
  const extra = String(env?.FDE_WEBHOOK_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return [...FDE_WEBHOOK_HOSTS, ...extra].includes(String(host).toLowerCase());
}
function hostedUrl(env) {
  const raw = String(env.FDE_ROUTINE_WEBHOOK_URL ?? "").trim();
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.search || u.hash || u.username || u.password || u.port) return "";
    if (!webhookHostAllowed(env, u.hostname)) return "";
    if (/public-intake/i.test(raw)) return "";
    return raw;
  } catch {
    return "";
  }
}

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomToken() {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function cleanText(s) {
  return String(s ?? "").trim().slice(0, TEXT_MAX);
}
function convKey(id) { return "conv:" + id; }
function advisoryKey(id) { return "advisory:" + id; }
function kvPutOpts() { return { expirationTtl: KV_TTL_SEC }; }

async function loadConv(env, requestId) {
  if (env?.CUSTOMERS_KV) {
    try {
      const raw = await env.CUSTOMERS_KV.get(convKey(requestId), "json");
      if (raw) return raw;
    } catch { /* memory */ }
  }
  return memoryConv.get(requestId) ?? null;
}
async function saveConv(env, rec) {
  memoryConv.set(rec.requestId, rec);
  if (env?.CUSTOMERS_KV) await env.CUSTOMERS_KV.put(convKey(rec.requestId), JSON.stringify(rec), kvPutOpts());
}
async function loadAdvisory(env, customerId) {
  if (env?.CUSTOMERS_KV) {
    try {
      const raw = await env.CUSTOMERS_KV.get(advisoryKey(customerId), "json");
      if (raw) return raw;
    } catch { /* memory */ }
  }
  return memoryAdvisory.get(customerId) ?? null;
}
async function saveAdvisory(env, rec) {
  memoryAdvisory.set(rec.customerId, rec);
  if (env?.CUSTOMERS_KV) await env.CUSTOMERS_KV.put(advisoryKey(rec.customerId), JSON.stringify(rec), kvPutOpts());
}
async function loadCatalogue(env) {
  if (env?.CUSTOMERS_KV) {
    try {
      const raw = await env.CUSTOMERS_KV.get(CATALOGUE_KEY, "json");
      if (raw && raw.version === 1 && Array.isArray(raw.entries)) return raw;
    } catch { /* memory */ }
  }
  return memoryCatalogue;
}
async function saveCatalogue(env, doc) {
  memoryCatalogue = doc;
  if (env?.CUSTOMERS_KV) await env.CUSTOMERS_KV.put(CATALOGUE_KEY, JSON.stringify(doc), kvPutOpts());
}

function publicTurns(rec, since = 0) {
  const n = Number(since) || 0;
  return (rec.turns ?? []).filter((t) => t.id > n).map((t) => ({
    id: t.id, role: t.role, text: t.text, at: t.at,
    ...(Array.isArray(t.chips) && t.chips.length ? { chips: t.chips, chipKind: t.chipKind || "text" } : {}),
  }));
}
function lastId(rec) {
  const turns = rec.turns ?? [];
  return turns.length ? turns[turns.length - 1].id : 0;
}
function appendTurn(rec, role, text, at, extra = {}) {
  const trimmed = cleanText(text);
  if (!trimmed) return rec;
  const next = { ...rec, turns: [...(rec.turns ?? [])], updatedAt: at };
  if (next.turns.length >= TURNS_MAX) return rec;
  const turn = { id: lastId(rec) + 1, role, text: trimmed, at };
  if (Array.isArray(extra.chips) && extra.chips.length) { turn.chips = extra.chips; turn.chipKind = extra.chipKind || "text"; }
  next.turns.push(turn);
  return next;
}
function fdeTurnCount(rec) {
  return (rec.turns ?? []).filter((t) => t.role === "fde").length;
}
function waitMs(env) {
  const n = Number(env?.FDE_REPLY_WAIT_MS);
  if (Number.isFinite(n) && n >= 0) return Math.min(n, 15000);
  return DEFAULT_REPLY_WAIT_MS;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitForFdeTurn(env, requestId, afterId, budgetMs) {
  if (budgetMs <= 0) return loadConv(env, requestId);
  const deadline = Date.now() + budgetMs;
  let rec = await loadConv(env, requestId);
  while (Date.now() < deadline) {
    if ((rec?.turns ?? []).some((t) => t.role === "fde" && t.id > afterId)) return rec;
    await sleep(Math.min(200, Math.max(0, deadline - Date.now())));
    rec = await loadConv(env, requestId);
  }
  return rec;
}

function requestToken(request, body) {
  const q = new URL(request.url).searchParams.get("token");
  const h = request.headers.get("x-conversation-token");
  const b = typeof body?.token === "string" ? body.token : "";
  return (h || q || b || "").trim();
}

async function forwardToFde(env, payload, kind, requestId) {
  const dest = hostedUrl(env); // allow-listed host only (see webhookHostAllowed)
  const secret = String(env.FDE_ROUTINE_WEBHOOK_SECRET ?? "").trim();
  if (!dest || !secret) return { ok: false, status: 503, error: "not_configured" };
  const forwarded = { ...payload };
  delete forwarded.token;
  // Optional service binding (preview stand-in only; production has none and uses fetch).
  const svc = env.FDE_WEBHOOK_SERVICE;
  const doFetch = svc && typeof svc.fetch === "function" ? svc.fetch.bind(svc) : fetch;
  const r = await doFetch(dest, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + secret },
    body: JSON.stringify(forwarded),
  });
  let d = {};
  try { d = await r.json(); } catch { d = {}; }
  const runUuid = typeof d.runUuid === "string" ? d.runUuid : undefined;
  console.log(JSON.stringify({
    event: "fde_hosted_forward", kind, requestId: requestId || null,
    hostedStatus: r.status, runUuid: runUuid || null, ok: r.ok && (d.ok === true || d.success === true),
  }));
  if (!r.ok || (d.ok !== true && d.success !== true)) {
    return { ok: false, status: r.status, error: "fde_rejected", runUuid };
  }
  return { ok: true, status: r.status, runUuid };
}

async function handleConversationPost(request, env, payload) {
  const requestId = typeof payload?.requestId === "string" ? payload.requestId.trim() : "";
  let token;
  let rec = null;
  let afterId = 0;
  if (REQUEST_ID_RE.test(requestId)) {
    rec = await loadConv(env, requestId);
    const at = new Date().toISOString();
    if (!rec) {
      token = randomToken();
      rec = {
        requestId, tokenHash: await sha256Hex(token),
        customerId: typeof payload.customerId === "string" && CUSTOMER_ID_RE.test(payload.customerId) ? payload.customerId : null,
        turns: [], createdAt: at, updatedAt: at, clarifyTurns: 0,
      };
    } else {
      const presented = requestToken(request, payload);
      if (!presented || rec.tokenHash !== await sha256Hex(presented)) return json(403, { ok: false, error: "invalid_token" });
      token = presented;
    }
    afterId = lastId(rec);
    const customerText = Array.isArray(payload.messages)
      ? payload.messages.filter((m) => m && m.role === "customer").map((m) => m.text).join("\n")
      : (typeof payload.need === "string" ? payload.need : "");
    rec = appendTurn(rec, "customer", customerText, at);
    await saveConv(env, rec);
  }
  const forwarded = await forwardToFde(env, payload, "conversation", requestId);
  if (forwarded.error === "not_configured") return json(503, { ok: false, error: "not_configured" });
  if (!forwarded.ok) {
    return json(502, { ok: false, error: "fde_rejected", status: forwarded.status }, {
      "x-releasedesk-fde-relay": "hosted", "x-fde-hosted-status": String(forwarded.status),
    });
  }
  if (rec) rec = await waitForFdeTurn(env, requestId, afterId, waitMs(env));
  const turns = rec ? publicTurns(rec, afterId) : [];
  const pending = !!(rec && REQUEST_ID_RE.test(requestId) && !turns.some((t) => t.role === "fde"));
  const body = { ok: true, requestId, runUuid: forwarded.runUuid, pending, turns, cursor: rec ? lastId(rec) : 0 };
  if (token) body.token = token;
  return json(200, body, {
    "x-releasedesk-fde-relay": "hosted",
    "x-fde-hosted-status": String(forwarded.status),
    ...(forwarded.runUuid ? { "x-fde-run-uuid": forwarded.runUuid } : {}),
  });
}


// Chat records are scoped by customer: chat:<customerId>:<requestId>, with chatidx:<requestId> -> customerId.
function chatKey(customerId, requestId) { return "chat:" + customerId + ":" + requestId; }
function chatIdxKey(requestId) { return "chatidx:" + requestId; }
const memoryChatIdx = new Map();
async function loadChat(env, requestId) {
  let cust = memoryChatIdx.get(requestId) ?? null;
  if (env?.CUSTOMERS_KV) { try { cust = (await env.CUSTOMERS_KV.get(chatIdxKey(requestId))) || cust; } catch { /* memory */ } }
  if (!cust || !CUSTOMER_ID_RE.test(cust)) return null;
  if (env?.CUSTOMERS_KV) {
    try { const raw = await env.CUSTOMERS_KV.get(chatKey(cust, requestId), "json"); if (raw) return raw.customerId === cust ? raw : null; } catch { /* memory */ }
  }
  const m = memoryConv.get(chatKey(cust, requestId));
  return m && m.customerId === cust ? m : null;
}
async function saveChat(env, rec) {
  const key = chatKey(rec.customerId, rec.requestId);
  memoryConv.set(key, rec);
  memoryChatIdx.set(rec.requestId, rec.customerId);
  if (env?.CUSTOMERS_KV) {
    await env.CUSTOMERS_KV.put(key, JSON.stringify(rec), kvPutOpts());
    await env.CUSTOMERS_KV.put(chatIdxKey(rec.requestId), rec.customerId, kvPutOpts());
  }
}
/** Audit entry for every state transition (no customer text). Also logged. */
function audit(rec, event, to, extra = {}) {
  const at = new Date().toISOString();
  const entry = { at, event, from: rec.state ?? null, to, ...extra };
  console.log(JSON.stringify({ event: "chat_audit", requestId: rec.requestId, customerId: rec.customerId, ...entry }));
  return { ...rec, state: to, audit: [...(rec.audit ?? []), entry].slice(-40) };
}

// ---- Chat state machine (server-owned). States: clarifying -> frozen -> handed_off.
// The relay answers clarifying turns itself in seconds (clarifier.mjs); FDE's webhook gets one frozen body.
function newRequestId() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return "REQ-FDE-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Deterministic summary card (no LLM) shown before freeze: Edit or Confirm. */
export function chatSummary(rec) {
  const cust = (rec.turns ?? []).filter((t) => t.role === "customer").map((t) => t.text);
  const skip = (t) => /^Standards: /.test(t) || t === SUBMIT_CHIP.label;
  return {
    kind: rec.kind === "er" ? "Enhancement" : "New application",
    need: (cust[0] ?? "").slice(0, 400),
    standards: rec.standards?.label ?? "Not chosen",
    details: cust.slice(1).filter((t) => !skip(t)).map((t) => t.slice(0, 300)).slice(-4),
  };
}
export function chatView(rec, since = 0) {
  const confirmable = (rec.state ?? "clarifying") === "clarifying" && ((rec.clarifyTurns ?? 0) >= CC_CLARIFY_CAP || rec.readyToFreeze === true);
  return {
    ...(confirmable ? { summary: chatSummary(rec) } : {}),
    ok: true, requestId: rec.requestId, state: rec.state ?? "clarifying", kind: rec.kind,
    turns: publicTurns(rec, since), cursor: lastId(rec),
    clarifyTurns: rec.clarifyTurns ?? 0, clarifyCap: CC_CLARIFY_CAP,
    missing: rec.missing ?? [], standards: rec.standards?.choice ?? null,
    handoff: rec.forwardedAt ? "sent" : (rec.frozenAt ? "pending" : "none"),
    fdeInvocations: rec.fdeInvocations ?? 0, engine: rec.engine,
  };
}
async function chatAdvance(env, rec, fetchImpl) {
  const t0 = Date.now();
  const out = await clarify(env, rec, fetchImpl);
  const at = new Date().toISOString();
  let next = appendTurn(rec, "fde", out.reply, at, { chips: out.chips, chipKind: out.chipKind });
  next = { ...next, clarifyTurns: (rec.clarifyTurns ?? 0) + 1, missing: out.missing, engine: out.engine, readyToFreeze: out.readyToFreeze };
  next = audit(next, "clarify", "clarifying", { turn: next.clarifyTurns, engine: out.engine, replyMs: Date.now() - t0 });
  console.log(JSON.stringify({ event: "chat_clarify", requestId: rec.requestId, turn: next.clarifyTurns, engine: out.engine }));
  return next;
}
export async function chatFreezeAndHandOff(env, rec, reason = "") {
  let next = rec;
  if (!next.frozenAt) {
    const frozenAt = new Date().toISOString();
    next = audit({ ...next, frozenAt }, reason || (rec.readyToFreeze ? "freeze_ready" : "freeze_cap"), "frozen", { clarifyTurns: next.clarifyTurns ?? 0, missing: next.missing ?? [] });
    const body = ccBuildFrozenBody(next);
    const v = ccValidateConversationBody(body);
    if (!v.ok) {
      console.log(JSON.stringify({ event: "chat_freeze_invalid", requestId: rec.requestId, errors: v.errors }));
      next = { ...next, handoffError: "invalid_shape" };
      await saveChat(env, next);
      return next;
    }
    next = { ...next, frozenBody: body, frozenSha256: await sha256Hex(JSON.stringify(body)) };
    await saveChat(env, next);
  }
  if (next.forwardedAt) return next;
  const fwd = await forwardToFde(env, next.frozenBody, "conversation-frozen", next.requestId);
  const at = new Date().toISOString();
  if (fwd.ok) {
    next = appendTurn(audit({ ...next, forwardedAt: at, runUuid: fwd.runUuid, handoffError: undefined, fdeInvocations: (next.fdeInvocations ?? 0) + 1 }, "handoff", "handed_off", { status: fwd.status }), "fde",
      `Thanks. Your requirements are frozen under reference ${next.requestId} and have gone to Release Desk. A person approves every gate; you can track progress with this reference.`, at);
  } else {
    next = { ...next, handoffError: fwd.error || "fde_rejected", fdeInvocations: (next.fdeInvocations ?? 0) + 1 };
    next = audit(next, "handoff_failed", "frozen", { status: fwd.status ?? null });
  }
  await saveChat(env, next);
  return next;
}
async function handleChatPost(env, v, fetchImpl) {
  const at = new Date().toISOString();
  if (v.action === "start") {
    const dir = await loadDirectory(env);
    if (!dir.customers.some((c) => c.customerId === v.customerId)) {
      console.log(JSON.stringify({ event: "chat_rejected", reason: "not_current_customer" }));
      return json(403, { ok: false, error: "not_current_customer", message: "Only a current customer can start an enhancement or a new application." });
    }
    const token = randomToken();
    let rec = {
      requestId: newRequestId(), tokenHash: await sha256Hex(token), customerId: v.customerId, kind: v.kind,
      state: null, turns: [], clarifyTurns: 0, fdeInvocations: 0, createdAt: at, updatedAt: at,
    };
    rec = audit(rec, "start", "clarifying");
    rec = appendTurn(rec, "customer", v.text, at);
    rec = await chatAdvance(env, rec, fetchImpl);
    await saveChat(env, rec);
    return json(200, { ...chatView(rec), token });
  }
  let rec = await loadChat(env, v.requestId);
  if (!rec || !rec.state) return json(404, { ok: false, error: "unknown_request" });
  if (rec.tokenHash !== await sha256Hex(v.token)) return json(403, { ok: false, error: "invalid_token" });
  if (rec.state === "handed_off") return json(200, chatView(rec));
  if (rec.state === "frozen") return json(200, chatView(await chatFreezeAndHandOff(env, rec)));
  const afterId = lastId(rec);
  const submit = v.choice === SUBMIT_CHIP.id;
  let text = v.text ?? "";
  if (v.choice && !submit) {
    const std = ccStandardsFor(v.choice);
    rec = { ...rec, standards: { choice: std.choice, label: std.label } };
    if (!text) text = "Standards: " + std.label;
  }
  if (submit && !text) text = SUBMIT_CHIP.label;
  rec = appendTurn(rec, "customer", text, at);
  if (submit || (rec.clarifyTurns ?? 0) >= CC_CLARIFY_CAP) {
    rec = await chatFreezeAndHandOff(env, rec, submit ? "freeze_confirmed" : "freeze_cap");
  } else {
    rec = await chatAdvance(env, rec, fetchImpl);
    await saveChat(env, rec);
  }
  return json(200, chatView(rec, afterId));
}
export { CC_STANDARDS_CHOICES };
/** Test hook: the stored chat record (scoped key), for audit and isolation checks. */
export async function loadChatForTests(env, requestId) { return loadChat(env, requestId); }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        ok: true,
        endpoint: "fde-hosted-relay",
        liveSiteRoutedHere: true,
        downstream: hostedUrl(env) ? "hosted-routine" : "unconfigured",
      });
    }
    if (request.method === "GET" && url.pathname === "/v1/customers") {
      const dir = await loadDirectory(env);
      return Response.json({ ok: true, customers: dir.customers }, { headers: { "cache-control": "no-store" } });
    }

    const expected = siteBearer(env);
    const got = bearerOf(request);

    if (request.method === "PUT" && url.pathname === "/v1/customers-snapshot") {
      if (!expected || !got || !sameSecret(got, expected)) return unauthorized();
      let payload;
      try { payload = await request.json(); } catch { return json(400, { ok: false, error: "invalid_json" }); }
      const dir = toPublicDirectory(payload);
      await saveDirectory(env, dir);
      return Response.json({ ok: true, count: dir.customers.length });
    }

    // --- conversation replies (bearer on write and on Pages proxy read)
    if (url.pathname === "/v1/conversation-reply") {
      if (!authorized(env, request)) return unauthorized();
      if (request.method === "PUT") {
        let payload;
        try { payload = await request.json(); } catch { return json(400, { ok: false, error: "invalid_json" }); }
        const requestId = typeof payload?.requestId === "string" ? payload.requestId.trim() : "";
        if (!REQUEST_ID_RE.test(requestId)) return json(400, { ok: false, error: "invalid_request_id" });
        const rec = await loadConv(env, requestId);
        if (!rec) return json(404, { ok: false, error: "unknown_request" });
        const at = typeof payload.at === "string" ? payload.at : new Date().toISOString();
        const texts = Array.isArray(payload.turns)
          ? payload.turns.filter((t) => t && (t.role === "fde" || !t.role)).map((t) => t.text)
          : [payload.text];
        let next = rec;
        for (const text of texts) next = appendTurn(next, "fde", text, at);
        if (typeof payload.clarify === "boolean" && payload.clarify) {
          next = { ...next, clarifyTurns: Math.min(CLARIFY_TURN_CAP, (next.clarifyTurns ?? 0) + 1) };
        }
        await saveConv(env, next);
        console.log(JSON.stringify({ event: "fde_reply_stored", requestId, turnCount: next.turns.length, clarifyTurns: next.clarifyTurns ?? 0 }));
        return json(200, { ok: true, requestId, cursor: lastId(next), clarifyTurns: next.clarifyTurns ?? 0, clarifyCap: CLARIFY_TURN_CAP });
      }
      if (request.method === "GET") {
        const requestId = (url.searchParams.get("requestId") ?? "").trim();
        if (!REQUEST_ID_RE.test(requestId)) return json(400, { ok: false, error: "invalid_request_id" });
        const rec = await loadConv(env, requestId);
        if (!rec) return json(404, { ok: false, error: "unknown_request" });
        const token = requestToken(request, null);
        if (!token || rec.tokenHash !== await sha256Hex(token)) return json(403, { ok: false, error: "invalid_token" });
        const since = Number(url.searchParams.get("since") ?? 0) || 0;
        const turns = publicTurns(rec, since);
        return json(200, {
          ok: true, requestId, turns, cursor: lastId(rec),
          pending: false, clarifyTurns: rec.clarifyTurns ?? 0, clarifyCap: CLARIFY_TURN_CAP,
        });
      }
      return json(405, { ok: false, error: "method_not_allowed" });
    }

    if (url.pathname === "/v1/customer-advisory") {
      if (!authorized(env, request)) return unauthorized();
      if (request.method === "PUT") {
        let payload;
        try { payload = await request.json(); } catch { return json(400, { ok: false, error: "invalid_json" }); }
        const customerId = typeof payload?.customerId === "string" ? payload.customerId.trim() : "";
        if (!CUSTOMER_ID_RE.test(customerId)) return json(400, { ok: false, error: "invalid_customer_id" });
        const text = cleanText(payload.text);
        if (!text) return json(400, { ok: false, error: "invalid_text" });
        const rec = { customerId, text, at: new Date().toISOString() };
        await saveAdvisory(env, rec);
        console.log(JSON.stringify({ event: "fde_advisory_stored", customerId }));
        return json(200, { ok: true, customerId });
      }
      if (request.method === "GET") {
        const customerId = (url.searchParams.get("customerId") ?? "").trim();
        if (!CUSTOMER_ID_RE.test(customerId)) return json(400, { ok: false, error: "invalid_customer_id" });
        const rec = await loadAdvisory(env, customerId);
        return json(200, { ok: true, customerId, advisory: rec ? { text: rec.text, at: rec.at } : null });
      }
      return json(405, { ok: false, error: "method_not_allowed" });
    }

    if (url.pathname === "/v1/catalogue-proposals" && request.method === "POST") {
      if (!authorized(env, request)) return unauthorized();
      let payload;
      try { payload = await request.json(); } catch { return json(400, { ok: false, error: "invalid_json" }); }
      const text = anonymize(payload?.text ?? "");
      if (text.length < 8) return json(400, { ok: false, error: "invalid_text" });
      const doc = await loadCatalogue(env);
      try {
        const match = await matchCatalogue(text, doc.entries, env.AI, doc.vectors);
        doc.vectors = match.vectors;
        if (!match.unique) {
          await saveCatalogue(env, doc);
          return json(200, { ok: true, unique: false, confidence: match.confidence, threshold: match.threshold, bestId: match.bestId });
        }
        const entry = draftProposal({
          text, workflow: payload.workflow, scope: payload.scope, risks: payload.risks,
          name: payload.name, description: payload.description, match,
        });
        doc.entries = [...doc.entries, entry];
        await saveCatalogue(env, doc);
        console.log(JSON.stringify({ event: "catalogue_proposed", id: entry.id, confidence: match.confidence }));
        return json(200, { ok: true, unique: true, confidence: match.confidence, threshold: match.threshold, bestId: match.bestId, entry: { ...entry, finance: entry.finance } });
      } catch (e) {
        const code = e?.code || "match_failed";
        return json(code === "ai_unavailable" ? 503 : 500, { ok: false, error: code });
      }
    }

    if (url.pathname === "/v1/catalogue-decide" && request.method === "POST") {
      if (!authorized(env, request)) return unauthorized();
      let payload;
      try { payload = await request.json(); } catch { return json(400, { ok: false, error: "invalid_json" }); }
      const id = typeof payload?.id === "string" ? payload.id.trim() : "";
      const action = payload?.action === "reject" ? "reject" : payload?.action === "approve" ? "approve" : "";
      if (!isValidCatalogueId(id) || !action) return json(400, { ok: false, error: "invalid_id" });
      const doc = await loadCatalogue(env);
      const idx = doc.entries.findIndex((e) => e.id === id);
      if (idx < 0) return json(404, { ok: false, error: "row_missing" });
      const decided = decideEntry(doc.entries[idx], action);
      if (!decided.ok) return json(409, { ok: false, error: decided.code });
      doc.entries = doc.entries.map((e, i) => (i === idx ? decided.entry : e));
      await saveCatalogue(env, doc);
      console.log(JSON.stringify({ event: "catalogue_decided", id, action, status: decided.entry.status }));
      return json(200, { ok: true, id, status: decided.entry.status, approvedBy: decided.entry.approvedBy ?? null, approvedAt: decided.entry.approvedAt ?? null });
    }

    // FDE reads the frozen draft (bearer only; no customer token). Nothing before freeze.
    if (url.pathname === "/v1/conversation-frozen") {
      if (request.method !== "GET") return json(405, { ok: false, error: "method_not_allowed" });
      if (!authorized(env, request)) return unauthorized();
      const requestId = (url.searchParams.get("requestId") ?? "").trim();
      if (!REQUEST_ID_RE.test(requestId)) return json(400, { ok: false, error: "invalid_request_id" });
      const rec = await loadChat(env, requestId);
      if (!rec || !["frozen", "handed_off"].includes(rec.state) || !rec.frozenBody) return json(404, { ok: false, error: "not_frozen" });
      console.log(JSON.stringify({ event: "chat_frozen_read", requestId }));
      return json(200, { requestId: rec.requestId, customerId: rec.customerId, kind: rec.kind, frozenSha256: rec.frozenSha256, frozenBody: rec.frozenBody });
    }

    if (url.pathname === "/v1/conversation" && request.method === "GET") {
      if (!authorized(env, request)) return unauthorized();
      const requestId = (url.searchParams.get("requestId") ?? "").trim();
      if (!REQUEST_ID_RE.test(requestId)) return json(400, { ok: false, error: "invalid_request_id" });
      const rec = await loadChat(env, requestId);
      if (!rec) return json(404, { ok: false, error: "unknown_request" });
      const token = requestToken(request, null);
      if (!token || rec.tokenHash !== await sha256Hex(token)) return json(403, { ok: false, error: "invalid_token" });
      return json(200, chatView(rec, Number(url.searchParams.get("since") ?? 0) || 0));
    }

    const relayPaths = new Set(["/v1/conversation", "/v1/signup"]);
    if (request.method !== "POST" || !relayPaths.has(url.pathname)) {
      return json(404, { ok: false, error: "not_found" });
    }
    if (!expected || !got || !sameSecret(got, expected)) return unauthorized();

    let payload;
    try { payload = await request.json(); } catch { return json(400, { ok: false, error: "invalid_json" }); }

    if (url.pathname === "/v1/conversation" && payload && typeof payload === "object" && "action" in payload) {
      const v = ccValidateChatInput(payload);
      if (!v.ok) return json(400, { ok: false, error: "validation", fields: v.fields });
      return handleChatPost(env, v.value, globalThis.fetch);
    }
    if (url.pathname === "/v1/conversation") {
      // Legacy shape (PROBE path and older clients): forwarded unchanged to FDE's webhook.
      return handleConversationPost(request, env, payload);
    }

    const dest = hostedUrl(env);
    const secret = String(env.FDE_ROUTINE_WEBHOOK_SECRET ?? "").trim();
    if (!dest || !secret) return json(503, { ok: false, error: "not_configured" });
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    const r = await fetch(dest, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + secret },
      body: JSON.stringify(payload),
    });
    let d = {};
    try { d = await r.json(); } catch { d = {}; }
    const runUuid = typeof d.runUuid === "string" ? d.runUuid : undefined;
    console.log(JSON.stringify({ event: "fde_hosted_forward", kind: "signup", requestId: requestId || null, hostedStatus: r.status, runUuid: runUuid || null, ok: r.ok && (d.ok === true || d.success === true) }));
    if (!r.ok || (d.ok !== true && d.success !== true)) {
      return json(502, { ok: false, error: "fde_rejected", status: r.status }, { "x-releasedesk-fde-relay": "hosted", "x-fde-hosted-status": String(r.status) });
    }
    return json(200, { ok: true, requestId, runUuid }, { "x-releasedesk-fde-relay": "hosted", "x-fde-hosted-status": String(r.status), ...(runUuid ? { "x-fde-run-uuid": runUuid } : {}) });
  },
};
