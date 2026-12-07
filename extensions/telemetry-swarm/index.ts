/**
 * telemetry-swarm: report this factory's swarm leases to telemetry.
 *
 * Listens to swarm-claim's `swarm:lease-*` events and publishes a `lease_*` fact for each
 * acquire, release and loss, plus the set of issues held (channel `factory:telemetry-context`)
 * so telemetry-logs and telemetry-metrics can stamp it on what this agent does while it holds them.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { publishContext, publishTelemetry, telemetryEnabled } from "../../lib/telemetry.ts";
import { applyLease, leaseFact, parseLeaseEvent, type LeaseEventName } from "./leases.ts";

const EVENTS: readonly LeaseEventName[] = ["acquired", "renewed", "released", "lost"];

export function createTelemetrySwarm() {
  return function telemetrySwarm(pi: ExtensionAPI): void {
    let held: ReadonlySet<number> = new Set();

    for (const name of EVENTS) {
      pi.events.on(`swarm:lease-${name}`, (data) => {
        try {
          const ev = parseLeaseEvent(name, data);
          if (!ev) return;
          const next = applyLease(held, ev);
          const changed = next.size !== held.size;
          held = next;
          const fact = leaseFact(ev);
          const publishFact = () => fact && publishTelemetry(pi.events, fact);
          const publishSet = () => changed && publishContext(pi.events, { issues: [...held].sort((a, b) => a - b) });
          // The record announcing a loss or release still carries the issue; the one announcing a claim does too.
          if (name === "released" || name === "lost") {
            publishFact();
            publishSet();
          } else {
            publishSet();
            publishFact();
          }
        } catch {
          // Telemetry must never break the agent.
        }
      });
    }
  };
}

export default function telemetrySwarm(pi: ExtensionAPI): void {
  if (!telemetryEnabled()) return;
  createTelemetrySwarm()(pi);
}
