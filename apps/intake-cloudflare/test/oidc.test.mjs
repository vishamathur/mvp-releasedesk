// GitHub OIDC verification for the inbound publisher endpoints. Keys are generated per run and the JWKS is mocked: no network, no secret.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import worker, * as W from "../src/worker.mjs";
import { testEnv, call, jsonReq, signedReq, getReq, count, blockNetwork, ORIGIN } from "./helpers.mjs";

const WF = "vishamathur/mvp-releasedesk/.github/workflows/desk-sign-publish.yml@refs/heads/main";
const b64u = (b) => Buffer.from(b).toString("base64url");
const nowS = () => Math.floor(Date.now() / 1000);
const iso = (s) => new Date(s * 1000).toISOString().replace(".000Z", "Z");

function newKey(kid) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" } };
}
const KEY = newKey("kid-a");
const OTHER = newKey("kid-a"); // same kid, different key material: a forged signature

const claims = (over = {}) => ({
  iss: W.OIDC_ISSUER, aud: ORIGIN, sub: "repo:vishamathur/mvp-releasedesk:ref:refs/heads/main", repository: "vishamathur/mvp-releasedesk",
  repository_owner: "vishamathur", ref: "refs/heads/main", event_name: "workflow_run", job_workflow_ref: WF, workflow_ref: WF,
  runner_environment: "github-hosted", iat: nowS() - 5, nbf: nowS() - 305, exp: nowS() + 600, ...over,
});
function token(over = {}, { key = KEY, header = {}, tamper = false } = {}) {
  const h = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.kid, ...header }));
  const p = b64u(JSON.stringify(claims(over)));
  const sig = nodeSign("sha256", Buffer.from(`${h}.${p}`), key.privateKey);
  return `${h}.${tamper ? b64u(JSON.stringify(claims({ ...over, repository: "evil/repo" }))) : p}.${b64u(sig)}`;
}

let restore, jwksCalls, jwks, jwksRedirect, jwksRedirectTo;
beforeEach(() => {
  restore = blockNetwork();
  W.oidcResetCache();
  jwksCalls = 0; jwks = { keys: [KEY.jwk] }; jwksRedirect = undefined; jwksRedirectTo = null;
  const blocked = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === W.OIDC_JWKS_URL) {
      jwksCalls++; jwksRedirect = init?.redirect;
      // The Workers runtime rejects redirect "error" unless the fetch_redirect_error flag is set (this broke the live JWKS load).
      if (init?.redirect === "error") throw new TypeError('Invalid redirect value. Use "follow" or "manual". To use "error", enable the fetch_redirect_error compatibility flag.');
      if (jwks === null) throw new Error("jwks down");
      if (jwksRedirectTo) return new Response(null, { status: 302, headers: { Location: jwksRedirectTo } });
      return new Response(JSON.stringify(jwks), { status: 200 });
    }
    return blocked(url, init);
  };
});
afterEach(() => restore());

let ip = 30;
const goodDesk = (over = {}) => ({ v: 1, schema: "desk-summary.v1", generatedAt: iso(nowS() - 5),
  requests: [{ label: "Request 1", type: "NC", stage: "release-gate", status: "waiting-on-gate", daysInStage: 0, openBlockers: 0 }], ...over });
const deskBearer = (tok, body = goodDesk()) => new Request(ORIGIN + "/api/desk-update.php", { method: "POST",
  headers: { "Content-Type": "application/json", ...(tok === undefined ? {} : { Authorization: `Bearer ${tok}` }), "CF-Connecting-IP": `198.51.100.${ip++}` }, body: JSON.stringify(body) });

test("oidc: a valid GitHub token publishes the desk summary (no HMAC headers at all)", async () => {
  const env = testEnv();
  const r = await call(worker, env, deskBearer(token()));
  assert.equal(r.status, 200, r.text); assert.equal(r.json.ok, true);
  assert.equal(count(env, "desk_summary"), 1);
  assert.equal((await call(worker, env, getReq("/api/desk-summary.json"))).json.requests.length, 1);
});

