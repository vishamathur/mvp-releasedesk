#!/usr/bin/env node
// Box-side helper for the desk outbox. It holds NO credential of its own: it commits a small JSON request file to the
// `desk-publish` branch with whatever git access the box already has, and the desk-sign-publish workflow does the rest
// (it authenticates to the site with its GitHub OIDC token). Latency is about one to two minutes end to end.
//
//   node apps/intake-cloudflare/scripts/desk-outbox.mjs summary [--state-dir DIR] [--no-wait] [--timeout SEC]
//   echo '{...}' | node apps/intake-cloudflare/scripts/desk-outbox.mjs post lead-update|finance-estimate [--no-wait]
//
// Only `summary` (stages and counts) may go through a PUBLIC repository. lead-update and finance-estimate carry
// customer-derived text, so the helper refuses them unless the repository is private (see docs/ops/desk-signing.md).
// Env: DESK_OUTBOX_REMOTE (git URL, default https://github.com/vishamathur/mvp-releasedesk.git),
//      DESK_OUTBOX_WORKDIR (dedicated clone, default /workspace/releasedesk-state/desk-outbox-repo).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { BRANCH, KINDS, OUTBOX_DIR, OUTBOX_SCHEMA, RESULTS_DIR, NAME_RE, parseOutbox } from "./lib/desk-outbox.mjs";
import { buildPayload, readStates, readCustomerDirectory, readLogTimelines, readUsageRollups } from "./desk-summary-publish.mjs";

export const DEFAULT_REMOTE = "https://github.com/vishamathur/mvp-releasedesk.git";
export const DEFAULT_WORKDIR = "/workspace/releasedesk-state/desk-outbox-repo";
const IDENTITY = ["-c", "user.name=Release Desk Lead", "-c", "user.email=release-desk-lead@users.noreply.github.com"];

export const gitRun = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** true only when GitHub says the repository is not visible without authentication (404). Anything unclear counts as public. */
export async function repoIsPrivate(remote, fetchImpl = fetch) {
  const m = /github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?\/?$/.exec(remote);
  if (!m) return false;
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${m[1]}`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "releasedesk-desk-outbox" }, signal: AbortSignal.timeout(10000) });
    return res.status === 404;
  } catch { return false; }
}

export function prepareWorkdir({ workDir, remote, run = gitRun }) {
  if (!existsSync(join(workDir, ".git"))) { mkdirSync(dirname(workDir), { recursive: true }); run(["clone", "--quiet", "--origin", "origin", remote, workDir]); }
  run(["fetch", "--quiet", "origin"], workDir);
  let has = true;
  try { run(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${BRANCH}`], workDir); } catch { has = false; }
  // The clone is dedicated to this helper: its local branch always mirrors the remote one.
  run(["checkout", "--quiet", "-B", BRANCH, has ? `origin/${BRANCH}` : "origin/HEAD"], workDir);
}

export const newId = (now = new Date()) => `${now.toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;

/** Validates, commits and pushes (never force) one outbox request. Returns { name, id }. */
export async function enqueue({ kind, payload, workDir = DEFAULT_WORKDIR, remote = DEFAULT_REMOTE, run = gitRun, repoPrivate, fetchImpl = fetch, id = newId() }) {
  if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) throw new Error("unknown kind");
  const priv = repoPrivate ?? await repoIsPrivate(remote, fetchImpl);
  const name = `${kind}-${id}.json`;
  const text = JSON.stringify({ v: 1, schema: OUTBOX_SCHEMA, kind, id, payload }, null, 2) + "\n";
  const parsed = parseOutbox(name, text, { repoPrivate: priv });
  if (!parsed.ok) throw new Error(`outbox request refused: ${parsed.error}${parsed.error === "private_repo_required" ? " (this repository is public; use a private repository for this kind)" : ""}`);
  prepareWorkdir({ workDir, remote, run });
  mkdirSync(join(workDir, OUTBOX_DIR), { recursive: true });
  writeFileSync(join(workDir, OUTBOX_DIR, name), text);
  run(["add", "--", `${OUTBOX_DIR}/${name}`], workDir);
  run([...IDENTITY, "commit", "--quiet", "-m", `desk outbox: ${kind} ${id}`], workDir);
  try { run(["push", "--quiet", "origin", BRANCH], workDir); }
  catch {
    // Someone else (the workflow's results commit) moved the branch: merge, never rebase or force.
    run(["fetch", "--quiet", "origin", BRANCH], workDir);
    run([...IDENTITY, "merge", "--quiet", "--no-edit", `origin/${BRANCH}`], workDir);
    run(["push", "--quiet", "origin", BRANCH], workDir);
  }
  return { name, id };
}

/** Polls the branch for desk/results/<name>. Returns the parsed result or null on timeout. */
export async function waitResult({ name, workDir = DEFAULT_WORKDIR, run = gitRun, timeoutMs = 300000, pollMs = 10000, sleep = sleepMs }) {
  if (!NAME_RE.test(name)) throw new Error("bad name");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      run(["fetch", "--quiet", "origin", BRANCH], workDir);
      return JSON.parse(run(["show", `origin/${BRANCH}:${RESULTS_DIR}/${name}`], workDir));
    } catch { /* not there yet */ }
    if (Date.now() + pollMs > deadline) return null;
    await sleep(pollMs);
  }
}

async function main(argv) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const cmd = argv[0];
  const opts = { workDir: process.env.DESK_OUTBOX_WORKDIR || DEFAULT_WORKDIR, remote: process.env.DESK_OUTBOX_REMOTE || DEFAULT_REMOTE };
  let kind, payload;
  if (cmd === "summary") {
    kind = "desk-summary";
    payload = buildPayload(readStates(arg("--state-dir", process.env.RELEASEDESK_STATE_DIR || "/workspace/releasedesk-state")), Date.now(), readCustomerDirectory(arg("--customer-directory", undefined)), readLogTimelines(arg("--log-dir", undefined)), readUsageRollups(arg("--log-dir", undefined)));
  } else if (cmd === "post" && argv[1] && !argv[1].startsWith("--")) {
    kind = argv[1];
    payload = JSON.parse(readFileSync(0, "utf8"));
  } else { console.error("usage: desk-outbox.mjs summary [--state-dir DIR] | post <lead-update|finance-estimate>  [--no-wait] [--timeout SEC]"); process.exitCode = 2; return; }
  const { name } = await enqueue({ kind, payload, ...opts });
  if (argv.includes("--no-wait")) { console.log(JSON.stringify({ queued: name })); return; }
  const r = await waitResult({ name, workDir: opts.workDir, timeoutMs: Number(arg("--timeout", "300")) * 1000 });
  if (!r) { console.log(JSON.stringify({ queued: name, published: null, note: "no result yet; the workflow may still be running" })); process.exitCode = 3; return; }
  console.log(JSON.stringify({ queued: name, published: r.ok, httpStatus: r.httpStatus, error: r.error, ...(r.response ? { response: r.response } : {}) }));
  if (!r.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`desk-outbox: ${String(e?.message ?? e).slice(0, 300)}`); process.exitCode = 1; });
}
