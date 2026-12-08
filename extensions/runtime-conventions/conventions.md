# Factory runtime conventions

Many factory skills were written for Cursor. In pi, read them through these translations.

- **Subagents.** A Cursor `Task` call is pi's `subagent` tool. `subagent_type: X` means `agent: "X"`. "All in a single message" or `run_in_background: true` means one `subagent` call with a `tasks` array (at most 8 tasks, 4 run at once). Cursor's `readonly`, `run_in_background`, and per-call `model:` fields have no pi equivalent. Pi can't resume a subagent; send a fresh call with the full brief. Subagents start with no context, so put the whole brief, including any reference prompt a skill says to pass verbatim, in `task`.
- **Model roles.** Pick a model by picking an agent; each one pins its model on its `model:` line (`maximal/<id>:<thinking>`). `opus`: judgment, prose, explainers, synthesizers. `gpt`: bug-fix and perf-issue. `fast`: feature, refactoring, explorers, investigators, reflect tooling. Panels (critics, arena and architect runners, interrogate reviewers) get one each of `opus`, `gpt`, `gemini`. `lead-agent` runs lead-mode playbook steps. `generalPurpose` is for when no role is named. `/setup-pstack` edits those `model:` lines.
- **Questions.** Ask an `AskQuestion` as plain text with short numbered options.
- **Commands.** A skill named as `/name` runs as `/skill:name`, or read its `SKILL.md`. `/loop`, `/babysit`, and Canvases don't exist; for autonomous runs, keep working until the exit condition holds, and say so when you skip a Cursor-only step.
- **Worktrees.** One task gets one worktree and one branch. A lead creates `.claude/worktrees/<task>` on a `<type>/<task>` branch from `origin/main`. Helpers work in the directory they were given, never create worktrees or branches, and report the files they changed. One git writer per worktree.
- **Transcripts.** A skill's `agent-transcripts/` directory is this workspace's pi session directory: `{{SESSION_DIR}}`. Each `*.jsonl` file there is one session; the current one is `{{SESSION_FILE}}`. Line one is a `"type":"session"` header; the opening prompt is the first `"type":"message"` entry with `message.role` `"user"`. Subagents run with `--no-session` and leave no transcript. Don't read other workspaces' session directories.
- **Skill locations.** Write new or personal skills to `.pi/skills/<name>/SKILL.md`. Never edit `vendor/` or the generated `skills/`.

## How work is done here
Lead every task in the lead-mode style. A delegated subagent follows its brief instead. lead-mode is hidden from the skill list. Its file is `{{LEAD_MODE_SKILL}}`, or a user runs `/skill:lead-mode`, and the paths below are relative to its directory. A `<skill name="lead-mode">` block above means it is already loaded. In a factory worker, `lead-gate` blocks edits, subagents, commits and PRs until the rules due by then show in the transcript, and a blocked call's reason says what to write or read.
- Read lead-mode, then its Principles section, before anything else.
- Match a playbook, read its file (`playbooks/feature.md`, `bug-fix.md`, …) and copy its steps into the todo list, with the `checklist` tool if loaded, else a markdown checklist.
- Use `architect` for code that crosses a function boundary, and `how` for nontrivial changes. A written `how` skip does not count.
- Run `deslop` before commit, `unslop` on prose, and `loop-on-ci` after opening a PR.
- Spawn subagents as `lead-agent`, `fast` or `opus` as each step says.
- Cite in the PR the principles that drove real decisions.
