/**
 * Read-only flow CLI. Loads a request state file, optionally applies a
 * stage-return, and prints JSON actions. No messages, no Cloudflare, no writes.
 *
 *   npm run flow:next -- --request <id> [--return <file>] [--state-dir <dir>] [--customer-active]
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  nextActions,
  type FlowAction,
  type FlowState,
} from "../packages/releasedesk-core/src/handoff/flow-engine.ts";
import {
  DEFAULT_STATE_DIR,
  assertNoProse,
  flowStateFromHandoff,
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

export function flag(argv: string[], name: string): boolean {
  return argv.includes(`--${name}`);
}

export type FlowErrorAction = { type: "error"; code: string; reason: string };

export type FlowNextOutput = {
  ok: boolean;
  requestId?: string;
  pid?: string;
  stage?: string;
  status?: string;
  actions?: Array<FlowAction | FlowErrorAction>;
  state?: FlowState;
  code?: string;
  errors?: string[];
};

function errorResult(
  code: string,
  reason: string,
  extra: Partial<FlowNextOutput> = {},
  exit = 2,
): { code: number; output: FlowNextOutput } {
  return {
    code: exit,
    output: {
      ok: false,
      code,
      errors: [reason],
      actions: [{ type: "error", code, reason }],
      ...extra,
    },
  };
}

export function runFlowNext(argv: string[]): { code: number; output: FlowNextOutput } {
  const requestId = arg(argv, "request");
  const returnPath = arg(argv, "return");
  const stateDir = arg(argv, "state-dir") ?? DEFAULT_STATE_DIR;
  const customerActive = flag(argv, "customer-active");
  if (!requestId) {
    return errorResult(
      "usage",
      "Usage: npm run flow:next -- --request <id> [--return <file>] [--state-dir <dir>] [--customer-active]",
    );
  }

  const statePath = path.resolve(stateDir, `${requestId}.json`);
  let stageReturn: unknown | null = null;
  if (returnPath) {
    const abs = path.resolve(returnPath);
    if (!existsSync(abs)) {
      return errorResult("missing_return", `Return file not found: ${abs}`, { requestId });
    }
    try {
      stageReturn = JSON.parse(readFileSync(abs, "utf8")) as unknown;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return errorResult("invalid_return", `Cannot parse --return ${returnPath}: ${reason}`, { requestId });
    }
  }

  let loaded;
  if (!existsSync(statePath)) {
    if (!stageReturn) {
      return errorResult(
        "missing_state",
        `State file not found: ${statePath}. Pass --return <handoff.json> to derive structured state from the stage-return, or write ${statePath} (no customer prose).`,
        { requestId },
      );
    }
    loaded = flowStateFromHandoff(stageReturn, { customerActive });
    if (!loaded.ok) return errorResult("invalid_state", loaded.errors.join("; "), { requestId });
  } else {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return errorResult("invalid_state", `Cannot parse ${statePath}: ${reason}`, { requestId });
    }
    loaded = flowStateFromRequestRecord(raw);
    if (!loaded.ok) return errorResult("invalid_state", loaded.errors.join("; "), { requestId });
    if (customerActive) loaded.state.customerActive = true;
  }

  const prose = assertNoProse(loaded.state);
  if (prose.length > 0) return errorResult("prose_leaked", prose.join("; "), { requestId });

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
        actions: [{ type: "error", code: result.code, reason: result.errors.join("; ") }],
        state: result.state,
      },
    };
  }
  const leaked = assertNoProse(result.state);
  if (leaked.length) return errorResult("prose_leaked", leaked.join("; "), { requestId });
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
