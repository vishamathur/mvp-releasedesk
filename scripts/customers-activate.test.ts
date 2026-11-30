import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  APPROVED_BY,
  DEFAULT_CUSTOMER_DB_PATH,
  SNAPSHOT_URL,
  buildPublicDirectory,
  isValidCustomerId,
  resolveDbPath,
  runActivate,
  type CustomerDbFile,
} from "./customers-activate.ts";

const PII = {
  line1: "1 Secret Street",
  email: "asha@secret.example",
  phone: "+910000000000",
  notes: "Confidential onboarding note",
  financeEmail: "ravi@secret.example",
  financeName: "Ravi Secret",
};

type Capture = { out: string; err: string };

function capture() {
  const io: Capture = { out: "", err: "" };
  return {
    io,
    stdout: { write(s: string) { io.out += s; } },
    stderr: { write(s: string) { io.err += s; } },
  };
}

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    customerId: "cust_pendingco",
    name: "Pending Co Pvt Ltd",
    weight: 1,
    status: "pending",
    onboardedBy: "fde",
    address: {
      line1: PII.line1,
      city: "Mumbai",
      postalCode: "400001",
      country: "IN",
    },
    keyPerson: {
      name: "Asha Secret",
      role: "CEO",
      email: PII.email,
      phone: PII.phone,
    },
    financeApprover: { name: PII.financeName, email: PII.financeEmail },
    notes: PII.notes,
    createdAt: "2026-11-30T05:00:00.000Z",
    updatedAt: "2026-11-30T05:00:00.000Z",
    ...overrides,
  };
}

function sampleDoc(): CustomerDbFile {
  return {
    version: 1,
    customers: [
      pendingRow(),
      pendingRow({
        customerId: "cust_alreadyactive",
        name: "Already Active Ltd",
        status: "active",
        approvedBy: APPROVED_BY,
        approvedAt: "2026-11-29T10:00:00.000Z",
        notes: "should stay active",
      }),
      pendingRow({
        customerId: "cust_stillpending",
        name: "Still Pending Ltd",
        notes: "must stay pending",
      }),
      pendingRow({
        customerId: "cust_demorow",
        name: "Demo Row Ltd",
        metadata: { demo: true, source: "DEMO_PORTFOLIO" },
        notes: "DEMO: seeded from DEMO_PORTFOLIO; not a production customer",
      }),
    ],
    requests: [
      {
        id: "creq_keepme",
        customerId: "cust_pendingco",
        title: "Existing request",
        summary: "Must not change",
        requestedBy: "someone",
        createdAt: "2026-11-30T05:00:00.000Z",
        updatedAt: "2026-11-30T05:00:00.000Z",
      },
    ],
  };
}

function piiNeedles(): string[] {
  return [PII.line1, PII.email, PII.phone, PII.notes, PII.financeEmail, PII.financeName];
}

function assertNoPii(text: string, label: string) {
  for (const needle of piiNeedles()) {
    assert.equal(text.includes(needle), false, `${label} leaked ${needle}`);
  }
}

let tmpRoot = "";

before(async () => {
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), "customers-activate-"));
});

after(async () => {
  if (tmpRoot) await rm(tmpRoot, { recursive: true, force: true });
});

async function setupCase(name: string, doc: unknown = sampleDoc()) {
  const dir = path.join(tmpRoot, name);
  const db = path.join(dir, "customers.json");
  const directory = path.join(dir, "customer-directory.public.json");
  await mkdir(dir, { recursive: true });
  await writeFile(db, `${JSON.stringify(doc, null, 2)}\n`, { encoding: "utf8" });
  return { dir, db, directory };
}

async function readJson(filePath: string) {
  return JSON.parse(await readFile(filePath, "utf8")) as unknown;
}

const cleanEnv: NodeJS.ProcessEnv = Object.create(null);
const frozenNow = "2026-11-30T06:01:02.003Z";

describe("customers:activate id validation", () => {
  it("accepts lowercase ids of at least 6 characters", () => {
    assert.equal(isValidCustomerId("cust_a"), true);
    assert.equal(isValidCustomerId("cust_test_synthetic_customer_pvt_ltd"), true);
  });

  it("rejects anything else", () => {
    for (const id of [
      "",
      "cust_",
      "CUST_ABC",
      "cust_Test",
      "customer_x",
      "cust_x/../etc",
      "--help",
    ]) {
      assert.equal(isValidCustomerId(id), false, id);
    }
  });
});

