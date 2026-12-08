/**
 * agent-lineage: link pi subagent children to this agent in telemetry.
 * vendor/pi-subagent spawns children with the inherited environment, so this publishes
 * FACTORY_PARENT_AGENT_ID (and drops FACTORY_AGENT_ID) there when it loads.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { publishLineage } from "../../lib/identity.ts";

export default function agentLineage(_pi: ExtensionAPI): void {
  publishLineage();
}
