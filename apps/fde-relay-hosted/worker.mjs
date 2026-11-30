// Relay: POST /v1/conversation and /v1/signup to FDE's hosted webhook;
// GET /v1/customers is the public current-customer directory (id + name only).
// Do not put secrets in this file.
const INTAKE_BEARER_VARS = ["INTAKE_WEBHOOK_KEY", "LEAD_WEBHOOK_KEY"];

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


const CUSTOMER_ID_RE = /^cust_[a-z0-9][a-z0-9_-]*$/;
const DIRECTORY_KEY = "public-customer-directory";
let memoryDirectory = { version: 1, customers: [] };

export function resetPublicDirectoryForTests() {
  memoryDirectory = { version: 1, customers: [] };
}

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

function hostedUrl(env) {
  const raw = String(env.FDE_ROUTINE_WEBHOOK_URL ?? "").trim();
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.search || u.hash || u.username || u.password) return "";
    if (/public-intake/i.test(raw)) return "";
    return raw;
  } catch {
    return "";
  }
}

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
      if (!expected || !got || !sameSecret(got, expected)) {
        return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      }
      let payload;
      try { payload = await request.json(); } catch {
        return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
      }
      const dir = toPublicDirectory(payload);
      await saveDirectory(env, dir);
      return Response.json({ ok: true, count: dir.customers.length });
    }
    const relayPaths = new Set(["/v1/conversation", "/v1/signup"]);
    if (request.method !== "POST" || !relayPaths.has(url.pathname)) {
      return Response.json({ ok: false, error: "not_found" }, { status: 404 });
    }
    if (!expected || !got || !sameSecret(got, expected)) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }
    const dest = hostedUrl(env);
    const secret = String(env.FDE_ROUTINE_WEBHOOK_SECRET ?? "").trim();
    if (!dest || !secret) {
      return Response.json({ ok: false, error: "not_configured" }, { status: 503 });
    }
    let payload;
    try { payload = await request.json(); } catch {
      return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
    }
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    const kind = url.pathname === "/v1/signup" ? "signup" : "conversation";
    const r = await fetch(dest, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + secret },
      body: JSON.stringify(payload),
    });
    let d = {};
    try { d = await r.json(); } catch { d = {}; }
    const runUuid = typeof d.runUuid === "string" ? d.runUuid : undefined;
    console.log(JSON.stringify({ event: "fde_hosted_forward", kind, requestId: requestId || null, hostedStatus: r.status, runUuid: runUuid || null, ok: r.ok && (d.ok === true || d.success === true) }));
    if (!r.ok || (d.ok !== true && d.success !== true)) {
      return Response.json({ ok: false, error: "fde_rejected", status: r.status }, { status: 502, headers: { "x-releasedesk-fde-relay": "hosted", "x-fde-hosted-status": String(r.status) } });
    }
    return Response.json(
      { ok: true, requestId, runUuid },
      { headers: { "x-releasedesk-fde-relay": "hosted", "x-fde-hosted-status": String(r.status), ...(runUuid ? { "x-fde-run-uuid": runUuid } : {}) } },
    );
  },
};
