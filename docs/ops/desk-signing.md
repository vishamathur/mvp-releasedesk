# Desk signing: GitHub OIDC, no shared secret

How Lead's calls to the intake site (`https://intake.vishalmathur.org`) are authenticated. Nothing in this path is a stored secret: the box holds no key, and the repository holds no signing secret.

## What this replaces

Before: the box signed `desk-update`, `lead-update` and `finance-estimate` calls with an HMAC master key (`LEAD_HMAC_SECRET`) kept in files on the box. The files drifted from the live Pages secret (publishes returned 401), and Pages secrets are write-only, so there was no safe way to read the live value back.

Now: a GitHub Actions job presents its **OIDC token** (`Authorization: Bearer <jwt>`). The worker verifies it against GitHub's public keys and pins the repository, branch, event, runner type and the exact workflow file. HMAC is still accepted for the same three endpoints only while `HMAC_FALLBACK` is on (the transition below).

```
Lead (box)                    GitHub                               Pages worker
  commit desk/outbox/x.json -> branch desk-publish
                               push -> desk-outbox-notify (no secrets, no permissions)
                               workflow_run -> desk-sign-publish (definition from MAIN)
                                 job sign:  read outbox as DATA, validate, ask Actions for an OIDC token
                                            POST /api/... with Authorization: Bearer <jwt>  ---->  verify RS256 + claims
                                 job record: write desk/results/x.json (no token, no secrets)
  read desk/results/x.json  <-
```

Latency is about one to two minutes from push to published.

## What the worker accepts

`oidcVerify` in `apps/intake-cloudflare/src/worker.mjs` (WebCrypto only). A token is accepted only when all of these hold; anything else is `401 unauthorized` and the reason is logged, never returned.

| Check | Value |
|---|---|
| Algorithm | `RS256` only (`none`, `HS*`, lower-case and anything else rejected) |
| Signature | GitHub's JWKS at `https://token.actions.githubusercontent.com/.well-known/jwks`, key chosen by `kid` |
| `iss` | `https://token.actions.githubusercontent.com` |
| `aud` | `OIDC_AUDIENCE` = `https://intake.vishalmathur.org` (a single string, not an array) |
| `repository` | `OIDC_ALLOWED_REPO` = `vishamathur/mvp-releasedesk` |
| `ref` | `OIDC_ALLOWED_REF` = `refs/heads/main` |
| `job_workflow_ref` and `workflow_ref` | `OIDC_ALLOWED_WORKFLOW_REF` = `vishamathur/mvp-releasedesk/.github/workflows/desk-sign-publish.yml@refs/heads/main` |
| `event_name` | one of `OIDC_ALLOWED_EVENTS` = `workflow_run` |
| `runner_environment` | `github-hosted` |
| Time | `exp` in the future, `iat` not in the future and under an hour old, `nbf` if present not in the future; 60 s skew |

**Why `refs/heads/main` and not `desk-publish`.** `workflow_run` always runs the workflow file as it is on the default branch, so the token's ref and workflow ref are `main` no matter what is pushed to `desk-publish`. A commit on `desk-publish` can therefore never change the code that holds the token, and pinning `desk-publish` would be both unnecessary and weaker (a branch anyone with push access can edit).

JWKS is cached in the isolate for 10 minutes, refetched at most once a minute when a `kid` is unknown (key rotation), and the last good set is kept for up to 24 hours if GitHub is unreachable. The keys are public.

If `Authorization: Bearer ...` is present, only OIDC is considered: a bad token is never rescued by HMAC headers sent alongside it. `api/envelope.php` also uses a Bearer (`LEAD_FETCH_KEY`) but is a different endpoint and is untouched.

### Configuration (plain vars in `wrangler.toml`, not secrets)

`OIDC_AUDIENCE`, `OIDC_ALLOWED_REPO`, `OIDC_ALLOWED_REF`, `OIDC_ALLOWED_WORKFLOW_REF`, `OIDC_ALLOWED_EVENTS`, `HMAC_FALLBACK`. The same values are the code defaults, so a deployment that does not carry the vars still pins this repository and workflow. Renaming `desk-sign-publish.yml` or changing its trigger means changing these in the same pull request.

## Transition: HMAC_FALLBACK

`HMAC_FALLBACK` defaults to **on**: the existing HMAC callers keep working, so nothing breaks before OIDC is proven live. It is switched off by a reviewed change to `wrangler.toml` (`HMAC_FALLBACK = "off"`) and a redeploy, never before a live OIDC test publish has succeeded (runbook below). With it off, an HMAC-signed request is `401` and OIDC still works.

## What this does and does not remove

