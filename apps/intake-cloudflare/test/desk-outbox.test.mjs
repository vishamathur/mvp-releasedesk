// Desk outbox: file validation, OIDC-bearer posting (mock fetch), the workflow-side runner, the box helper against a local bare
// git repo, and static checks on the workflows. No network, no secret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "./helpers.mjs";
import { parseOutbox, processOutbox, requestOidcToken, checkResultRecord, KINDS, SITE, MAX_FILE_BYTES, MAX_PER_RUN } from "../scripts/lib/desk-outbox.mjs";
import { runProcess, runRecord, readOutbox } from "../scripts/desk-outbox-process.mjs";
import { enqueue, waitResult, repoIsPrivate, newId } from "../scripts/desk-outbox.mjs";

const REPO = join(ROOT, "..", "..");
const FAKE_JWT = "aaaa.bbbb.cccc";
const iso = (s) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
const deskPayload = (over = {}) => ({ v: 1, schema: "desk-summary.v1", generatedAt: iso(Math.floor(Date.now() / 1000) - 5),
  requests: [{ label: "Request 1", type: "NC", stage: "intake", status: "in-progress", daysInStage: 1, openBlockers: null }], ...over });
const ID = "20261206-abcd1234";
const doc = (kind, payload, id = ID) => JSON.stringify({ v: 1, schema: "desk-outbox.v1", kind, id, payload });
const nameOf = (kind, id = ID) => `${kind}-${id}.json`;
const tmp = () => mkdtempSync(join(tmpdir(), "desk-outbox-"));

// ---------------------------------------------------------------- parse
test("parseOutbox: a valid desk-summary is re-normalised; the public kind needs no private repo", () => {
  const r = parseOutbox(nameOf("desk-summary"), doc("desk-summary", deskPayload()));
  assert.equal(r.ok, true); assert.equal(r.kind, "desk-summary"); assert.equal(JSON.parse(r.raw).requests.length, 1);
});
test("parseOutbox: refusals are short codes, never content", () => {
  const good = deskPayload();
  const cases = [
    ["../x.json", doc("desk-summary", good), "name"],
    [nameOf("desk-summary"), "x".repeat(MAX_FILE_BYTES + 1), "too_large"],
    [nameOf("desk-summary"), "{not json", "json"],
    [nameOf("desk-summary"), JSON.stringify({ v: 1, schema: "desk-outbox.v1", kind: "desk-summary", id: ID, payload: good, extra: 1 }), "shape"],
    [nameOf("desk-summary"), JSON.stringify([1]), "shape"],
    [nameOf("desk-summary"), JSON.stringify({ v: 2, schema: "desk-outbox.v1", kind: "desk-summary", id: ID, payload: good }), "schema"],
    [nameOf("desk-summary"), doc("desk-summary", { ...good, requests: [{ ...good.requests[0], label: "Acme Corp" }] }), "payload_invalid"],
    [nameOf("desk-summary"), doc("desk-summary", { ...good, extra: "x" }), "payload_invalid"],
    [nameOf("desk-summary", "20261206-ffff0000"), doc("desk-summary", good), "name_mismatch"],
    [nameOf("lead-update"), doc("lead-update", { a: 1 }), "private_repo_required"],
    [nameOf("finance-estimate"), doc("finance-estimate", { a: 1 }), "private_repo_required"],
  ];
  for (const [name, text, want] of cases) { const r = parseOutbox(name, text); assert.equal(r.ok, false, name); assert.equal(r.error, want, `${name}: ${r.error}`); }
  assert.equal(parseOutbox(nameOf("lead-update"), doc("lead-update", { a: "x".repeat(17000) }), { repoPrivate: true }).error, "payload_too_large");
  assert.equal(parseOutbox(nameOf("lead-update"), doc("lead-update", [1]), { repoPrivate: true }).error, "payload_invalid");
  assert.equal(parseOutbox(nameOf("lead-update"), doc("lead-update", { a: 1 }), { repoPrivate: true }).ok, true);
});
test("parseOutbox: a prototype-polluting kind or id is just rejected", () => {
  for (const kind of ["__proto__", "constructor", "toString"]) assert.equal(parseOutbox(nameOf("desk-summary"), JSON.stringify({ v: 1, schema: "desk-outbox.v1", kind, id: ID, payload: {} })).error, "kind");
});

