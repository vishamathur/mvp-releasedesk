#!/usr/bin/env node
// Box-side publisher for the public Release Desk summary (desk-summary.v1).
//
//   node apps/intake-cloudflare/scripts/desk-summary-publish.mjs --dry-run [--state-dir DIR]
//   node apps/intake-cloudflare/scripts/desk-summary-publish.mjs --publish [--state-dir DIR] [--url https://intake.vishalmathur.org]
//
// Reads Release Desk request state files (REQ-*.json), keeps ONLY allowlisted facts (type, stage, status, days in stage,
// open release-blocker count, and the customer's legal or display name when it passes the strict name rule), replaces
// request ids with opaque "Request N" labels, validates with the same function the
// site uses, then signs with the "desk-summary" purpose key and POSTs to /api/desk-update.php.
// --dry-run prints the exact payload and the public view; it reads no secret and makes no network call.
//
// Signing master key (only for --publish; never printed, never logged):
//   DESK_HMAC_MASTER_FILE  path to a file holding the intake site master secret (same value as the LEAD_HMAC_SECRET Pages secret)
//   or RELEASEDESK_INTAKE_HMAC_SECRET in the environment.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";
import { DESK_SCHEMA, DESK_STAGES, DESK_MAX_REQUESTS, DESK_MAX_DAYS, DESK_MAX_BLOCKERS, deskValidate, deskView, deskCustomerOk } from "../src/worker.mjs";

export const STATE_FILE_RE = /^REQ-(?:\d{4}-\d{4}|\d{8}-\d{6}|FDE-\d{8}-[0-9a-f]{12})\.json$/;
const TERMINAL = { done: "done", rejected: "rejected", cancelled: "rejected", canceled: "rejected", withdrawn: "rejected" };
const STATUS_MAP = {
  done: "done", rejected: "rejected", cancelled: "rejected", canceled: "rejected", withdrawn: "rejected", blocked: "blocked",
  "ready-for-human": "waiting-on-gate", "waiting-human": "waiting-on-gate", "awaiting-human": "waiting-on-gate", "waiting-on-gate": "waiting-on-gate",
  "waiting-requestor": "waiting-on-requester", "waiting-requester": "waiting-on-requester", "waiting-customer": "waiting-on-requester",
};
const PID_MAP = { "PID-ER": "ER", "PID-NC": "NC" };
const own = (o, k) => o !== null && typeof o === "object" && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k);
const get = (o, k) => (own(o, k) ? o[k] : undefined);
/** Only a string that is exactly one of the allowlisted values passes; anything else becomes the fallback. */
const pick = (v, map, fallback) => (typeof v === "string" && Object.prototype.hasOwnProperty.call(map, v) ? map[v] : fallback);
const stageOf = (v) => (typeof v === "string" && DESK_STAGES.includes(v) && v !== "other" ? v : null);
const timeOf = (v) => { if (typeof v !== "string" || v.length > 40) return NaN; const t = Date.parse(v); return Number.isFinite(t) ? t : NaN; };
const intIn = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);

function transitionsOf(state) {
  const t = get(state, "transitions");
  if (!Array.isArray(t)) return [];
  return t.map((x) => ({ to: stageOf(get(x, "toStage") ?? get(x, "to")), from: stageOf(get(x, "fromStage") ?? get(x, "from")), at: timeOf(get(x, "at")) }))
    .filter((x) => Number.isFinite(x.at)).sort((a, b) => a.at - b.at);
}

/** Current public stage: terminal status wins, then the latest dated transition, then currentStage, then stage. */
export function publicStage(state, trans = transitionsOf(state)) {
  const term = pick(get(state, "status"), TERMINAL, null);
  if (term) return term;
  for (let i = trans.length - 1; i >= 0; i--) if (trans[i].to) return trans[i].to;
  return stageOf(get(state, "currentStage")) ?? stageOf(get(state, "stage")) ?? "other";
}

/** Whole days since the request entered `stage` (start of the trailing run of transitions into it). null when unknown. */
export function daysInStage(stage, trans, openedAtMs, nowMs) {
  let entered = NaN;
  for (let i = trans.length - 1; i >= 0; i--) {
    if (trans[i].to === stage) { entered = trans[i].at; if (trans[i].from !== stage) break; } else if (Number.isFinite(entered)) break;
  }
  if (!Number.isFinite(entered) && stage === "intake") entered = openedAtMs;
  if (!Number.isFinite(entered) || entered > nowMs) return null;
  return Math.min(DESK_MAX_DAYS, Math.floor((nowMs - entered) / 86400000));
}

/** Counted open release blockers: an integer from the latest test-gate record, else the length of openSecurityBlockers. Never the text. */
export function openBlockers(state) {
  const tg = get(state, "testGate");
  for (const k of ["securityOpenBlockers", "securityCountedBlockers", "securityBlockers"]) {
    const n = intIn(get(tg, k), DESK_MAX_BLOCKERS);
    if (n !== null) return n;
  }
  const list = get(state, "openSecurityBlockers");
  if (Array.isArray(list)) return Math.min(list.length, DESK_MAX_BLOCKERS);
  return null;
}

export const DEFAULT_CUSTOMER_DIRECTORY = "/workspace/releasedesk-state/customer-directory.public.json";

/** customerId -> display name, from the public customer directory ({ customers: [{ customerId, name }] }). Missing or bad file: empty. */
export function readCustomerDirectory(file = process.env.DESK_CUSTOMER_DIRECTORY_FILE || DEFAULT_CUSTOMER_DIRECTORY) {
  const out = Object.create(null);
  try {
    const list = get(JSON.parse(readFileSync(file, "utf8")), "customers");
    if (Array.isArray(list)) for (const c of list) { const id = get(c, "customerId"), name = get(c, "name"); if (typeof id === "string" && deskCustomerOk(name)) out[id] = name; }
  } catch { /* no directory: names come from the state file only */ }
  return out;
}

