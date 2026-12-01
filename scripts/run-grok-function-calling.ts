#!/usr/bin/env npx tsx
/**
 * Wrapper for grok:estimate and grok:release-evidence. Ensures @releasedesk/core
 * is built and the process is in the repo root, then runs the CLI.
 */
import { pathToFileURL } from "node:url";
import { prepareGrokCli } from "./ensure-repo-root.ts";

prepareGrokCli();

const { runCli } = await import("./grok-function-calling.ts");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runCli(process.argv.slice(2)).then(
    (out) => console.log(JSON.stringify(out, null, 2)),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
