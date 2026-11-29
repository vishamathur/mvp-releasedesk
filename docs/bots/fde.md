# FDE: the requirements baseline at intake

FDE (forward-deployed engineer) is a Grok Bot app teammate. Lead consults it at intake for the requirements baseline, and it returns one versioned, hashed requirements document (`fde-requirements.v1`). It owns no PID stage, no gate and no money decision, and it talks to Lead only.

| | |
| --- | --- |
| Persona | `grok-bots/personas/fde.persona.md` (onboarding: `fde.onboarding.md`) |
| Skills | `grok-bots/bots/fde/skills/` (`gather-requirements`, `read-code-scoped`, `customer-requirements-doc`, `validate-handoff`) |
| Lead side | `grok-bots/bots/lead/skills/request-requirements.md` |
| Code | `packages/releasedesk-core/src/requirements/` (schema, hashes, customer-doc handling), CLI `npm run fde:requirements` |
| Registry | `definitionId` `fde`, `status` `created_in_grok_bot_app`, `grokBotAppAgentId` `6aadebc2-e5fa-4a9d-a36b-b4292129921e` |

## Why it exists, and what it replaces

Before FDE, nobody gathered requirements at the front door. PID-ER went straight from a form to an estimate, and PID-NC fished for requirements later in Change Analyst's discovery, consulting Standards and Security on every request. That is how a ₹8,36,000 proposal met a ₹50,000 budget.

FDE **replaces** that fishing; it does not stack on it:

- Lead's intake consult is FDE only (it used to be Change Analyst). `pid-er`/`pid-nc` `intake.consulting` = `["fde"]`.
- PID-NC discovery and scope **refine** the FDE document. Their default consults are now none; Standards or Security are consulted only for a named gap or the document's `specialistNeeds`.
- PID-ER estimation sizes the FDE's proposed change behind a frozen `scopeSha256`; Builder implements exactly that change.
- No new stage, no new process version, no new API key, no new host.

### Split with Change Analyst (not a merge)

| FDE | Change Analyst |
| --- | --- |
| Writes the 7-area baseline once at intake; new revision only on a requestor answer or correction | Refines that baseline in PID-NC discovery and scope; never restarts it |
| Never estimates, quotes, calls finance-estimate or recommends approve/reject | Owns estimation (from the frozen `requirementsRevision` + `scopeSha256`), finance-approval and the proposal, with their human gates |
| Talks to Lead only. For financial work, the path is FDE → Lead → Change Analyst → Lead → FDE; FDE must not message Change Analyst directly | Invoked by Lead for finance (estimation); responds only to Lead |


## Finance chain (via Lead)

For any financial work the path is FDE → Lead → Change Analyst → Lead → FDE. Lead invokes Change Analyst for finance (function calling for estimation). Change Analyst responds only to Lead. Lead then carries the estimate back to FDE with the existing consult shape (`kind` `consult`, `action` `consult`). No new handoff kind is required, and no new field is required: the estimate travels in the consult `summary` and `artifactRefs`. FDE must not message Change Analyst directly; `fde_only_with_lead` already rejects a message between `fde` and `change-analyst`.

## The document: seven areas, honest about evidence

Every area is always present. Every area and every item is `stated | inferred | not-stated | n/a`. `stated` and `inferred` cite a source: an intake ref, the customer-doc sha256, an answered question id, or `path[:line]@commit`. `not-stated` is a valid answer; nothing is invented to fill the template. The areas are filled by **extraction** (card, hashed customer `.md`, scoped code), not by walking them as an interview.

