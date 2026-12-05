// Desk outbox: the box commits small JSON request files to the `desk-publish` branch; the desk-sign-publish workflow validates
// them and posts them to the intake site authenticated by the run's GitHub OIDC token (Authorization: Bearer). There is no shared
// secret anywhere in this path. Nothing here ever executes file content: a file is only parsed as JSON and checked against a fixed
// schema. The OIDC token is a short-lived bearer: it is masked in the log and never returned or written to a result.
import { APP_MAX_BODY, deskValidate } from "../../src/worker.mjs";

export const OUTBOX_SCHEMA = "desk-outbox.v1";
export const RESULT_SCHEMA = "desk-result.v1";
export const BRANCH = "desk-publish";
export const OUTBOX_DIR = "desk/outbox";
export const RESULTS_DIR = "desk/results";
export const SITE = "https://intake.vishalmathur.org";
export const MAX_FILE_BYTES = 20000;
export const MAX_PER_RUN = 10;

/** publicSafe kinds carry only stages and counts and may live in a public repository. The others carry customer-derived text. */
export const KINDS = {
  "desk-summary": { path: "/api/desk-update.php", publicSafe: true },
  "lead-update": { path: "/api/lead-update.php", publicSafe: false },
  "finance-estimate": { path: "/api/finance-estimate.php", publicSafe: false },
};
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
export const NAME_RE = /^(desk-summary|lead-update|finance-estimate)-([A-Za-z0-9][A-Za-z0-9-]{7,63})\.json$/;
const TOP_KEYS = ["v", "schema", "kind", "id", "payload"];
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const byteLen = (s) => Buffer.byteLength(s, "utf8");

/**
 * Parses one outbox file. Returns { ok: true, kind, id, raw, body } or { ok: false, error } where error is a short code
 * (never file content). `repoPrivate` must be true for the kinds that carry customer-derived text.
 */
export function parseOutbox(name, text, { repoPrivate = false } = {}) {
  if (typeof name !== "string" || !NAME_RE.test(name)) return { ok: false, error: "name" };
  if (typeof text !== "string" || byteLen(text) > MAX_FILE_BYTES) return { ok: false, error: "too_large" };
  let doc;
  try { doc = JSON.parse(text); } catch { return { ok: false, error: "json" }; }
  if (!isObj(doc) || Object.keys(doc).length !== TOP_KEYS.length || !TOP_KEYS.every((k) => Object.prototype.hasOwnProperty.call(doc, k))) return { ok: false, error: "shape" };
  if (doc.v !== 1 || doc.schema !== OUTBOX_SCHEMA) return { ok: false, error: "schema" };
  if (typeof doc.kind !== "string" || !Object.prototype.hasOwnProperty.call(KINDS, doc.kind)) return { ok: false, error: "kind" };
  if (typeof doc.id !== "string" || !ID_RE.test(doc.id)) return { ok: false, error: "id" };
  if (name !== `${doc.kind}-${doc.id}.json`) return { ok: false, error: "name_mismatch" };
  if (!KINDS[doc.kind].publicSafe && !repoPrivate) return { ok: false, error: "private_repo_required" };
  if (doc.kind === "desk-summary") {
    const [errors, norm] = deskValidate(doc.payload);
    if (errors.length) return { ok: false, error: "payload_invalid" };
    return { ok: true, kind: doc.kind, id: doc.id, body: norm, raw: JSON.stringify(norm) };
  }
  if (!isObj(doc.payload)) return { ok: false, error: "payload_invalid" };
  const raw = JSON.stringify(doc.payload);
  if (byteLen(raw) > APP_MAX_BODY) return { ok: false, error: "payload_too_large" };
  return { ok: true, kind: doc.kind, id: doc.id, body: doc.payload, raw };
}

/** Asks the Actions runtime for this job's OIDC token for `audience`. Returns the JWT (callers must mask it) or throws a value-free error. */
export async function requestOidcToken(env, { audience = SITE, fetchImpl = fetch } = {}) {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL, bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer) throw new Error("oidc_not_available: the job needs `permissions: id-token: write`");
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("oidc_request_url_not_https");
  u.searchParams.set("audience", audience);
  const res = await fetchImpl(u.toString(), { headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json" }, signal: AbortSignal.timeout(20000), redirect: "error" });
  if (!res.ok) throw new Error(`oidc_request_failed_http_${res.status}`);
  const j = await res.json().catch(() => null);
  if (typeof j?.value !== "string" || j.value.split(".").length !== 3) throw new Error("oidc_request_bad_response");
  return j.value;
}

async function postWithOidc(parsed, token, fetchImpl) {
  const res = await fetchImpl(SITE + KINDS[parsed.kind].path, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    // Cloudflare answers 1010 to the default runtime user agent, so send a plain curl-style one.
    headers: { "Content-Type": "application/json", "User-Agent": "curl/8 releasedesk-desk-outbox", Authorization: `Bearer ${token}` },
    body: parsed.raw,
  });
  let body = null; try { body = JSON.parse(await res.text()); } catch { body = null; }
  return { status: res.status, body };
}

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const record = (id, kind, f, response) => {
  const r = { v: 1, schema: RESULT_SCHEMA, id, kind, httpStatus: f.httpStatus, ok: f.ok, error: f.error ?? null, at: nowIso() };
  if (response !== undefined) r.response = response;
  return r;
};

/**
 * Processes outbox files. files: [{ name, text }]. done: Set of names that already have a result. Returns [{ name, result }].
 * An invalid file gets a failed result (so it is not retried forever); a file that already has a result is skipped.
 * The site's response body is kept in the result only for kinds that are not public-safe, which require a private repo.
 */
export async function processOutbox({ files, done = new Set(), token, repoPrivate = false, fetchImpl = fetch }) {
  const out = [];
  let n = 0;
  for (const { name, text } of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const m = NAME_RE.exec(name);
    if (!m || done.has(name)) continue;
    if (n++ >= MAX_PER_RUN) break;
    const parsed = parseOutbox(name, text, { repoPrivate });
    if (!parsed.ok) { out.push({ name, result: record(m[2], m[1], { httpStatus: 0, ok: false, error: parsed.error }) }); continue; }
    try {
      const p = await postWithOidc(parsed, token, fetchImpl);
      const status = p.status, body = p.body, ok = body?.ok !== false, error = typeof body?.error === "string" ? body.error.slice(0, 40) : null;
      const good = ok && status >= 200 && status < 300;
      const response = !KINDS[parsed.kind].publicSafe && body && byteLen(JSON.stringify(body)) <= 12000 ? body : undefined;
      out.push({ name, result: record(parsed.id, parsed.kind, { httpStatus: status, ok: good, error: good ? null : (error ?? `http_${status}`) }, response) });
    } catch {
      out.push({ name, result: record(parsed.id, parsed.kind, { httpStatus: 0, ok: false, error: "request_failed" }) });
    }
  }
  return out;
}

/** Validates a result record before it is written to the branch (names and schema only; value-free by construction). */
export function checkResultRecord(name, result) {
  if (!NAME_RE.test(name) || !isObj(result) || result.schema !== RESULT_SCHEMA || result.v !== 1) return false;
  if (!Object.prototype.hasOwnProperty.call(KINDS, result.kind) || typeof result.ok !== "boolean" || !Number.isInteger(result.httpStatus)) return false;
  return byteLen(JSON.stringify(result)) <= 16000;
}
