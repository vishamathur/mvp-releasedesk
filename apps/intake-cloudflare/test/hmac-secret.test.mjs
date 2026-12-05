// Box-side master secret resolution: file first (mode 600, owner only), then the environment. No secret value in errors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { resolveMasterSecret, readSecretFile, shredFile, SecretFileError, DEFAULT_SECRET_FILE } from "../scripts/lib/hmac-secret.mjs";
import { publish, buildPayload } from "../scripts/desk-summary-publish.mjs";

const val = () => randomBytes(32).toString("hex");
const scratch = () => mkdtempSync(join(tmpdir(), "hmac-secret-"));
const put = (dir, name, content, mode = 0o600) => { const p = join(dir, name); writeFileSync(p, content, { mode }); chmodSync(p, mode); return p; };
const NOFILE = (dir) => join(dir, "absent");

test("default file path is the documented one", () => {
  assert.equal(DEFAULT_SECRET_FILE, "/home/box/.releasedesk/lead-hmac");
});

test("file wins over the environment; a trailing newline is trimmed; the default file is used when it exists", () => {
  const d = scratch(); const a = val(), b = val();
  const f = put(d, "lead-hmac", a + "\n");
  assert.deepEqual(resolveMasterSecret({ RELEASEDESK_INTAKE_HMAC_SECRET: b }, { defaultFile: f }), { value: a, source: "file", path: f });
  assert.equal(resolveMasterSecret({ RELEASEDESK_INTAKE_HMAC_SECRET_FILE: f, RELEASEDESK_INTAKE_HMAC_SECRET: b }, { defaultFile: NOFILE(d) }).value, a);
  rmSync(d, { recursive: true });
});

test("falls back to the environment only when the default file does not exist", () => {
  const d = scratch(); const b = val();
  assert.deepEqual(resolveMasterSecret({ RELEASEDESK_INTAKE_HMAC_SECRET: ` ${b}\n` }, { defaultFile: NOFILE(d) }), { value: b, source: "env" });
  assert.throws(() => resolveMasterSecret({}, { defaultFile: NOFILE(d) }), (e) => e instanceof SecretFileError && e.code === "none" && /signing key missing/.test(e.message));
  assert.throws(() => resolveMasterSecret({ RELEASEDESK_INTAKE_HMAC_SECRET: "short" }, { defaultFile: NOFILE(d) }), /signing key missing/);
  rmSync(d, { recursive: true });
});

test("an explicitly named file that is missing is an error, never a fallback to the environment", () => {
  const d = scratch();
  assert.throws(() => resolveMasterSecret({ RELEASEDESK_INTAKE_HMAC_SECRET_FILE: NOFILE(d), RELEASEDESK_INTAKE_HMAC_SECRET: val() }, { defaultFile: NOFILE(d) }), (e) => e.code === "missing");
  assert.throws(() => resolveMasterSecret({ DESK_HMAC_MASTER_FILE: NOFILE(d), RELEASEDESK_INTAKE_HMAC_SECRET: val() }, { defaultFile: NOFILE(d) }), (e) => e.code === "missing");
  rmSync(d, { recursive: true });
});

test("group or world readable files are refused, and an unsafe default file does not fall back to the environment", () => {
  const d = scratch(); const a = val();
  for (const mode of [0o640, 0o644, 0o604, 0o660, 0o777, 0o620]) {
    const f = put(d, `m${mode.toString(8)}`, a, mode);
    assert.throws(() => readSecretFile(f), (e) => e.code === "mode" && !e.message.includes(a), `mode ${mode.toString(8)}`);
    assert.throws(() => resolveMasterSecret({ RELEASEDESK_INTAKE_HMAC_SECRET: val() }, { defaultFile: f }), (e) => e.code === "mode");
  }
  assert.equal(readSecretFile(put(d, "ok", a, 0o600)), a);
  assert.equal(readSecretFile(put(d, "ro", a, 0o400)), a);
  rmSync(d, { recursive: true });
});

test("symlinks, directories, wrong owner and short values are refused; no message carries the value", () => {
  const d = scratch(); const a = val();
  const real = put(d, "real", a);
  symlinkSync(real, join(d, "link"));
  assert.throws(() => readSecretFile(join(d, "link")), (e) => e.code === "symlink");
  mkdirSync(join(d, "dir"));
  assert.throws(() => readSecretFile(join(d, "dir")), (e) => ["type", "unreadable"].includes(e.code));
  if (typeof process.getuid === "function") assert.throws(() => readSecretFile(real, { uid: process.getuid() + 1 }), (e) => e.code === "owner" && !e.message.includes(a));
  const short = put(d, "short", "tooshort");
  assert.throws(() => readSecretFile(short), (e) => e.code === "short" && !e.message.includes("tooshort"));
  rmSync(d, { recursive: true });
});

test("shredFile overwrites and removes the file; a missing file is a no-op", () => {
  const d = scratch(); const f = put(d, "old", val());
  const seen = []; assert.equal(shredFile(f, (n) => { seen.push(n); return Buffer.alloc(n, 0x41); }), true);
  assert.deepEqual(seen, [64]); assert.equal(existsSync(f), false);
  assert.equal(shredFile(f, (n) => Buffer.alloc(n)), false);
  rmSync(d, { recursive: true });
});

test("publisher signs with the file secret and falls back to env; a bad file stops it", async () => {
  const d = scratch(); const a = val(), b = val(); const f = put(d, "lead-hmac", a);
  const sigOf = async (env, secretOpts) => {
    let seen; const fetchImpl = async (_u, init) => { seen = init.headers["X-Intake-Signature"]; return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
    await publish(buildPayload([]), { url: "https://intake.vishalmathur.org", env, fetchImpl, secretOpts }); return seen;
  };
  const viaFile = await sigOf({}, { defaultFile: f });
  const viaEnvSameValue = await sigOf({ RELEASEDESK_INTAKE_HMAC_SECRET: a }, { defaultFile: NOFILE(d) });
  assert.equal(viaFile.length, 64); assert.equal(viaFile.length, viaEnvSameValue.length);
  assert.notEqual(await sigOf({ RELEASEDESK_INTAKE_HMAC_SECRET: b }, { defaultFile: NOFILE(d) }), viaFile, "a different secret signs differently");
  chmodSync(f, 0o644);
  await assert.rejects(sigOf({ RELEASEDESK_INTAKE_HMAC_SECRET: b }, { defaultFile: f }), /mode 600/);
  rmSync(d, { recursive: true });
});

test(".gitignore keeps secret files out of git", async () => {
  const { execFileSync } = await import("node:child_process");
  const root = join(import.meta.dirname, "..", "..", "..");
  for (const path of ["lead-hmac", "lead-hmac.bak", ".lead-hmac.123.abcdef.tmp", "intake-hmac-master", "intake-hmac-master.old", ".releasedesk/lead-hmac"]) {
    let ignored = true;
    try { execFileSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: root, stdio: "ignore" }); } catch { ignored = false; }
    assert.ok(ignored, `${path} must be gitignored`);
  }
  assert.ok(readFileSync(join(root, ".gitignore"), "utf8").includes("lead-hmac"));
});
