import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  parseArgs,
  requestRowId,
  resolveStorePath,
  runCustomerRequest,
} from "./customer-request.ts";
import { defaultCustomerDbPath } from "../packages/releasedesk-core/src/customer-store.ts";

const CUSTOMER_ID = "cust_testco";
const REQUEST_ID = "REQ-FDE-20261205-abcdef12";
const ROW_ID = "creq_REQ_FDE_20261205_abcdef12";

type Capture = { out: string; err: string };

function capture() {
  const io: Capture = { out: "", err: "" };
  return {
    io,
    stdout: {
      write(s: string) {
        io.out += s;
      },
    },
    stderr: {
      write(s: string) {
        io.err += s;
      },
    },
  };
}

function sampleDoc(requests: unknown[] = []) {
  return {
    version: 1 as const,
    customers: [
      {
        customerId: CUSTOMER_ID,
        name: "Test Co",
        weight: 1,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    requests,
  };
}

async function tempStore(doc = sampleDoc()) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "customer-request-"));
  const filePath = path.join(dir, "customers.json");
  await writeFile(filePath, `${JSON.stringify(doc, null, 2)}\n`);
  return filePath;
}

async function readStore(filePath: string) {
  return JSON.parse(await readFile(filePath, "utf8")) as {
    customers: unknown[];
    requests: Array<Record<string, unknown>>;
  };
}

describe("customer-request CLI", () => {
  it("derives the creq_ row id by replacing hyphens", () => {
    assert.equal(requestRowId(REQUEST_ID), ROW_ID);
    assert.equal(requestRowId("REQ-2026-0001"), "creq_REQ_2026_0001");
  });

  it("resolves --store, then RELEASEDESK_CUSTOMER_DB_PATH, then the core default", () => {
    const abs = path.resolve("/tmp/cli-store/customers.json");
    assert.equal(
      resolveStorePath(["--store", "/tmp/cli-store/customers.json"]),
      abs,
    );
    const previous = process.env.RELEASEDESK_CUSTOMER_DB_PATH;
    process.env.RELEASEDESK_CUSTOMER_DB_PATH = "/tmp/env-store/customers.json";
    try {
      assert.equal(
        resolveStorePath([]),
        path.resolve("/tmp/env-store/customers.json"),
      );
    } finally {
      if (previous === undefined) delete process.env.RELEASEDESK_CUSTOMER_DB_PATH;
      else process.env.RELEASEDESK_CUSTOMER_DB_PATH = previous;
    }
    const cleared = process.env.RELEASEDESK_CUSTOMER_DB_PATH;
    delete process.env.RELEASEDESK_CUSTOMER_DB_PATH;
    try {
      assert.equal(resolveStorePath([]), defaultCustomerDbPath());
    } finally {
      if (cleared !== undefined) process.env.RELEASEDESK_CUSTOMER_DB_PATH = cleared;
    }
  });

  it("inserts a new requests[] row with the agreed conventions", async () => {
    const storePath = await tempStore();
    const { io, stdout, stderr } = capture();
    const code = await runCustomerRequest(
      [
        "--customer",
        CUSTOMER_ID,
        "--request",
        REQUEST_ID,
        "--pid",
        "PID-ER",
        "--store",
        storePath,
      ],
      { stdout, stderr },
    );
    assert.equal(code, 0);
    assert.equal(io.err, "");
    assert.deepEqual(JSON.parse(io.out), {
      id: ROW_ID,
      customerId: CUSTOMER_ID,
      requestId: REQUEST_ID,
      pid: "PID-ER",
      updated: false,
    });

    const doc = await readStore(storePath);
    assert.equal(doc.customers.length, 1);
    assert.equal(doc.requests.length, 1);
    const row = doc.requests[0]!;
    assert.equal(row.id, ROW_ID);
    assert.equal(row.customerId, CUSTOMER_ID);
    assert.equal(row.title, REQUEST_ID);
    assert.equal(
      row.summary,
      "PID-ER opened by Release Desk Lead from FDE front door",
    );
    assert.equal(row.requestedBy, "fde-front-door");
    assert.deepEqual(row.metadata, {
      requestId: REQUEST_ID,
      pid: "PID-ER",
      openedBy: "lead",
    });
    assert.equal(typeof row.createdAt, "string");
    assert.equal(typeof row.updatedAt, "string");
  });

  it("is idempotent: a second run updates the same row and does not duplicate", async () => {
    const storePath = await tempStore();
    const first = capture();
    const firstCode = await runCustomerRequest(
      [
        "--customer",
        CUSTOMER_ID,
        "--request",
        REQUEST_ID,
        "--pid",
        "PID-ER",
        "--store",
        storePath,
      ],
      first,
    );
    assert.equal(firstCode, 0);
    const before = await readStore(storePath);
    const createdAt = before.requests[0]!.createdAt;

    // A later pid correction should update the same id, not add a row.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = capture();
    const secondCode = await runCustomerRequest(
      [
        "--customer",
        CUSTOMER_ID,
        "--request",
        REQUEST_ID,
        "--pid",
        "PID-NC",
        "--store",
        storePath,
      ],
      second,
    );
    assert.equal(secondCode, 0);
    assert.deepEqual(JSON.parse(second.io.out), {
      id: ROW_ID,
      customerId: CUSTOMER_ID,
      requestId: REQUEST_ID,
      pid: "PID-NC",
      updated: true,
    });

    const after = await readStore(storePath);
    assert.equal(after.requests.length, 1);
    const row = after.requests[0]!;
    assert.equal(row.id, ROW_ID);
    assert.equal(row.title, REQUEST_ID);
    assert.equal(row.createdAt, createdAt);
    assert.equal(
      row.summary,
      "PID-NC opened by Release Desk Lead from FDE front door",
    );
    assert.deepEqual(row.metadata, {
      requestId: REQUEST_ID,
      pid: "PID-NC",
      openedBy: "lead",
    });
    assert.notEqual(row.updatedAt, createdAt);
  });

  it("exits nonzero with a clear message on a bad PID and leaves the store unchanged", async () => {
    const storePath = await tempStore();
    const before = await readFile(storePath, "utf8");
    const { io, stdout, stderr } = capture();
    const code = await runCustomerRequest(
      [
        "--customer",
        CUSTOMER_ID,
        "--request",
        REQUEST_ID,
        "--pid",
        "PID-XX",
        "--store",
        storePath,
      ],
      { stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.match(io.err, /Invalid --pid 'PID-XX'; expected PID-ER or PID-NC/);
    assert.equal(await readFile(storePath, "utf8"), before);
  });

  it("exits nonzero with a clear message on an unknown customer and inserts no row", async () => {
    const storePath = await tempStore();
    const { io, stdout, stderr } = capture();
    const code = await runCustomerRequest(
      [
        "--customer",
        "cust_unknown",
        "--request",
        REQUEST_ID,
        "--pid",
        "PID-ER",
        "--store",
        storePath,
      ],
      { stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.match(
      io.err,
      /Unknown customer 'cust_unknown'; upsert the customer first/,
    );
    const doc = await readStore(storePath);
    assert.equal(doc.requests.length, 0);
  });

  it("rejects missing required flags", () => {
    const parsed = parseArgs(["--pid", "PID-ER"]);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.match(parsed.error, /Missing --customer/);
  });
});
