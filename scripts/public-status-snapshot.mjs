#!/usr/bin/env node
// Writes apps/intake/public/how-it-works-data.json for the public status / "How it works" page.
// Public by design: numbers, request IDs (hashed for lookup; recent may list the public ID),
// stage names, gate names, up/idle per bot, up/down/unknown per service, API on/off labels,
// collection names or short IDs with document counts, and parallel-wave timestamps.
// Never reads or writes customer names, text, costs, keys, summaries or transcripts.
//   node scripts/public-status-snapshot.mjs --state-dir DIR --log-dir DIR [--out FILE] [--now ISO]
//   optional (off by default so tests stay offline):
//     --probe-intake URL --probe-fde URL --probe-collections
//     --collections-file FILE --collections-enabled true|false
//     --management-usage-status 403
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
const shortCollectionId = (id) => String(id ?? "").replace(/^collection_/, "").slice(0, 8);

// Mirrors packages/releasedesk-core/src/handoff/flow-rules.ts PARALLEL_GROUPS (phase 1).
// Stage owner is included so a consult next to the handoff counts as one wave.
export const PHASE1_WAVES = {
  "PID-ER": {
    estimation: ["change-analyst", "standards"],
    "security-compliance-approval": ["standards", "change-analyst"],
    build: ["security", "standards"],
  },
  "PID-NC": {
    estimation: ["builder", "security", "standards"],
    "security-compliance-approval": ["standards", "change-analyst"],
    build: ["security", "standards"],
  },
};
const KNOWLEDGE_READERS = "FDE, Change Analyst, Standards, Security and Builder";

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

export function describeCollection(item, map) {
  const id = item.id;
  const name = item.name || "Unnamed collection";
  const documents = typeof item.documents === "number" ? item.documents : null;
  let role = "other";
  let readers = KNOWLEDGE_READERS;
  let purpose = "Knowledge search for a request";
  if (map?.org && id === map.org) {
    role = "org";
    purpose = "Shared Common Standards, read on every knowledge search";
  } else if (map?.customers && Object.values(map.customers).includes(id)) {
    role = "customer";
    purpose = "Customer collection, searched only for that customer's requests";
  } else {
    role = "test";
    readers = "Harness only";
    purpose = documents === 0
      ? "Empty test collection, not in the live search map and skipped by search"
      : "Test collection, not in the live search map";
  }
  return { name, shortId: shortCollectionId(id), documents, role, readers, purpose };
}

export function collectionsBlock({ enabled, items, managementUsage, map }) {
  const list = (items ?? []).map((item) => describeCollection(item, map));
  const usageStatus = managementUsage?.status;
  const usage = {
    health: usageStatus === 403 || usageStatus === "403" ? "attention" : usageStatus ? "unknown" : "unknown",
    healthLabel: usageStatus === 403 || usageStatus === "403"
      ? "This credential gets HTTP 403 for usage"
      : usageStatus
        ? `Usage check returned HTTP ${usageStatus}`
        : "Usage not checked",
  };
  return {
    enabled: !!enabled,
    health: enabled ? "up" : "idle",
    healthLabel: enabled ? "On" : "Off",
    managementUsage: usage,
    items: list,
  };
}

