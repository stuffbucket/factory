---
description: Autonomous factory worker loop (used by scripts/factory-worker.sh)
---
You are factory worker `{{FACTORY_ID}}`. Work at most {{MAX}} issue(s), then stop.

How you work. Follow "How work is done here" in your system prompt. lead-mode is already loaded above, so don't read it again. Your transcript is graded against those rules after every run.

The repo is the current directory. Its own conventions set the setup command, the check command and any rules. Read `AGENTS.md` or `CLAUDE.md` if it has one. If not, read `README.md` and the tasks in `mise.toml`. The check command is the one that runs what CI runs.

For each issue:
1. Call the `swarm_claim` tool. If nothing is claimable, stop and say so.
2. Read the issue with `gh issue view <n> --comments`, and the repo's conventions.
3. Create the task worktree `.claude/worktrees/issue-<n>` on branch `<type>/issue-<n>` from `origin/main`, or where the conventions say. Run the setup command inside it, after `mise trust && mise install` if it has a `mise.toml`. Never commit in the primary checkout.
4. Run the matched playbook, following the repo's rules.
5. Prove it: the check command, plus the evidence the issue asks for. Real output only.
6. Push and open a PR to `main` with `Closes #<n>` and the sections Summary (≤5 lines), Evidence, Risk, Principles, and Deferred. If the repo has `docs/risk-policy.md`, classify risk by it, and if risk is low, `gh pr merge --auto --squash`. If it doesn't, the PR is needs-human: open it as a draft, run `gh pr ready` only when CI is green and it merges cleanly, and never enable auto-merge.
7. Run `loop-on-ci` until every check the PR has is green (`gh pr checks <n>`).
8. Call `swarm_release` for the issue, then remove the worktree (`git worktree remove`).

If you are blocked (missing access, an ambiguous issue, or a change that needs a human decision), comment on the issue with what you need, call `swarm_release`, and move on.
End with a short report: issue, PR URL, CI state, what was deferred.
