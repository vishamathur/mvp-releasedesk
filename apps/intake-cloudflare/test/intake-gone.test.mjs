import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";
import { testEnv, jsonReq, getReq, call, blockNetwork } from "./helpers.mjs";
import { beforeEach, afterEach } from "node:test";

let restore;
beforeEach(() => { restore = blockNetwork(); });
afterEach(() => restore());

test("POST /api/intake.php is gone and does not forward", async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response("{}", { status: 200 }); };
  try {
    const r = await call(worker, testEnv({ LEAD_WEBHOOK_URL: "https://hooks.example/intake-routine", LEAD_WEBHOOK_KEY: "k" }), jsonReq("/api/intake.php", { route: "er", consent: true, need: "should not be forwarded" }));
    assert.equal(r.status, 410);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "gone");
  } finally { globalThis.fetch = real; }
  assert.equal(seen.length, 0);
});

test("GET /api/intake.php is also gone", async () => {
  const r = await call(worker, testEnv(), getReq("/api/intake.php"));
  assert.equal(r.status, 410);
  assert.equal(r.json.error, "gone");
});
