import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { OutcomeSchema, type OutcomeV1 } from "./schema.js";

export type MalformedOutcome = { line: number; error: string };

export type OutcomeRead = { rows: OutcomeV1[]; malformed: MalformedOutcome[] };

export interface OutcomeStore {
  append(rows: readonly OutcomeV1[]): { written: number; skipped: number };
  read(): OutcomeRead;
}

export function assertInside(root: string, target: string): string {
  const base = path.resolve(root);
  const file = path.resolve(target);
  if (file !== base && !file.startsWith(base + path.sep)) {
    throw new Error("path escapes the learning dir");
  }
  return file;
}

export class FileOutcomeStore implements OutcomeStore {
  constructor(private readonly dir: string) {}

  append(rows: readonly OutcomeV1[]): { written: number; skipped: number } {
    if (rows.length === 0) return { written: 0, skipped: 0 };
    const file = assertInside(this.dir, path.join(this.dir, "outcomes.jsonl"));
    mkdirSync(this.dir, { recursive: true });
    const existing = this.read();
    const seen = new Set(existing.rows.map((row) => row.id));
    const fresh = rows.filter((row) => !seen.has(row.id));
    if (fresh.length === 0) return { written: 0, skipped: rows.length };
    const text = fresh.map((row) => JSON.stringify(OutcomeSchema.parse(row))).join("\n") + "\n";
    appendFileSync(file, text, "utf8");
    return { written: fresh.length, skipped: rows.length - fresh.length };
  }

  read(): OutcomeRead {
    const file = assertInside(this.dir, path.join(this.dir, "outcomes.jsonl"));
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { rows: [], malformed: [] };
      throw err;
    }
    const rows: OutcomeV1[] = [];
    const malformed: MalformedOutcome[] = [];
    text.split(/\r?\n/).forEach((raw, index) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      try {
        const parsed = OutcomeSchema.safeParse(JSON.parse(trimmed) as unknown);
        if (parsed.success) rows.push(parsed.data);
        else malformed.push({ line: index + 1, error: parsed.error.issues.map((issue) => issue.message).join("; ") });
      } catch (err) {
        malformed.push({ line: index + 1, error: err instanceof Error ? err.message : "Invalid JSON" });
      }
    });
    return { rows, malformed };
  }
}

export function appendOutcomes(rows: readonly OutcomeV1[], dir: string): { written: number; skipped: number } {
  return new FileOutcomeStore(dir).append(rows);
}

export function readOutcomes(dir: string): OutcomeRead {
  return new FileOutcomeStore(dir).read();
}