// ---------------------------------------------------------------- post (mock fetch)
function mockFetch(status = 200, body = { ok: true }) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(body), { status }); };
  f.calls = calls; return f;
}
test("processOutbox: posts each kind to its path with Authorization: Bearer, no HMAC headers, and records the result", async () => {
  const f = mockFetch(200, { ok: true, requests: 1 });
  const files = [{ name: nameOf("desk-summary"), text: doc("desk-summary", deskPayload()) },
    { name: nameOf("lead-update", "20261206-aaaa0001"), text: doc("lead-update", { requestId: "REQ-1" }, "20261206-aaaa0001") },
    { name: nameOf("finance-estimate", "20261206-aaaa0002"), text: doc("finance-estimate", { x: 1 }, "20261206-aaaa0002") }];
  const out = await processOutbox({ files, token: FAKE_JWT, repoPrivate: true, fetchImpl: f });
  assert.equal(out.length, 3);
  assert.deepEqual(f.calls.map((c) => c.url).sort(), Object.values(KINDS).map((k) => SITE + k.path).sort());
  for (const c of f.calls) {
    assert.equal(c.init.headers.Authorization, `Bearer ${FAKE_JWT}`);
    assert.equal(c.init.method, "POST"); assert.equal(c.init.redirect, "error");
    assert.ok(!Object.keys(c.init.headers).some((h) => /signature|timestamp/i.test(h)));
  }
  for (const { result } of out) { assert.equal(result.ok, true); assert.equal(result.httpStatus, 200); assert.ok(!JSON.stringify(result).includes(FAKE_JWT)); }
  assert.equal(out.find((o) => o.result.kind === "desk-summary").result.response, undefined, "public kind keeps no response body");
  assert.deepEqual(out.find((o) => o.result.kind === "lead-update").result.response, { ok: true, requests: 1 });
});
test("processOutbox: private kinds are refused on a public repo and nothing is sent", async () => {
  const f = mockFetch();
  const out = await processOutbox({ files: [{ name: nameOf("lead-update"), text: doc("lead-update", { a: 1 }) }], token: FAKE_JWT, repoPrivate: false, fetchImpl: f });
  assert.equal(f.calls.length, 0); assert.equal(out[0].result.ok, false); assert.equal(out[0].result.error, "private_repo_required");
});
test("processOutbox: site errors become failed results; done files and bad names are skipped; invalid files fail without a request", async () => {
  for (const [status, body, err] of [[401, { ok: false, error: "unauthorized" }, "unauthorized"], [409, { ok: false, error: "stale" }, "stale"], [500, null, "http_500"]]) {
    const out = await processOutbox({ files: [{ name: nameOf("desk-summary"), text: doc("desk-summary", deskPayload()) }], token: FAKE_JWT, fetchImpl: mockFetch(status, body) });
    assert.equal(out[0].result.ok, false); assert.equal(out[0].result.error, err); assert.equal(out[0].result.httpStatus, status);
  }
  const f = mockFetch();
  const out = await processOutbox({ files: [{ name: nameOf("desk-summary"), text: doc("desk-summary", deskPayload()) }, { name: "evil.json", text: "{}" }, { name: nameOf("desk-summary", "20261206-bbbb0002"), text: "{nope" }],
    done: new Set([nameOf("desk-summary")]), token: FAKE_JWT, fetchImpl: f });
  assert.equal(f.calls.length, 0); assert.equal(out.length, 1); assert.equal(out[0].result.error, "json");
  const down = async () => { throw new Error("boom"); };
  const o2 = await processOutbox({ files: [{ name: nameOf("desk-summary"), text: doc("desk-summary", deskPayload()) }], token: FAKE_JWT, fetchImpl: down });
  assert.equal(o2[0].result.error, "request_failed");
});
test("processOutbox: at most MAX_PER_RUN files per run", async () => {
  const files = Array.from({ length: MAX_PER_RUN + 5 }, (_, i) => { const id = `20261206-cccc${String(i).padStart(4, "0")}`; return { name: nameOf("desk-summary", id), text: doc("desk-summary", deskPayload(), id) }; });
  const out = await processOutbox({ files, token: FAKE_JWT, fetchImpl: mockFetch() });
  assert.equal(out.length, MAX_PER_RUN);
});

