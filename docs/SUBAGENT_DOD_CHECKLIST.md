# Subagent Definition of Done

Mark task as done only if all checks pass.

## Scope & Ownership
- [ ] Changes stay inside approved patch scope.
- [ ] Domain ownership respected (`docs/AGENT_TRACKS.md`).
- [ ] No unrelated files modified.

## Quality & Safety
- [ ] Main path works for requested scenario.
- [ ] Edge cases/risks were reviewed.
- [ ] Regression risk assessed by `reviewer`.

## Validation
- [ ] Relevant tests/checks were run or explicitly deferred with reason.
- [ ] Reviewer verdict is `APPROVED` or has explicit accepted exceptions.
- [ ] If high-risk change: verifier check completed.

## Delivery
- [ ] Next step is clear (merge / follow-up patch / blocked by decision).
- [ ] Open questions are explicit and minimal.
