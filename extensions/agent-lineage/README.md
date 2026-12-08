# agent-lineage

Makes every process this agent spawns report it as `parent_agent_id`. Design: [docs/telemetry.md](../../docs/telemetry.md).

- **Hook:** `session_start` writes the env below into `process.env`, every time, so a grandchild links to its direct parent.

| Env | Written |
|---|---|
| `FACTORY_PARENT_AGENT_ID` | this agent's `agent_id` |
| `FACTORY_ID` | this factory, unless it is `adhoc` |
| `FACTORY_AGENT_ID` | removed, so a child generates its own id instead of reporting this one |

pi-subagent spawns children without an env option, so they inherit `process.env`. That is process-wide: the bash tool, `gh` and `hc run` inherit it too. This agent's own identity is a snapshot taken at load (`getProcessIdentity()`), so these writes never change it, including across `/reload`.
