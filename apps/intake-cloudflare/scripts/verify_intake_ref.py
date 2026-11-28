#!/usr/bin/env python3
"""Reference contract for Lead's verify_intake.py (SEC-INTAKE-20261128 F3, F6, F7).

This file is the repo spec. It is not installed on the box and it does not
read /workspace/releasedesk-state or any live secret. The box copy must be
updated separately to match these checks.

Notice fields are argv-only and regex-checked. The envelope body is parsed
before it is written, and it is written only after the signature and the
payload binding succeed, with O_EXCL and mode 0600. A seen-set rejects a
replayed sig until its expiry. On HTTP 429 the caller sleeps for Retry-After,
capped at 60 seconds, and retries once.
"""
from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
import re
import tempfile
import time
from pathlib import Path

REQUEST_ID_RE = re.compile(r"REQ-\d{8}-\d{6}\Z", re.ASCII)
# Site ids are REQ-YYYYMMDD-NNNNNN. Desk ids are REQ-YYYY-NNNN. No free words.
INTAKE_ID_RE = re.compile(r"REQ-(?:\d{8}-\d{6}|\d{4}-\d{4})\Z", re.ASCII)
PID_VERSION_RE = re.compile(r"\d+\.\d+\.\d+\Z", re.ASCII)
PID_VERSION = "1.1.0"
THREAD_ID_MAX = 32
DIGITS_10 = re.compile(r"\d{10}\Z", re.ASCII)
HEX_64 = re.compile(r"[0-9a-f]{64}\Z", re.ASCII)
KINDS = {"intake-card", "visitor-message"}
INBOX_BASE = "/workspace/releasedesk-state"
INBOX_STATE_NAMES = (".intake-request-seen", ".intake-request-rate")
PURPOSES = ("notice", "envelope", "lead-to-site", "style", "intake-request")
INTAKE_SENDER_ID = "ce1f6670-8b51-4478-8f61-42911ea3be41"
INTAKE_REQUEST_WINDOW_SEC = 300
INTAKE_REQUEST_KEYS = (
    "v", "kind", "pid", "pidVersion", "requestId", "thread", "from", "to", "stage", "action",
    "summary", "artifactRefs", "memoryKey", "humanGate", "senderId", "nonce", "ts", "sig",
    "contactRef", "envelopePath",
)
ENVELOPE_NAME_RE = re.compile(r"(?:REQ-\d{8}-\d{6}|REQ-\d{4}-\d{4})-\d+\.json\Z", re.ASCII)
INTAKE_REQUEST_BODY_KEYS = tuple(key for key in INTAKE_REQUEST_KEYS if key not in ("sig", "nonce", "ts"))
RETRY_CAP_SEC = 60


class VerifyError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def check_notice(rid: str, ts: str, psha: str, sig: str, kind) -> None:
    if not isinstance(rid, str) or not REQUEST_ID_RE.fullmatch(rid):
        raise VerifyError("bad requestId")
    if not (isinstance(ts, str) and DIGITS_10.fullmatch(ts) and isinstance(psha, str) and HEX_64.fullmatch(psha) and isinstance(sig, str) and HEX_64.fullmatch(sig)):
        raise VerifyError("bad notice fields")
    if kind not in KINDS:
        raise VerifyError("bad kind")


def notice_ts(ts: str) -> int:
    """10 decimal digits only. Floats, scientific notation and millisecond values are rejected."""
    check_notice("REQ-20260101-000000", ts, "a" * 64, "b" * 64, "intake-card")
    return int(ts)


def purpose_key(master: bytes, purpose: str) -> bytes:
    if purpose not in PURPOSES:
        raise VerifyError("bad purpose")
    return hmac.new(master, f"releasedesk-intake/{purpose}/v1".encode("utf-8"), hashlib.sha256).digest()


def sign_purpose(master: bytes, purpose: str, message: str) -> str:
    return hmac.new(purpose_key(master, purpose), message.encode("utf-8"), hashlib.sha256).hexdigest()


