# Intake master secret: file-based signing and rotation

The intake master secret is the Pages secret `LEAD_HMAC_SECRET` on the `vishalmathur-intake` project. Pages secrets are
write-only, so the box keeps its own copy in a file and signs from it. Nothing here prints, logs or commits the value.

## Where signing reads it

Resolved by `apps/intake-cloudflare/scripts/lib/hmac-secret.mjs` (used by `desk-summary-publish.mjs`), in this order:

1. `RELEASEDESK_INTAKE_HMAC_SECRET_FILE` (or the older `DESK_HMAC_MASTER_FILE`). A named file that is missing is an error.
2. The default file `/home/box/.releasedesk/lead-hmac`, if it exists.
3. The `RELEASEDESK_INTAKE_HMAC_SECRET` environment variable.

A secret file must be a regular file (a symlink is refused), owned by the running user, and mode 600. If it has any
group or world permission bit, signing refuses and does **not** fall back to the environment. The value must be at least
32 bytes; a trailing newline is trimmed. Error messages never include the value.

The file lives outside the repo: directory `/home/box/.releasedesk` (mode 700), file `lead-hmac` (mode 600). `.gitignore`
also blocks `lead-hmac*`, `.lead-hmac.*` and `intake-hmac-master*`.

## Rotating: `npm run lead-hmac:bootstrap`

```
npm run lead-hmac:bootstrap -- --dry-run   # prints the plan; no key, no network, no files
npm run lead-hmac:bootstrap                # needs CLOUDFLARE_API_TOKEN (Pages edit); CLOUDFLARE_ACCOUNT_ID optional
```

Without `CLOUDFLARE_API_TOKEN` it prints a clear message, exits 0 and changes nothing. With it:

1. Preflight: reads the Pages project (nothing written yet).
2. Generates 48 random bytes (`crypto.randomBytes`, written as 96 hex characters) into a temp file next to the target (mode 600, dir 700).
3. Reads that file in-process and `PATCH`es it to the production env var `LEAD_HMAC_SECRET` (`secret_text`). The Pages API
   updates a project with PATCH (not PUT). The value is never on argv, stdout or stderr, and is scrubbed from any error text.
4. Right after the Pages write succeeds it atomically renames the temp file to `/home/box/.releasedesk/lead-hmac`. This
   comes before the redeploy because the file is then the only copy of the live value.
5. Retries (redeploys) the current production deployment and waits for it. If Cloudflare refuses the retry (it may for a
   Direct Upload deployment), the script says so, exits 2 and keeps the old file: make a new production deployment (for
   example with the `cloudflare-pages-deploy-via-connector` skill) before relying on the new secret.
6. Only after a successful redeploy does it shred the old `/home/box/.releasedesk/intake-hmac-master`.

**Everyone else who holds the old value must switch to the new file, or their signed calls get 401** until they do: Lead
(see below), `grok-bots/tools/verify_intake.py` and `scripts/intake-inline-e2e.py` (they read the
`RELEASEDESK_INTAKE_HMAC_SECRET` env var from the host secrets store, which the box user cannot write), and anything else
that signs `lead-to-site`, `notice`, `envelope`, `desk-summary` or `style` text.

## Pointing Lead at the file

Lead signs through `/workspace/releasedesk-state/bin/lead_sign.py`, which today reads
`/workspace/releasedesk-secrets/intake-site-lead-hmac-secret`. Replace its first lines with the resolver below; the rest
of `post()` is unchanged. Then change the SIGNING paragraph of the `finance-estimate` and `public-status-update` skills:
"where master is the file `/home/box/.releasedesk/lead-hmac` (mode 600; override with `RELEASEDESK_INTAKE_HMAC_SECRET_FILE`;
fallback `/workspace/releasedesk-secrets/intake-site-lead-hmac-secret`)".

```python
import hmac,hashlib,time,json,os,stat,urllib.request,urllib.error
LEGACY='/workspace/releasedesk-secrets/intake-site-lead-hmac-secret'
def _master():
    # 1. RELEASEDESK_INTAKE_HMAC_SECRET_FILE (must exist), 2. /home/box/.releasedesk/lead-hmac if present, 3. the legacy file
    explicit=os.environ.get('RELEASEDESK_INTAKE_HMAC_SECRET_FILE')
    for p in ([explicit] if explicit else ['/home/box/.releasedesk/lead-hmac']):
        try: fd=os.open(p, os.O_RDONLY|os.O_NOFOLLOW)
        except FileNotFoundError:
            if explicit: raise
            break
        try:
            st=os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_mode & 0o077 or st.st_uid!=os.getuid():
                raise PermissionError(p+' must be a regular file, mode 600, owned by this user')
            v=os.read(fd,4096).decode().strip().encode()
        finally: os.close(fd)
        if len(v)<32: raise ValueError(p+' holds fewer than 32 bytes')
        return v
    return open(LEGACY).read().strip().encode()
```
and inside `post()` use `m=_master()` instead of reading the old file.