// ---------------------------------------------------------------- OIDC token request
test("requestOidcToken: asks the runtime for the site audience and never echoes the request bearer", async () => {
  let seen;
  const f = async (url, init) => { seen = { url: String(url), init }; return new Response(JSON.stringify({ value: FAKE_JWT }), { status: 200 }); };
  const t = await requestOidcToken({ ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.example/token?api-version=2.0", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runtime-bearer" }, { fetchImpl: f });
  assert.equal(t, FAKE_JWT);
  assert.equal(new URL(seen.url).searchParams.get("audience"), SITE); assert.equal(new URL(seen.url).searchParams.get("api-version"), "2.0");
  await assert.rejects(requestOidcToken({}, { fetchImpl: f }), /id-token: write/);
  await assert.rejects(requestOidcToken({ ACTIONS_ID_TOKEN_REQUEST_URL: "http://x/y", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runtime-bearer" }, { fetchImpl: f }), /not_https/);
  await assert.rejects(requestOidcToken({ ACTIONS_ID_TOKEN_REQUEST_URL: "https://x/y", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runtime-bearer" }, { fetchImpl: async () => new Response("no", { status: 403 }) }),
    (e) => /http_403/.test(e.message) && !e.message.includes("runtime-bearer"));
  await assert.rejects(requestOidcToken({ ACTIONS_ID_TOKEN_REQUEST_URL: "https://x/y", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runtime-bearer" }, { fetchImpl: async () => new Response(JSON.stringify({ value: "nope" }), { status: 200 }) }), /bad_response/);
});

// ---------------------------------------------------------------- workflow-side runner
test("runProcess: reads regular files only, masks the token, hands results to the next job, and exits non-zero on a failed post", async () => {
  const base = tmp(), out = join(base, "untrusted/desk/outbox"), res = join(base, "untrusted/desk/results");
  mkdirSync(out, { recursive: true }); mkdirSync(res, { recursive: true });
  writeFileSync(join(out, nameOf("desk-summary")), doc("desk-summary", deskPayload()));
  writeFileSync(join(base, "secret-target.txt"), "do not read me");
  symlinkSync(join(base, "secret-target.txt"), join(out, nameOf("desk-summary", "20261206-dddd0001")));
  writeFileSync(join(out, nameOf("desk-summary", "20261206-dddd0002")), "x".repeat(MAX_FILE_BYTES + 10));
  writeFileSync(join(out, "notes.txt"), "ignored");
  assert.deepEqual(readOutbox(out).map((f) => [f.name, f.text === null]), [[nameOf("desk-summary"), false], [nameOf("desk-summary", "20261206-dddd0001"), true], [nameOf("desk-summary", "20261206-dddd0002"), true]]);
  const ghOut = join(base, "gh-output"); writeFileSync(ghOut, "");
  const lines = [];
  const f = async (url) => String(url).startsWith("https://pipelines.example") ? new Response(JSON.stringify({ value: FAKE_JWT }), { status: 200 }) : new Response(JSON.stringify({ ok: true }), { status: 200 });
  const env = { DESK_OUTBOX_DIR: out, DESK_RESULTS_DIR: res, REPO_PRIVATE: "false", GITHUB_OUTPUT: ghOut, ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.example/t?x=1", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "rt" };
  const code = await runProcess(env, { fetchImpl: f, log: (l) => lines.push(l) });
  assert.equal(code, 1, "two invalid files => failed results => non-zero, so the run is red");
  assert.ok(lines.includes(`::add-mask::${FAKE_JWT}`));
  const output = readFileSync(ghOut, "utf8");
  assert.ok(output.startsWith("results=") && !output.includes(FAKE_JWT) && !output.includes("do not read me"));
  const results = JSON.parse(output.slice("results=".length));
  assert.equal(results.length, 3);
  assert.deepEqual(results.map((r) => r.result.error).sort(), [null, "too_large", "too_large"].sort());
  assert.ok(!lines.join("\n").includes("do not read me"));
  // nothing pending: no token request at all
  const quiet = await runProcess({ ...env, DESK_OUTBOX_DIR: join(base, "empty") }, { fetchImpl: async () => { throw new Error("must not be called"); }, log: () => {} });
  assert.equal(quiet, 0);
});

test("runRecord: writes valid results only, never overwrites, never writes outside desk/results", () => {
  const base = tmp();
  const ok = { v: 1, schema: "desk-result.v1", id: ID, kind: "desk-summary", httpStatus: 200, ok: true, error: null, at: "2026-12-06T00:00:00Z" };
  const env = { DESK_BRANCH_DIR: base, RESULTS_JSON: JSON.stringify([{ name: nameOf("desk-summary"), result: ok }, { name: "../../evil.json", result: ok }, { name: nameOf("lead-update"), result: { ...ok, kind: "bogus" } }, { name: nameOf("finance-estimate"), result: { ...ok, ok: "yes" } }]) };
  assert.equal(runRecord(env, () => {}), 0);
  assert.deepEqual(readdirSync(join(base, "desk/results")), [nameOf("desk-summary")]);
  assert.equal(existsSync(join(base, "..", "..", "evil.json")), false);
  const before = readFileSync(join(base, "desk/results", nameOf("desk-summary")), "utf8");
  runRecord({ ...env, RESULTS_JSON: JSON.stringify([{ name: nameOf("desk-summary"), result: { ...ok, ok: false } }]) }, () => {});
  assert.equal(readFileSync(join(base, "desk/results", nameOf("desk-summary")), "utf8"), before);
  assert.throws(() => runRecord({ ...env, RESULTS_JSON: "{" }, () => {}), /not JSON/);
  assert.equal(checkResultRecord(nameOf("desk-summary"), { ...ok, extra: "x".repeat(20000) }), false);
});

// ---------------------------------------------------------------- box helper against a local bare repo
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function bareRemote() {
  const base = tmp(), bare = join(base, "remote.git"), seed = join(base, "seed");
  git(["init", "--bare", "--quiet", "--initial-branch=main", bare]);
  git(["init", "--quiet", "--initial-branch=main", seed]);
  writeFileSync(join(seed, "README.md"), "x\n");
  git(["add", "."], seed); git(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"], seed);
  git(["push", "-q", bare, "main"], seed);
  return { base, bare };
}
test("enqueue pushes a request file to desk-publish (new branch from main, then normal pushes); waitResult reads the workflow's result", async () => {
  const { base, bare } = bareRemote();
  const workDir = join(base, "work");
  const a = await enqueue({ kind: "desk-summary", payload: deskPayload(), workDir, remote: bare, repoPrivate: false, id: newId() });
  assert.match(a.name, /^desk-summary-\d{14}-[0-9a-f]{8}\.json$/);
  assert.match(git(["show", `desk-publish:desk/outbox/${a.name}`], bare), /"schema": "desk-outbox.v1"/);
  // the workflow's results commit lands from another clone; the next enqueue must merge, not force
  const other = join(base, "other");
  git(["clone", "-q", "--branch", "desk-publish", bare, other]);
  mkdirSync(join(other, "desk/results"), { recursive: true });
  writeFileSync(join(other, "desk/results", a.name), JSON.stringify({ v: 1, schema: "desk-result.v1", id: a.id, kind: "desk-summary", httpStatus: 200, ok: true, error: null, at: "2026-12-06T00:00:00Z" }));
  git(["add", "."], other); git(["-c", "user.name=bot", "-c", "user.email=b@example.com", "commit", "-q", "-m", "record"], other); git(["push", "-q", "origin", "desk-publish"], other);
  const b = await enqueue({ kind: "desk-summary", payload: deskPayload(), workDir, remote: bare, repoPrivate: false, id: "20261206-eeee0002" });
  assert.notEqual(a.name, b.name);
  const log = git(["log", "--format=%s", "desk-publish"], bare).trim().split("\n");
  assert.deepEqual(log.slice(0, 3), [`desk outbox: desk-summary 20261206-eeee0002`, "record", `desk outbox: desk-summary ${a.id}`]);
  const r = await waitResult({ name: a.name, workDir, timeoutMs: 1000, pollMs: 10, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(r.httpStatus, 200);
  assert.equal(await waitResult({ name: b.name, workDir, timeoutMs: 20, pollMs: 10, sleep: async () => {} }), null);
  await assert.rejects(waitResult({ name: "../x", workDir }), /bad name/);
});
test("enqueue refuses customer-derived kinds on a public repo and invalid payloads, before touching git", async () => {
  const calls = [];
  const run = (...a) => { calls.push(a); return ""; };
  await assert.rejects(enqueue({ kind: "lead-update", payload: { a: 1 }, run, repoPrivate: false }), /private_repo_required/);
  await assert.rejects(enqueue({ kind: "desk-summary", payload: { v: 1 }, run, repoPrivate: false }), /payload_invalid/);
  await assert.rejects(enqueue({ kind: "bogus", payload: {}, run }), /unknown kind/);
  assert.equal(calls.length, 0);
});
test("repoIsPrivate: only a 404 from the unauthenticated API means private; anything unclear counts as public", async () => {
  const f = (status) => async () => new Response("{}", { status });
  assert.equal(await repoIsPrivate("https://github.com/o/r.git", f(404)), true);
  assert.equal(await repoIsPrivate("https://github.com/o/r.git", f(200)), false);
  assert.equal(await repoIsPrivate("https://github.com/o/r.git", f(403)), false);
  assert.equal(await repoIsPrivate("https://github.com/o/r.git", async () => { throw new Error("x"); }), false);
  assert.equal(await repoIsPrivate("/some/local/path", f(404)), false);
});

// ---------------------------------------------------------------- static checks on the workflows and the repo
const wf = (n) => readFileSync(join(REPO, ".github/workflows", n), "utf8");
test("workflows: notify has no permissions or secrets; sign-publish runs from main via workflow_run with OIDC and no secrets", () => {
  const notify = wf("desk-outbox-notify.yml");
  assert.match(notify, /branches: \[desk-publish\]/); assert.match(notify, /desk\/outbox\/\*\*/); assert.match(notify, /^permissions: \{\}$/m);
  assert.ok(!/\bsecrets\./.test(notify.replace(/#.*$/gm, "")));
  const sp = wf("desk-sign-publish.yml");
  assert.match(sp, /workflow_run:/); assert.match(sp, /workflows: \[desk-outbox-notify\]/); assert.match(sp, /branches: \[desk-publish\]/);
  assert.match(sp, /head_repository\.full_name == github\.repository/); assert.match(sp, /head_branch == 'desk-publish'/); assert.match(sp, /event == 'push'/);
  assert.ok(!/\bsecrets\./.test(sp.replace(/#.*$/gm, "")), "no secret of any kind in the publish path");
  assert.ok(!/HMAC/i.test(sp.replace(/#.*$/gm, "")), "no HMAC in the publish path");
  const sign = sp.slice(sp.indexOf("\n  sign:"), sp.indexOf("\n  record:")), record = sp.slice(sp.indexOf("\n  record:"));
  assert.match(sign, /id-token: write/); assert.match(sign, /contents: read/); assert.ok(!/contents: write/.test(sign));
  assert.match(record, /contents: write/); assert.ok(!/id-token/.test(record));
  assert.match(sign, /ref: desk-publish\n\s+path: untrusted\n\s+persist-credentials: false/);
  assert.ok(!/pull_request|workflow_dispatch|repository_dispatch/.test(sp.slice(0, sp.indexOf("\njobs:"))));
  // outbox content is never interpolated into a shell line
  for (const m of sp.matchAll(/run: ([^\n|>]*)/g)) assert.ok(!/\$\{\{/.test(m[1]), m[1]);
  for (const block of sp.matchAll(/run: \|\n((?:\s{10}.*\n)+)/g)) assert.ok(!/\$\{\{/.test(block[1]));
});
test("workflows: the bootstrap workflow and the admin-token design are gone", () => {
  assert.equal(existsSync(join(REPO, ".github/workflows/lead-hmac-bootstrap.yml")), false);
  assert.equal(existsSync(join(ROOT, "scripts/lead-hmac-bootstrap.mjs")), false);
  for (const rel of [".github/workflows/desk-sign-publish.yml", ".github/workflows/desk-outbox-notify.yml", "apps/intake-cloudflare/scripts/lib/desk-outbox.mjs", "apps/intake-cloudflare/scripts/desk-outbox.mjs", "apps/intake-cloudflare/scripts/desk-outbox-process.mjs", "docs/ops/desk-signing.md"]) {
    assert.ok(!/RELEASEDESK_SECRETS_ADMIN_TOKEN|GH_DISPATCH_TOKEN|CLOUDFLARE_API_TOKEN/.test(readFileSync(join(REPO, rel), "utf8").replace(/^.*(?:can be deleted|no longer).*$/gim, "")), rel);
  }
});
test("wrangler.toml pins the OIDC settings as plain vars and keeps HMAC_FALLBACK on until a live OIDC publish has passed", () => {
  const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  assert.match(toml, /^OIDC_AUDIENCE = "https:\/\/intake\.vishalmathur\.org"$/m);
  assert.match(toml, /^OIDC_ALLOWED_REPO = "vishamathur\/mvp-releasedesk"$/m);
  assert.match(toml, /^OIDC_ALLOWED_WORKFLOW_REF = "vishamathur\/mvp-releasedesk\/\.github\/workflows\/desk-sign-publish\.yml@refs\/heads\/main"$/m);
  assert.match(toml, /^HMAC_FALLBACK = "on"$/m);
});
test(".gitignore keeps signing-key files out of the repo", () => {
  const out = execFileSync("git", ["check-ignore", "-v", "lead-hmac", "x/.lead-hmac.bak", "intake-hmac-master", "intake-hmac-master.old"], { cwd: REPO, encoding: "utf8" });
  assert.equal(out.trim().split("\n").length, 4);
});

test("symlinks: a symlinked outbox or results directory, and a dangling result symlink, are never followed", () => {
  const base = tmp();
  const real = join(base, "real"); mkdirSync(real, { recursive: true });
  writeFileSync(join(real, nameOf("desk-summary")), doc("desk-summary", deskPayload()));
  symlinkSync(real, join(base, "outbox-link"));
  assert.deepEqual(readOutbox(join(base, "outbox-link")), []);
  const br = join(base, "branch"); mkdirSync(join(br, "desk"), { recursive: true });
  symlinkSync(real, join(br, "desk", "results"));
  const rec = JSON.stringify([{ name: nameOf("desk-summary"), result: { v: 1, schema: "desk-result.v1", id: "20261206-aaaa0001", kind: "desk-summary", httpStatus: 200, ok: true, error: null, at: "2026-12-06T00:00:00Z" } }]);
  assert.throws(() => runRecord({ RESULTS_JSON: rec, DESK_BRANCH_DIR: br }, () => {}), /symlink/);
  const br2 = join(base, "branch2"); mkdirSync(join(br2, "desk", "results"), { recursive: true });
  const victim = join(base, "victim.json");
  symlinkSync(victim, join(br2, "desk", "results", nameOf("desk-summary")));
  runRecord({ RESULTS_JSON: rec, DESK_BRANCH_DIR: br2 }, () => {});
  assert.equal(existsSync(victim), false, "a dangling symlink target must not be created");
});
