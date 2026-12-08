# agent-lineage

Publishes this agent as the parent of the pi subagents it spawns. At load it sets `FACTORY_PARENT_AGENT_ID` to this agent's `agent_id` in the environment children inherit, and drops `FACTORY_AGENT_ID` so each child generates its own. This process keeps the identity it snapshotted first (`getProcessIdentity()` in `lib/identity.ts`). Schema: [docs/telemetry.md](../../docs/telemetry.md).
