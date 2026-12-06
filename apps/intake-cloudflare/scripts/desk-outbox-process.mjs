#!/usr/bin/env node
// Runs inside the desk-sign-publish workflow only. Two steps, both value-free in their output:
//   process  read desk/outbox/*.json (data from the desk-publish branch, never executed), validate, request this job's GitHub OIDC
//            token, POST each request to the intake site with Authorization: Bearer, and hand the results to the next job.
//   record   write desk/results/<name> for each result (no secrets, contents:write job).
// Env (process): DESK_OUTBOX_DIR, DESK_RESULTS_DIR, REPO_PRIVATE ("true" only for a private repository), GITHUB_OUTPUT,
//                ACTIONS_ID_TOKEN_REQUEST_URL / ACTIONS_ID_TOKEN_REQUEST_TOKEN (provided by `permissions: id-token: write`).
// Env (record):  RESULTS_JSON, DESK_BRANCH_DIR (checkout of desk-publish).
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_FILE_BYTES, NAME_RE, RESULTS_DIR, checkResultRecord, processOutbox, requestOidcToken } from "./lib/desk-outbox.mjs";

/** Regular files only (lstat: a symlink is never followed), size-capped before reading. */
export function readOutbox(dir) {
  if (!existsSync(dir)) return [];
  if (lstatSync(dir).isSymbolicLink() || lstatSync(dirname(dir)).isSymbolicLink()) return []; // a symlinked outbox directory is never followed
  const files = [];
  for (const name of readdirSync(dir).sort()) {
    if (!NAME_RE.test(name)) continue;
    const st = lstatSync(join(dir, name));
    if (!st.isFile() || st.isSymbolicLink()) { files.push({ name, text: null }); continue; }
    files.push({ name, text: st.size > MAX_FILE_BYTES ? null : readFileSync(join(dir, name), "utf8") });
  }
  return files;
}

export async function runProcess(env = process.env, { fetchImpl = fetch, log = console.log } = {}) {
  const files = readOutbox(env.DESK_OUTBOX_DIR ?? "desk/outbox");
  const done = new Set(existsSync(env.DESK_RESULTS_DIR ?? "") ? readdirSync(env.DESK_RESULTS_DIR).filter((n) => NAME_RE.test(n)) : []);
  const pending = files.filter((f) => !done.has(f.name));
  const setOutput = (v) => { if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `results=${v}\n`); };
  if (!pending.length) { log("desk-outbox: nothing pending"); setOutput(""); return 0; }
  const token = await requestOidcToken(env, { fetchImpl });
  log(`::add-mask::${token}`);
  const results = await processOutbox({ files, done, token, repoPrivate: env.REPO_PRIVATE === "true", fetchImpl });
  for (const { name, result } of results) log(`desk-outbox: ${name} http=${result.httpStatus} ok=${result.ok}${result.error ? ` error=${result.error}` : ""}`);
  setOutput(JSON.stringify(results));
  return results.every((r) => r.result.ok) ? 0 : 1;
}

/** true for any symlink, including a dangling one (existsSync follows links and would say false). */
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

export function runRecord(env = process.env, log = console.log) {
  if (!env.RESULTS_JSON) { log("desk-outbox: no results to record"); return 0; }
  let results;
  try { results = JSON.parse(env.RESULTS_JSON); } catch { throw new Error("results are not JSON"); }
  if (!Array.isArray(results)) throw new Error("results are not a list");
  const dir = join(env.DESK_BRANCH_DIR ?? ".", RESULTS_DIR);
  if (isLink(dir) || isLink(join(env.DESK_BRANCH_DIR ?? ".", "desk"))) throw new Error("results directory is a symlink");
  mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const r of results) {
    if (!r || !checkResultRecord(r.name, r.result)) { log("desk-outbox: skipped an invalid result"); continue; }
    if (isLink(join(dir, r.name)) || existsSync(join(dir, r.name))) { log("desk-outbox: result already recorded, skipped"); continue; }
    writeFileSync(join(dir, r.name), JSON.stringify(r.result, null, 2) + "\n");
    n++;
  }
  log(`desk-outbox: recorded ${n} result(s)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  try {
    process.exitCode = cmd === "process" ? await runProcess() : cmd === "record" ? runRecord() : (console.error("usage: desk-outbox-process.mjs process|record"), 2);
  } catch (e) { console.error(`desk-outbox: ${String(e?.message ?? e).slice(0, 200)}`); process.exitCode = 1; }
}
