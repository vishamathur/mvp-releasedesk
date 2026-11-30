import { test } from "node:test";
import assert from "node:assert/strict";
import { runDecide } from "./catalogue-decide.mjs";

test("catalog:decide rejects a bad id without calling fetch", async () => {
  let called = 0;
  const stderr = [];
  const code = await runDecide(["--id", "nope", "--action", "approve"], {
    env: { LEAD_WEBHOOK_KEY: "k" },
    fetchFn: async () => { called += 1; return new Response("{}"); },
    stderr: { write: (s) => { stderr.push(s); } },
    stdout: { write: () => {} },
  });
  assert.equal(code, 1);
  assert.equal(called, 0);
  assert.equal(stderr.join(""), "invalid_id\n");
});

test("catalog:decide posts approve and prints only id and status", async () => {
  const stderr = [];
  let body = "";
  const chunks = [];
  const code = await runDecide(["--id", "CAT-abcd1234", "--action", "approve"], {
    env: { LEAD_WEBHOOK_KEY: "k" },
    fetchFn: async (_url, init) => {
      body = String(init?.body);
      assert.match(String(init?.headers?.Authorization), /^Bearer k$/);
      return new Response(JSON.stringify({ ok: true, id: "CAT-abcd1234", status: "approved", approvedBy: "Vishal Mathur" }), { status: 200 });
    },
    stderr: { write: (s) => { stderr.push(s); } },
    stdout: { write: (s) => { chunks.push(s); } },
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(body).action, "approve");
  assert.equal(chunks.join(""), "{\"id\":\"CAT-abcd1234\",\"status\":\"approved\"}\n");
  assert.equal(stderr.join(""), "decide_http 200\n");
});
