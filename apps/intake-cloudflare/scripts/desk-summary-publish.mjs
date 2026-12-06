#!/usr/bin/env node
// Box-side publisher for the public Release Desk summary (desk-summary.v1).
//
//   node apps/intake-cloudflare/scripts/desk-summary-publish.mjs --dry-run [--state-dir DIR]
//   node apps/intake-cloudflare/scripts/desk-summary-publish.mjs --publish [--state-dir DIR] [--url https://intake.vishalmathur.org]
//
// Reads Release Desk request state files (REQ-*.json), keeps ONLY allowlisted facts (type, stage, status, days in stage,
// open release-blocker count, the customer's legal or display name when it passes the strict name rule, and a compact
// timeline derived from the audit log in /workspace/releasedesk-log: distinct handovers, gate decisions, merges, deploys, anomaly count), replaces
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
import { DESK_SCHEMA, DESK_STAGES, DESK_MAX_REQUESTS, DESK_MAX_DAYS, DESK_MAX_BLOCKERS, deskValidate, deskView, deskCustomerOk, DESK_SPECIALISTS, DESK_BOTS, DESK_HOP_KINDS, DESK_GATES, DESK_TL_MAX } from "../src/worker.mjs";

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


// ---------------------------------------------------------------- audit-log timeline (public-safe)
export const DEFAULT_LOG_DIR = "/workspace/releasedesk-log";
export const LOG_FILE_RE = /^(REQ-(?:\d{4}-\d{4}|\d{8}-\d{6}|FDE-\d{8}-[0-9a-f]{12}))\.jsonl$/;
export const DESK_BODY_BUDGET = 15000; // the site caps a publish at 16384 bytes
const BOT_ALIASES = { vishal: "human", "vishal mathur": "human", human: "human", owner: "human" };
const botOf = (v) => {
  if (typeof v !== "string") return "other";
  const k = v.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(BOT_ALIASES, k)) return BOT_ALIASES[k];
  return DESK_BOTS.includes(k) && k !== "other" && k !== "human" ? k : "other";
};
/** Log kinds vary ("consult return", "stage-handoff (finance re-ask)"): the base word decides, the parenthesis never matters. */
const baseKind = (k) => (typeof k === "string" ? k.split(" (")[0].trim().toLowerCase().replace(/\s+/g, "-") : "");
/** Minute-precision UTC "YYYY-MM-DDTHH:MMZ" from an IST or UTC stamp; null when absent or approximate. */
function atOf(d) {
  for (const key of ["at", "timestampIST", "timestamp", "loggedAt"]) {
    let v = get(d, key);
    if (typeof v !== "string") continue;
    v = v.trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)) continue;
    const t = Date.parse(v.replace(/T(\d{2}:\d{2})(Z|[+-])/, "T$1:00$2"));
    if (Number.isFinite(t)) return new Date(Math.floor(t / 60000) * 60000).toISOString().replace(":00.000Z", "Z");
  }
  return null;
}
const gateOf = (g) => {
  if (typeof g !== "string") return "other";
  const k = g.trim().toLowerCase();
  if (k.includes("+")) return "combined";
  for (const x of ["proposal", "finance-approval", "security-compliance-approval", "release-gate"]) if (k === x || k.startsWith(x + " ")) return k.includes("waiver") ? "other" : x;
  return "other";
};
const decisionOf = (v) => {
  if (typeof v !== "string") return "other";
  const k = v.toLowerCase();
  if (/withdr/.test(k)) return "withdrawn";
  if (/waiv/.test(k)) return "waived";
  if (/reject|not accepted/.test(k)) return "rejected";
  if (/^(approve|approved|yes)\b/.test(k)) return "approved";
  return "other";
};
/** "Vishal" for any decision made by the owner, "rule:<id>" for a recorded rule, else "Other". Never a role, note or free text. */
const deciderOf = (d) => {
  const v = get(d, "decidedBy");
  if (typeof v !== "string") return "Other";
  const m = /rule:([a-z0-9][a-z0-9-]{0,39})/.exec(v);
  if (m) return `rule:${m[1]}`;
  return /vishal/i.test(v) ? "Vishal" : "Other";
};

