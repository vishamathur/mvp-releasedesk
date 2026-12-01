/**
 * Read-only flow CLI. Loads a request state file, optionally applies a
 * stage-return, and prints JSON actions. No messages, no Cloudflare, no writes.
 *
 *   npm run flow:next -- --request <id> [--return <file>] [--state-dir <dir>]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nextActions, type FlowState, type NextActionsResult } from "../packages/releasedesk-core/src/handoff/flow-engine.ts";
import {
  DEFAULT_STATE_DIR,
  assertNoProse,
  flowStateFromRequestRecord,
} from "../packages/releasedesk-core/src/handoff/flow-state.ts";
import { loadProcessDefinitionsSync } from "../packages/releasedesk-core/src/handoff/processes.ts";

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

export type FlowNextOutput = {
  ok: boolean;
  requestId?: string;
  pid?: string;
  stage?: string;
  status?: string;
  actions?: NextActionsResult extends { actions: infer A } ? A : never;
  state?: FlowState;
  code?: string;
  errors?: string[];
};

function fail(errors: string[], code = "usage", extra: Partial<FlowNextOutput> = {}): { code: number; output: FlowNextOutput } {
  return { code: 2, output: { ok: false, code, errors, ...extra } };
}

export function runFlowNext(argv: string[]): { code: number; output: FlowNextOutput } {
  const requestId = arg(argv, "request");
  const returnPath = arg(argv, "return");
  const stateDir = arg(argv, "state-dir") ?? DEFAULT_STATE_DIR;
  if (!requestId) {
    return fail(["Usage: npm run flow:next -- --request <id> [--return <file>] [--state-dir <dir>]"]);
  }

  const statePath = path.resolve(stateDir, `${requestId}.json`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return fail([`Cannot read ${statePath}: ${reason}`], "io");
  }

  const loaded = flowStateFromRequestRecord(raw);
  if (!loaded.ok) return fail(loaded.errors, "invalid_state");
  const prose = assertNoProse(loaded.state);
  if (prose.length > 0) return fail(prose, "prose_leaked");

  let stageReturn: unknown | null = null;
  if (returnPath) {
    try {
      stageReturn = JSON.parse(readFileSync(path.resolve(returnPath), "utf8")) as unknown;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return fail([`Cannot read --return ${returnPath}: ${reason}`], "io", { requestId });
    }
  }

  const processes = loadProcessDefinitionsSync(WORKSPACE_ROOT);
  const result = nextActions(loaded.state, stageReturn, { processes });
  if (!result.ok) {
    return {
      code: 1,
      output: {
        ok: false,
        requestId,
        pid: loaded.state.pid,
        stage: result.state.stage,
        status: result.state.status,
        code: result.code,
        errors: result.errors,
        state: result.state,
      },
    };
  }
  const leaked = assertNoProse(result.state) ;
  if (leaked.length) return fail(leaked, "prose_leaked", { requestId });
  return {
    code: 0,
    output: {
      ok: true,
      requestId,
      pid: result.state.pid,
      stage: result.state.stage,
      status: result.state.status,
      actions: result.actions,
      state: result.state,
    },
  };
}

export function main(argv: string[]): number {
  const { code, output } = runFlowNext(argv);
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main(process.argv.slice(2)));
}
