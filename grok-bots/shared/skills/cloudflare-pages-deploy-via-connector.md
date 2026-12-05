# Deploy Cloudflare Pages and D1 through the Cloudflare connector
Only after the user explicitly approved this deploy (and any merge it depends on). Never print tokens or secrets.

1. Check the connector: read its tool schemas, call whoami, then find the account id, the D1 database id by name and the Pages project by name (use its API search tool to find endpoints; its execute tool runs API code).
2. Migration: apply the migration file's statements to the D1 database through the D1 query API, one statement at a time. Treat "already exists" as done. Confirm with a read query (for example list tables) that the new tables exist.
3. Build locally from the merged commit with the repo's own build script. Note the output directory and that it contains _worker.js (or a functions bundle), _headers and _routes.json.
4. Pages Direct Upload through the API: get an upload token for the project, hash each asset the way wrangler does, check which hashes are missing, upload those, upsert hashes, then create a deployment on the production branch with the asset manifest plus the _worker.js bundle, _headers and _routes.json. If the worker bundle or routing files cannot be uploaded this way, stop and report why; never ship a partial site that drops the worker.
5. Confirm the deployment is production with stage success and note its id and URL. Say if it ships more than the one change (everything merged since the last deploy).
6. Verify live: the new route returns 200, the home page and one existing public route still return 200, and one protected route still returns its usual 401 without credentials.
7. Report in a few lines: migration result, deployment id and URL, live checks, and anything left (for example a first data publish that needs a secret the box lacks). Do not read secrets out of the Pages project to get around a missing local secret.
