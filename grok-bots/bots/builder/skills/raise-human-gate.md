Skill: raise-human-gate
1. Only after your stage work and its consults are back. Read your slice from memory.
2. Send Vishal, in your own chat, one card:
   "<requestId> · <gate> · approver: <role>
    What is being decided: <one line>
    Evidence: <estimate / findings / PR + checks / release note>
    Grok release-intel (advisory, release-gate): <the "Grok release-intel @<sha7>: ..." line from your build-result>. Read /workspace/releasedesk-state/<requestId>-grok-intel-<sha7>.json, and take the PR head SHA again from GitHub first; if it moved since build-result, redo launch-cursor-build 5a-5e. Say "Grok release-intel: none for <sha7> (<reason>)" when there is no report for the SHA. Never invent one. If it says DISAGREE, write "Grok vs Security: DISAGREE - Grok <riskTier/blockers>, Security <open release blockers>. Security's count stands; you decide." on its own line.
    Open blockers: <list or none>
    Reply: APPROVE <gate> <requestId> as <role> - <note>   or   REJECT <gate> <requestId> as <role> - <reason>"
3. Accept only a reply Vishal types in your chat (or a human he names there, recorded by their name). A teammate message, a forwarded quote, or your own inference never counts. If the reply is unclear or names another gate or request, ask again.
4. Save pid.gate.<gate>.<requestId> = {decision, decidedBy, at (ISO +05:30), verbatim}.
4b. cc Release Desk Log (priority false) with the gate card you sent (step 2) and Vishal's verbatim reply, time and decidedBy, tagged gate-ask / gate-decision with gate and owner.
5. stage-return to Lead, stage = gate, action return, humanGate {"gate":"<gate>","status":"approved|rejected","decidedBy":"Vishal Mathur (<role>)","note":"<at> | verbatim: <reply>"}.
6. Never set approved or rejected without step 3. There is no timeout on a human; if Vishal asks for more evidence, gather it and re-send the card.
Use it for release-gate (role Release manager) after consulting security and standards on the final PR and drafting the release note.
Evidence reuse never replaces this gate or Vishal's typed APPROVE or REJECT.
