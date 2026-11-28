#!/usr/bin/env python3
"""Build one intake-request. This is a non-LLM step.

It runs outside any turn that reads visitor text. It takes only an envelope
path inside the confined inbox, reads pid, requestId and contactRef, and
signs with the purpose-derived intake-request key from a key file. That key
is not the master. It is never read from argv or the environment, and it is
never printed.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps" / "intake-cloudflare" / "scripts"))
import verify_intake_ref as ref  # noqa: E402

KEY_FILE = "/workspace/releasedesk-state/intake-request-purpose-key"
SENDER_ID = ref.INTAKE_SENDER_ID


class BuildError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def read_purpose_key(path: str) -> bytes:
    """Raw purpose key, or its 64-hex form. The value stays in this function."""
    try:
        with open(path, "rb") as handle:
            raw = handle.read().strip()
    except OSError as error:
        raise BuildError("purpose key unreadable") from error
    if not raw:
        raise BuildError("purpose key unreadable")
    try:
        text = raw.decode("ascii")
    except UnicodeDecodeError:
        text = ""
    if len(text) == 64 and all(c in "0123456789abcdef" for c in text.lower()):
        key = bytes.fromhex(text)
    else:
        key = raw
    if len(key) < 32:
        raise BuildError("purpose key unreadable")
    return key


def typed_fields(document: dict) -> tuple[str, str, str]:
    """pid, requestId and contactRef only. Every other field, including visitor text, is ignored."""
    payload = document
    if isinstance(document.get("payloadJson"), str):
        try:
            payload = json.loads(document["payloadJson"])
        except json.JSONDecodeError as error:
            raise BuildError("bad envelope") from error
    if not isinstance(payload, dict):
        raise BuildError("bad envelope")
    pid = payload.get("pid")
    rid = payload.get("requestId")
    contact = payload.get("contact")
    ref_value = contact.get("contactRef") if isinstance(contact, dict) else None
    if pid not in ("PID-ER", "PID-NC"):
        raise BuildError("bad pid")
    if not isinstance(rid, str) or ref.REQUEST_ID_RE.fullmatch(rid) is None:
        raise BuildError("bad requestId")
    if not isinstance(ref_value, str) or ref.HEX_64.fullmatch(ref_value) is None:
        raise BuildError("bad contactRef")
    return pid, rid, ref_value


def sign_with_purpose_key(purpose_key: bytes, message: dict) -> str:
    signed = f"intake-request.v1.{ref.canonical_intake_request(message)}.{message['nonce']}.{message['ts']}"
    return hmac.new(purpose_key, signed.encode("utf-8"), hashlib.sha256).hexdigest()


def read_envelope_master(master: bytes | None) -> bytes:
    """The site master, used only to check envelope.v1. Never printed. The intake-request signature uses the purpose-key file instead."""
    if master is not None:
        if len(master) < 32:
            raise BuildError("missing_secret:RELEASEDESK_INTAKE_HMAC_SECRET")
        return master
    raw = os.environ.get("RELEASEDESK_INTAKE_HMAC_SECRET")
    if raw is None or not raw.strip() or len(raw.strip()) < 32:
        raise BuildError("missing_secret:RELEASEDESK_INTAKE_HMAC_SECRET")
    return raw.strip().encode()


def build(envelope_path: str, key_path: str = KEY_FILE, now: int | None = None, nonce: str | None = None, master: bytes | None = None) -> dict:
    if not ref.envelope_path_ok(envelope_path):
        raise BuildError("inbox path rejected")
    try:
        with open(envelope_path, encoding="utf-8") as handle:
            document = json.load(handle)
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise BuildError("bad envelope") from error
    if not isinstance(document, dict) or not ref.envelope_v1_ok(document, read_envelope_master(master)):
        raise BuildError("bad envelope signature")
    pid, rid, contact_ref = typed_fields(document)
    stamp = str(int(time.time()) if now is None else int(now))
    if ref.DIGITS_10.fullmatch(stamp) is None:
        raise BuildError("bad timestamp")
    if nonce is None:
        nonce = os.urandom(32).hex()
    if ref.HEX_64.fullmatch(nonce) is None:
        raise BuildError("bad nonce")
    message = {
        "v": 1,
        "kind": "intake-request",
        "pid": pid,
        "pidVersion": "1.1.0",
        "requestId": rid,
        "thread": {"channel": "lead-chat", "threadId": "thr_" + rid[4:]},
        "from": "intake",
        "to": "lead",
        "stage": "intake",
        "action": "request",
        "summary": ref.intake_request_summary(pid, rid, contact_ref),
        "artifactRefs": [envelope_path],
        "memoryKey": "pid.state." + rid,
        "humanGate": None,
        "senderId": SENDER_ID,
        "nonce": nonce,
        "ts": stamp,
        "contactRef": contact_ref,
        "envelopePath": envelope_path,
    }
    message["sig"] = sign_with_purpose_key(read_purpose_key(key_path), message)
    return message


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv if argv is None else argv)
    if len(args) != 2:
        json.dump({"ok": False, "error": "usage"}, sys.stdout)
        sys.stdout.write("\n")
        return 2
    try:
        message = build(args[1])
    except BuildError as error:
        json.dump({"ok": False, "error": error.code}, sys.stdout)
        sys.stdout.write("\n")
        return 1
    json.dump(message, sys.stdout, sort_keys=True)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
