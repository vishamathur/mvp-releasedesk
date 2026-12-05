// Test-only: HMAC headers for the desk-summary purpose (the existing fallback path).
import { purposeSign } from "./helpers.mjs";
export function deskSignHeaders(secret, body) {
  const ts = Math.floor(Date.now() / 1000), raw = JSON.stringify(body);
  return { "X-Intake-Timestamp": String(ts), "X-Intake-Signature": purposeSign(secret, "desk-summary", `desk-summary.v1.${ts}.${raw}`) };
}
