# Subagent Handoff Template

Use this exact template when passing work between roles.

## Objective
- One sentence target outcome.

## Scope
- In scope:
  - `path/or/symbol`
- Out of scope:
  - `path/or/symbol`

## Constraints
- Domain ownership: `UI` / `Data pipeline` / `Shared`.
- Anti-chaos: minimal diff, no unrelated refactor, no hidden architecture drift.

## Acceptance Checks
- [ ] Behavior matches requested outcome.
- [ ] No unrelated file edits.
- [ ] Risks are listed with severity.
- [ ] Next role has explicit action items.

## Required Output Format
- Role header:
  - `Current Role: ...`
  - `Required Model: ...`
  - `Current Phase: ...`
- Then concise sections relevant to role.

## Input Context
- Previous role summary:
  - ...
- Key evidence/files:
  - `path`

## Next Action Request
- Concrete request to next role in 1-3 bullets.
