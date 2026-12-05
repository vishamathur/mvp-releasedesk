#!/usr/bin/env npx tsx
/**
 * Append or update a customer-store requests[] row for a just-opened request.
 *
 *   npm run customer:request -- --customer <customerId> --request <requestId> --pid <PID-ER|PID-NC> [--store <path>]
 *
 * Calls FileCustomerStore.upsertRequest. The row id is creq_<requestId with - as _>,
 * title is the requestId, requestedBy is fde-front-door, and metadata holds
 * requestId, pid, and openedBy: lead. Re-running the same request updates the
 * existing row; it does not insert a duplicate.
 *
 * The store path is --store, else RELEASEDESK_CUSTOMER_DB_PATH, else the
 * gitignored packages/releasedesk-core/data/customers.json default used by
 * FileCustomerStore / resolveCustomerDbPath.
 *
 * On success, stdout is only {"id","customerId","requestId","pid","updated"}.
 * Never print the store file, customer names, or other row contents.
 *
 * Exit 1 on missing or invalid args, a bad PID, an unknown customer, or a
 * store error.
 */
import { pathToFileURL } from "node:url";
import {
  createFileCustomerStore,
  resolveCustomerDbPath,
} from "../packages/releasedesk-core/src/customer-store.ts";

export const PIDS = ["PID-ER", "PID-NC"] as const;
export type Pid = (typeof PIDS)[number];

export const REQUESTED_BY = "fde-front-door";
export const OPENED_BY = "lead";
export const CUSTOMER_ID_RE = /^cust_[a-z0-9][a-z0-9_-]*$/i;

export type CustomerRequestIo = {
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

export function isPid(value: string): value is Pid {
  return (PIDS as readonly string[]).includes(value);
}

export function requestRowId(requestId: string): string {
  return `creq_${requestId.replace(/-/g, "_")}`;
}

export function requestSummary(pid: Pid): string {
  return `${pid} opened by Release Desk Lead from FDE front door`;
}

/** --store, else RELEASEDESK_CUSTOMER_DB_PATH, else the core default. */
export function resolveStorePath(argv: string[]): string {
  return resolveCustomerDbPath(arg(argv, "store"));
}

export type ParsedArgs =
  | {
      ok: true;
      customerId: string;
      requestId: string;
      pid: Pid;
      storePath: string;
    }
  | { ok: false; error: string };

export function parseArgs(argv: string[]): ParsedArgs {
  const customerId = arg(argv, "customer")?.trim();
  const requestId = arg(argv, "request")?.trim();
  const pid = arg(argv, "pid")?.trim();

  if (!customerId) {
    return {
      ok: false,
      error:
        "Missing --customer <customerId>. Usage: npm run customer:request -- --customer <customerId> --request <requestId> --pid <PID-ER|PID-NC> [--store <path>]",
    };
  }
  if (!CUSTOMER_ID_RE.test(customerId)) {
    return {
      ok: false,
      error: `Invalid --customer '${customerId}'; expected cust_<slug>`,
    };
  }
  if (!requestId) {
    return {
      ok: false,
      error: "Missing --request <requestId>",
    };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(requestId)) {
    return {
      ok: false,
      error: `Invalid --request '${requestId}'; expected an id of letters, digits, hyphen or underscore`,
    };
  }
  if (!pid) {
    return {
      ok: false,
      error: "Missing --pid <PID-ER|PID-NC>",
    };
  }
  if (!isPid(pid)) {
    return {
      ok: false,
      error: `Invalid --pid '${pid}'; expected PID-ER or PID-NC`,
    };
  }

  return {
    ok: true,
    customerId,
    requestId,
    pid,
    storePath: resolveStorePath(argv),
  };
}

export async function runCustomerRequest(
  argv: string[],
  io: CustomerRequestIo = {},
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    stderr.write(`${parsed.error}\n`);
    return 1;
  }

  const id = requestRowId(parsed.requestId);
  const store = createFileCustomerStore({ filePath: parsed.storePath });

  try {
    const existing = await store.getRequest(id);
    const row = await store.upsertRequest({
      id,
      customerId: parsed.customerId,
      title: parsed.requestId,
      summary: requestSummary(parsed.pid),
      requestedBy: REQUESTED_BY,
      metadata: {
        requestId: parsed.requestId,
        pid: parsed.pid,
        openedBy: OPENED_BY,
      },
    });
    stdout.write(
      `${JSON.stringify({
        id: row.id,
        customerId: row.customerId,
        requestId: parsed.requestId,
        pid: parsed.pid,
        updated: Boolean(existing),
      })}\n`,
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/unknown customerid/i.test(message)) {
      stderr.write(
        `Unknown customer '${parsed.customerId}'; upsert the customer first\n`,
      );
      return 1;
    }
    stderr.write(`${message}\n`);
    return 1;
  }
}

export async function main(argv: string[]): Promise<number> {
  return runCustomerRequest(argv);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
