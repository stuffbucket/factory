# lead-gate

Makes a factory worker's lead follow lead-mode as it works, instead of only being graded on it afterwards. It blocks a tool call until the lead-mode rules due at that call pass, and the block reason says what to write or read.

- **R2 playbook-copied**, due at `write`, `edit`, `subagent`, `git commit`, `git push` and `gh pr create`: once a playbook is read, every numbered step must be in a checklist after the read, recorded with the `checklist` tool (extensions/checklist). The reason lists the missing steps' lines.
- **R3 how-architect**, due at `git commit`, `git push` and `gh pr create`: the change is sized from `git diff --merge-base origin/main` plus untracked files in the worktree the command `cd`s into. Past R3's threshold `skills/how/SKILL.md` must have been read; a written `how skip` does not count. Across a function boundary `skills/architect/SKILL.md` must be read too, or `architect skipped: <reason>` recorded with the `checklist` tool. A blocked commit does not count as shipped, so the retry passes once the skills are read. It fails open when the directory (`cd $X`, `cd ~/..`) or the size is unknown, and is not re-checked after a successful ship.
- **R5 unslop-on-prose**, due at `gh pr create`: `skills/unslop/SKILL.md` must have been read first. A blocked `gh pr create` does not count as an opened PR, so the retry passes once unslop is read.

**Active** only in a worker's lead: `FACTORY_RUN_DIR` (set by `scripts/factory-worker.sh`) and `FACTORY_ID` are set and `isFactoryLead` is true. Interactive sessions and subagent children are never gated.

**Never blocked:** reads, and plain bash such as `git worktree add` or `pnpm install`, so setup can come before the playbook. A step the lead will not do passes as `<n>. skip: <reason>`.

It runs the grader's own rule checks from `scripts/lead-conformance.mjs` on the live session, so the gate and the grade agree by construction. Each block logs one JSON line to stderr: `{"_msg":"lead.gate.block", rule, rule_id, tool, reason}`. If the gate itself errors it logs `lead.gate.error` and allows the call; the grader still grades the run.

Test: `pnpm test`.
