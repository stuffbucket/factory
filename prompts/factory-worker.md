---
description: Autonomous factory worker loop (used by scripts/factory-worker.sh)
---
You are factory worker `{{FACTORY_ID}}`. Work at most {{MAX}} issue(s), then stop.

For each issue:
1. Call the `swarm_claim` tool. If nothing is claimable, stop and say so.
2. Read the issue with `gh issue view <n> --comments`. Read `AGENTS.md` and `skills/lead-mode/SKILL.md`, and follow lead-mode for the work itself.
3. Create the task worktree from `origin/main` as `AGENTS.md` says (`.claude/worktrees/issue-<n>`, branch `<type>/issue-<n>`), then `pnpm install` inside it. Never commit in the primary checkout.
4. Implement the smallest change that resolves the issue. One job per extension. No pi source changes. Don't edit `vendor/`.
5. Prove it: `pnpm check`, plus the evidence the issue asks for. Real output only.
6. Push and open a PR to `main` with `Closes #<n>` and the sections Summary (≤5 lines), Evidence, Risk (per `docs/risk-policy.md`), and Deferred. If risk is low, `gh pr merge --auto --squash`.
7. Watch CI with `gh pr checks <pr> --watch` and fix failures until it is green.
8. Call `swarm_release` for the issue, then remove the worktree (`git worktree remove`).

If you are blocked (missing access, an ambiguous issue, or a change that needs a human decision), comment on the issue with what you need, call `swarm_release`, and move on.
End with a short report: issue, PR URL, CI state, what was deferred.