export function apisBlock({ services, collections, responsesOn }) {
  const site = services?.["intake-site"]?.status;
  const fde = services?.["fde-worker"]?.status;
  const onOff = (on, health, healthLabel, name, detail) => ({ name, on, health, healthLabel, detail });
  return [
    onOff(responsesOn !== false, "up", "On (default)", "xAI Responses API", "Default path for bounded model calls by Lead and the specialists."),
    onOff(!!collections?.enabled, collections?.enabled ? "up" : "idle", collections?.healthLabel ?? (collections?.enabled ? "On" : "Off"), "xAI Collections", "Knowledge search. Each collection is listed below, with who reads it."),
    onOff(true, collections?.managementUsage?.health ?? "unknown", collections?.managementUsage?.healthLabel ?? "Usage not checked", "xAI Management API usage", "Billing usage for the management credential. Delivery report reconcile stays off."),
    onOff(true, fde === "up" ? "up" : fde === "down" ? "down" : "unknown", fde === "up" ? "Up" : fde === "down" ? "Down" : "Not checked yet", "Cloudflare Workers", "The FDE worker that talks with visitors."),
    onOff(true, site === "up" ? "up" : site === "down" ? "down" : "unknown", site === "up" ? "Up" : site === "down" ? "Down" : "Not checked yet", "Cloudflare Pages", "The public intake website."),
    onOff(true, "up", "In use", "Cloudflare KV", "Public current-customer directory used by FDE."),
    onOff(false, "idle", "Not in use", "Cloudflare Vectorize", "No Vectorize index is on the account."),
    onOff(true, "up", "In use", "Workers AI", "Catalogue matching uses a small embeddings model."),
    onOff(false, "idle", "Not in use", "Hugging Face", "Release Desk does not call Hugging Face directly."),
    onOff(true, "up", "In use", "GitHub Actions", "CI checks on the harness and customer pull requests."),
    onOff(true, "up", "In use", "Cursor cloud agents", "Builder starts them to write the change and open the pull request."),
  ];
}

