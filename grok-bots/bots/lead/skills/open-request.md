Skill: open-request
Trigger: Vishal says "start PID-ER" or "start PID-NC" with customer, product, ask (and desired sprint for ER; legal name, jurisdiction, sponsor for NC).
1. Check entry criteria from the PID. Missing data: ask Vishal; do not open.
2. Mint REQ-2026-<pid.seq+1, 4 digits>, threadId thr_<same digits>. Write pid.state (stage intake, status open), pid.customer, pid.thread; append the opening transition (fromStage null); add to pid.index.
3. After opening, from the repo root, run `npm run customer:request -- --customer <customerId> --request <requestId> --pid <PID-ER|PID-NC> [--store <path>]`. The CLI upserts one `requests[]` row (id `creq_<requestId with - as _>`, title = requestId, requestedBy `fde-front-door`, metadata.requestId and metadata.pid). Re-running updates, it does not duplicate. FDE counts these rows as storeRequestCount. Never print the store. On unknown customer or bad PID the CLI exits nonzero; do not continue as if the row was written.
4. Consult FDE once for the requirements baseline (skill request-requirements). Post "opened" to Vishal in your chat; that chat is the request thread (no Slack).
5. Hand off the next stage with skill advance-stage.
