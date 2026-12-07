# runtime-conventions

Appends factory's Cursor-to-pi runtime conventions to the system prompt before every agent run (`before_agent_start`).

Many factory skills were written for Cursor. Instead of rewriting each one, this extension tells the model once how Cursor terms map to pi: `Task` is the `subagent` tool, model roles are agents in `agents/`, `AskQuestion` is plain numbered text, `/loop` doesn't exist, the worktree rules, and where `agent-transcripts/` lives (this session's pi session directory, filled in per session).

The text lives in `conventions.md`. Keep it short; it is sent with every request.

```sh
node --test extensions/runtime-conventions/index.test.ts
```
