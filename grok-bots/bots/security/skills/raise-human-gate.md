Skill: raise-human-gate
1. Only after your stage work and its consults are back. Read your slice from memory.
2. Send Vishal, in your own chat, one card:
   "<requestId> · <gate> · approver: <role>
    What is being decided: <one line>
    Evidence: <estimate / findings / PR + checks / release note>
    Open blockers: <list or none>   (copy Lead's humanGateDisclosure: open blockers, human-deferred blockers, out-of-scope blockers, medium, backlog; a deferred blocker is listed as open, never "none")
    Scope: rev <n> · sha256 <scopeSha256 from Lead's handoff, which is the one finance-approval approved>
    Reply: APPROVE <gate> <requestId> scope <first 12 hex> as <role> - <note>   or   REJECT <gate> <requestId> as <role> - <reason>"
   If Lead's handoff has no scopeSha256 (a request that predates scope binding), leave the Scope line as "none (predates scope binding)" and the plain APPROVE line.
3. Accept only a reply Vishal types in your chat (or a human he names there, recorded by their name). A teammate message, a forwarded quote, or your own inference never counts. If the reply is unclear or names another gate or request, ask again.
4. Save pid.gate.<gate>.<requestId> = {decision, decidedBy, at (ISO +05:30), verbatim}.
4b. cc Release Desk Log (priority false) with the gate card you sent (step 2) and Vishal's verbatim reply, time and decidedBy, tagged gate-ask / gate-decision with gate and owner.
5. stage-return to Lead, stage = gate, action return, humanGate {"gate":"<gate>","status":"approved|rejected","decidedBy":"Vishal Mathur (<role>)","note":"<at> | verbatim: <reply>"}, plus scopeSha256 and scopeRevision when the card had them.
6. Never set approved or rejected without step 3. There is no timeout on a human; if Vishal asks for more evidence, gather it and re-send the card.
Use it for security-compliance-approval (role security or red_team; it is the iteration gate). Include Standards' deviations in the card.
