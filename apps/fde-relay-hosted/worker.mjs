// NOT DEPLOYED. Sample relay: accept the site's POST /v1/conversation and forward
// to FDE's hosted on-customer-conversation webhook. Do not put secrets in this file.
const INTAKE_BEARER_VARS = ["INTAKE_WEBHOOK_KEY", "LEAD_WEBHOOK_KEY"];

function siteBearer(env) {
  for (const name of INTAKE_BEARER_VARS) {
    const v = String(env[name] ?? "").trim();
    if (v) return v;
  }
  return "";
}

function unauthorized() {
  return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
}

function bearerOf(request) {
  const raw = request.headers.get("authorization") ?? "";
  const m = raw.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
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
        deployed: false,
        liveSiteRoutedHere: false,
        downstream: hostedUrl(env) ? "hosted-routine" : "unconfigured",
      });
    }
    if (request.method !== "POST" || url.pathname !== "/v1/conversation") {
      return Response.json({ ok: false, error: "not_found" }, { status: 404 });
    }
    const expected = siteBearer(env);
    const got = bearerOf(request);
    if (!expected || !got || got !== expected) return unauthorized();
    const dest = hostedUrl(env);
    const secret = String(env.FDE_ROUTINE_WEBHOOK_SECRET ?? "").trim();
    if (!dest || !secret) {
      return Response.json({ ok: false, error: "not_configured" }, { status: 503 });
    }
    let payload;
    try { payload = await request.json(); } catch { return Response.json({ ok: false, error: "invalid_json" }, { status: 400 }); }
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : "";
    const r = await fetch(dest, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + secret },
      body: JSON.stringify(payload),
    });
    let d = {};
    try { d = await r.json(); } catch { d = {}; }
    if (!r.ok || (d.ok !== true && d.success !== true)) {
      return Response.json({ ok: false, error: "fde_rejected", status: r.status }, { status: 502 });
    }
    return Response.json({ ok: true, requestId, runUuid: typeof d.runUuid === "string" ? d.runUuid : undefined });
  },
};