function actorsOf(value) {
  return String(value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function parallelEvidence(logDir, recent) {
  const byRequest = new Map();
  for (const r of recent ?? []) byRequest.set(r.id, r.process);
  const events = [];
  for (const f of readdirSync(logDir).filter((x) => x.endsWith(".jsonl"))) {
    for (const line of readFileSync(join(logDir, f), "utf8").split("\n")) {
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const id = e.requestId;
      if (!id || !byRequest.has(id)) continue;
      const t = e.loggedAt; if (!t || Number.isNaN(Date.parse(t))) continue;
      if (!["consult", "consult-return", "stage-handoff"].includes(e.kind)) continue;
      events.push({ id, at: Date.parse(t), iso: t, kind: e.kind, stage: e.stage, from: e.from, to: e.to });
    }
  }
  const waves = [];
  for (const r of recent ?? []) {
    const pid = r.process;
    const groups = PHASE1_WAVES[pid];
    if (!groups) continue;
    for (const [stage, designed] of Object.entries(groups)) {
      const hits = events.filter((e) => e.id === r.id && e.stage === stage);
      if (!hits.length) continue;
      const starts = hits.filter((e) => e.kind === "consult" || e.kind === "stage-handoff");
      const seen = new Set();
      const first = {};
      for (const e of starts.sort((a, b) => a.at - b.at)) {
        for (const a of actorsOf(e.to)) {
          if (!designed.includes(a) || seen.has(a)) continue;
          seen.add(a);
          first[a] = e;
        }
      }
      const actors = designed.filter((a) => seen.has(a));
      if (actors.length < 2) continue;
      const times = actors.map((a) => first[a].at);
      const spanSec = (Math.max(...times) - Math.min(...times)) / 1000;
      const overlapped = spanSec <= 60;
      const started = new Date(Math.min(...times)).toISOString();
      const endedTimes = [];
      for (const a of actors) {
        const ret = hits.filter((e) => e.kind === "consult-return" && e.at >= first[a].at && (actorsOf(e.from).includes(a) || actorsOf(e.to).includes(a)));
        if (ret.length) endedTimes.push(Math.min(...ret.map((e) => e.at)));
      }
      const ended = new Date(endedTimes.length ? Math.max(...endedTimes) : Math.max(...times)).toISOString();
      waves.push({
        id: r.id,
        stage: STAGE_LABEL[stage] ?? stage,
        actors,
        started,
        ended,
        overlapped,
        spanSeconds: spanSec,
      });
    }
  }
  const checked = waves.length;
  const ok = waves.filter((w) => w.overlapped).length;
  let verdict = "unknown";
  let label = "Not checked yet";
  let summary = "No parallel-wave consults were found in the latest snapshot.";
  if (checked > 0 && ok === checked) {
    verdict = "yes";
    label = "Working";
    summary = "On the recent runs, bots in a parallel group were contacted in the same minute and replied in the same window.";
  } else if (ok > 0) {
    verdict = "partly";
    label = "Partly working";
    summary = "Some parallel groups overlapped in time; at least one group was staggered by more than a minute.";
  } else if (checked > 0) {
    verdict = "no";
    label = "Not working";
    summary = "The recent runs sent parallel-group work one after another, not in the same minute.";
  }
  return { phase: 1, verdict, label, summary, waves };
}

export function snapshot({ stateDir, logDir, now = new Date(), services, collections, responsesOn = true }) {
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
  const col = collections ?? collectionsBlock({ enabled: false, items: [], managementUsage: {} });
  const parallel = parallelEvidence(logDir, recent);
  const apis = apisBlock({ services: svc, collections: col, responsesOn });
  return { generatedAt: now.toISOString(), upWindowMinutes: UP_WINDOW_MIN, ...overallHealth(svc), services: svc, bots, gates: gateSummary(requests), requests, recent, apis, collections: col, parallel };
}

export async function probeUrl(url, timeoutMs = 8000) {
  try {
    const r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? "up" : "down";
  } catch {
    return "unknown";
  }
}

export async function listCollectionSummaries({ env = process.env, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const key = (env.RELEASEDESK_XAI_MANAGEMENT_API_KEY_COLLECTIONS ?? "").trim();
  if (!key) return { ok: false, items: [] };
  try {
    const r = await fetchImpl("https://management-api.x.ai/v1/collections?limit=100", {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { ok: false, items: [], status: r.status };
    const body = await r.json();
    const arr = Array.isArray(body?.collections) ? body.collections : [];
    const items = arr.map((c) => ({
      name: c.collection_name ?? c.name ?? "Unnamed collection",
      id: c.collection_id ?? c.id,
      documents: typeof c.documents_count === "number" ? c.documents_count : null,
    })).filter((c) => typeof c.id === "string");
    return { ok: true, items };
  } catch {
    return { ok: false, items: [] };
  }
}

function loadMap(path) {
  if (!path) return null;
  try {
    const d = JSON.parse(readFileSync(path, "utf8"));
    const customers = {};
    for (const v of Object.values(d.customers ?? {})) {
      if (v && typeof v.collectionId === "string") customers[v.collectionId] = v.collectionId;
    }
    // Keep only IDs, never the customer keys, in the working map.
    return { org: d.org?.collectionId, customers };
  } catch {
    return null;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const stateDir = arg("--state-dir"), logDir = arg("--log-dir");
  if (!stateDir || !logDir) {
    console.error("usage: --state-dir DIR --log-dir DIR [--out FILE] [--now ISO] [--probe-intake URL] [--probe-fde URL] [--probe-collections] [--collections-file FILE] [--collections-enabled true|false] [--collections-map FILE] [--management-usage-status CODE]");
    process.exit(2);
  }
  const out = arg("--out") ?? join(root, "apps", "intake", "public", "how-it-works-data.json");
  const services = defaultServices();
  const run = async () => {
    if (arg("--probe-intake")) services["intake-site"].status = await probeUrl(arg("--probe-intake"));
    if (arg("--probe-fde")) services["fde-worker"].status = await probeUrl(arg("--probe-fde"));
    let items = [];
    if (arg("--collections-file")) {
      items = JSON.parse(readFileSync(arg("--collections-file"), "utf8"));
    } else if (process.argv.includes("--probe-collections")) {
      const listed = await listCollectionSummaries();
      items = listed.items;
      console.log(`collections list: ${listed.ok ? items.length : "unavailable"}`);
    }
    const enabled = (arg("--collections-enabled") ?? "true") !== "false";
    const collections = collectionsBlock({
      enabled,
      items,
      managementUsage: { status: arg("--management-usage-status") },
      map: loadMap(arg("--collections-map")),
    });
    const snap = snapshot({ stateDir, logDir, now: arg("--now") ? new Date(arg("--now")) : new Date(), services, collections });
    writeFileSync(out, JSON.stringify(snap, null, 1) + "\n");
    console.log(`wrote ${out}: ${snap.recent.length} runs, bots up: ${Object.entries(snap.bots).filter(([, v]) => v === "up").length}/${BOTS.length}, health: ${snap.health}, parallel: ${snap.parallel.verdict}`);
  };
  run().catch((err) => { console.error(err); process.exit(1); });
}
