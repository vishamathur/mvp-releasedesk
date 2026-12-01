#!/usr/bin/env npx tsx
/**
 * Wrapper for grok:estimate and grok:release-evidence. The .mts extension
 * forces ESM even when tsx is launched from a directory whose nearest
 * package.json is not "type": "module". Ensures @releasedesk/core is built
 * and the process is in the repo root, then runs the CLI.
 */
import { pathToFileURL } from "node:url";
import { prepareGrokCli } from "./ensure-repo-root.ts";

async function main(): Promise<void> {
  prepareGrokCli();
  const { runCli } = await import("./grok-function-calling.ts");
  const out = await runCli(process.argv.slice(2));
  console.log(JSON.stringify(out, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
