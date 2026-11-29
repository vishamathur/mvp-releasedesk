/**
 * Secret detection and redaction for untrusted requirements text.
 *
 * Used on the customer requirements `.md` before any bot reads it and on the
 * FDE's requirements document before it is hashed. A match is redacted, never
 * echoed: callers get the type and line only.
 */

export type SecretMatch = { type: string; line: number };

type SecretPattern = { type: string; pattern: RegExp };

/** Multi-line private key blocks are handled first so the whole block is removed. */
const PEM_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

const SECRET_PATTERNS: readonly SecretPattern[] = [
  { type: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { type: "xai-key", pattern: /\bxai-[A-Za-z0-9]{20,}\b/g },
  { type: "openai-style-key", pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { type: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { type: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { type: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  { type: "url-credentials", pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/gi },
  {
    type: "assigned-secret",
    pattern:
      /\b(?:api[_-]?key|secret(?:[_-]?key)?|passw(?:or)?d|pwd|access[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret)\b\s*[:=]\s*["']?[^\s"'`]{8,}["']?/gi,
  },
];

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/** Find secrets without returning their values. */
export function findSecrets(text: string): SecretMatch[] {
  return redactSecrets(text).matches;
}

/** Replace every secret with `[REDACTED:<type>]`. The original value is never returned. */
export function redactSecrets(text: string): { text: string; matches: SecretMatch[] } {
  const matches: SecretMatch[] = [];
  let out = text.replace(PEM_BLOCK, (block, offset: number) => {
    matches.push({ type: "private-key", line: lineOf(text, offset) });
    const lines = block.split("\n").length;
    return "[REDACTED:private-key]" + "\n".repeat(Math.max(0, lines - 1));
  });
  for (const { type, pattern } of SECRET_PATTERNS) {
    const source = out;
    out = out.replace(pattern, (_m, offset: number) => {
      matches.push({ type, line: lineOf(source, offset) });
      return `[REDACTED:${type}]`;
    });
  }
  matches.sort((a, b) => a.line - b.line || a.type.localeCompare(b.type));
  return { text: out, matches };
}