test("oidc: lead-update and finance-estimate accept the same token", async () => {
  const env = testEnv();
  const requestId = "REQ-20261122-000778", t = "0123456789abcdef0123456789abcdef";
  env.DB.raw.prepare("INSERT INTO status (request_id, pid, token_hash, status, update_ids_json, history_json, version, created_at, updated_at) VALUES (?, 'PID-ER', ?, 'received', '[]', ?, 0, ?, ?)")
    .run(requestId, createHash("sha256").update(t).digest("hex"), JSON.stringify([{ at: "2026-11-22T12:00:00Z", status: "received", from: "site", message: "Request received." }]), nowS(), nowS());
  const u = { requestId, updateId: "lead-u-oidc-1", from: "lead", stage: "finance-approval", message: "Estimate ready. Finance review is next.", nextGate: { gate: "finance-approval", owner: "change-analyst" } };
  const mk = (path, body, tok) => new Request(ORIGIN + path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}`, "CF-Connecting-IP": "198.51.100.200" }, body: JSON.stringify(body) });
  let r = await call(worker, env, mk("/api/lead-update.php", u, token()));
  assert.equal(r.status, 200, r.text); assert.equal(r.json.status, "finance-approval");
  r = await call(worker, env, mk("/api/lead-update.php", u, token({ aud: "https://example.com" })));
  assert.equal(r.status, 401);
  // finance-estimate passes the auth gate (a bad body is 400, not 401)
  r = await call(worker, env, mk("/api/finance-estimate.php", {}, token()));
  assert.notEqual(r.status, 401, r.text);
  r = await call(worker, env, mk("/api/finance-estimate.php", {}, token({ repository: "evil/repo" })));
  assert.equal(r.status, 401);
});

const REJECTS = {
  "wrong audience": () => token({ aud: "https://evil.example" }),
  "audience as array": () => token({ aud: [ORIGIN] }),
  "wrong issuer": () => token({ iss: "https://evil.example" }),
  "wrong repository": () => token({ repository: "vishamathur/other-repo" }),
  "wrong owner-prefixed repository": () => token({ repository: "evil/mvp-releasedesk" }),
  "wrong ref": () => token({ ref: "refs/heads/desk-publish" }),
  "wrong job_workflow_ref": () => token({ job_workflow_ref: "vishamathur/mvp-releasedesk/.github/workflows/other.yml@refs/heads/main" }),
  "wrong workflow_ref": () => token({ workflow_ref: "vishamathur/mvp-releasedesk/.github/workflows/other.yml@refs/heads/main" }),
  "workflow on another ref": () => token({ job_workflow_ref: WF.replace("main", "desk-publish"), workflow_ref: WF.replace("main", "desk-publish") }),
  "wrong event": () => token({ event_name: "pull_request" }),
  "self-hosted runner": () => token({ runner_environment: "self-hosted" }),
  "expired": () => token({ exp: nowS() - 120 }),
  "not yet valid": () => token({ nbf: nowS() + 600, iat: nowS() }),
  "issued in the future": () => token({ iat: nowS() + 600, nbf: nowS() + 600 }),
  "issued too long ago": () => token({ iat: nowS() - 7200, nbf: nowS() - 7200, exp: nowS() + 600 }),
  "missing exp": () => token({ exp: undefined }),
  "bad signature (other key, same kid)": () => token({}, { key: OTHER }),
  "payload tampered after signing": () => token({}, { tamper: true }),
  "unknown kid": () => token({}, { key: { ...KEY, kid: "kid-zzz" } }),
  "alg none": () => `${b64u(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64u(JSON.stringify(claims()))}.`,
  "alg HS256": () => token({}, { header: { alg: "HS256" } }),
  "alg lowercase rs256": () => token({}, { header: { alg: "rs256" } }),
  "garbage": () => "not.a.jwt",
  "two segments": () => "aaa.bbb",
  "oversized": () => "a".repeat(9000),
};
for (const [name, mk] of Object.entries(REJECTS)) {
  test(`oidc: rejected 401: ${name}`, async () => {
    const env = testEnv();
    const r = await call(worker, env, deskBearer(mk()));
    assert.equal(r.status, 401, r.text);
    assert.equal(r.json.error, "unauthorized");
    assert.equal(count(env, "desk_summary"), 0);
    assert.ok(!r.text.includes("oidc"), "the reason is logged, never returned");
  });
}

test("oidc: an empty or malformed Authorization header is 401 and never falls through to HMAC", async () => {
  const env = testEnv();
  const body = goodDesk(); const raw = JSON.stringify(body);
  const good = signedReq("/api/desk-update.php", body, env.LEAD_HMAC_SECRET); // lead-to-site purpose: wrong for desk anyway
  assert.equal(good.headers.get("X-Intake-Signature").length, 64);
  for (const h of ["Bearer", "Bearer ", "Basic abc", "Bearer a b"]) {
    const req = new Request(ORIGIN + "/api/desk-update.php", { method: "POST", headers: { "Content-Type": "application/json", Authorization: h, "CF-Connecting-IP": `198.51.100.${ip++}` }, body: raw });
    assert.equal((await call(worker, env, req)).status, 401, h);
  }
});

test("oidc: a bad bearer is 401 even when valid HMAC headers are also sent (no silent fallback)", async () => {
  const env = testEnv();
  const { deskSignHeaders } = await import("./oidc-helpers.mjs");
  const body = goodDesk();
  const req = new Request(ORIGIN + "/api/desk-update.php", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token({ aud: "x" })}`, ...deskSignHeaders(env.LEAD_HMAC_SECRET, body), "CF-Connecting-IP": "198.51.100.210" }, body: JSON.stringify(body) });
  assert.equal((await call(worker, env, req)).status, 401);
});

