/**
 * Make `npm run grok:estimate` and `grok:release-evidence` work no matter
 * which directory they are launched from. Resolves the monorepo root from
 * this file, builds @releasedesk/core when dist/index.js is missing, and
 * chdirs to the root so process.cwd()-based loaders find the package.
 * Relative --requirements / --repo paths are resolved against the original cwd
 * before the chdir.
 */
import { register } from "node:module";
import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

export type CoreMode = "dist" | "source";

/**
 * Make `@releasedesk/core` importable no matter what: use dist when it exists or builds; when it
 * cannot be built, map the package to its TypeScript source (tsx runs it) and say so on stderr.
 * Never throws for a missing build, so an estimate cannot silently fall back to the example catalogue.
 */
export function ensureCoreRuntime(
  root: string,
  spawn: SpawnFn = spawnSync,
  registerAlias: (root: string) => void = registerCoreSourceAlias,
): CoreMode {
  try {
    ensureCoreDist(root, spawn);
    return "dist";
  } catch (err) {
    process.stderr.write(
      `grok cli: @releasedesk/core build unavailable (${err instanceof Error ? err.message : String(err)}). Running from source.\n`,
    );
    registerAlias(root);
    return "source";
  }
}

/** Resolve hook source: `@releasedesk/core` and `@releasedesk/core/handoff-log` to the TypeScript files. */
export function coreAliasHookSource(root: string): string {
  const base = pathToFileURL(path.join(root, "packages", "releasedesk-core", "src") + path.sep).href;
  return `const BASE = ${JSON.stringify(base)};
const MAP = { "@releasedesk/core": "index.ts", "@releasedesk/core/handoff-log": "handoff/log.ts" };
export async function resolve(specifier, context, next) {
  if (Object.hasOwn(MAP, specifier)) return { url: BASE + MAP[specifier], shortCircuit: true };
  return next(specifier, context);
}
`;
}

export function registerCoreSourceAlias(root: string): void {
  const hook = `data:text/javascript,${encodeURIComponent(coreAliasHookSource(root))}`;
  register(hook, import.meta.url);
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
  ensureCoreRuntime(root, options.spawn);
  const resolved = resolveCliPaths(argv, options.cwd ?? process.cwd());
  // Copy resolved paths back into the caller's argv (process.argv is used later).
  for (let i = 0; i < resolved.length; i += 1) argv[i] = resolved[i]!;
  const chdir = options.chdir ?? ((dir: string) => process.chdir(dir));
  if ((options.cwd ?? process.cwd()) !== root) chdir(root);
  return { root, argv };
}