/** The customer's legal or display name, or null. State name, then legalName, then the directory by customerId. Only a value that passes the public name rule survives. */
export function customerName(state, directory = {}) {
  const c = get(state, "customer");
  const id = get(c, "customerId");
  const cands = [get(c, "name"), get(c, "legalName"), typeof id === "string" && Object.prototype.hasOwnProperty.call(directory, id) ? directory[id] : undefined];
  for (const v of cands) { const t = typeof v === "string" ? v.trim() : v; if (deskCustomerOk(t)) return t; }
  return null;
}

/**
 * states: [{ file, state }] parsed state files. Builds rows ONLY from allowlisted facts; nothing is copied through.
 * Rows are ordered by openedAt (then file name) and labelled "Request 1..N"; request ids never leave this function.
 */
export function sanitizeStates(states, nowMs = Date.now(), directory = {}) {
  const rows = [];
  for (const { file, state } of states) {
    if (typeof file !== "string" || !STATE_FILE_RE.test(file)) continue;
    if (state === null || typeof state !== "object" || Array.isArray(state)) continue;
    const type = pick(get(state, "pid"), PID_MAP, null);
    if (!type) continue;
    const trans = transitionsOf(state);
    const stage = publicStage(state, trans);
    const status = pick(get(state, "status"), STATUS_MAP, "in-progress");
    const openedAt = timeOf(get(state, "openedAt"));
    rows.push({ sortAt: Number.isFinite(openedAt) ? openedAt : Number.MAX_SAFE_INTEGER, sortKey: file,
      row: { type, stage, status, daysInStage: daysInStage(stage, trans, openedAt, nowMs), openBlockers: openBlockers(state), customer: customerName(state, directory) } });
  }
  rows.sort((a, b) => a.sortAt - b.sortAt || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  return rows.slice(-DESK_MAX_REQUESTS).map((r, i) => {
    const { customer, ...rest } = r.row;
    return { label: `Request ${i + 1}`, ...rest, ...(customer ? { customer } : {}) };
  });
}

export function buildPayload(states, nowMs = Date.now(), directory = {}) {
  const generatedAt = new Date(Math.floor(nowMs / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const payload = { v: 1, schema: DESK_SCHEMA, generatedAt, requests: sanitizeStates(states, nowMs, directory) };
  const [errors, norm] = deskValidate(payload, Math.floor(nowMs / 1000));
  if (errors.length) throw new Error(`payload failed validation: ${errors.slice(0, 5).join(", ")}`);
  return norm;
}

export function readStates(dir) {
  const out = [];
  for (const file of readdirSync(dir).filter((f) => STATE_FILE_RE.test(f)).sort()) {
    try { out.push({ file, state: JSON.parse(readFileSync(join(dir, file), "utf8")) }); } catch { /* unreadable file: skipped, never echoed */ }
  }
  return out;
}

/** X-Intake-Signature = hex HMAC-SHA256(k, "desk-summary.v1." + ts + "." + rawBody), k = HMAC-SHA256(master, "releasedesk-intake/desk-summary/v1"). */
export function signDesk(master, ts, raw) {
  const k = createHmac("sha256", master).update("releasedesk-intake/desk-summary/v1").digest();
  return createHmac("sha256", k).update(`desk-summary.v1.${ts}.${raw}`).digest("hex");
}

function loadMaster(env = process.env) {
  let v = "";
  if (env.DESK_HMAC_MASTER_FILE) v = readFileSync(env.DESK_HMAC_MASTER_FILE, "utf8").trim();
  else if (env.RELEASEDESK_INTAKE_HMAC_SECRET) v = String(env.RELEASEDESK_INTAKE_HMAC_SECRET).trim();
  if (Buffer.byteLength(v) < 32) throw new Error("signing key missing: set DESK_HMAC_MASTER_FILE or RELEASEDESK_INTAKE_HMAC_SECRET");
  return v;
}

export async function publish(payload, { url, env = process.env, fetchImpl = fetch } = {}) {
  const base = new URL(url);
  if (base.protocol !== "https:" && base.hostname !== "localhost" && base.hostname !== "127.0.0.1") throw new Error("publish URL must be https");
  const raw = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = signDesk(loadMaster(env), ts, raw);
  const res = await fetchImpl(new URL("/api/desk-update.php", base).toString(), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    // Cloudflare answers 1010 to the default runtime user agent, so send a plain curl-style one.
    headers: { "Content-Type": "application/json", "User-Agent": "curl/8 releasedesk-desk-publisher", "X-Intake-Timestamp": ts, "X-Intake-Signature": sig },
    body: raw,
  });
  let body = null; try { body = await res.json(); } catch { body = null; }
  return { status: res.status, ok: body?.ok === true, error: typeof body?.error === "string" ? body.error.slice(0, 40) : null };
}

async function main(argv) {
  const arg = (name, d) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const dir = arg("--state-dir", process.env.RELEASEDESK_STATE_DIR || "/workspace/releasedesk-state");
  const payload = buildPayload(readStates(dir), Date.now(), readCustomerDirectory(arg("--customer-directory", undefined)));
  if (argv.includes("--publish")) {
    const r = await publish(payload, { url: arg("--url", "https://intake.vishalmathur.org") });
    console.log(JSON.stringify({ published: r.ok, httpStatus: r.status, error: r.error, requests: payload.requests.length, generatedAt: payload.generatedAt }));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify({ dryRun: true, payload, publicView: deskView(payload) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`desk-summary-publish: ${String(e?.message ?? e).slice(0, 200)}`); process.exitCode = 1; });
}
