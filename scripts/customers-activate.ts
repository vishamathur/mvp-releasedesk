#!/usr/bin/env npx tsx
/**
 * Activate a pending customer row in the FileCustomerStore document.
 *
 *   npm run customers:activate -- --id <customerId>
 *
 * Only `--id` is required in production. Optional flags for tests:
 *   --db <path>         store file (else RELEASEDESK_CUSTOMER_DB_PATH, else the bot store)
 *   --directory <path>  public directory file (else the default under /workspace)
 *   --no-publish        write the store and public directory, skip the relay PUT
 *
 * The store path is RELEASEDESK_CUSTOMER_DB_PATH when that env is set and
 * non-empty, otherwise
 * /cursor/stores/store-d7404405-9fe2-44fd-a8db-ee305927bee0/customers.json.
 * This script does not use the leftover packages/releasedesk-core/data path.
 *
 * On success, stdout is only `{"customerId","status"}`. stderr carries only
 * codes (validation failures, publish_key_missing, publish_http <status>).
 * Never print names, addresses, emails, phones, notes, or secrets (including
 * LEAD_WEBHOOK_KEY). Extra CRM fields on the row are preserved as-is.
 *
 * Exit 1 on any failure. No deploy, no wrangler, no Pages, DNS, or Worker
 * changes other than the optional snapshot PUT.
 */
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CUSTOMER_ID_RE = /^cust_[a-z0-9][a-z0-9_-]*$/;
export const APPROVED_BY = "Vishal Mathur";
export const DEFAULT_CUSTOMER_DB_PATH =
  "/cursor/stores/store-d7404405-9fe2-44fd-a8db-ee305927bee0/customers.json";
export const DEFAULT_PUBLIC_DIRECTORY_PATH =
  "/workspace/releasedesk-state/customer-directory.public.json";
export const SNAPSHOT_URL =
  "https://releasedesk-fde.vishalmathur.workers.dev/v1/customers-snapshot";
export const CUSTOMER_DB_PATH_ENV = "RELEASEDESK_CUSTOMER_DB_PATH";
export const SNAPSHOT_TIMEOUT_MS = 15_000;

export type CustomerRow = Record<string, unknown> & {
  customerId: string;
};

export type CustomerDbFile = {
  version: 1;
  customers: CustomerRow[];
  requests: unknown[];
};

export type PublicDirectory = {
  version: 1;
  customers: Array<{ customerId: string; name: string }>;
};

export type ActivateIo = {
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  now?: () => string;
  stdout?: { write(s: string): void };
  stderr?: { write(s: string): void };
};

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) return undefined;
  return value;
}

export function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

export function isValidCustomerId(id: string): boolean {
  return id.length >= 6 && CUSTOMER_ID_RE.test(id);
}

export function resolveDbPath(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromFlag = arg(argv, "db")?.trim();
  if (fromFlag) return path.resolve(fromFlag);
  const fromEnv = env[CUSTOMER_DB_PATH_ENV]?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return DEFAULT_CUSTOMER_DB_PATH;
}

export function resolveDirectoryPath(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromFlag = arg(argv, "directory")?.trim();
  if (fromFlag) return path.resolve(fromFlag);
  const fromEnv = env.RELEASEDESK_CUSTOMER_DIRECTORY_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return DEFAULT_PUBLIC_DIRECTORY_PATH;
}

export function isDemoRow(row: Record<string, unknown>): boolean {
  const metadata = row.metadata;
  if (metadata && typeof metadata === "object") {
    const meta = metadata as Record<string, unknown>;
    if (meta.demo) return true;
    if (meta.source === "DEMO_PORTFOLIO") return true;
    const mock = meta.mock;
    if (mock && typeof mock === "object") {
      const note = (mock as Record<string, unknown>).note;
      if (typeof note === "string" && note.includes("DEMO:")) return true;
      if ((mock as Record<string, unknown>).mockLabel === "demo-portfolio") {
        return true;
      }
    }
  }
  if (typeof row.notes === "string" && row.notes.includes("DEMO:")) return true;
  return false;
}