/**
 * Derives the public timeline from one request's audit-log lines (parsed objects).
 * Later lines with the same seq replace earlier ones; copy-merge receipts are skipped (a real entry that merged a copy keeps its own mergesSeq and counts once); a correction that names
 * earlier entries (resolves / refersToSeq / closesSeq as seq numbers) clears the anomaly flag on those entries.
 * handovers: the distinct hops (from, to, kind, stage) in order of first appearance with an occurrence count.
 */
export function timelineFromLog(lines) {
  const bySeq = new Map();
  lines.forEach((d, i) => { if (d !== null && typeof d === "object" && !Array.isArray(d)) bySeq.set(Number.isInteger(get(d, "seq")) ? get(d, "seq") : -i - 1, d); });
  const entries = [...bySeq.entries()].sort((a, b) => (a[0] < 0 || b[0] < 0 ? 0 : a[0] - b[0])).map((e) => e[1]);
  const resolved = new Set();
  for (const d of entries) {
    if (baseKind(get(d, "kind")) !== "correction") continue;
    for (const key of ["resolves", "refersToSeq", "closesSeq"]) { const v = get(d, key); for (const n of Array.isArray(v) ? v : [v]) if (Number.isInteger(n)) resolved.add(n); }
  }
  const hops = new Map(); let handoverCount = 0, anomalies = 0, rounds = 0; const gates = []; const events = []; const spans = [];
  for (const d of entries) {
    const kind = baseKind(get(d, "kind"));
    if (/copy-merge|receipt/i.test(String(get(d, "kind")))) continue; // receipts only point back (mergesSeq) at the original entry
    const an = get(d, "anomalies");
    if (Array.isArray(an) && an.length > 0 && !resolved.has(get(d, "seq"))) anomalies += 1;
    const at = atOf(d);
    const rr = get(d, "remediationRound"); if (Number.isInteger(rr) && rr >= 0 && rr <= 9) rounds = Math.max(rounds, rr);
    if (kind === "consult" || kind === "consult-return") {
      const f = botOf(get(d, "from")), t = botOf(get(d, "to"));
      if (f === "lead" && DESK_SPECIALISTS.includes(t)) spans.push([t, at, null]);
      else if (t === "lead" && DESK_SPECIALISTS.includes(f)) { const open = spans.find((x) => x[0] === f && x[2] === null && x[1] !== null && at !== null && at >= x[1]); if (open) open[2] = at; }
    }
    if (DESK_HOP_KINDS.includes(kind.toLowerCase()) || DESK_HOP_KINDS.includes(kind)) {
      const k = kind;
      const from = botOf(get(d, "from")), to = botOf(get(d, "to")), stage = stageOf(get(d, "stage"));
      handoverCount += 1;
      const key = [from, to, k, stage].join("|");
      const h = hops.get(key);
      if (h) h[5] += 1; else hops.set(key, [at, from, to, k, stage, 1]);
    } else if (kind === "gate-decision") {
      gates.push([at, gateOf(get(d, "gate")), decisionOf(get(d, "decision")), deciderOf(d)]);
    } else if (kind === "merge" || kind === "merge-fact" || kind === "deploy") {
      const ev = [at, kind === "deploy" ? "deploy" : "merge"];
      if (!events.some((x) => x[0] === ev[0] && x[1] === ev[1])) events.push(ev);
    }
  }
  return {
    handoverCount: Math.min(handoverCount, DESK_TL_MAX.count), handovers: [...hops.values()].slice(0, DESK_TL_MAX.handovers),
    gates: gates.slice(-DESK_TL_MAX.gates), events: events.slice(-DESK_TL_MAX.events), anomalies: Math.min(anomalies, DESK_TL_MAX.anomalies),
    ...(spans.length ? { consults: spans.slice(0, 8) } : {}), remediationRounds: rounds,
  };
}

