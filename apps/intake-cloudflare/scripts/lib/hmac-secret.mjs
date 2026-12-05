// Box-side resolver for the intake master secret (the same value as the LEAD_HMAC_SECRET Pages secret).
// Order: RELEASEDESK_INTAKE_HMAC_SECRET_FILE (explicit), DESK_HMAC_MASTER_FILE (legacy alias), the default file
// /home/box/.releasedesk/lead-hmac if it exists, then the RELEASEDESK_INTAKE_HMAC_SECRET environment variable.
// A secret file must be a regular file (not a symlink), owned by the running user, and mode 600: any group or world
// permission bit makes the resolver refuse (it does NOT fall back to the environment when a file exists but is unsafe).
// An explicitly named file that is missing is an error, never a silent fallback. Error text never contains the value.
import * as nodeFs from "node:fs";
import { constants } from "node:fs";

export const DEFAULT_SECRET_FILE = "/home/box/.releasedesk/lead-hmac";
export const MIN_SECRET_BYTES = 32;

export class SecretFileError extends Error {
  constructor(code, message) { super(message); this.name = "SecretFileError"; this.code = code; }
}

const currentUid = () => (typeof process.getuid === "function" ? process.getuid() : undefined);

/** Reads and returns the trimmed secret from `path`, or throws SecretFileError (code: missing|symlink|unreadable|type|mode|owner|short). */
export function readSecretFile(path, { uid = currentUid() } = {}) {
  let fd;
  try {
    fd = nodeFs.openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    const code = e?.code === "ENOENT" ? "missing" : e?.code === "ELOOP" ? "symlink" : "unreadable";
    throw new SecretFileError(code, `secret file ${path}: ${code === "missing" ? "not found" : code === "symlink" ? "is a symlink, refusing" : "cannot be opened"}`);
  }
  try {
    const st = nodeFs.fstatSync(fd);
    if (!st.isFile()) throw new SecretFileError("type", `secret file ${path}: not a regular file`);
    if ((st.mode & 0o077) !== 0) throw new SecretFileError("mode", `secret file ${path}: must be mode 600 (owner only), found ${(st.mode & 0o777).toString(8)}; refusing to read it`);
    if (uid !== undefined && st.uid !== uid) throw new SecretFileError("owner", `secret file ${path}: not owned by the running user; refusing to read it`);
    const value = nodeFs.readFileSync(fd, "utf8").trim();
    if (Buffer.byteLength(value) < MIN_SECRET_BYTES) throw new SecretFileError("short", `secret file ${path}: holds fewer than ${MIN_SECRET_BYTES} bytes`);
    return value;
  } finally {
    nodeFs.closeSync(fd);
  }
}

const named = (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : "");

/** Returns { value, source: "file"|"env", path? }. Throws SecretFileError; the message never includes the secret. */
export function resolveMasterSecret(env = process.env, { defaultFile = DEFAULT_SECRET_FILE, uid } = {}) {
  const opts = uid === undefined ? {} : { uid };
  const explicit = named(env.RELEASEDESK_INTAKE_HMAC_SECRET_FILE) || named(env.DESK_HMAC_MASTER_FILE);
  if (explicit) return { value: readSecretFile(explicit, opts), source: "file", path: explicit };
  if (defaultFile) {
    try {
      return { value: readSecretFile(defaultFile, opts), source: "file", path: defaultFile };
    } catch (e) {
      if (!(e instanceof SecretFileError) || e.code !== "missing") throw e;
    }
  }
  const fromEnv = named(env.RELEASEDESK_INTAKE_HMAC_SECRET);
  if (Buffer.byteLength(fromEnv) >= MIN_SECRET_BYTES) return { value: fromEnv, source: "env" };
  throw new SecretFileError("none", "signing key missing: put it in RELEASEDESK_INTAKE_HMAC_SECRET_FILE (default /home/box/.releasedesk/lead-hmac, mode 600) or set RELEASEDESK_INTAKE_HMAC_SECRET");
}

/** Overwrites a file with random bytes, syncs, then unlinks it (the in-process equivalent of `shred -u`). Missing file is fine. */
export function shredFile(path, randomFill) {
  let size;
  try { size = nodeFs.lstatSync(path).size; } catch (e) { if (e?.code === "ENOENT") return false; throw e; }
  const fd = nodeFs.openSync(path, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    nodeFs.writeSync(fd, randomFill(size), 0, size, 0);
    nodeFs.fsyncSync(fd);
  } finally { nodeFs.closeSync(fd); }
  nodeFs.unlinkSync(path);
  return true;
}
