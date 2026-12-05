// lead-hmac:bootstrap with a mock Cloudflare API: the secret is generated locally, sent only in the PATCH body, ends up in
// the default file (mode 600), and never appears in any output or error. No network, no Cloudflare account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync, statSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { bootstrap, SECRET_BYTES, PROJECT } from "../scripts/lead-hmac-bootstrap.mjs";

const ACCT = "a".repeat(32), DEP = "11111111-1111-1111-1111-111111111111", NEW = "22222222-2222-2222-2222-222222222222";
const NAMES = ["ALLOWED_ORIGINS", "LEAD_FETCH_KEY", "LEAD_HMAC_SECRET", "PUBLIC_HOST"];
const projectBody = (types = {}) => ({ success: true, result: { canonical_deployment: { id: DEP }, deployment_configs: { production: { env_vars: Object.fromEntries(NAMES.map((n) => [n, { type: types[n] ?? "secret_text" }])) } } } });
const ok = (result) => new Response(JSON.stringify({ success: true, result }), { status: 200 });
const fail = (status, message) => new Response(JSON.stringify({ success: false, errors: [{ code: 1000, message }] }), { status });

function rig({ patch, retry, poll, getProject } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/client/v4", "");
    calls.push({ method: init.method ?? "GET", path, auth: init.headers?.Authorization, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const key = `${init.method ?? "GET"} ${path}`;
    if (key === `GET /accounts/${ACCT}/pages/projects/${PROJECT}`) return getProject ? getProject() : new Response(JSON.stringify(projectBody()), { status: 200 });
    if (key === `PATCH /accounts/${ACCT}/pages/projects/${PROJECT}`) return patch ? patch(JSON.parse(init.body)) : new Response(JSON.stringify(projectBody()), { status: 200 });
    if (key === `POST /accounts/${ACCT}/pages/projects/${PROJECT}/deployments/${DEP}/retry`) return retry ? retry() : ok({ id: NEW, url: "https://22222222.vishalmathur-intake.pages.dev", latest_stage: { name: "queued", status: "idle" } });
    if (key === `GET /accounts/${ACCT}/pages/projects/${PROJECT}/deployments/${NEW}`) return poll ? poll() : ok({ latest_stage: { name: "deploy", status: "success" } });
    return fail(404, "unexpected " + key);
  };
  return { calls, fetchImpl };
}
function world() {
  const d = mkdtempSync(join(tmpdir(), "lead-hmac-"));
  const defaultFile = join(d, "lead-hmac"), oldFile = join(d, "intake-hmac-master");
  const oldValue = randomBytes(32).toString("hex");
  writeFileSync(oldFile, oldValue, { mode: 0o600 });
  return { d, defaultFile, oldFile, oldValue, env: { CLOUDFLARE_API_TOKEN: "tok-" + randomBytes(8).toString("hex"), CLOUDFLARE_ACCOUNT_ID: ACCT } };
}
const base = (w, r, extra = {}) => ({ env: w.env, fetchImpl: r.fetchImpl, defaultFile: w.defaultFile, oldFile: w.oldFile, pollMs: 0, sleep: async () => {}, ...extra });
const mode = (p) => statSync(p).mode & 0o777;

test("no CLOUDFLARE_API_TOKEN: exits cleanly with a clear message and changes nothing", async () => {
  const w = world(); const r = rig();
  const out = await bootstrap(base(w, r, { env: {} }));
  assert.equal(out.changed, false); assert.equal(out.skipped, true); assert.match(out.reason, /CLOUDFLARE_API_TOKEN is not set/);
  assert.equal(r.calls.length, 0); assert.equal(existsSync(w.defaultFile), false); assert.equal(readFileSync(w.oldFile, "utf8"), w.oldValue);
  assert.deepEqual(readdirSync(w.d).sort(), ["intake-hmac-master"]);
  rmSync(w.d, { recursive: true });
});

test("dry run makes no call and creates nothing", async () => {
  const w = world(); const r = rig();
  const out = await bootstrap(base(w, r, { dryRun: true }));
  assert.equal(out.dryRun, true); assert.equal(out.changed, false); assert.equal(r.calls.length, 0); assert.equal(existsSync(w.defaultFile), false);
  rmSync(w.d, { recursive: true });
});

test("happy path: 48 random bytes -> PATCH secret_text -> file moved to the default path (600) -> redeploy -> old file shredded", async () => {
  const w = world(); const r = rig(); const asked = [];
  const out = await bootstrap(base(w, r, { randomBytesImpl: (n) => { asked.push(n); return randomBytes(n); } }));
  assert.ok(asked.includes(SECRET_BYTES) && SECRET_BYTES === 48);
  const patch = r.calls.find((c) => c.method === "PATCH");
  const sent = patch.body.deployment_configs.production.env_vars.LEAD_HMAC_SECRET;
  assert.equal(sent.type, "secret_text"); assert.match(sent.value, /^[0-9a-f]{96}$/);
  assert.deepEqual(Object.keys(patch.body.deployment_configs.production.env_vars), ["LEAD_HMAC_SECRET"], "other variables are not touched");
  assert.equal(readFileSync(w.defaultFile, "utf8"), sent.value); assert.equal(mode(w.defaultFile), 0o600);
  assert.equal(existsSync(w.oldFile), false); assert.equal(out.oldFileShredded, true);
  assert.deepEqual(readdirSync(w.d), ["lead-hmac"], "temp file is gone");
  assert.equal(out.changed, true); assert.equal(out.redeploy.ok, true); assert.equal(out.redeploy.id, NEW); assert.equal(out.length, 96); assert.match(out.sha8, /^[0-9a-f]{8}$/);
  assert.ok(r.calls.every((c) => c.auth === "Bearer " + w.env.CLOUDFLARE_API_TOKEN));
  const order = r.calls.map((c) => c.method + " " + c.path.split(`/projects/${PROJECT}`)[1]);
  assert.deepEqual(order.slice(0, 3), ["GET ", "PATCH ", `POST /deployments/${DEP}/retry`]);
  assert.equal(JSON.stringify(out).includes(sent.value), false, "result never carries the secret");
  assert.equal(JSON.stringify(out).includes(w.env.CLOUDFLARE_API_TOKEN), false);
  rmSync(w.d, { recursive: true });
});

test("account id comes from the token when it sees exactly one account", async () => {
  const w = world(); delete w.env.CLOUDFLARE_ACCOUNT_ID; const r = rig();
  const inner = r.fetchImpl;
  const fetchImpl = async (u, i) => (new URL(u).pathname.endsWith("/client/v4/accounts") ? ok([{ id: ACCT }]) : inner(u, i));
  assert.equal((await bootstrap(base(w, r, { fetchImpl }))).changed, true);
  const two = async (u, i) => (new URL(u).pathname.endsWith("/client/v4/accounts") ? ok([{ id: ACCT }, { id: "b".repeat(32) }]) : inner(u, i));
  await assert.rejects(bootstrap(base(world(), r, { fetchImpl: two, env: { CLOUDFLARE_API_TOKEN: "t" } })), /CLOUDFLARE_ACCOUNT_ID/);
  rmSync(w.d, { recursive: true });
});

test("preflight failure (bad token or project): nothing is written, no file, no PATCH", async () => {
  const w = world(); const r = rig({ getProject: () => fail(403, "Authentication error") });
  await assert.rejects(bootstrap(base(w, r)), (e) => /HTTP 403/.test(e.message) && e.state.changed === false);
  assert.equal(r.calls.some((c) => c.method === "PATCH"), false); assert.equal(existsSync(w.defaultFile), false); assert.equal(readFileSync(w.oldFile, "utf8"), w.oldValue);
  assert.deepEqual(readdirSync(w.d), ["intake-hmac-master"]);
  rmSync(w.d, { recursive: true });
});

test("PATCH failure: the temp file is removed, the existing default file and old file are untouched, and an echoed secret is scrubbed", async () => {
  const w = world(); const existing = randomBytes(32).toString("hex"); writeFileSync(w.defaultFile, existing, { mode: 0o600 });
  let leaked = ""; const r = rig({ patch: (b) => { leaked = b.deployment_configs.production.env_vars.LEAD_HMAC_SECRET.value; return fail(400, "bad value " + leaked); } });
  await assert.rejects(bootstrap(base(w, r)), (e) => { assert.ok(!e.message.includes(leaked), "message must not carry the value"); assert.ok(e.message.includes("[redacted]")); return e.state.changed === false; });
  assert.equal(readFileSync(w.defaultFile, "utf8"), existing); assert.equal(readFileSync(w.oldFile, "utf8"), w.oldValue);
  assert.deepEqual(readdirSync(w.d).sort(), ["intake-hmac-master", "lead-hmac"]);
  assert.equal(r.calls.some((c) => c.path.endsWith("/retry")), false);
  rmSync(w.d, { recursive: true });
});

test("redeploy refused: the new secret is already on Pages, so the file is kept at the default path and the old file is NOT shredded", async () => {
  const w = world(); const r = rig({ retry: () => fail(400, "Deployment cannot be retried") });
  const out = await bootstrap(base(w, r));
  assert.equal(out.changed, true); assert.equal(out.redeploy.ok, false); assert.equal(out.oldFileShredded, false);
  assert.match(out.warnings.join(" "), /redeploy did not succeed/);
  assert.match(readFileSync(w.defaultFile, "utf8"), /^[0-9a-f]{96}$/); assert.equal(mode(w.defaultFile), 0o600);
  assert.equal(readFileSync(w.oldFile, "utf8"), w.oldValue);
  rmSync(w.d, { recursive: true });
});

test("redeploy that ends in failure keeps the old file; a slow deploy is polled until success", async () => {
  const w = world(); const r = rig({ poll: () => ok({ latest_stage: { name: "deploy", status: "failure" } }) });
  const out = await bootstrap(base(w, r));
  assert.equal(out.redeploy.ok, false); assert.equal(out.oldFileShredded, false); assert.equal(existsSync(w.oldFile), true);
  const w2 = world(); let n = 0;
  const r2 = rig({ poll: () => ok({ latest_stage: n++ < 2 ? { name: "build", status: "active" } : { name: "deploy", status: "success" } }) });
  const out2 = await bootstrap(base(w2, r2));
  assert.equal(out2.redeploy.ok, true); assert.equal(n, 3); assert.equal(existsSync(w2.oldFile), false);
  rmSync(w.d, { recursive: true }); rmSync(w2.d, { recursive: true });
});

test("a variable-name change or a non-secret type in the response is reported as a warning", async () => {
  const w = world();
  const r = rig({ patch: () => new Response(JSON.stringify({ success: true, result: { deployment_configs: { production: { env_vars: { LEAD_HMAC_SECRET: { type: "plain_text" } } } } } }), { status: 200 }) });
  const out = await bootstrap(base(w, r));
  assert.ok(out.warnings.some((x) => /secret_text/.test(x))); assert.ok(out.warnings.some((x) => /names changed/.test(x)));
  rmSync(w.d, { recursive: true });
});

test("the script source never puts the secret on argv or in console output", () => {
  const src = readFileSync(new URL("../scripts/lead-hmac-bootstrap.mjs", import.meta.url), "utf8");
  assert.ok(!/child_process|execSync|spawn|process\.argv\.push/.test(src));
  assert.equal([...src.matchAll(/console\.(log|error)\(([^;]*)\)/g)].some((m) => /secret\b/.test(m[2])), false);
});