/** requestId -> timeline for every REQ-*.jsonl in the log directory (probe, usage and no-request files never match). Missing dir: empty. */
export function readLogTimelines(dir = process.env.DESK_LOG_DIR || DEFAULT_LOG_DIR) {
  const out = Object.create(null);
  let names = [];
  try { names = readdirSync(dir).filter((f) => LOG_FILE_RE.test(f)).sort(); } catch { return out; }
  for (const f of names) {
    const lines = [];
    try { for (const ln of readFileSync(join(dir, f), "utf8").split("\n")) { if (!ln.trim()) continue; try { lines.push(JSON.parse(ln)); } catch { /* skip bad line */ } } } catch { continue; }
    out[LOG_FILE_RE.exec(f)[1]] = timelineFromLog(lines);
  }
  return out;
}

/** requestId -> [tokens, micro-USD] from usage-rollup-<id>.json in the log directory (actual figures only). */
export function readUsageRollups(dir = process.env.DESK_LOG_DIR || DEFAULT_LOG_DIR) {
  const out = Object.create(null);
  let names = [];
  try { names = readdirSync(dir).filter((f) => /^usage-rollup-REQ-[A-Za-z0-9-]+\.json$/.test(f)); } catch { return out; }
  for (const f of names) {
    const id = f.slice("usage-rollup-".length, -".json".length);
    if (!LOG_FILE_RE.test(id + ".jsonl")) continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, f), "utf8"));
      const tok = get(j, "actualTokens"), usd = get(j, "actualCostUsd");
      if (Number.isInteger(tok) && tok >= 0 && tok <= 2e9 && typeof usd === "number" && usd >= 0 && usd < 1e4) out[id] = [tok, Math.round(usd * 1e6)];
    } catch { /* skip */ }
  }
  return out;
}

/** Trims timelines (oldest distinct hop of the busiest request first, then oldest gates) until the JSON fits the publish budget. */
export function fitBudget(rows, budget = DESK_BODY_BUDGET, overhead = 400) {
  const size = () => Buffer.byteLength(JSON.stringify(rows)) + overhead;
  while (size() > budget) {
    let best = null;
    for (const r of rows) if (r.timeline && r.timeline.handovers.length > 0 && (!best || r.timeline.handovers.length > best.timeline.handovers.length)) best = r;
    if (best) { best.timeline.handovers.pop(); continue; }
    const g = rows.find((r) => r.timeline && r.timeline.gates.length > 0);
    if (!g) break;
    g.timeline.gates.shift();
  }
  return rows;
}

/**
 * states: [{ file, state }] parsed state files. Builds rows ONLY from allowlisted facts; nothing is copied through.
 * Rows are ordered by openedAt (then file name) and labelled "Request 1..N"; request ids never leave this function.
 */
const usOf = (file, usages) => { const id = file.replace(/\.json$/, ""); return Object.prototype.hasOwnProperty.call(usages, id) ? usages[id] : null; };
const tlOf = (file, timelines) => { const id = file.replace(/\.json$/, ""); return Object.prototype.hasOwnProperty.call(timelines, id) ? timelines[id] : null; };
export function sanitizeStates(states, nowMs = Date.now(), directory = {}, timelines = {}, usages = {}) {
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
      row: { type, stage, status, daysInStage: daysInStage(stage, trans, openedAt, nowMs), openBlockers: openBlockers(state), customer: customerName(state, directory), timeline: tlOf(file, timelines), usage: usOf(file, usages) } });
  }
  rows.sort((a, b) => a.sortAt - b.sortAt || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  return rows.slice(-DESK_MAX_REQUESTS).map((r, i) => {
    const { customer, timeline, usage, ...rest } = r.row;
    return { label: `Request ${i + 1}`, ...rest, ...(customer ? { customer } : {}), ...(timeline ? { timeline } : {}), ...(usage ? { usage } : {}) };
  });
}

export function buildPayload(states, nowMs = Date.now(), directory = {}, timelines = {}, usages = {}) {
  const generatedAt = new Date(Math.floor(nowMs / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const payload = { v: 1, schema: DESK_SCHEMA, generatedAt, requests: fitBudget(sanitizeStates(states, nowMs, directory, timelines, usages)) };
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
  const payload = buildPayload(readStates(dir), Date.now(), readCustomerDirectory(arg("--customer-directory", undefined)), readLogTimelines(arg("--log-dir", undefined)), readUsageRollups(arg("--log-dir", undefined)));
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