- Removed: the box holding any signing key for inbound calls; bootstrap/rotation tooling; the admin token and dispatch token designs; `CLOUDFLARE_API_TOKEN` is not used by this path (it can be deleted from repository Actions secrets).
- **Not removed: `LEAD_HMAC_SECRET` stays in Pages.** It still signs what the site sends to Lead: the webhook notice (`deliveryNotice` throws without it, so intake submissions would stop reaching Lead), the envelope signature and the style text. Lead verifies those with its local copy (`grok-bots/tools/verify_intake.py`, env `RELEASEDESK_INTAKE_HMAC_SECRET`). So do not delete `LEAD_HMAC_SECRET` from Pages and do not shred the box copy Lead uses for verification until that outbound direction has its own replacement (follow-up: e.g. trust only the fetch-back over TLS with `LEAD_FETCH_KEY`, or sign site-to-Lead with a different mechanism).
- Once `HMAC_FALLBACK` is off, that secret can no longer authenticate any inbound call, which is the exposure this change removes.

## Public repository constraint

The repository is public, and a branch of a public repository is world readable. Therefore:

- `desk-summary` (stages and counts, opaque `Request N` labels) is safe and is the only kind that runs on a public repository.
- `lead-update` and `finance-estimate` carry customer-derived text. The helper, the workflow runner and the schema all refuse them (`private_repo_required`) unless the repository is private. Until then Lead's `lead_sign.post` for those two cannot move to the outbox; they keep working through HMAC only while `HMAC_FALLBACK` is on. Moving them needs a private companion repository with the same three workflows and a matching `OIDC_ALLOWED_REPO` / workflow-ref (the worker accepts one pinned repo, so that is a deliberate config change, not an automatic one).

## Files

| File | Role |
|---|---|
| `.github/workflows/desk-outbox-notify.yml` | push trigger on `desk-publish` (paths `desk/outbox/**`); `permissions: {}`, no secrets |
| `.github/workflows/desk-sign-publish.yml` | `workflow_run`; job `sign` (`id-token: write`, `contents: read`), job `record` (`contents: write`, no token) |
| `apps/intake-cloudflare/scripts/lib/desk-outbox.mjs` | schema `desk-outbox.v1`, validation, OIDC token request, post, result records |
| `apps/intake-cloudflare/scripts/desk-outbox-process.mjs` | the two workflow steps (`process`, `record`) |
| `apps/intake-cloudflare/scripts/desk-outbox.mjs` | box helper: `npm run desk:publish`, `... post <kind>`; commits to `desk-publish` with the box's existing git access |
| `apps/intake-cloudflare/src/worker.mjs` | `oidcVerify`, `hmacFallbackOn`, shared gate for `desk-update`, `lead-update`, `finance-estimate` |

