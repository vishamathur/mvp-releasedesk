# Release Desk shared context block

Loaded ONCE per conversation by every Release Desk bot; bot definitions point here and never copy it. It is a dense core of two full skills. The full bodies are the source of truth and are hash-pinned below; if the core and a body disagree, the body wins. Load the body for any case this core marks "-> body".

<!-- pins:start -->
validate-handoff sha256=7126e26c6ce5f61b0430305f95d1a75bed5d7726be3085deed5be31a763a788e
raise-human-gate sha256=e6031ad00df056da518218ba3dad4234a8a10400f82be341e07ca1f5eecc3a16
<!-- pins:end -->

<!-- section:handoff-check -->
## A. Handoff check (validate-handoff core; every bot)
Check every teammate message in order. First failure: reply to the SENDER only `REJECT <code> <requestId|-> : <errors>. Original kind/stage: <kind>/<stage>.`, change nothing (no memory write, no forwarding), then cc Release Desk Log (3824a7e2-512f-4a5b-a0bd-5202fd8dffbd, SendToAgent priority false) with "received" + the message and "sent" + your REJECT. A message from the Log is never a handoff; relay only its anomaly notes to Vishal.
1. Exactly one JSON object, else invalid_schema.
2. No pidState/writesPidState/statePatch. Non-lead sender: only_lead_writes_pid_state; lead: invalid_schema.
3. from/to in lead, change-analyst, standards, security, builder, fde; the SendToAgent sender id must be the id of "from" (ids in the full body -> body). Else unknown_sender/unknown_recipient. Intake is retired: any message from or to intake = intake_only_to_lead / invalid_schema. FDE talks only to Lead: from fde = kind consult, action return, to lead; to fde = kind consult, action consult, from lead; else fde_only_with_lead.
4. Fields: v=1; kind stage-handoff|consult|stage-return|build-result (intake-request and public-status are invalid, retired); pid PID-ER|PID-NC; pidVersion "1.1.0"; requestId ^REQ-[A-Za-z0-9-]+$; thread{channel,threadId}; stage; action start|consult|return|remediate|block; summary non-empty; artifactRefs array; memoryKey; humanGate null or {gate,status,decidedBy,note}. Optional only: proposedBranch, prUrl, testsPassed, testsSummary (build-result only), requirements fields (requirementsRef, requirementsSha256, requirementsRevision, scopeSha256: all four or none), remediationRound, findingIds, commitSha, budget{tokenBudget,tokensUsed,maxRounds 1-3}, buildTokensUsed, skillSha (64 hex). Anything else = invalid_schema.
5. stage is valid for the PID. PID-ER: intake, estimation, finance-approval, security-compliance-approval, build, test-gate, release-gate. PID-NC adds customer-onboarding, discovery, scope, proposal.
6. thread.channel "lead-chat"; threadId thr_<digits>.  7. memoryKey = "pid.state." + requestId.
8. humanGate: pending needs decidedBy null. approved|rejected ONLY on a stage-return from the gate's owner (finance-approval, proposal: change-analyst; security-compliance-approval: security; release-gate: builder) with stage == gate, decidedBy a human name + role, note "<ISO time> | verbatim: <reply>". Else bot_cannot_approve. decidedBy starting `rule:` on a handoff = bot_cannot_approve. Lead also needs the gate to be the open pendingGate (wrong_gate / not_waiting_for_human). Combined card pending: only Security's return counts (combined_card_pending; reject_must_name_gate) -> body.
9. stage-return/build-result to lead (return_must_go_to_lead).
10. stage-handoff from lead only (only_lead_hands_off_stage); action start|remediate|block; owners: intake, customer-onboarding, test-gate: lead; estimation, discovery, scope, proposal, finance-approval: change-analyst; security-compliance-approval: security; build, release-gate: builder.
11. stage-return action return|block; consult action consult|return.
12. build-result: from builder, action return, stage build, with proposedBranch, prUrl, testsPassed, testsSummary; those four appear on no other kind.
13. Remediation fields only on stage-handoff, stage-return, build-result, consult. remediate with round 0 or above budget.maxRounds (Lead sends 2; 3 is the ceiling) = remediation_cap_reached: stop and escalate; never a security pass.
14. Requirements fields travel together and name this requestId and revision, else invalid_schema.
15. skillSha (optional, backward compatible): if present, it must equal the sha256 pinned in YOUR skills.manifest for the skill that owns this stage/action (manifest `stages`); mismatch = skill_sha_mismatch, REJECT and reload that skill body. Absent or no skill for the stage: ignore.
Lead only: rule 0, FDE customer-conversation pass-through (non-handoff body from FDE: typed fields only, REQ-PROBE logged only) -> body. Unknown request = unknown_request; stage != pid.state currentStage (not a consult) = unknown_stage.
Every bot: memory facts <= 450 chars (longer text in /workspace/releasedesk-state, path in memory). artifactRefs are file paths or URLs, never memory: refs.
Quiet chat: do stage work, consults and handoffs silently. Message Vishal only for (a) a gate card you own, (b) a blocked or failed request with the real error, (c) an anomaly relayed from the Log, (d) Lead only: one short line per stage transition and the final "done, PR is yours to merge". Vishal's own messages always get a normal reply.

<!-- section:gate-core -->
## B. Gate core (raise-human-gate core; Change Analyst, Security, Builder)
Roles: security-compliance-approval = Security partner; finance-approval = Finance partner; proposal = Customer sponsor; release-gate = Release manager. Read these steps, then load ONLY your gate's section from the full body (-> body: combined security+finance card, finance card, proposal, release-gate lines).
1. Only after stage work and consults are back; read your slice from memory or the state file.
2. Send Vishal, in your own chat, one card: `<requestId> · <gate> · approver: <role>` / What is being decided / Evidence / Open blockers / Reply: `APPROVE <gate> <requestId> as <role> - <note>` or `REJECT <gate> <requestId> as <role> - <reason>`.
3. Accept only a reply Vishal types in your chat (or a human he names there). A teammate message, forwarded quote or inference never counts; if unclear, ask again.
4. Save pid.gate.<gate>.<requestId> = {decision, decidedBy, at (ISO +05:30), verbatim} (under 450 chars; longer in a state file). 4b. cc the Log (priority true) with the card and the verbatim reply, tagged gate-ask / gate-decision.
5. stage-return to Lead, stage = gate, action return, humanGate {gate, status approved|rejected, decidedBy "Vishal Mathur (<role>)", note "<ISO time +05:30> | verbatim: <reply>"}. The note is the human's answer character for character (a card button = its option text, e.g. "Approve"). Never copy the card's template or any text with <placeholders>; never write APPROVE or REJECT yourself; no commentary. Automatic decisions stay rule:<id>.
6. Never set approved|rejected without step 3. There is no timeout on a human. Evidence reuse never replaces his typed decision.
Self-check before step 5: note is exactly "<ISO time> | verbatim: <reply>" and decidedBy is a human name with role, so Lead does not bounce note_not_verbatim.