def envelope_v1_ok_key(document: dict, envelope_key: bytes) -> bool:
    """True when signature.hex is HMAC(envelope_key, envelope.v1.ts.payloadJson). The key is already derived. This does not take the master."""
    if not isinstance(document, dict) or not isinstance(envelope_key, (bytes, bytearray)) or len(envelope_key) < 32:
        return False
    pj = document.get("payloadJson")
    sg = document.get("signature")
    if not isinstance(pj, str) or not isinstance(sg, dict):
        return False
    ts = str(sg.get("ts", ""))
    hexsig = str(sg.get("hex", "")).lower()
    if not DIGITS_10.fullmatch(ts) or not HEX_64.fullmatch(hexsig):
        return False
    want = hmac.new(envelope_key, f"envelope.v1.{ts}.{pj}".encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, hexsig)


def envelope_v1_ok(document: dict, master: bytes) -> bool:
    """True when signature.hex is the envelope.v1 HMAC over ts and payloadJson. Unsigned and forged envelopes are false."""
    return envelope_v1_ok_key(document, purpose_key(master, "envelope"))


def envelope_request_id(path: str) -> str | None:
    """The request id bound into an inbox filename, or None when the name is not that form."""
    if not isinstance(path, str):
        return None
    match = re.fullmatch(r"(REQ-\d{8}-\d{6}|REQ-\d{4}-\d{4})-\d+\.json", os.path.basename(path), flags=re.ASCII)
    return match.group(1) if match else None


def clamp_retry_after(value, cap: int = RETRY_CAP_SEC) -> int:
    """Seconds to sleep before the single retry. Never more than `cap` (60)."""
    try:
        if isinstance(value, bool) or value is None:
            raise ValueError
        n = int(str(value).strip())
    except (TypeError, ValueError):
        return 0
    if n < 0:
        return 0
    return min(n, cap)


def _inside(path: str, root: str) -> bool:
    try:
        return os.path.commonpath([path, root]) == root
    except ValueError:
        return False


def confine_file(path: str) -> str:
    """Absolute file path that does not climb with `..` and whose parent or final component is not a symlink."""
    if not isinstance(path, str) or path == "" or "\x00" in path or not os.path.isabs(path):
        raise VerifyError("inbox path rejected")
    if ".." in Path(path).parts:
        raise VerifyError("inbox path rejected")
    parent = os.path.dirname(path)
    name = os.path.basename(path)
    if name in ("", ".", ".."):
        raise VerifyError("inbox path rejected")
    if os.path.islink(parent) or os.path.islink(path):
        raise VerifyError("inbox path rejected")
    resolved = os.path.realpath(parent) + "/" + name
    if os.path.dirname(resolved) != os.path.realpath(parent):
        raise VerifyError("inbox path rejected")
    return resolved


def inbox_child(inbox: str, name: str, base: str | None = None) -> str:
    """`<canonical inbox>/<name>` under the fixed base. Fail closed on escape or a symlink that leaves the base."""
    if name not in INBOX_STATE_NAMES:
        raise VerifyError("inbox path rejected")
    root_setting = INBOX_BASE if base is None else base
    if not isinstance(inbox, str) or not isinstance(root_setting, str):
        raise VerifyError("inbox path rejected")
    if inbox == "" or "\x00" in inbox or "\x00" in root_setting:
        raise VerifyError("inbox path rejected")
    if not os.path.isabs(inbox) or not os.path.isabs(root_setting):
        raise VerifyError("inbox path rejected")
    if ".." in Path(inbox).parts or ".." in Path(root_setting).parts:
        raise VerifyError("inbox path rejected")
    root = os.path.realpath(root_setting)
    if os.path.islink(inbox):
        raise VerifyError("inbox path rejected")
    real_inbox = os.path.realpath(inbox)
    if not _inside(real_inbox, root):
        raise VerifyError("inbox path rejected")
    child = real_inbox + "/" + name
    if os.path.islink(child):
        raise VerifyError("inbox path rejected")
    if os.path.lexists(child) and not _inside(os.path.realpath(child), real_inbox):
        raise VerifyError("inbox path rejected")
    return child


