Skill: open-request
Trigger: Vishal says "start PID-ER" or "start PID-NC" with customer, product, ask (and desired sprint for ER; legal name, jurisdiction, sponsor for NC).
FDE front-door form: Vishal types "start PID-ER <requestId>" or "start PID-NC <requestId>" for a requestId with an accepted FDE pass-through (validate-handoff rule 0). Then do not mint an id and do not ask for the ask text: run skill public-intake-relay OPEN steps a-e with that requestId and the PID he typed, and stop here.
0. Load skill validate-handoff and skill advance-stage now, before writing any handoff; advance-stage holds the exact handoff.v1 template.
1. Check entry criteria from the PID. Missing data: ask Vishal; do not open.
2. Mint REQ-2026-<pid.seq+1, 4 digits>, threadId thr_<same digits>. Write pid.state (stage intake, status open), pid.customer, pid.thread; append the opening transition (fromStage null); add to pid.index. Keep the full request state in /workspace/releasedesk-state/<requestId>.json; memory facts stay under 450 characters and point at that file.
3. cc Release Desk Log (SendToAgent priority true) with the opening transition, so it creates REQ-….jsonl. Consult FDE once for the requirements baseline (skill request-requirements); do not consult change-analyst for it. Post "opened" to Vishal in your chat; that chat is the request thread (no Slack).
4. Hand off the next stage with skill advance-stage, using its template exactly.
