/**
 * RELEASEDESK_LEARNING is off unless the value is exactly "1" (same rule as
 * RELEASEDESK_DELIVERY_REPORT). Callers must check this before any read or write.
 */
export const LEARNING_FLAG = "RELEASEDESK_LEARNING";
export const LEARNING_DIR_ENV = "RELEASEDESK_LEARNING_DIR";
export const REPORT_DATA_DIR_ENV = "RELEASEDESK_REPORT_DATA_DIR";
export const DEFAULT_LEARNING_DIR = "/workspace/releasedesk-learning";

export const LEARNING_SKIPPED_LINE = `Learning skipped: ${LEARNING_FLAG} is not 1.`;

export function learningEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[LEARNING_FLAG]?.trim() === "1";
}

/** Learning dir, then the report data dir, then the box default. Does not touch the filesystem. */
export function resolveLearningDir(env: Record<string, string | undefined> = process.env): string {
  const own = env[LEARNING_DIR_ENV]?.trim();
  if (own) return own;
  const report = env[REPORT_DATA_DIR_ENV]?.trim();
  if (report) return report;
  return DEFAULT_LEARNING_DIR;
}
