import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const doc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "docs", "fde-chat-and-catalogue.md"), "utf8");

test("docs: F1 posting, linear hops, cap, finance and BGE are stated", () => {
  assert.match(doc, /no Shell/);
  assert.match(doc, /PUT https:\/\/releasedesk-fde\.vishalmathur\.workers\.dev\/v1\/conversation-reply/);
  assert.match(doc, /HTTP\/fetch tool/);
  assert.match(doc, /at most three clarifying turns/);
  assert.match(doc, /freezes once/);
  assert.match(doc, /single pass-through to Lead/);
  assert.match(doc, /No retries/);
  assert.match(doc, /@cf\/baai\/bge-small-en-v1\.5/);
  assert.match(doc, /finance-estimate/);
  assert.match(doc, /never an approval/);
  assert.match(doc, /APPROVE catalog:/);
  assert.match(doc, /8 seconds/);
  assert.match(doc, /browser never sees that bearer/);
});