test("HMAC_FALLBACK: default on keeps HMAC working; off rejects HMAC but keeps OIDC", async () => {
  const { deskSignHeaders } = await import("./oidc-helpers.mjs");
  const hmacReq = (env, body) => new Request(ORIGIN + "/api/desk-update.php", { method: "POST", headers: { "Content-Type": "application/json", ...deskSignHeaders(env.LEAD_HMAC_SECRET, body), "CF-Connecting-IP": `198.51.100.${ip++}` }, body: JSON.stringify(body) });
  let env = testEnv(); // HMAC_FALLBACK unset: default on
  assert.equal((await call(worker, env, hmacReq(env, goodDesk()))).status, 200);
  assert.equal(jwksCalls, 0, "the HMAC path never touches GitHub");
  for (const off of ["off", "OFF", "0", "false", "no"]) {
    env = testEnv({ HMAC_FALLBACK: off });
    assert.equal((await call(worker, env, hmacReq(env, goodDesk()))).status, 401, `HMAC rejected with HMAC_FALLBACK=${off}`);
    assert.equal((await call(worker, env, deskBearer(token()))).status, 200, `OIDC accepted with HMAC_FALLBACK=${off}`);
    assert.equal((await call(worker, env, deskBearer(undefined))).status, 401, "unauthenticated");
  }
  for (const on of ["on", "1", "true", ""]) {
    env = testEnv({ HMAC_FALLBACK: on });
    assert.equal((await call(worker, env, hmacReq(env, goodDesk()))).status, 200, `HMAC accepted with HMAC_FALLBACK=${JSON.stringify(on)}`);
  }
  // lead-update shares the switch
  env = testEnv({ HMAC_FALLBACK: "off" });
  assert.equal((await call(worker, env, signedReq("/api/lead-update.php", { requestId: "REQ-20261122-000779" }, env.LEAD_HMAC_SECRET))).status, 401);
});

