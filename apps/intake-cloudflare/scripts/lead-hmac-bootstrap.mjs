#!/usr/bin/env node
// Rotates the intake master secret without ever showing it.
//
//   npm run lead-hmac:bootstrap              # does the rotation (needs CLOUDFLARE_API_TOKEN)
//   npm run lead-hmac:bootstrap -- --dry-run # prints the plan; no key, no network, no files
//
// What it does, in this order:
//   1. Needs CLOUDFLARE_API_TOKEN (Pages edit). If it is unset it prints a clear message, exits 0 and changes nothing.
//      Account id: CLOUDFLARE_ACCOUNT_ID, else the token's only account.
//   2. Reads the Pages project (preflight; nothing is written yet).
//   3. Generates 48 random bytes (crypto.randomBytes, hex) into a temp file in the target directory (mode 600, dir 700).
//   4. Reads that file in-process and PATCHes it as the production env var LEAD_HMAC_SECRET (type secret_text) of the
//      Pages project. The value is never on argv, never on stdout/stderr, and is scrubbed from any error text.
//   5. Atomically renames the temp file to the default path. This happens right after the Pages write succeeds, because
//      Pages secrets are write-only: from that point the file is the only copy of the live value.
//   6. Triggers a redeploy of the current production deployment (retry) and waits for it. Env var changes only reach a
//      deployment when a new one is made.
//   7. Only after the redeploy succeeded, shreds the old /home/box/.releasedesk/intake-hmac-master.
// Whoever else holds the old value (for example the host secrets store that injects it for Lead) must be updated to the
// new file's contents: until then their signed calls get 401.
import { randomBytes, createHash } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_SECRET_FILE, readSecretFile, shredFile } from "./lib/hmac-secret.mjs";

export const DEFAULT_OLD_FILE = "/home/box/.releasedesk/intake-hmac-master";
export const PROJECT = "vishalmathur-intake";
export const SECRET_BYTES = 48;
const API = "https://api.cloudflare.com/client/v4";

export class BootstrapError extends Error {
  constructor(message, state = {}) { super(message); this.name = "BootstrapError"; this.state = state; }
}

const sha8 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 8);
const scrub = (text, secret) => (secret ? String(text).split(secret).join("[redacted]") : String(text));

/**
 * @returns {Promise<object>} a value-free result: { changed, ... }. Throws BootstrapError (with .state) on a failure after
 * which something may have changed; a failure before any change leaves state.changed false.
 */
