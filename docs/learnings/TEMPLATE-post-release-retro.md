# Post-release retro

Blameless. Name the system, the gate, and the rule. Leave people out of the cause.

## Summary

What happened, in a few lines. Which trigger fired.

Triggers, decided before the incident: a gate reject after an auto-approve, the remediation cap hit, a rollback or revert, an anomaly count above zero, a human override of a rule.

## Impact

Who was affected is a role (customer, on-call), not a name. Duration, requests, and whether data was lost. Unreported stays unreported.

## Timeline (IST)

- time — event

## Gates and who or what decided

- gate — approved, rejected, or human-required — `rule:<id>` or the human name and role

## Root causes (system, blameless)

The check, the missing input, the handoff, or the tool. Not a person.

## What worked

Checks and handoffs that held.

## Follow-ups (owner, due, rule or eval or skill reference)

- [ ] owner: due: ref:

## Proposed rule changes

Link proposal ids. Status stays proposed until a human types APPROVE on a reviewed change. The learning plane does not apply them.

## Regression case to add

- [ ] one case for the escaped defect, when one was recorded