export function parseCustomerDb(raw: string): CustomerDbFile | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const doc = value as Record<string, unknown>;
  if (doc.version !== 1) return null;
  if (!Array.isArray(doc.customers) || !Array.isArray(doc.requests)) return null;
  const customers: CustomerRow[] = [];
  for (const row of doc.customers) {
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      return null;
    }
    const customerId = (row as Record<string, unknown>).customerId;
    if (typeof customerId !== "string") return null;
    customers.push(row as CustomerRow);
  }
  return { version: 1, customers, requests: doc.requests };
}

export function buildPublicDirectory(
  customers: readonly CustomerRow[],
): PublicDirectory {
  const rows = customers
    .filter((row) => row.status === "active" && !isDemoRow(row))
    .map((row) => ({
      customerId: row.customerId,
      name: typeof row.name === "string" ? row.name : "",
    }))
    .sort((a, b) => a.customerId.localeCompare(b.customerId));
  return { version: 1, customers: rows };
}

export async function writeAtomic(
  filePath: string,
  contents: string,
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `${path.basename(filePath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  try {
    await writeFile(tmp, contents, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, filePath);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function writeCode(stderr: { write(s: string): void }, code: string): void {
  stderr.write(`${code}\n`);
}

async function putSnapshot(
  body: string,
  key: string,
  fetchFn: typeof fetch,
): Promise<number> {
  const res = await fetchFn(SNAPSHOT_URL, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body,
    signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
  });
  return res.status;
}

export async function runActivate(
  argv: string[],
  io: ActivateIo = {},
): Promise<number> {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const now = io.now ?? (() => new Date().toISOString());
  const fetchFn = io.fetchFn ?? fetch;

  const id = arg(argv, "id");
  if (!id || !isValidCustomerId(id)) {
    writeCode(stderr, "invalid_id");
    return 1;
  }

  const dbPath = resolveDbPath(argv, env);
  let raw: string;
  try {
    raw = await readFile(dbPath, "utf8");
  } catch {
    writeCode(stderr, "store_missing");
    return 1;
  }

  const doc = parseCustomerDb(raw);
  if (!doc) {
    writeCode(stderr, "malformed_doc");
    return 1;
  }

  const index = doc.customers.findIndex((row) => row.customerId === id);
  if (index < 0) {
    writeCode(stderr, "row_missing");
    return 1;
  }

  const existing = doc.customers[index];
  if (isDemoRow(existing)) {
    writeCode(stderr, "demo_row");
    return 1;
  }
  if (existing.status !== "pending") {
    writeCode(stderr, "not_pending");
    return 1;
  }

  const at = now();
  const updated: CustomerRow = {
    ...existing,
    status: "active",
    approvedBy: APPROVED_BY,
    approvedAt: at,
    updatedAt: at,
  };
  const next: CustomerDbFile = {
    version: 1,
    customers: doc.customers.map((row, i) => (i === index ? updated : row)),
    requests: doc.requests,
  };

  await writeAtomic(dbPath, `${JSON.stringify(next, null, 2)}\n`);

  const directory = buildPublicDirectory(next.customers);
  const directoryBody = `${JSON.stringify(directory, null, 2)}\n`;
  const directoryPath = resolveDirectoryPath(argv, env);
  await writeAtomic(directoryPath, directoryBody);

  stdout.write(`${JSON.stringify({ customerId: id, status: "active" })}\n`);

  if (hasFlag(argv, "no-publish")) {
    return 0;
  }

  const key = env.LEAD_WEBHOOK_KEY?.trim() ?? "";
  if (!key) {
    writeCode(stderr, "publish_key_missing");
    return 1;
  }

  try {
    const status = await putSnapshot(directoryBody, key, fetchFn);
    writeCode(stderr, `publish_http ${status}`);
    return status >= 200 && status < 300 ? 0 : 1;
  } catch {
    writeCode(stderr, "publish_failed");
    return 1;
  }
}

export async function main(argv: string[]): Promise<number> {
  return runActivate(argv);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
