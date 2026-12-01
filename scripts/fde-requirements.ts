#!/usr/bin/env npx tsx
/**
 * FDE requirements tools. Deterministic checks the FDE runs instead of trusting its own judgement.
 *
 * Customer requirements .md (untrusted data):
 *   npm run fde:requirements -- doc --request REQ-20261129-101500 --envelope-sha <64 hex payloadSha256> \
 *     --file /path/requirements.md [--content-type text/markdown] --out /workspace/releasedesk-state/requirements/REQ-...
 *   Writes customer-doc.<sha12>.json (metadata + redacted text) and customer-doc.<sha12>.data.txt (fenced data
 *   for the FDE to read). Prints metadata only: never the text, never a secret.
 *
 * Requirements document (fde-requirements.v1):
 *   npm run fde:requirements -- validate --file r2.json [--previous r1.json]
 *   Prints {ok, requirementsSha256, scopeSha256, coverage, handoffFields, materialChange, riskProfile} or {ok:false, errors}.
 *   riskProfile is derived (light|standard|full) and is not written into the document or its hashes.
 *
 * Exit 1 on any failure, with the real error. No network, no model calls, no fallbacks.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CustomerDocError,
  ingestCustomerRequirementsDoc,
  renderCustomerDocAsData,
} from "../packages/releasedesk-core/src/requirements/customer-doc.ts";
import {
  RequirementsDocumentSchema,
  checkNextRevision,
  isMaterialChange,
  validateRequirementsDocument,
} from "../packages/releasedesk-core/src/requirements/document.ts";

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

function required(argv: string[], name: string): string {
  const value = arg(argv, name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

function contentTypeFor(file: string): string {
  return file.endsWith(".txt") ? "text/plain" : "text/markdown";
}

export async function runDoc(argv: string[]): Promise<Record<string, unknown>> {
  const file = required(argv, "file");
  const out = required(argv, "out");
  const bytes = new Uint8Array(await readFile(file));
  const doc = ingestCustomerRequirementsDoc({
    requestId: required(argv, "request"),
    envelopeSha256: required(argv, "envelope-sha"),
    filename: path.basename(file),
    contentType: arg(argv, "content-type") ?? contentTypeFor(file),
    bytes,
  });
  await mkdir(out, { recursive: true });
  const stem = `customer-doc.${doc.sha256.slice(0, 12)}`;
  const jsonPath = path.join(out, `${stem}.json`);
  const dataPath = path.join(out, `${stem}.data.txt`);
  await writeFile(jsonPath, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  await writeFile(dataPath, `${renderCustomerDocAsData(doc)}\n`, { mode: 0o600 });
  const { text: _text, ...meta } = doc;
  return { ok: true, ...meta, jsonPath, dataPath };
}

export async function runValidate(argv: string[]): Promise<Record<string, unknown>> {
  const raw = JSON.parse(await readFile(required(argv, "file"), "utf8")) as unknown;
  const result = validateRequirementsDocument(raw);
  if (!result.ok) return { ok: false, errors: result.errors };
  const previousFile = arg(argv, "previous");
  let materialChange: boolean | null = null;
  if (previousFile) {
    const previous = RequirementsDocumentSchema.parse(JSON.parse(await readFile(previousFile, "utf8")));
    const errors = checkNextRevision(previous, result.document);
    if (errors.length > 0) return { ok: false, errors };
    materialChange = isMaterialChange(previous, result.document);
  }
  return {
    ok: true,
    requestId: result.document.requestId,
    pid: result.document.pid,
    revision: result.document.revision,
    requirementsSha256: result.requirementsSha256,
    scopeSha256: result.scopeSha256,
    coverage: result.coverage,
    handoffFields: result.handoffFields,
    materialChange,
    riskProfile: result.riskProfile,
  };
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    const result =
      command === "doc" ? await runDoc(rest) : command === "validate" ? await runValidate(rest) : null;
    if (!result) {
      process.stderr.write("usage: fde-requirements.ts doc|validate ... (see header)\n");
      return 1;
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  } catch (err) {
    const code = err instanceof CustomerDocError ? err.code : "error";
    process.stdout.write(`${JSON.stringify({ ok: false, code, error: (err as Error).message })}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
