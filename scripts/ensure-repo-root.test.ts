import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  coreDistPath,
  ensureCoreDist,
  ensureCoreRuntime,
  coreAliasHookSource,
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

test("the grok CLI wrapper loads as ESM when tsx is launched from another cwd", () => {
  const root = repoRootFromScript();
  const tsx = path.join(root, "node_modules", ".bin", "tsx");
  const wrapper = path.join(root, "scripts", "run-grok-function-calling.mts");
  assert.ok(existsSync(tsx), "tsx binary");
  assert.ok(existsSync(wrapper), "wrapper");
  const result = spawnSync(tsx, [wrapper], { cwd: tmpdir(), encoding: "utf8", timeout: 30_000 });
  const text = `${result.stdout ?? ""}
${result.stderr ?? ""}`;
  assert.doesNotMatch(text, /Top-level await|cjs output format/i);
  assert.match(text, /--request REQ/);
});

test("ensureCoreRuntime falls back to source (never throws) when the build fails, and says so", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rd-core-src-"));
  let aliased = "";
  const mode = ensureCoreRuntime(dir, () => ({ status: 1 } as ReturnType<SpawnFn>), (root) => {
    aliased = root;
  });
  assert.equal(mode, "source");
  assert.equal(aliased, dir);
});

test("ensureCoreRuntime uses dist when it is there", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rd-core-dist-"));
  mkdirSync(path.dirname(coreDistPath(dir)), { recursive: true });
  writeFileSync(coreDistPath(dir), "export {}\n");
  assert.equal(ensureCoreRuntime(dir, undefined, () => assert.fail("no alias expected")), "dist");
});

test("source alias loads the real estimate path without packages/releasedesk-core/dist", () => {
  const root = repoRootFromScript();
  const code = `
    import { register } from "node:module";
    import { coreAliasHookSource } from ${JSON.stringify(pathToFileURLHref(path.join(root, "scripts", "ensure-repo-root.ts")))};
    register("data:text/javascript," + encodeURIComponent(coreAliasHookSource(${JSON.stringify(root)})), import.meta.url);
    const m = await import(${JSON.stringify(pathToFileURLHref(path.join(root, "apps/releasedesk/src/lib/function-calling/change-analyst-estimate.ts")))});
    console.log(typeof m.runChangeAnalystEstimate);
  `;
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /function/);
  assert.ok(coreAliasHookSource(root).includes("handoff/log.ts"));
});

function pathToFileURLHref(p: string): string {
  return new URL(`file://${p}`).href;
}