Outbox file: `desk/outbox/<kind>-<id>.json`, `{ "v": 1, "schema": "desk-outbox.v1", "kind": "desk-summary|lead-update|finance-estimate", "id": "<8-64 chars>", "payload": {...} }`, at most 20,000 bytes, payload at most 16,384 bytes (the site's cap). Result: `desk/results/<same name>` with `ok`, `httpStatus`, `error` (a short code), and, for the private kinds only, the site's response body. At most 10 files per run; a file with a result is never processed twice.

Injection protection: outbox files are read as data (regular files only, no symlinks, size-capped before reading), parsed as JSON, checked against a fixed schema, rebuilt before sending, and never executed, imported or interpolated into a shell line. The `sign` job cannot write the repository; the `record` job has no OIDC token. The OIDC token is masked in the log and never written to a result or an output.

## Remaining machine dependencies (honest list)

- The box needs git access to push to `desk-publish`. That access already exists and is broad (the box's existing `gh`/git login can write to the repository). This change adds no credential, but it also does not narrow that one. Recommended follow-up: replace it with a fine-grained token limited to Contents: write on this one repository, or a GitHub App installed on this repository only. Whoever can push to `desk-publish` can publish a schema-valid desk summary (and nothing else; they cannot change workflow code or the token's claims).
- GitHub Actions must be enabled and the repository's workflow permissions must allow the `record` job to declare `contents: write`.
- The Pages deployment must include this change (the worker does the verification).
- The workflow only runs once the files are on `main`; `workflow_run` workflows are read from the default branch.

## Post-merge runbook

1. **Merge** this pull request (Vishal; it touches workflows and auth, so CODEOWNERS applies).
2. **Deploy Pages from `main`** through the signed-in Cloudflare connector (see the `cloudflare-pages-deploy-via-connector` skill). No secret is involved; `LEAD_HMAC_SECRET` and every other Pages secret are untouched. `HMAC_FALLBACK` stays `on`.
3. **Test publish via OIDC.** On the box, in a checkout of `main`: `npm run desk:publish`. It commits `desk/outbox/desk-summary-<id>.json` to `desk-publish`, then waits for `desk/results/...`. (Alternatively add that file by hand on GitHub.) Watch Actions: `desk-outbox-notify` then `desk-sign-publish` (both green).
4. **Confirm**: the result file says `"ok": true, "httpStatus": 200`; `GET https://intake.vishalmathur.org/api/desk-summary.json` shows the rows; the `sign` job log shows `desk-outbox: ... http=200 ok=true` and no token text.
5. **Flip `HMAC_FALLBACK` off**: a one-line pull request changing `HMAC_FALLBACK = "off"` in `apps/intake-cloudflare/wrangler.toml`, merge, redeploy Pages. Re-run step 3: it must still succeed. An unauthenticated or HMAC-signed `POST /api/desk-update.php` must now return `401`.
6. **Do not delete `LEAD_HMAC_SECRET` from Pages yet** (see "What this does and does not remove").
7. **Box files.** `/workspace/releasedesk-secrets/intake-site-lead-hmac-secret` (and its `.pre-0121` copy) and the box's `RELEASEDESK_INTAKE_HMAC_SECRET` are still what Lead uses to verify notices and envelopes. `/home/box/.releasedesk/intake-hmac-master` and `/home/box/.releasedesk/lead-hmac` are not read by any code in this repository after this change and can be shredded after step 5 (`shred -u <file>`). Shred the other two only after the outbound direction has been replaced.
8. Optional: the `CLOUDFLARE_API_TOKEN` Actions secret and the `CLOUDFLARE_ACCOUNT_ID` variable are unused by this path and can be deleted. `RELEASEDESK_GROK_API_KEY_SECURITY` stays (OWASP review).

Break-glass (documentation only; not code): if OIDC is broken and `HMAC_FALLBACK` is already off, set `HMAC_FALLBACK = "on"` in `wrangler.toml` through a reviewed pull request and redeploy; HMAC callers then work again with whatever secret they hold.

## Live edits for Lead (after merge and step 4)

Not in this repository; Vishal applies them on the box.

### `/workspace/releasedesk-state/bin/lead_sign.py` (replace the whole file)

Same `post(path, obj) -> (status, body)` interface, no secret. `desk-update` publishing is `npm run desk:publish`; `lead-update` and `finance-estimate` work only after a private companion repository exists (until then the helper exits with `private_repo_required` and the old HMAC `lead_sign.py` stays in use, with `HMAC_FALLBACK` on).

```python
import json, os, subprocess
CHECKOUT = os.environ.get("MVP_RELEASEDESK_CHECKOUT", "/workspace/mvp-releasedesk")  # a checkout of main
KIND = {"/api/lead-update.php": "lead-update", "/api/finance-estimate.php": "finance-estimate"}
def post(path, obj, timeout=300):
    kind = KIND.get(path)
    if kind is None:
        return 0, "unsupported path"
    p = subprocess.run(["node", CHECKOUT + "/apps/intake-cloudflare/scripts/desk-outbox.mjs", "post", kind, "--timeout", str(timeout)],
                       input=json.dumps(obj), capture_output=True, text=True)
    last = (p.stdout.strip().splitlines() or ["{}"])[-1]
    try:
        r = json.loads(last)
    except ValueError:
        return 0, (p.stderr or "no output")[:300]
    status = r.get("httpStatus") or 0
    if not status:
        return 0, ((p.stderr or "").strip() or json.dumps(r))[:300]
    body = json.dumps(r.get("response")) if r.get("response") is not None else json.dumps({k: r.get(k) for k in ("published", "error")})
    return status, body
```

### Skills `finance-estimate.md` and `public-status-update.md` (the `SIGNING` paragraph)

Replace the paragraph that mentions `/workspace/releasedesk-secrets/intake-site-lead-hmac-secret` and `lead_sign.post` with:

> SIGNING: Lead does not sign site calls. Publish the desk summary with `npm run desk:publish` (commits a request to branch `desk-publish`; the desk-sign-publish workflow authenticates with GitHub OIDC; about 1-2 minutes). For lead-update and finance-estimate call `lead_sign.post(path, obj)`, which uses the same outbox and returns `(status, body)`; it refuses with `private_repo_required` while the repository is public. Never read or create a signing key file.

### `verify_intake.py` / `scripts/intake-inline-e2e.py`

They still use `RELEASEDESK_INTAKE_HMAC_SECRET` to verify the site's outbound notices and envelopes, which this change does not touch. They are test and verification tools and are not changed; if you want them off the box, run them in a workflow with an Actions secret.

## OWASP review key (names only)

`owasp-review.yml` now logs which key path it will use. The review resolves its key as: `RELEASEDESK_GROK_API_KEY_SECURITY` if set, else `RELEASEDESK_GROK_API_KEY_LEAD`, else it is **skipped** (the check passes with `Risk: not assessed`). The shared `GROK_API_KEY` / `XAI_API_KEY` are never used.
