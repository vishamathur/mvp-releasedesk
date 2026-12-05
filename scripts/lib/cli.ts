/** Shared CLI helpers for scripts/*.ts. */
import { pathToFileURL } from "node:url";

/** True when the module at `metaUrl` is the process entry point (not imported by a test or another script). */
export function isDirectRun(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(entry).href === metaUrl;
  } catch {
    return false;
  }
}

/** Value after `--name`, or undefined when absent or when the next token is another flag. */
export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) return undefined;
  return value;
}

export function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}