class SeenSet:
    """sig -> expiry unix time. Expired rows are dropped on each check."""

    def __init__(self, path: str):
        self.path = confine_file(path)

    def _load(self, now: int) -> dict:
        """A missing file is an empty set. A file that exists but cannot be read or parsed is rejected."""
        path = Path(self.path)
        if not path.exists():
            return {}
        try:
            raw = path.read_text(encoding="utf-8")
            if not raw.strip():
                raise VerifyError("seen set unreadable")
            data = json.loads(raw)
        except VerifyError:
            raise
        except (OSError, json.JSONDecodeError, UnicodeError, ValueError) as error:
            raise VerifyError("seen set unreadable") from error
        if not isinstance(data, dict):
            raise VerifyError("seen set unreadable")
        kept = {}
        for key, value in data.items():
            if not isinstance(key, str) or isinstance(value, bool) or not isinstance(value, int):
                raise VerifyError("seen set unreadable")
            if value > now:
                kept[key] = value
        return kept

    def _store(self, data: dict) -> None:
        """Replace the set by writing a temp file and renaming it. A crash leaves the previous set."""
        parent = os.path.dirname(self.path) or "."
        os.makedirs(parent, mode=0o700, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".seen.", dir=parent)
        try:
            os.write(fd, json.dumps(data, sort_keys=True).encode("utf-8"))
            os.fchmod(fd, 0o600)
        except Exception:
            os.close(fd)
            os.unlink(tmp)
            raise
        os.close(fd)
        os.replace(tmp, self.path)

    def reject_or_record(self, sig: str, now: int, ttl: int = 600) -> bool:
        """Return True when `sig` was already seen and is still inside its window.

        The check and the record share one exclusive lock, so two callers cannot both accept the same sig.
        """
        if not HEX_64.fullmatch(sig or ""):
            raise VerifyError("bad notice fields")
        parent = os.path.dirname(self.path) or "."
        os.makedirs(parent, mode=0o700, exist_ok=True)
        lock_fd = os.open(self.path + ".lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            data = self._load(now)
            if sig in data:
                self._store(data)
                return True
            data[sig] = now + ttl
            self._store(data)
            return False
        finally:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
            os.close(lock_fd)


def verify_envelope(body: bytes, rid: str, ts: str, psha: str, sig: str, kind, master: bytes, now: int | None = None) -> dict:
    """Validate a fetched envelope. Does not write it. `ok` is false when the binding fails."""
    out = {"ok": False, "error": None, "kind": None}
    check_notice(rid, ts, psha, sig, kind)
    now = int(time.time()) if now is None else now
    t = int(ts)
    if abs(now - t) > 600:
        out["error"] = "stale notice"
        return out
    try:
        env = json.loads(body.decode("utf-8"))
        pj = env["payloadJson"]
        sg = env["signature"]
    except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError):
        out["error"] = "bad envelope"
        return out
    if not isinstance(pj, str) or not isinstance(sg, dict):
        out["error"] = "bad envelope"
        return out
    if not DIGITS_10.fullmatch(str(sg.get("ts", ""))):
        out["error"] = "bad envelope ts"
        return out
    digest = hashlib.sha256(pj.encode("utf-8")).hexdigest()
    if not hmac.compare_digest(digest, psha):
        out["error"] = "payload hash mismatch"
        return out
    want = sign_purpose(master, "notice", f"notice.v1.{ts}.{rid}.{psha}")
    if not hmac.compare_digest(want, sig):
        out["error"] = "bad signature"
        return out
    env_want = sign_purpose(master, "envelope", f"envelope.v1.{sg['ts']}.{pj}")
    if not hmac.compare_digest(env_want, str(sg.get("hex", ""))):
        out["error"] = "bad envelope signature"
        return out
    try:
        payload = json.loads(pj)
    except json.JSONDecodeError:
        out["error"] = "bad payloadJson"
        return out
    bound = isinstance(payload, dict) and payload.get("requestId") == rid and payload.get("kind") == kind
    out["ok"] = bool(bound)
    if out["ok"]:
        out["kind"] = payload.get("kind")
    else:
        out["error"] = "payload binding"
    return out


