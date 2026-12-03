#!/usr/bin/env node
// Writes apps/intake/public/how-it-works-data.json for the public status / "How it works" page.
// Public by design: numbers, request IDs (hashed for lookup; recent may list the public ID),
// stage names, gate names, up/idle per bot, and up/down/unknown per service.
// Never reads or writes customer names, text, costs, keys, summaries or transcripts.
//   node scripts/public-status-snapshot.mjs --state-dir DIR --log-dir DIR [--out FILE] [--now ISO]
//   optional: --probe-intake URL --probe-fde URL  (off by default so tests stay offline)
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const BOTS = ["lead", "fde", "change-analyst", "standards", "security", "builder", "intake", "log"];
export const UP_WINDOW_MIN = 60;
export const GATE_ORDER = ["proposal", "finance-approval", "security-compliance-approval", "release-gate"];
export const GATE_LABEL = {
  proposal: "Proposal approval",
  "finance-approval": "Finance approval",
  "security-compliance-approval": "Security and compliance approval",
  "release-gate": "Release GO",
};
export const GATE_SHORT = {
  proposal: "Proposal",
  "finance-approval": "Finance",
  "security-compliance-approval": "Security and compliance",
  "release-gate": "Release GO",
};
const STAGE_LABEL = { ...GATE_LABEL, intake: "Intake", "customer-onboarding": "Customer check", discovery: "Discovery", scope: "Scope", estimation: "Estimate", build: "Build", "test-gate": "Automated tests", done: "Delivered", blocked: "On hold" };
export const SERVICE_LABEL = { "intake-site": "Public site", "fde-worker": "FDE" };
const reqIdOk = (id) => /^REQ-[A-Za-z0-9-]+$/.test(id) && !/PROBE|SEC-/.test(id);
export const hashId = (id) => createHash("sha256").update(id.trim().toUpperCase()).digest("hex");

export function nextGate(def, stage) {
  if (stage === "done") return null;
  const ids = def.stages.map((s) => s.id);
  const i = ids.indexOf(stage);
  if (i < 0) return null;
  const g = ids.slice(i).find((s) => def.humanGates.includes(s));
  return g ? GATE_LABEL[g] : null;
}

export function requestEntry(state, def) {
  const stage = state.stage;
  const status = stage === "done" ? "Delivered" : state.status === "blocked" || stage === "blocked" ? "On hold" : state.status === "ready-for-human" ? "Waiting for an approver" : "In progress";
  const last = (state.transitions ?? []).at(-1)?.at ?? state.openedAt ?? null;
  return { process: state.pid, stage: STAGE_LABEL[stage] ?? stage, status, nextGate: nextGate(def, stage), updated: last };
}

export function botStatus(lastIso, nowMs) {
  if (!lastIso) return "idle";
  return nowMs - Date.parse(lastIso) <= UP_WINDOW_MIN * 60000 ? "up" : "idle";
}

export function overallHealth(services) {
  const vals = Object.values(services ?? {}).map((s) => s?.status);
  if (vals.includes("down")) return { health: "attention", healthLabel: "Attention needed" };
  if (vals.length && vals.every((s) => s === "up")) return { health: "ok", healthLabel: "All services are up" };
  return { health: "unknown", healthLabel: "Status not fully checked" };
}

export function defaultServices() {
  return {
    "intake-site": { status: "unknown", label: SERVICE_LABEL["intake-site"] },
    "fde-worker": { status: "unknown", label: SERVICE_LABEL["fde-worker"] },
  };
}

export function gateSummary(requests) {
  const gates = {};
  for (const id of GATE_ORDER) gates[id] = { label: GATE_SHORT[id], waiting: 0 };
  for (const r of Object.values(requests)) {
    if (r.status !== "Waiting for an approver") continue;
    for (const id of GATE_ORDER) {
      if (r.stage === GATE_LABEL[id] || r.nextGate === GATE_LABEL[id]) gates[id].waiting += 1;
    }
  }
  return gates;
}

export function snapshot({ stateDir, logDir, now = new Date(), services }) {
  const defs = {};
  for (const [pid, f] of [["PID-ER", "pid-er.v1.json"], ["PID-NC", "pid-nc.v1.json"]]) defs[pid] = JSON.parse(readFileSync(join(root, "grok-bots", "processes", f), "utf8"));
  const requests = {};
  const recent = [];
  for (const f of readdirSync(stateDir)) {
    const m = /^(REQ-[A-Za-z0-9-]+)\.json$/.exec(f);
    if (!m || !reqIdOk(m[1])) continue;
    let s; try { s = JSON.parse(readFileSync(join(stateDir, f), "utf8")); } catch { continue; }
    if (!defs[s.pid] || !s.stage) continue;
    const entry = requestEntry(s, defs[s.pid]);
    requests[hashId(m[1])] = entry;
    recent.push({ id: m[1], ...entry });
  }
  recent.sort((a, b) => String(b.updated ?? "").localeCompare(String(a.updated ?? "")) || a.id.localeCompare(b.id));
  const last = {};
  for (const f of readdirSync(logDir).filter((x) => x.endsWith(".jsonl"))) {
    for (const line of readFileSync(join(logDir, f), "utf8").split("\n")) {
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const t = e.loggedAt; if (!t || Number.isNaN(Date.parse(t))) continue;
      for (const a of [e.from, e.to]) if (BOTS.includes(a) && (!last[a] || Date.parse(t) > Date.parse(last[a]))) last[a] = t;
    }
  }
  const bots = Object.fromEntries(BOTS.map((b) => [b, botStatus(last[b], now.getTime())]));
  const svc = { ...defaultServices(), ...(services ?? {}) };
  for (const id of Object.keys(svc)) svc[id] = { status: svc[id].status, label: svc[id].label ?? SERVICE_LABEL[id] ?? id };
  return { generatedAt: now.toISOString(), upWindowMinutes: UP_WINDOW_MIN, ...overallHealth(svc), services: svc, bots, gates: gateSummary(requests), requests, recent };
}

export async function probeUrl(url, timeoutMs = 8000) {
  try {
    const r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? "up" : "down";
  } catch {
    return "unknown";
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const stateDir = arg("--state-dir"), logDir = arg("--log-dir");
  if (!stateDir || !logDir) { console.error("usage: --state-dir DIR --log-dir DIR [--out FILE] [--now ISO] [--probe-intake URL] [--probe-fde URL]"); process.exit(2); }
  const out = arg("--out") ?? join(root, "apps", "intake", "public", "how-it-works-data.json");
  const services = defaultServices();
  const run = async () => {
    if (arg("--probe-intake")) services["intake-site"].status = await probeUrl(arg("--probe-intake"));
    if (arg("--probe-fde")) services["fde-worker"].status = await probeUrl(arg("--probe-fde"));
    const snap = snapshot({ stateDir, logDir, now: arg("--now") ? new Date(arg("--now")) : new Date(), services });
    writeFileSync(out, JSON.stringify(snap, null, 1) + "\n");
    console.log(`wrote ${out}: ${snap.recent.length} runs, bots up: ${Object.entries(snap.bots).filter(([, v]) => v === "up").length}/${BOTS.length}, health: ${snap.health}`);
  };
  run().catch((err) => { console.error(err); process.exit(1); });
}
