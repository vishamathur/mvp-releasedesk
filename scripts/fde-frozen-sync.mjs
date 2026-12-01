#!/usr/bin/env node
/**
 * Copy a relay-frozen conversation draft byte-for-byte onto the box.
 *
 *   npm run fde:frozen-sync -- --request REQ-… [--sha <64hex>] [--dir <path>]
 *   npm run fde:frozen-sync -- --watch [--queue <path>] [--dir <path>] [--interval 15]
 *
 * Bytes written are UTF-8 of JSON.stringify(frozenBody), matching
 * apps/fde-relay-hosted (frozenSha256 = sha256Hex(JSON.stringify(body))).
 *
 * Stdout is one line: requestId, path, sha256, ok. Never logs the draft
 * or the bearer key.
 *
 * --watch polls a queue file (one requestId per line) and syncs new IDs.
 * The relay has no list-frozen endpoint, so IDs must be enqueued after
 * freeze (FDE or ops). This script does not change or query the relay
 * for discovery.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

export const FROZEN_URL = "https://releasedesk-fde.vishalmathur.workers.dev/v1/conversation-frozen";
export const REQUEST_ID_RE = /^REQ-[A-Za-z0-9-]+$/;
export const SHA_RE = /^[a-f0-9]{64}$/;
export const DEFAULT_DIR = "/workspace/releasedesk-state/fde-conversations";
export const DEFAULT_INTERVAL_MS = 15_000;

export function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) return undefined;
  return value;
}

export function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function flag(argv, name) {
  return argv.includes(`--${name}`);
}

function writeLine(stream, obj) {
  stream.write(`${JSON.stringify(obj)}\n`);
}

function failResult(requestId, dest, sha256, ok = false) {
  return { requestId: requestId || "", path: dest || "", sha256: sha256 || "", ok };
}

export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

export async function writeFrozenAtomic(dir, requestId, bytes, expectedHashes) {
  await ensureDir(dir);
  const dest = path.join(dir, `${requestId}.json`);
  const tmp = path.join(dir, `.${requestId}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await writeFile(tmp, bytes, { mode: 0o600, flag: "wx" });
    await chmod(tmp, 0o600);
    const written = await readFile(tmp);
    const hash = sha256Hex(written);
    const mismatch = expectedHashes.some((h) => h !== hash);
    if (mismatch) {
      await unlink(tmp).catch(() => {});
      return { ok: false, dest, hash };
    }
    await rename(tmp, dest);
    await chmod(dest, 0o600);
    return { ok: true, dest, hash };
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function syncRequest(argv, io = {}) {
  const env = io.env ?? process.env;
  const stderr = io.stderr ?? process.stderr;
  const stdout = io.stdout ?? process.stdout;
  const fetchFn = io.fetchFn ?? fetch;
  const dir = arg(argv, "dir") ?? env.FDE_FROZEN_DIR ?? DEFAULT_DIR;
  const requestId = arg(argv, "request") ?? "";
  const wantSha = (arg(argv, "sha") ?? "").toLowerCase();
  const baseUrl = io.baseUrl ?? FROZEN_URL;
  const dest = requestId && REQUEST_ID_RE.test(requestId) ? path.join(dir, `${requestId}.json`) : "";

  if (!REQUEST_ID_RE.test(requestId)) {
    stderr.write("invalid_request_id\n");
    writeLine(stdout, failResult(requestId, dest, "", false));
    return 1;
  }
  if (wantSha && !SHA_RE.test(wantSha)) {
    stderr.write("invalid_sha\n");
    writeLine(stdout, failResult(requestId, dest, "", false));
    return 1;
  }
  const key = env.LEAD_WEBHOOK_KEY?.trim() ?? "";
  if (!key) {
    stderr.write("key_missing\n");
    writeLine(stdout, failResult(requestId, dest, "", false));
    return 1;
  }

  let data;
  try {
    const url = `${baseUrl}?requestId=${encodeURIComponent(requestId)}`;
    const res = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    stderr.write(`sync_http ${res.status}\n`);
    if (res.status < 200 || res.status >= 300) {
      writeLine(stdout, failResult(requestId, dest, "", false));
      return 1;
    }
    data = await res.json();
  } catch {
    stderr.write("sync_failed\n");
    writeLine(stdout, failResult(requestId, dest, "", false));
    return 1;
  }

  if (!data || typeof data !== "object" || data.frozenBody == null) {
    stderr.write("invalid_response\n");
    writeLine(stdout, failResult(requestId, dest, "", false));
    return 1;
  }
  const claimed = String(data.frozenSha256 ?? "").toLowerCase();
  if (!SHA_RE.test(claimed)) {
    stderr.write("invalid_response\n");
    writeLine(stdout, failResult(requestId, dest, "", false));
    return 1;
  }

  const bytes = Buffer.from(JSON.stringify(data.frozenBody), "utf8");
  const expected = wantSha ? [claimed, wantSha] : [claimed];
  try {
    const out = await writeFrozenAtomic(dir, requestId, bytes, expected);
    writeLine(stdout, { requestId, path: out.dest, sha256: out.hash, ok: out.ok });
    if (!out.ok) {
      stderr.write("sha_mismatch\n");
      return 1;
    }
    return 0;
  } catch {
    stderr.write("write_failed\n");
    writeLine(stdout, failResult(requestId, dest, sha256Hex(bytes), false));
    return 1;
  }
}

async function alreadySynced(dir, requestId) {
  try {
    await readFile(path.join(dir, `${requestId}.json`));
    return true;
  } catch {
    return false;
  }
}

async function readQueue(queuePath, io) {
  try {
    const raw = await (io.readFile ?? readFile)(queuePath, "utf8");
    return String(raw)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

export async function runWatch(argv, io = {}) {
  const env = io.env ?? process.env;
  const stderr = io.stderr ?? process.stderr;
  const dir = arg(argv, "dir") ?? env.FDE_FROZEN_DIR ?? DEFAULT_DIR;
  const queue = arg(argv, "queue") ?? path.join(dir, ".sync-queue");
  const intervalRaw = arg(argv, "interval");
  const intervalMs = intervalRaw != null && Number(intervalRaw) > 0
    ? Number(intervalRaw) * 1000
    : DEFAULT_INTERVAL_MS;
  const sleep = io.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const shouldStop = io.shouldStop ?? (() => false);

  await ensureDir(dir);
  stderr.write(`watch_queue ${queue}\n`);
  // Discovery gap: the relay has no list-frozen API. Only IDs in the queue are synced.
  while (!shouldStop()) {
    const ids = await readQueue(queue, io);
    for (const requestId of ids) {
      if (!REQUEST_ID_RE.test(requestId)) {
        stderr.write("invalid_request_id\n");
        continue;
      }
      if (await alreadySynced(dir, requestId)) continue;
      const code = await syncRequest(["--request", requestId, "--dir", dir, ...shaArgs(argv)], io);
      if (code !== 0) stderr.write(`watch_item_failed ${requestId}\n`);
    }
    if (shouldStop()) break;
    await sleep(intervalMs);
    if (io.once) break;
  }
  return 0;
}

function shaArgs(argv) {
  const s = arg(argv, "sha");
  return s ? ["--sha", s] : [];
}

export async function run(argv, io = {}) {
  if (flag(argv, "watch")) return runWatch(argv, io);
  return syncRequest(argv, io);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run(process.argv.slice(2)).then((c) => process.exit(c));
}
