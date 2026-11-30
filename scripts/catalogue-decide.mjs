#!/usr/bin/env node
/** npm run catalog:decide -- --id CAT-… --action approve|reject */
export const DECIDE_URL = "https://releasedesk-fde.vishalmathur.workers.dev/v1/catalogue-decide";
export const ID_RE = /^CAT-[a-z0-9][a-z0-9_-]*$/;

export function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) return undefined;
  return value;
}

export async function runDecide(argv, io = {}) {
  const env = io.env ?? process.env;
  const stderr = io.stderr ?? process.stderr;
  const stdout = io.stdout ?? process.stdout;
  const fetchFn = io.fetchFn ?? fetch;
  const id = arg(argv, "id") ?? "";
  const action = arg(argv, "action") ?? "";
  if (!ID_RE.test(id) || (action !== "approve" && action !== "reject")) {
    stderr.write("invalid_id\n");
    return 1;
  }
  const key = env.LEAD_WEBHOOK_KEY?.trim() ?? "";
  if (!key) {
    stderr.write("decide_key_missing\n");
    return 1;
  }
  try {
    const res = await fetchFn(DECIDE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ id, action }),
      signal: AbortSignal.timeout(15_000),
    });
    stderr.write(`decide_http ${res.status}\n`);
    if (res.status < 200 || res.status >= 300) return 1;
    const d = await res.json();
    stdout.write(`${JSON.stringify({ id: d.id ?? id, status: d.status ?? action })}\n`);
    return 0;
  } catch {
    stderr.write("decide_failed\n");
    return 1;
  }
}

import { pathToFileURL } from "node:url";
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runDecide(process.argv.slice(2)).then((c) => process.exit(c));
}