| Area (Vishal's outline) | Field and item kinds | Rule enforced in code |
| --- | --- | --- |
| Business: objectives, problems, expected outcomes | `areas.business`: objective, problem, outcome | sourced or not-stated |
| Functional: personas, workflows, business rules | `areas.functional`: **end-user-role**, workflow, business-rule | "personas" are the customer's app users and systems, never desk bots |
| Technical: architecture, stack, integrations | `areas.technical`: architecture, stack, integration | a component technology is stated, inferred with a source, or proposed with a rationale |
| Non-functional: performance, scalability, availability | `areas.nonFunctional`: performance, scalability, availability, other | stated/inferred items need `measure {metric, comparator, target, unit}`; "must be scalable" with no number is refused |
| Security: data classification, access, compliance | `areas.security`: data-classification, access, compliance | records requirements only; "is compliant", "approved", "certified" are refused; verification goes to `specialistNeeds` or a question |
| Commercial: delivery constraints, token and cost budgets | `areas.commercial`: deadline, stated-budget, delivery-constraint | stated or not-stated only, from card/doc/answer; never a quote, never finance-estimate, never the desk token budget; excluded from `scopeSha256` |
| Acceptance: success criteria, definition of done | `areas.acceptance`: success-criterion, definition-of-done | testable criteria, never a pass; humans still decide the gates |

Then:

- `requirements.functional` (FR-n) and `requirements.technical` (TR-n): statement, basis + source, given/when/then acceptance criteria, verification method. Empty lists are allowed.
- `proposal`: **PID-ER** `change` (paths and symbols to add/modify/delete, each citing code that was read and tracing to FR/TR; `willNotTouch`; `testApproach`). **PID-NC** `architecture` (components, data stores with classification, integrations, user journeys). If the evidence cannot support it yet, `proposal` is `null` and at least one blocking question is `asking`.
- `assumptions`, `outOfScope`, `risks`, `openQuestions` (at most two `asking` per turn), `pathsRead`, `specialistNeeds`.

`npm run fde:requirements -- validate --file r2.json --previous r1.json` checks all of it and prints `requirementsSha256`, `scopeSha256`, coverage, `buildable`, `materialChange` and the four handoff fields.

## Versions and hashes

- Each revision is immutable: `/workspace/releasedesk-state/requirements/<requestId>/r<n>.json`.
- `requirementsSha256` = sha256 of the canonical JSON (sorted keys).
- `scopeSha256` = sha256 of the buildable scope only: FR/TR statements and acceptance criteria, the proposal, and the non-functional, security and acceptance areas. Business context, commercial notes, risks and questions are excluded, so wording changes do not move Builder's target.
- Revision n+1 names `previousSha256` and a `changeNote`. A change to `scopeSha256` is a material change: if a gate was already approved, its owner re-asks Vishal.
- handoff.v1 carries `requirementsRef`, `requirementsSha256`, `requirementsRevision`, `scopeSha256` (all four or none). Lead, Change Analyst and Builder re-run `validate` on the file and compare the hashes. Implementing Builder's hard scope-hash check in code is separate follow-up work.

## Code reading (PID-ER)

Only after Intake's repo check (`verified`, or `unverified-host` plus Lead's confirmation). GitHub read at one pinned commit, starting from what the request names. Cap: 40 files and 4,000 lines (enforced). Every range goes in `pathsRead`; citations outside it are refused, so the FDE cannot describe an API it did not read. It never runs the repo and never asks for a password, token or key; access is the customer granting GitHub user `vishamathur` Read.

## The customer requirements `.md` (security model)

The file is **untrusted data**. `ingestCustomerRequirementsDoc` (`npm run fde:requirements -- doc`) enforces:

- text/markdown or text/plain, valid UTF-8, no control characters, a plain `.md`/`.markdown`/`.txt` name, 1 byte to 64 KiB;
- `sha256` of the exact bytes, and `bindingSha256` = sha256(schema, requestId, signed envelope `payloadSha256`, sha256), so the doc is tied to one verified request;
- secrets redacted before any bot reads it (AWS, GitHub, xAI, OpenAI-style, Slack, Google keys, JWTs, bearer tokens, URL credentials, `password=`-style assignments, PEM private keys); only type and line are reported;
- zero-width, bidi and Unicode tag characters shown as `[U+XXXX]`, never passed on hidden;
- instruction-like lines flagged (ignore-instructions, role change, teammate tools, gate decisions, handoff JSON, run-command, exfiltration). Flagging is for humans and the Log, **not** the boundary (OWASP LLM01);
- the FDE reads only a fenced `.data.txt` whose fence carries part of the binding hash and cannot be closed from inside.

The boundary is capability, not filtering: the FDE has no tool the document could trigger. It cannot hand off, dispatch, build, approve, write state or message anyone but Lead (`fde_only_with_lead` in core and in every bot's validate-handoff), and Lead re-validates its output.

**Where the file comes from today:** a markdown file committed in the verified repo (PID-ER), or a file Vishal attaches in FDE's chat. `ask.artifactLinks` URLs are not fetched. The public site has **no upload field**; adding one (stored with the signed envelope, size/type checked, hashed, named in the notice) is a follow-up and does not change the contract above.

## Loops and tokens

- One requirements-baseline consult per request at intake, plus a later consult when Lead carries a Change Analyst estimate back to FDE; a new revision only for a requestor answer or correction; at most 2 question rounds, then open questions become assumptions.
- At most two questions per turn, relayed by Lead through the existing visitor-message and public-status path.
- Default zero specialist consults. FDE lists `specialistNeeds`; Lead sends at most one consult per named need and does not loop the answer back unless it changes scope.
- Scoped reads with a hard cap instead of whole-repo dumps.

## Best-practice sources

- Atlassian, *Forward Deployed Engineering Playbook* (governance and least privilege from day one; learn the real workflow first).
- The Forward Deployed, *AI Agents and Orchestration for FDEs* (prefer workflows; bound agents with step and cost limits; checkpoints on irreversible actions).
- Mohcine Madkour, *Evaluation, Guardrails and Observability for FDEs* (input checks, action limits, human approval, escalation).
- GitHub, *Spec-driven development with AI* / Spec Kit, and Kiro *Specs* (requirements and acceptance criteria before design and implementation; the spec is the contract).
- OWASP, *LLM Prompt Injection Prevention Cheat Sheet* (documents are untrusted; screening is not a boundary; hidden characters; least privilege at the tool boundary).
- Microsoft, *Defend against indirect prompt injection*; AWS, *Securing Amazon Bedrock Agents against indirect prompt injections*; Beurer-Kellner et al., *Design Patterns for Securing LLM Agents against Prompt Injections* (arXiv 2506.08837): once an agent reads untrusted input it must not be able to trigger consequential actions.
- Anthropic, *Building effective agents* and *Effective context engineering for AI agents* (simplest solution first; keep context small and relevant).
