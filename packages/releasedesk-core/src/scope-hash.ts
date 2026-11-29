import { createHash } from "node:crypto";

/**
 * Approved-scope hash (scopeSha256). The same bytes always give the same hash: line endings are
 * normalised to \n and trailing whitespace on each line and at the end is removed, so a copy
 * pasted through chat or saved on another machine hashes the same. Anything else (a word, a
 * number, a requirement) changes the hash, which means a new revision and a new approval.
 */
export function normaliseScopeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "")
    .concat("\n");
}

export function scopeSha256Of(text: string): string {
  if (!text.trim()) throw new Error("An empty scope document can't be approved.");
  return createHash("sha256").update(normaliseScopeText(text), "utf8").digest("hex");
}
