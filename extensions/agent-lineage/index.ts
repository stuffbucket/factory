/**
 * agent-lineage: make every process this agent spawns report it as `parent_agent_id` (see docs/telemetry.md).
 * pi-subagent spawns children without an env option, so the link has to travel through process.env.
 * FACTORY_AGENT_ID is removed because scripts/factory-worker.sh exports it; a child that inherited it
 * would report the spawner's id. The write repeats every session_start, so grandchildren link to their
 * direct parent, and it is idempotent across /new, /resume, /fork and /reload (identity is a snapshot).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { childAgentEnv, getProcessIdentity, type ProcessIdentity } from "../../lib/identity.ts";

export function linkChildren(env: Record<string, string | undefined>, self: Readonly<ProcessIdentity>): void {
  delete env.FACTORY_AGENT_ID;
  Object.assign(env, childAgentEnv(self));
}

export default function (pi: ExtensionAPI) {
  const self = getProcessIdentity();
  pi.on("session_start", () => linkChildren(process.env, self));
}