describe("resolveDbPath", () => {
  it("prefers --db, then the env, then the bot store", () => {
    assert.equal(resolveDbPath([]), DEFAULT_CUSTOMER_DB_PATH);
    assert.equal(
      resolveDbPath([], { RELEASEDESK_CUSTOMER_DB_PATH: "/tmp/from-env.json" }),
      path.resolve("/tmp/from-env.json"),
    );
    assert.equal(
      resolveDbPath(["--db", "/tmp/from-flag.json"], {
        RELEASEDESK_CUSTOMER_DB_PATH: "/tmp/from-env.json",
      }),
      path.resolve("/tmp/from-flag.json"),
    );
  });

  it("treats a blank env value as unset", () => {
    assert.equal(
      resolveDbPath([], { RELEASEDESK_CUSTOMER_DB_PATH: "  " }),
      DEFAULT_CUSTOMER_DB_PATH,
    );
  });
});

describe("runActivate", () => {
  it("happy path: activates only the named pending row and leaves the rest alone", async () => {
    const { db, directory } = await setupCase("happy");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_pendingco", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr, now: () => frozenNow },
    );
    assert.equal(code, 0);
    assert.equal(io.out, '{"customerId":"cust_pendingco","status":"active"}\n');
    assert.equal(io.err, "");
    assertNoPii(io.out + io.err, "stdio");

    const written = (await readJson(db)) as CustomerDbFile;
    const row = written.customers.find((c) => c.customerId === "cust_pendingco");
    assert.ok(row);
    assert.equal(row.status, "active");
    assert.equal(row.approvedBy, APPROVED_BY);
    assert.equal(row.approvedAt, frozenNow);
    assert.equal(row.updatedAt, frozenNow);
    assert.deepEqual(row.address, pendingRow().address);
    assert.deepEqual(row.keyPerson, pendingRow().keyPerson);
    assert.equal(row.notes, PII.notes);
    assert.deepEqual(written.requests, sampleDoc().requests);

    const stillPending = written.customers.find((c) => c.customerId === "cust_stillpending");
    assert.equal(stillPending?.status, "pending");
    assert.equal(stillPending?.updatedAt, "2026-11-30T05:00:00.000Z");

    const publicDir = (await readJson(directory)) as ReturnType<typeof buildPublicDirectory>;
    assert.deepEqual(publicDir, {
      version: 1,
      customers: [
        { customerId: "cust_alreadyactive", name: "Already Active Ltd" },
        { customerId: "cust_pendingco", name: "Pending Co Pvt Ltd" },
      ],
    });
    const publicText = await readFile(directory, "utf8");
    assertNoPii(publicText, "public directory");
    assert.equal(publicText.includes("cust_stillpending"), false);
    assert.equal(publicText.includes("cust_demorow"), false);
    assert.equal(publicText.includes("approvedBy"), false);
    assert.equal(publicText.includes("address"), false);
  });

  it("rejects a bad id and writes nothing", async () => {
    const { db, directory } = await setupCase("bad-id");
    const before = await readFile(db, "utf8");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "CUST_PENDINGCO", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.equal(io.err, "invalid_id\n");
    assert.equal(await readFile(db, "utf8"), before);
    await assert.rejects(stat(directory));
  });

  it("rejects a missing --id", async () => {
    const { db, directory } = await setupCase("missing-flag");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.equal(io.err, "invalid_id\n");
  });

  it("rejects a missing row and writes nothing", async () => {
    const { db, directory } = await setupCase("missing-row");
    const before = await readFile(db, "utf8");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_doesnotexist", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.equal(io.err, "row_missing\n");
    assert.equal(await readFile(db, "utf8"), before);
    await assert.rejects(stat(directory));
  });

  it("refuses a row that is already active", async () => {
    const { db, directory } = await setupCase("already-active");
    const before = await readFile(db, "utf8");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_alreadyactive", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.equal(io.err, "not_pending\n");
    assert.equal(await readFile(db, "utf8"), before);
    await assert.rejects(stat(directory));
  });

  it("refuses a demo row, including a seed-marker notes row", async () => {
    const { db, directory } = await setupCase("demo");
    const before = await readFile(db, "utf8");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_demorow", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.out, "");
    assert.equal(io.err, "demo_row\n");
    assert.equal(await readFile(db, "utf8"), before);
    await assert.rejects(stat(directory));
  });

  it("refuses a malformed document", async () => {
    const cases: Array<[string, string]> = [
      ["not-json", "this is not json {"],
      ["wrong-version", JSON.stringify({ version: 2, customers: [], requests: [] })],
      ["missing-arrays", JSON.stringify({ version: 1, customers: {} })],
    ];
    for (const [name, raw] of cases) {
      const { db, directory } = await setupCase(`malformed-${name}`, sampleDoc());
      await writeFile(db, raw, { encoding: "utf8" });
      const { io, stdout, stderr } = capture();
      const mtimeBefore = (await stat(db)).mtimeMs;
      await utimes(db, new Date(mtimeBefore), new Date(mtimeBefore));
      const code = await runActivate(
        ["--id", "cust_pendingco", "--db", db, "--directory", directory, "--no-publish"],
        { env: cleanEnv, stdout, stderr },
      );
      assert.equal(code, 1, name);
      assert.equal(io.out, "", name);
      assert.equal(io.err, "malformed_doc\n", name);
      assert.equal(await readFile(db, "utf8"), raw, name);
      await assert.rejects(stat(directory));
    }
  });

  it("exits store_missing when the file is absent, without creating it", async () => {
    const dir = path.join(tmpRoot, "absent");
    const db = path.join(dir, "customers.json");
    const directory = path.join(dir, "customer-directory.public.json");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_pendingco", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr },
    );
    assert.equal(code, 1);
    assert.equal(io.err, "store_missing\n");
    await assert.rejects(stat(db));
    await assert.rejects(stat(directory));
  });

  it("does not print PII on the happy path or on failures", async () => {
    const { db, directory } = await setupCase("pii");
    const { io, stdout, stderr } = capture();
    await runActivate(
      ["--id", "cust_pendingco", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout, stderr, now: () => frozenNow },
    );
    assertNoPii(io.out + io.err, "happy stdio");
    const fail = capture();
    await runActivate(
      ["--id", "cust_alreadyactive", "--db", db, "--directory", directory, "--no-publish"],
      { env: cleanEnv, stdout: fail.stdout, stderr: fail.stderr },
    );
    assertNoPii(fail.io.out + fail.io.err, "failure stdio");
  });

  it("writes the store and directory, then exits publish_key_missing when the key is absent", async () => {
    const { db, directory } = await setupCase("publish-key");
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_pendingco", "--db", db, "--directory", directory],
      { env: cleanEnv, stdout, stderr, now: () => frozenNow },
    );
    assert.equal(code, 1);
    assert.equal(io.out, '{"customerId":"cust_pendingco","status":"active"}\n');
    assert.equal(io.err, "publish_key_missing\n");
    const written = (await readJson(db)) as CustomerDbFile;
    assert.equal(written.customers.find((c) => c.customerId === "cust_pendingco")?.status, "active");
    const publicDir = (await readJson(directory)) as { customers: unknown[] };
    assert.equal(publicDir.customers.length, 2);
  });

  it("PUTs the public directory with a mocked fetch and never prints the key", async () => {
    const { db, directory } = await setupCase("publish-ok");
    const calls: Array<{ url: string; method?: string; headerNames: string[]; body?: string }> = [];
    const fakeKey = "test-key-not-real";
    const fetchFn: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method,
        headerNames: [...headers.keys()],
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      assert.equal(headers.get("Authorization"), `Bearer ${fakeKey}`);
      return new Response("ok", { status: 200 });
    };
    const { io, stdout, stderr } = capture();
    const code = await runActivate(
      ["--id", "cust_pendingco", "--db", db, "--directory", directory],
      {
        env: { LEAD_WEBHOOK_KEY: fakeKey },
        stdout,
        stderr,
        now: () => frozenNow,
        fetchFn,
      },
    );
    assert.equal(code, 0);
    assert.equal(io.out, '{"customerId":"cust_pendingco","status":"active"}\n');
    assert.equal(io.err, "publish_http 200\n");
    assert.equal(io.out.includes(fakeKey) || io.err.includes(fakeKey), false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, SNAPSHOT_URL);
    assert.equal(calls[0]?.method, "PUT");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? ""), {
      version: 1,
      customers: [
        { customerId: "cust_alreadyactive", name: "Already Active Ltd" },
        { customerId: "cust_pendingco", name: "Pending Co Pvt Ltd" },
      ],
    });
    assertNoPii(calls[0]?.body ?? "", "publish body");
  });
});
