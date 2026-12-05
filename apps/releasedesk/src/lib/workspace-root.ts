import path from "node:path";

/** Repository root: two levels above apps/releasedesk when the app runs from its own folder, else the cwd. */
export function workspaceRoot(): string {
  if (process.cwd().endsWith(`${path.sep}releasedesk`) || process.cwd().endsWith("/releasedesk")) {
    return path.join(process.cwd(), "..", "..");
  }
  return process.cwd();
}