export async function bootstrap({
  env = process.env, fetchImpl = fetch, defaultFile = DEFAULT_SECRET_FILE, oldFile = DEFAULT_OLD_FILE, project = PROJECT,
  randomBytesImpl = randomBytes, pollMs = 3000, maxPolls = 40, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), dryRun = false,
} = {}) {
  const token = String(env.CLOUDFLARE_API_TOKEN ?? "").trim();
  if (dryRun) {
    return { changed: false, dryRun: true, plan: [
      "preflight: read the Pages project", `generate ${SECRET_BYTES} random bytes into a mode 600 temp file next to ${defaultFile}`,
      `PATCH production env var LEAD_HMAC_SECRET (secret_text) on Pages project ${project}`, `rename the temp file to ${defaultFile}`,
      "retry the current production deployment and wait for success", `shred ${oldFile} after the redeploy succeeds`,
    ], tokenPresent: token !== "" };
  }
  if (!token) {
    return { changed: false, skipped: true, reason: "CLOUDFLARE_API_TOKEN is not set. Nothing was changed. Set a Cloudflare API token with Pages edit access and run again." };
  }

  let secret = "";
  const state = { changed: false };
  const cf = async (method, path, body) => {
    let res;
    try {
      res = await fetchImpl(API + path, { method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new BootstrapError(scrub(`Cloudflare ${method} ${path}: network error ${e?.message ?? e}`, secret).slice(0, 240), { ...state });
    }
    let json = null; try { json = await res.json(); } catch { json = null; }
    if (!res.ok || json?.success === false) {
      const errs = Array.isArray(json?.errors) ? json.errors.map((x) => `${x?.code ?? ""} ${x?.message ?? ""}`.trim()).join("; ") : "";
      throw new BootstrapError(scrub(`Cloudflare ${method} ${path}: HTTP ${res.status} ${errs}`, secret).slice(0, 240), { ...state });
    }
    return json;
  };

  // 1-2. Account and preflight. Nothing is written yet.
  let accountId = String(env.CLOUDFLARE_ACCOUNT_ID ?? "").trim();
  if (!accountId) {
    const accts = (await cf("GET", "/accounts")).result ?? [];
    if (accts.length !== 1) throw new BootstrapError(`the token sees ${accts.length} accounts; set CLOUDFLARE_ACCOUNT_ID`, state);
    accountId = accts[0].id;
  }
  const projPath = `/accounts/${accountId}/pages/projects/${project}`;
  const proj = (await cf("GET", projPath)).result ?? {};
  const namesBefore = Object.keys(proj.deployment_configs?.production?.env_vars ?? {}).sort();
  const deploymentId = proj.canonical_deployment?.id ?? proj.latest_deployment?.id ?? "";
  if (!deploymentId) throw new BootstrapError("the Pages project has no production deployment to redeploy; nothing was changed", state);

  // 3. Generate into a temp file beside the target (same filesystem, so the final rename is atomic).
  const dir = dirname(defaultFile);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if ((fs.statSync(dir).mode & 0o022) !== 0) throw new BootstrapError(`${dir} is group or world writable; refusing`, state);
  const tmp = join(dir, `.lead-hmac.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = fs.openSync(tmp, "wx", 0o600);
  try { fs.writeSync(fd, randomBytesImpl(SECRET_BYTES).toString("hex")); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.chmodSync(tmp, 0o600);
  const dropTemp = () => { try { shredFile(tmp, (n) => randomBytes(n)); } catch { try { fs.unlinkSync(tmp); } catch { /* gone */ } } };

  try {
    // 4. Read the file in-process and write it to Pages.
    secret = readSecretFile(tmp);
    const patched = await cf("PATCH", projPath, { deployment_configs: { production: { env_vars: { LEAD_HMAC_SECRET: { type: "secret_text", value: secret } } } } });
    state.changed = true; state.pagesSecretSet = true;
    const after = patched.result?.deployment_configs?.production?.env_vars ?? {};
    const warnings = [];
    if (after.LEAD_HMAC_SECRET?.type !== "secret_text") warnings.push("Pages did not report LEAD_HMAC_SECRET as secret_text");
    if (JSON.stringify(Object.keys(after).sort()) !== JSON.stringify(namesBefore)) warnings.push("the production variable names changed unexpectedly; check the project settings");

    // 5. The Pages secret is write-only, so the file is now the only copy of the live value: move it into place at once.
    fs.renameSync(tmp, defaultFile); fs.chmodSync(defaultFile, 0o600);
    state.file = defaultFile; state.length = secret.length; state.sha8 = sha8(secret);

    // 6. Redeploy the current production deployment and wait.
    let redeploy = { ok: false };
    try {
      const retried = (await cf("POST", `${projPath}/deployments/${deploymentId}/retry`)).result ?? {};
      const newId = retried.id ?? "";
      let stage = retried.latest_stage;
      for (let i = 0; newId && i < maxPolls && !(stage?.name === "deploy" && (stage.status === "success" || stage.status === "failure")); i++) {
        await sleep(pollMs);
        stage = (await cf("GET", `${projPath}/deployments/${newId}`)).result?.latest_stage;
      }
      redeploy = { ok: stage?.name === "deploy" && stage.status === "success", id: newId, stage: stage?.name ?? null, status: stage?.status ?? null, url: retried.url ?? null };
    } catch (e) {
      redeploy = { ok: false, error: scrub(e?.message ?? e, secret).slice(0, 240) };
    }
    state.redeploy = redeploy;

    // 7. Only a successful redeploy retires the old file.
    let oldFileShredded = false;
    if (redeploy.ok && oldFile && oldFile !== defaultFile) oldFileShredded = shredFile(oldFile, (n) => randomBytes(n));
    if (!redeploy.ok) warnings.push("redeploy did not succeed: make a new production deployment (for example with the cloudflare-pages-deploy-via-connector skill) before relying on the new secret; the old file was kept");
    return { changed: true, pagesSecretSet: true, file: defaultFile, length: state.length, sha8: state.sha8, redeploy, oldFileShredded, warnings };
  } catch (e) {
    if (e instanceof BootstrapError) { e.state = { ...state, ...e.state }; throw e; }
    throw new BootstrapError(scrub(e?.message ?? e, secret).slice(0, 240), state);
  } finally {
    dropTemp();
  }
}

async function main(argv) {
  const dryRun = argv.includes("--dry-run");
  try {
    const r = await bootstrap({ dryRun });
    console.log(JSON.stringify(r, null, 2));
    if (r.changed && (!r.redeploy?.ok || r.warnings?.length)) process.exitCode = 2;
  } catch (e) {
    console.error(`lead-hmac-bootstrap: ${String(e?.message ?? e).slice(0, 240)}`);
    console.error(JSON.stringify({ changed: Boolean(e?.state?.changed), file: e?.state?.file ?? null }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
