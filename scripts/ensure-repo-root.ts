/**
 * Make `npm run grok:estimate` and `grok:release-evidence` work no matter
 * which directory they are launched from. Resolves the monorepo root from
 * this file, builds @releasedesk/core when dist/index.js is missing, and
 * chdirs to the root so process.cwd()-based loaders find the package.
 * Relative --requirements / --repo paths are resolved against the original cwd
 * before the chdir.
 */
import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options?: SpawnSyncOptions,
) => SpawnSyncReturns<string | Buffer>;

export function repoRootFromScript(
  scriptDir = path.dirname(fileURLToPath(import.meta.url)),
): string {
  return path.resolve(scriptDir, "..");
}

export function coreDistPath(root: string): string {
  return path.join(root, "packages", "releasedesk-core", "dist", "index.js");
}

export function ensureCoreDist(root: string, spawn: SpawnFn = spawnSync): string {
  const dist = coreDistPath(root);
  if (existsSync(dist)) return dist;
  const result = spawn("npm", ["run", "-s", "build:core"], { cwd: root, stdio: "inherit" });
  if ((result.status ?? 1) !== 0 || !existsSync(dist)) {
    throw new Error(
      `Cannot find module @releasedesk/core/dist/index.js (expected ${dist}). Run npm run build:core in ${root}.`,
    );
  }
  return dist;
}

const PATH_FLAGS = new Set(["--requirements"]);

/** Resolve relative flag paths against cwd, in place, so a later chdir cannot break them. */
export function resolveCliPaths(argv: string[], cwd: string): string[] {
  const out = [...argv];
  for (let i = 0; i < out.length - 1; i += 1) {
    if (!PATH_FLAGS.has(out[i]!)) continue;
    const value = out[i + 1]!;
    if (value && !value.startsWith("-") && !path.isAbsolute(value)) {
      out[i + 1] = path.resolve(cwd, value);
    }
  }
  return out;
}

export function prepareGrokCli(
  argv: string[] = process.argv,
  options: { root?: string; cwd?: string; spawn?: SpawnFn; chdir?: (dir: string) => void } = {},
): { root: string; argv: string[] } {
  const root = options.root ?? repoRootFromScript();
  ensureCoreDist(root, options.spawn);
  const resolved = resolveCliPaths(argv, options.cwd ?? process.cwd());
  // Copy resolved paths back into the caller's argv (process.argv is used later).
  for (let i = 0; i < resolved.length; i += 1) argv[i] = resolved[i]!;
  const chdir = options.chdir ?? ((dir: string) => process.chdir(dir));
  if ((options.cwd ?? process.cwd()) !== root) chdir(root);
  return { root, argv };
}