class IntakeRateLimit:
    """Per-sender and per-contactRef windows. In memory, or a locked file when path is set."""

    def __init__(self, path: str | None = None, sender_max: int = 10, contact_max: int = 5, window: int = 600):
        self.path = None if path is None else confine_file(path)
        self.sender_max = sender_max
        self.contact_max = contact_max
        self.window = window
        self._mem: dict[str, list[int]] = {}

    def _fresh(self, data: dict, key: str, now: int) -> list[int]:
        hits = [ts for ts in data.get(key, []) if isinstance(ts, int) and now - ts < self.window]
        data[key] = hits
        return hits

    def allow(self, sender: str, contact: str, now: int) -> str | None:
        if self.path is None:
            return self._decide(self._mem, sender, contact, now)
        parent = os.path.dirname(self.path) or "."
        os.makedirs(parent, mode=0o700, exist_ok=True)
        lock_fd = os.open(self.path + ".lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            data: dict = {}
            path = Path(self.path)
            if path.exists():
                raw = path.read_text(encoding="utf-8")
                parsed = json.loads(raw) if raw.strip() else {}
                if not isinstance(parsed, dict):
                    raise VerifyError("rate limit unreadable")
                data = parsed
            decision = self._decide(data, sender, contact, now)
            fd, tmp = tempfile.mkstemp(prefix=".rate.", dir=parent)
            try:
                os.write(fd, json.dumps(data, sort_keys=True).encode("utf-8"))
                os.fchmod(fd, 0o600)
            except Exception:
                os.close(fd)
                os.unlink(tmp)
                raise
            os.close(fd)
            os.replace(tmp, self.path)
            return decision
        finally:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
            os.close(lock_fd)

    def _decide(self, data: dict, sender: str, contact: str, now: int) -> str | None:
        sender_hits = self._fresh(data, "sender:" + sender, now)
        if len(sender_hits) >= self.sender_max:
            return "sender"
        contact_hits = self._fresh(data, "contact:" + contact, now)
        if len(contact_hits) >= self.contact_max:
            return "contactRef"
        sender_hits.append(now)
        contact_hits.append(now)
        return None


def intake_request_summary(pid: str, request_id: str, contact_ref: str) -> str:
    return f"intake-request {pid} {request_id} {contact_ref}"


def envelope_path_ok(path: str, base: str | None = None) -> bool:
    """True only for a non-symlink inbox file under the canonical base. `..` and any other directory fail."""
    root_setting = INBOX_BASE if base is None else base
    if not isinstance(path, str) or path == "" or "\x00" in path or not os.path.isabs(path):
        return False
    if ".." in Path(path).parts or ".." in Path(root_setting).parts:
        return False
    if not os.path.isabs(root_setting):
        return False
    name = os.path.basename(path)
    if not ENVELOPE_NAME_RE.fullmatch(name):
        return False
    if os.path.islink(path):
        return False
    parent = os.path.dirname(path)
    if os.path.islink(parent):
        return False
    inbox = os.path.realpath(root_setting) + "/intake-inbox"
    real_parent = os.path.realpath(parent)
    return real_parent == inbox


def canonical_intake_request(message: dict) -> str:
    body = {key: message[key] for key in INTAKE_REQUEST_BODY_KEYS}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def verify_intake_request(message, master: bytes, now: int, seen: SeenSet, rates: IntakeRateLimit | None = None) -> dict:
    """Derive the intake-request key from `master`, then run the same checks as the derived-key variant."""
    return verify_intake_request_with_key(message, purpose_key(master, "intake-request"), now, seen, rates)


def verify_intake_request_with_key(message, request_key: bytes, now: int, seen: SeenSet, rates: IntakeRateLimit | None = None) -> dict:
    """Reject a bad intake-request.v1 signature, a timestamp outside 5 minutes, or a reused nonce.

    `request_key` is the derived intake-request purpose key, not the master.
    The seen-set check is atomic. A corrupt seen-set fails closed and does not accept the message.
    Visitor text is not a field of this message. `untrusted` is rejected.
    """
    out = {"ok": False, "error": None}
    if not isinstance(message, dict) or "untrusted" in message or set(message) != set(INTAKE_REQUEST_KEYS):
        out["error"] = "invalid_schema"
        return out
    if message.get("kind") != "intake-request" or message.get("from") != "intake" or message.get("to") != "lead":
        out["error"] = "invalid_schema"
        return out
    if message.get("action") != "request" or message.get("stage") != "intake" or message.get("humanGate") is not None:
        out["error"] = "invalid_schema"
        return out
    if message.get("senderId") != INTAKE_SENDER_ID:
        out["error"] = "unknown_sender"
        return out
    summary = message.get("summary")
    refs = message.get("artifactRefs")
    contact = message.get("contactRef")
    envelope_path = message.get("envelopePath")
    pid = message.get("pid")
    rid = message.get("requestId")
    thread = message.get("thread")
    memory = message.get("memoryKey")
    pid_version = message.get("pidVersion")
    version = message.get("v")
    if type(version) is not int or version != 1:
        out["error"] = "invalid_schema"
        return out
    if pid_version != PID_VERSION:
        out["error"] = "invalid_schema"
        return out
    if pid not in ("PID-ER", "PID-NC"):
        out["error"] = "invalid_schema"
        return out
    if not isinstance(rid, str) or INTAKE_ID_RE.fullmatch(rid) is None:
        out["error"] = "invalid_schema"
        return out
    thread_id = thread.get("threadId") if isinstance(thread, dict) else None
    if (
        not isinstance(thread, dict)
        or set(thread) != {"channel", "threadId"}
        or thread.get("channel") != "lead-chat"
        or not isinstance(thread_id, str)
        or len(thread_id) > THREAD_ID_MAX
        or thread_id != "thr_" + rid[4:]
    ):
        out["error"] = "invalid_schema"
        return out
    if not isinstance(memory, str) or memory != f"pid.state.{rid}":
        out["error"] = "invalid_schema"
        return out
    if not isinstance(contact, str) or not HEX_64.fullmatch(contact):
        out["error"] = "invalid_schema"
        return out
    if summary != intake_request_summary(pid, rid, contact):
        out["error"] = "invalid_schema"
        return out
    if not isinstance(envelope_path, str) or not envelope_path_ok(envelope_path) or envelope_request_id(envelope_path) != rid:
        out["error"] = "invalid_schema"
        return out
    if refs != [envelope_path]:
        out["error"] = "invalid_schema"
        return out
    nonce, ts, sig = message.get("nonce"), message.get("ts"), str(message.get("sig", "")).lower()
    if not isinstance(nonce, str) or not HEX_64.fullmatch(nonce) or not isinstance(ts, str) or not DIGITS_10.fullmatch(ts):
        out["error"] = "invalid_schema"
        return out
    if not isinstance(contact, str) or not HEX_64.fullmatch(contact) or not HEX_64.fullmatch(sig):
        out["error"] = "invalid_schema"
        return out
    signed = f"intake-request.v1.{canonical_intake_request(message)}.{nonce}.{ts}"
    if not isinstance(request_key, (bytes, bytearray)) or len(request_key) < 32:
        out["error"] = "bad signature"
        return out
    want = hmac.new(request_key, signed.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(want, sig):
        out["error"] = "bad signature"
        return out
    if abs(int(now) - int(ts)) > INTAKE_REQUEST_WINDOW_SEC:
        out["error"] = "stale"
        return out
    try:
        if seen.reject_or_record(nonce, int(now), ttl=600):
            out["error"] = "reused nonce"
            return out
    except VerifyError:
        out["error"] = "seen set unreadable"
        return out
    if rates is not None:
        bucket = rates.allow(message["senderId"], contact, int(now))
        if bucket:
            out["error"] = "rate_limited"
            out["bucket"] = bucket
            return out
    out["ok"] = True
    return out


def save_verified(path: str, body: bytes) -> None:
    """Write the envelope only after verification, mode 0600, exclusive create."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, body)
    finally:
        os.close(fd)
