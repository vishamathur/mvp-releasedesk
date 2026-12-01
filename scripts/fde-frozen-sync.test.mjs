import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { run, sha256Hex } from "./fde-frozen-sync.mjs";

const SECRET = "lead-webhook-key-test-value";
const MARKER = "UNIQUE_DRAFT_MARKER_SHOULD_NEVER_APPEAR_IN_OUTPUT";

function hashBody(body) {
  return createHash("sha256").update(Buffer.from(JSON.stringify(body), "utf8")).digest("hex");
}

function ioBase(dir, fetchFn) {
  const stderr = [];
  const stdout = [];
  return {
    env: { LEAD_WEBHOOK_KEY: SECRET, FDE_FROZEN_DIR: dir },
    fetchFn,
    stderr: { write: (s) => { stderr.push(s); } },
    stdout: { write: (s) => { stdout.push(s); } },
    _stderr: stderr,
    _stdout: stdout,
  };
}

function assertNoLeak(io) {
  const all = io._stderr.join("") + io._stdout.join("");
  assert.equal(all.includes(MARKER), false);
  assert.equal(all.includes(SECRET), false);
}

async function withDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "fde-frozen-sync-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("rejects a bad request id without calling fetch", async () => {
  await withDir(async (dir) => {
    let called = 0;
    const io = ioBase(dir, async () => { called += 1; return new Response("{}"); });
    const code = await run(["--request", "nope", "--dir", dir], io);
    assert.equal(code, 1);
    assert.equal(called, 0);
    assert.equal(io._stderr.join(""), "invalid_request_id\n");
    const out = JSON.parse(io._stdout.join(""));
    assert.equal(out.ok, false);
    assert.equal(out.requestId, "nope");
    assertNoLeak(io);
  });
});

test("match: writes bytes, mode 600, dir 700, prints only metadata", async () => {
  await withDir(async (dir) => {
    const body = { requestId: "REQ-TEST-1", note: MARKER, n: 1 };
    const sha = hashBody(body);
    const io = ioBase(dir, async (url, init) => {
      assert.match(String(url), /requestId=REQ-TEST-1/);
      assert.match(String(init?.headers?.Authorization), /^Bearer /);
      assert.equal(String(init?.headers?.Authorization).includes(SECRET), true);
      return new Response(JSON.stringify({
        requestId: "REQ-TEST-1",
        customerId: "cust_test",
        kind: "enhancement",
        frozenSha256: sha,
        frozenBody: body,
      }), { status: 200 });
    });
    const code = await run(["--request", "REQ-TEST-1", "--sha", sha, "--dir", dir], io);
    assert.equal(code, 0);
    const out = JSON.parse(io._stdout.join(""));
    assert.equal(out.ok, true);
    assert.equal(out.requestId, "REQ-TEST-1");
    assert.equal(out.sha256, sha);
    assert.equal(out.path, path.join(dir, "REQ-TEST-1.json"));
    const written = await readFile(out.path);
    assert.equal(sha256Hex(written), sha);
    assert.deepEqual(JSON.parse(written.toString("utf8")), body);
    const fileMode = (await stat(out.path)).mode & 0o777;
    const dirMode = (await stat(dir)).mode & 0o777;
    assert.equal(fileMode, 0o600);
    assert.equal(dirMode, 0o700);
    const leftovers = (await readdir(dir)).filter((n) => n.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
    assert.equal(io._stderr.join(""), "sync_http 200\n");
    assert.equal(Object.keys(out).sort().join(","), "ok,path,requestId,sha256");
    assertNoLeak(io);
  });
});

test("mismatch: deletes temp, does not write dest, exits non-zero", async () => {
  await withDir(async (dir) => {
    const body = { requestId: "REQ-TEST-2", note: MARKER };
    const io = ioBase(dir, async () => new Response(JSON.stringify({
      requestId: "REQ-TEST-2",
      customerId: "cust_test",
      kind: "enhancement",
      frozenSha256: "a".repeat(64),
      frozenBody: body,
    }), { status: 200 }));
    const code = await run(["--request", "REQ-TEST-2", "--dir", dir], io);
    assert.equal(code, 1);
    const out = JSON.parse(io._stdout.join(""));
    assert.equal(out.ok, false);
    assert.equal(out.requestId, "REQ-TEST-2");
    assert.equal(out.sha256, hashBody(body));
    assert.notEqual(out.sha256, "a".repeat(64));
    await assert.rejects(readFile(path.join(dir, "REQ-TEST-2.json")));
    const leftovers = (await readdir(dir)).filter((n) => n.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
    assert.match(io._stderr.join(""), /sha_mismatch/);
    assertNoLeak(io);
  });
});

test("--sha mismatch fails closed even when frozenSha256 matches", async () => {
  await withDir(async (dir) => {
    const body = { requestId: "REQ-TEST-3", note: MARKER };
    const sha = hashBody(body);
    const io = ioBase(dir, async () => new Response(JSON.stringify({
      requestId: "REQ-TEST-3",
      customerId: "cust_test",
      kind: "enhancement",
      frozenSha256: sha,
      frozenBody: body,
    }), { status: 200 }));
    const other = "b".repeat(64);
    const code = await run(["--request", "REQ-TEST-3", "--sha", other, "--dir", dir], io);
    assert.equal(code, 1);
    const out = JSON.parse(io._stdout.join(""));
    assert.equal(out.ok, false);
    await assert.rejects(readFile(path.join(dir, "REQ-TEST-3.json")));
    assertNoLeak(io);
  });
});
