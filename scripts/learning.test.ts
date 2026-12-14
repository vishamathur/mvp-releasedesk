import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { LEARNING_SKIPPED_LINE } from "../packages/releasedesk-core/src/learning/flag.ts";
import { runLearning } from "./learning.ts";

const fixture = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../packages/releasedesk-core/src/learning/__fixtures__/req-learn.jsonl",
);

describe("learning CLI", () => {
  it("skips every subcommand when the flag is off and writes nothing", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "learn-off-"));
    const env = { RELEASEDESK_LEARNING_DIR: path.join(dir, "out"), RELEASEDESK_LOG_DIR: path.join(dir, "log") };
    for (const argv of [["record", "--all"], ["stats", "--json"], ["propose"], ["retro", "--request", "REQ-LEARN-1"]]) {
      assert.equal(runLearning(argv, env), LEARNING_SKIPPED_LINE);
    }
    await assert.rejects(readdir(path.join(dir, "out")));
    await rm(dir, { recursive: true, force: true });
  });

  it("records, prints stats, and proposes under the learning dir", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "learn-on-"));
    const logDir = path.join(dir, "log");
    const learnDir = path.join(dir, "out");
    await import("node:fs/promises").then((fs) => fs.mkdir(logDir));
    await writeFile(path.join(logDir, "REQ-LEARN-1.jsonl"), await readFile(fixture));
    const env = { RELEASEDESK_LEARNING: "1", RELEASEDESK_LOG_DIR: logDir, RELEASEDESK_LEARNING_DIR: learnDir };
    assert.match(runLearning(["record", "--all"], env), /wrote [1-9]/);
    const stats = JSON.parse(runLearning(["stats", "--json"], env)) as { n: number; failedInputDetail: string };
    assert.ok(stats.n > 0);
    runLearning(["propose"], env);
    const top = await readdir(learnDir);
    assert.deepEqual(top.sort(), ["outcomes.jsonl", "proposals"]);
    const proposals = await readdir(path.join(learnDir, "proposals"));
    assert.ok(proposals.includes("INDEX.md"));
    await rm(dir, { recursive: true, force: true });
  });
});
