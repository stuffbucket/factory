# runtime-conventions

Appends factory's Cursor-to-pi runtime conventions to the system prompt before every agent run (`before_agent_start`).

Many factory skills were written for Cursor. Instead of rewriting each one, this extension tells the model once how Cursor terms map to pi: `Task` is the `subagent` tool, model roles are agents in `agents/`, `AskQuestion` is plain numbered text, `/loop` doesn't exist, the worktree rules, and where `agent-transcripts/` lives (this session's pi session directory, filled in per session). Its last section, "How work is done here", makes lead-mode the default working style. lead-mode is hidden from the skill list, so the extension fills in the SKILL.md path that pi's loaded skills resolve to.

The text lives in `conventions.md`. Keep it short; it is sent with every request.

```sh
node --test extensions/runtime-conventions/index.test.ts
```
