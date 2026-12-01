import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  coreDistPath,
  ensureCoreDist,
  prepareGrokCli,
  repoRootFromScript,
  resolveCliPaths,
  type SpawnFn,
} from "./ensure-repo-root.ts";

test("repoRootFromScript is the monorepo root that holds packages/releasedesk-core", () => {
  const root = repoRootFromScript();
  assert.equal(root, path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
  assert.ok(coreDistPath(root).endsWith(path.join("packages", "releasedesk-core", "dist", "index.js")));
});

test("ensureCoreDist is a no-op when dist already exists", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rd-core-"));
  const dist = coreDistPath(dir);
  mkdirSync(path.dirname(dist), { recursive: true });
  writeFileSync(dist, "export {}\n");
  const spawn: SpawnFn = () => {
    throw new Error("spawn should not run when dist exists");
  };
  assert.equal(ensureCoreDist(dir, spawn), dist);
});

test("ensureCoreDist builds core when dist is missing, then returns the path", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rd-core-missing-"));
  const dist = coreDistPath(dir);
  const spawn: SpawnFn = () => {
    mkdirSync(path.dirname(dist), { recursive: true });
    writeFileSync(dist, "export {}\n");
    return { status: 0 } as ReturnType<SpawnFn>;
  };
  assert.equal(ensureCoreDist(dir, spawn), dist);
});

test("ensureCoreDist throws the module-not-found message when the build fails", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rd-core-fail-"));
  const spawn: SpawnFn = () => ({ status: 1 } as ReturnType<SpawnFn>);
  assert.throws(
    () => ensureCoreDist(dir, spawn),
    /Cannot find module @releasedesk\/core\/dist\/index\.js/,
  );
});

test("resolveCliPaths makes --requirements absolute against the original cwd", () => {
  const cwd = path.join(path.sep, "tmp", "caller");
  const argv = ["estimate", "--request", "REQ-1", "--requirements", "r1.json"];
  const out = resolveCliPaths(argv, cwd);
  assert.equal(out[4], path.resolve(cwd, "r1.json"));
  assert.equal(argv[4], "r1.json");
});

test("prepareGrokCli chdirs to the repo root and preserves an absolute requirements path", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rd-core-prep-"));
  const dist = coreDistPath(dir);
  mkdirSync(path.dirname(dist), { recursive: true });
  writeFileSync(dist, "export {}\n");
  const callerCwd = path.join(path.sep, "tmp", "ca-cwd");
  const argv = ["node", "script.ts", "estimate", "--requirements", "baseline/r1.json"];
  let chdirTo: string | null = null;
  const result = prepareGrokCli(argv, {
    root: dir,
    cwd: callerCwd,
    spawn: () => {
      throw new Error("dist exists");
    },
    chdir: (d) => {
      chdirTo = d;
    },
  });
  assert.equal(result.root, dir);
  assert.equal(chdirTo, dir);
  assert.equal(argv[4], path.resolve(callerCwd, "baseline/r1.json"));
});