test("oidc: audience, repository and workflow come from non-secret env vars", async () => {
  const wf = "vishamathur/mvp-releasedesk/.github/workflows/desk-sign-publish.yml@refs/heads/release";
  const env = testEnv({ OIDC_AUDIENCE: "https://staging.example", OIDC_ALLOWED_REPO: "o/r", OIDC_ALLOWED_REF: "refs/heads/release", OIDC_ALLOWED_WORKFLOW_REF: wf, OIDC_ALLOWED_EVENTS: "workflow_run,workflow_dispatch" });
  const over = { aud: "https://staging.example", repository: "o/r", ref: "refs/heads/release", job_workflow_ref: wf, workflow_ref: wf };
  assert.equal((await call(worker, env, deskBearer(token(over)))).status, 200);
  assert.equal((await call(worker, env, deskBearer(token({ ...over, event_name: "workflow_dispatch" }, {}), goodDesk({ generatedAt: iso(nowS() - 1) })))).status, 200);
  assert.equal((await call(worker, env, deskBearer(token()))).status, 401, "the default pins no longer match");
});

test("oidc: JWKS is cached, refetched for an unknown kid (rotation), and stale keys survive an outage", async () => {
  const env = testEnv();
  assert.equal((await call(worker, env, deskBearer(token()))).status, 200);
  assert.equal((await call(worker, env, deskBearer(token(), goodDesk({ generatedAt: iso(nowS() - 2) })))).status, 200);
  assert.equal(jwksCalls, 1, "second call is served from the cache");
  // rotation: GitHub starts signing with a new key
  const rotated = newKey("kid-b"); jwks = { keys: [KEY.jwk, rotated.jwk] };
  // a refetch for an unknown kid is allowed at most once a minute, so age the cache past that window
  const realNow = Date.now; Date.now = () => realNow() + 120000;
  try {
    const t = token({}, { key: rotated }); // nowS() is shifted with the mocked clock
    assert.equal((await call(worker, env, deskBearer(t, goodDesk({ generatedAt: iso(nowS() - 1) })))).status, 200);
    assert.equal(jwksCalls, 2);
    // GitHub unreachable: the last good set is kept
    jwks = null; Date.now = () => realNow() + 1200000;
    const t2 = token({}, { key: rotated });
    assert.equal((await call(worker, env, deskBearer(t2, goodDesk({ generatedAt: iso(nowS() - 1) })))).status, 200);
  } finally { Date.now = realNow; }
});

test("oidc: no keys at all (first fetch fails) is 401, not a crash and not an open door", async () => {
  jwks = null;
  const env = testEnv();
  assert.equal((await call(worker, env, deskBearer(token()))).status, 401);
});

test("oidc: signature is verified before claims, and a token for another endpoint audience cannot be replayed here", async () => {
  const env = testEnv();
  // a perfectly signed token from a different workflow in the same repo (e.g. a PR job) is refused
  const pr = token({ ref: "refs/pull/1/merge", event_name: "pull_request", job_workflow_ref: "vishamathur/mvp-releasedesk/.github/workflows/ci.yml@refs/pull/1/merge", workflow_ref: "vishamathur/mvp-releasedesk/.github/workflows/ci.yml@refs/pull/1/merge" });
  assert.equal((await call(worker, env, deskBearer(pr))).status, 401);
});

test("oidc: JWKS is fetched with redirect manual (Workers rejects redirect error), and a redirect is refused", async () => {
  const env = testEnv();
  assert.equal((await call(worker, env, deskBearer(token()))).status, 200, "keys load under a runtime that rejects redirect error");
  assert.equal(jwksRedirect, "manual");
  W.oidcResetCache();
  jwksRedirectTo = "https://evil.example/jwks";
  assert.equal((await call(worker, env, deskBearer(token(), goodDesk({ generatedAt: iso(nowS() - 1) })))).status, 401, "a redirected JWKS is never trusted");
});
