#!/usr/bin/env python3
"""Pre-cutover end-to-end check of the Intake leg. The site keeps sending to Lead the whole time and is not repointed.

What it does, in order (each step prints PASS or FAIL as one JSON line at the end; secrets are read from the
secure secrets store as environment variables and are never printed, never read from files, and never passed
on the command line):
  1. preflight   RELEASEDESK_INTAKE_HMAC_SECRET and RELEASEDESK_INTAKE_FETCH_KEY are set and long enough;
                 INTAKE_WEBHOOK_URL and INTAKE_WEBHOOK_KEY are set; the webhook URL is https (or loopback http).
  2. submit      POST one real PROBE card to the live site, api/intake.php. The site stores the envelope in D1 and sends
                 its usual notice to Lead. Lead logs a probe and does not open a request (see skill public-intake-relay).
  3. envelope    GET api/envelope.php with the bearer fetch key; compute payloadSha256 of payloadJson.
  4. notice      Build the notice exactly as the site does: {source, kind, requestId, ts, payloadSha256, sig} with
                 sig = HMAC(k_notice, "notice.v1." + ts + "." + requestId + "." + payloadSha256).
  5. webhook     POST the notice to Intake's webhook (INTAKE_WEBHOOK_URL and INTAKE_WEBHOOK_KEY).
  6. inbox       Wait for Intake to save the verified envelope in the inbox directory, then re-check its HMAC with
                 verify_intake.py --file. This proves Intake used the same secret as the site.
The hand-off from Intake to Lead is then confirmed in Release Desk Log or Lead's chat (the line "PROBE intake-request
received from intake" for the printed requestId). This script cannot read those chats.

Usage:  intake-inline-e2e.py [--dry-run] [--request-id REQ-...] [--wait SECONDS]
  --dry-run       step 1 only, plus a check that the site answers; nothing is submitted or posted.
  --request-id    skip step 2 and re-send the notice for an existing probe card (envelopes live 24 h).
Exit code 0 only when every step passed.
"""
import sys, os, re, json, time, hmac, hashlib, argparse, subprocess, urllib.request, urllib.parse, urllib.error

INBOX = os.environ.get("INTAKE_INBOX_DIR", "/workspace/releasedesk-state/intake-inbox")
BASE = os.environ.get("INTAKE_BASE_URL", "https://intake.vishalmathur.org")
VERIFIER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "grok-bots", "tools", "verify_intake.py")
PROBE_PREFIX = "PROBE-E2E"
HMAC_ENV = "RELEASEDESK_INTAKE_HMAC_SECRET"
FETCH_ENV = "RELEASEDESK_INTAKE_FETCH_KEY"


class MissingSecret(Exception):
    def __init__(self, name):
        self.name = name
        super().__init__("missing_secret:" + name)


def env_secret(name, min_len=32):
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        raise MissingSecret(name)
    value = raw.strip()
    if min_len and len(value) < min_len:
        raise ValueError(name + " is too short")
    return value


def base_ok(u): return u == "https://intake.vishalmathur.org" or re.fullmatch(r"http://127\.0\.0\.1:\d{2,5}", u) is not None


def http(method, url, headers=None, body=None, timeout=20):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, r.read()
    except urllib.error.HTTPError as e: return e.code, e.read()

