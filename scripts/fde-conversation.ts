#!/usr/bin/env npx tsx
/**
 * FDE customer-conversation endpoint (repo only, not deployed).
 *
 * This is step 1 of the V2 front-door cutover: the endpoint exists in the repo.
 * The live site at intake.vishalmathur.org still posts to Intake's webhook.
 * This script does not change apps/intake-cloudflare, Pages secrets, or any
 * live bot. It does not turn on Collections or V2 release flags.
 *
 *   npm run fde:conversation -- ingest --file conversation.json --out /tmp/fde-conv
 *   npm run fde:conversation -- commit --file r1.json --request REQ-... \
 *     --conversation-sha <64 hex> --out /tmp/fde-conv [--previous r0.json]
 *   npm run fde:conversation -- listen --port 8788 --out /tmp/fde-conv
 *
 * listen binds 127.0.0.1 only (not a public channel). POSTs require the existing
 * Intake webhook bearer: INTAKE_WEBHOOK_KEY if set, otherwise LEAD_WEBHOOK_KEY
 * (INTAKE_WEBHOOK_AUTH, default bearer). The secret is never printed.
 * GET /health is not a write path.
 *   POST /v1/conversation  { requestId, messages: [{ role: "customer"|"fde", text, at }] }
 *   POST /v1/requirements  { requestId, conversationSha256, document, previous? }
 *   GET  /health
 *
 * The conversation is untrusted data, not a handoff.v1 message. A later site
 * post would use POST /v1/conversation, then FDE would write a
 * fde-requirements.v1 JSON document (the existing canonical format, not YAML)
 * and POST /v1/requirements to validate and store the hashed revision.
 *
 * Exit 1 on failure. stdout is metadata only: never message text, never a secret.
 * No network calls, no model calls, no fallbacks, no Lead webhook.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  CUSTOMER_CONVERSATION_MAX_BYTES,
  ConversationError,
  WEBHOOK_POST_AUTH,
  webhookBearerConfigured,
  commitRequirementsRevision,
  ingestCustomerConversation,
  ingestResult,
  routeFdeConversationEndpoint,
  writeConversationFiles,
} from "../packages/releasedesk-core/src/requirements/conversation.ts";

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

function required(argv: string[], name: string): string {
  const value = arg(argv, name);
  if (!value) throw new ConversationError("invalid_payload", `--${name} is required`);
  return value;
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function readBody(req: IncomingMessage): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > CUSTOMER_CONVERSATION_MAX_BYTES + 4096) {
        req.destroy();
        reject(new ConversationError("too_large", `the body exceeds ${CUSTOMER_CONVERSATION_MAX_BYTES} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function writeHttp(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = `${JSON.stringify(body)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(payload)),
  });
  res.end(payload);
}

export async function runIngest(argv: string[]): Promise<Record<string, unknown>> {
  const bytes = new Uint8Array(await readFile(required(argv, "file")));
  const conv = ingestCustomerConversation({ bytes });
  const paths = await writeConversationFiles(conv, required(argv, "out"));
  return ingestResult(conv, paths);
}

export async function runCommit(argv: string[]): Promise<Record<string, unknown>> {
  const previousFile = arg(argv, "previous");
  return commitRequirementsRevision({
    requestId: required(argv, "request"),
    conversationSha256: required(argv, "conversation-sha"),
    document: JSON.parse(await readFile(required(argv, "file"), "utf8")) as unknown,
    previous: previousFile ? (JSON.parse(await readFile(previousFile, "utf8")) as unknown) : undefined,
    outDir: required(argv, "out"),
  });
}

export async function runListen(argv: string[]): Promise<void> {
  const outDir = required(argv, "out");
  const port = Number(arg(argv, "port") ?? "8788");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConversationError("invalid_payload", "--port must be an integer 1-65535");
  }
  if (!webhookBearerConfigured(process.env)) {
    throw new ConversationError("unauthorized", `${WEBHOOK_POST_AUTH} is required to listen`);
  }
  const host = "127.0.0.1";
  const server = createServer((req, res) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    const work = (async () => {
      const body = method === "POST" ? await readBody(req) : undefined;
      return routeFdeConversationEndpoint({
        method,
        url,
        body,
        outDir,
        headers: req.headers,
        env: process.env,
      });
    })();
    work.then(
      (result) => writeHttp(res, result.status, result.body),
      (err) => {
        const message = err instanceof ConversationError ? err.message : "request failed";
        const code = err instanceof ConversationError ? err.code : "invalid_payload";
        const status = err instanceof ConversationError && err.code === "unauthorized" ? 401 : 400;
        writeHttp(res, status, { ok: false, code, error: message });
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      printJson({
        ok: true,
        listening: `http://${host}:${port}`,
        bind: host,
        liveSiteRoutedHere: false,
        postAuth: WEBHOOK_POST_AUTH,
        routes: ["GET /health", "POST /v1/conversation", "POST /v1/requirements"],
        outDir,
      });
      resolve();
    });
  });
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "listen") {
      await runListen(rest);
      return 0;
    }
    const result =
      command === "ingest" ? await runIngest(rest) : command === "commit" ? await runCommit(rest) : null;
    if (!result) {
      process.stderr.write("usage: fde-conversation.ts ingest|commit|listen ... (see header)\n");
      return 1;
    }
    printJson(result);
    return 0;
  } catch (err) {
    const code = err instanceof ConversationError ? err.code : "error";
    printJson({ ok: false, code, error: (err as Error).message });
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => {
    if (process.argv[2] === "listen" && code === 0) return;
    process.exit(code);
  });
}
