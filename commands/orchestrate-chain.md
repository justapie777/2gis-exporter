---
name: orchestrate-chain
description: Run strict role chain with go/no-go gates and standardized handoffs.
---

# Orchestrate Chain

Run this workflow with strict gates:
1. Launch `architect` in foreground.
   - Must produce: objective, plan, patch scope, risks, and explicit handoff.
2. Launch `research` only if architect marks unknowns that require factual investigation.
3. Launch `coder` only after scope is explicit and approved in architect output.
4. Launch `reviewer` after coding to validate regressions, risks, and scope compliance.
5. Launch `verifier` for high-risk or cross-domain changes.
6. Return final synthesis:
   - prioritized risks,
   - accepted/required fixes,
   - top 5 actions with owners (UI/Pipeline/Shared),
   - final go/no-go.

Constraints:
- Keep anti-chaos: minimal scope, no unrelated refactors.
- Respect domain ownership from `docs/AGENT_TRACKS.md`.
- Use handoff template from `docs/SUBAGENT_HANDOFF_TEMPLATE.md`.
- Use done criteria from `docs/SUBAGENT_DOD_CHECKLIST.md`.