def probe_card():
    stamp = time.strftime("%Y-%m-%d %H:%M:%S")
    return {"route": "er", "pid": "PID-ER", "catalogueOptionId": "ER-KYC-LABELS", "addOns": [],
            "contactName": "Release Desk Probe", "email": "probe@example.invalid", "company": "Release Desk Probe",
            "customerId": "cust_probe", "projectRef": "PRJ-PROBE", "changeType": "enhancement",
            "title": f"{PROBE_PREFIX} Intake leg check {stamp}",
            "description": "Automated pre-cutover probe of the Intake leg. Log only. Do not open a request.",
            "urgency": "standard", "artifactLinks": [], "website": "", "consent": True,
            "hasRepo": True, "repoHost": "github", "repo": "octocat/Hello-World",
            "repoDefaultBranch": "master", "repoStack": "Public sample repository used for the Intake probe",
            "repoContact": "Release Desk Probe"}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--dry-run", action="store_true"); ap.add_argument("--request-id")
    ap.add_argument("--wait", type=int, default=180)
    a = ap.parse_args()
    # /api/intake.php is retired (410). FDE is the public front door. Do not post a card.
    print(json.dumps({"result": "FAIL", "error": "retired", "message": "/api/intake.php is gone. The public front door is FDE."}))
    sys.exit(1)
    steps = []
    def step(name, ok, **kw):
        steps.append({"step": name, "pass": bool(ok), **kw}); return ok
    def done():
        allok = all(s["pass"] for s in steps)
        print(json.dumps({"result": "PASS" if allok else "FAIL", "steps": steps})); sys.exit(0 if allok else 1)
    try:
        # 1 preflight
        hmac_key, fetch_key = env_secret(HMAC_ENV), env_secret(FETCH_ENV)
        url = env_secret("INTAKE_WEBHOOK_URL", min_len=1)
        wkey = env_secret("INTAKE_WEBHOOK_KEY", min_len=8)
        auth = (os.environ.get("INTAKE_WEBHOOK_AUTH") or "bearer").strip() or "bearer"
        pre = base_ok(BASE) and (url.startswith("https://") or re.match(r"http://127\.0\.0\.1:\d+", url) is not None) \
              and (auth == "bearer" or re.fullmatch(r"header:[A-Za-z0-9-]{1,64}", auth) is not None)
        if not step("preflight", pre, webhookAuth=("bearer" if auth == "bearer" else "header"), webhookKeyChars=len(wkey)): done()
        if a.dry_run:
            code, _ = http("GET", BASE + "/api/catalogue.php"); step("site-reachable", code == 200, http=code); done()
        # 2 submit
        rid = a.request_id
        if rid is None:
            body = json.dumps(probe_card()).encode()
            code, raw = http("POST", BASE + "/api/intake.php", {"Content-Type": "application/json", "Origin": "https://intake.vishalmathur.org"}, body)
            rid = (json.loads(raw).get("referenceId") if code == 200 else None)
            if not step("submit", rid is not None, http=code, requestId=rid): done()
        elif not step("submit", re.fullmatch(r"REQ-\d{8}-\d{6}", rid) is not None, requestId=rid, reused=True): done()
        # 3 envelope
        q = urllib.parse.urlencode({"requestId": rid, "kind": "intake-card"})
        code, raw = http("GET", BASE + "/api/envelope.php?" + q, {"Authorization": "Bearer " + fetch_key, "User-Agent": "release-desk-intake"})
        if not step("envelope", code == 200, http=code): done()
        env = json.loads(raw); pj = env["payloadJson"]
        card = json.loads(pj)
        is_probe = str(card.get("ask", {}).get("title", "")).startswith(PROBE_PREFIX)
        if not step("card-is-probe", is_probe): done()
        psha = hashlib.sha256(pj.encode()).hexdigest()
        # 4 notice
        ts = str(int(time.time()))
        k_notice = hmac.new(hmac_key.encode(), b"releasedesk-intake/notice/v1", hashlib.sha256).digest()
        sig = hmac.new(k_notice, f"notice.v1.{ts}.{rid}.{psha}".encode(), hashlib.sha256).hexdigest()
        notice = {"source": env["source"], "kind": env["kind"], "requestId": rid, "ts": ts, "payloadSha256": psha, "sig": sig}
        step("notice", len(json.dumps(notice)) < 2048, bytes=len(json.dumps(notice)))
        # 5 webhook
        before = set(os.listdir(INBOX)) if os.path.isdir(INBOX) else set()
        hdr = {"Content-Type": "application/json"}
        if auth == "bearer": hdr["Authorization"] = "Bearer " + wkey
        else: hdr[auth[7:]] = wkey
        code, _ = http("POST", url, hdr, json.dumps(notice).encode(), 15)
        if not step("webhook", 200 <= code < 300, http=code): done()
        # 6 inbox
        deadline, found = time.time() + a.wait, None
        while time.time() < deadline and found is None:
            for n in sorted(set(os.listdir(INBOX)) - before) if os.path.isdir(INBOX) else []:
                if n.startswith(rid + "-") and n.endswith(".json"): found = os.path.join(INBOX, n); break
            if found is None: time.sleep(3)
        if not step("inbox-file", found is not None, waitedSec=int(a.wait - max(0, deadline - time.time()))): done()
        p = subprocess.run([sys.executable, VERIFIER, "--file", found], capture_output=True, text=True, timeout=30)
        res = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {}
        step("inbox-envelope-hmac", res.get("ok") is True, requestId=rid, file=os.path.basename(found))
    except MissingSecret as e:
        step("preflight", False, error="missing_secret:" + e.name)
    except Exception as e:
        step("error", False, error=type(e).__name__ + ": " + str(e)[:200])
    done()

if __name__ == "__main__":
    main()
