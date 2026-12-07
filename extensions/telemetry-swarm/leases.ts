/**
 * Pure helpers for telemetry-swarm: parse swarm-claim's lease events, track which issues are held,
 * and turn an event into a telemetry fact.
 */
import type { TelemetryFact } from "../../lib/telemetry.ts";

export type LeaseEventName = "acquired" | "renewed" | "released" | "lost";

export interface LeaseEvent {
  name: LeaseEventName;
  issue: number;
  epoch?: number;
  lease_sha?: string;
}

/** Boundary parse of a `swarm:lease-*` payload. Undefined unless `issue` is a positive safe integer. */
export function parseLeaseEvent(name: LeaseEventName, data: unknown): LeaseEvent | undefined {
  if (!data || typeof data !== "object") return undefined;
  const { issue, epoch, lease_sha } = data as Record<string, unknown>;
  if (typeof issue !== "number" || !Number.isSafeInteger(issue) || issue <= 0) return undefined;
  const ev: LeaseEvent = { name, issue };
  if (typeof epoch === "number" && Number.isFinite(epoch)) ev.epoch = epoch;
  if (typeof lease_sha === "string" && lease_sha) ev.lease_sha = lease_sha;
  return ev;
}

export function applyLease(held: ReadonlySet<number>, ev: LeaseEvent): ReadonlySet<number> {
  const next = new Set(held);
  if (ev.name === "acquired" || ev.name === "renewed") next.add(ev.issue);
  else next.delete(ev.issue);
  return next;
}

/** One fact per state change; a renewal is routine and has none. */
export function leaseFact(ev: LeaseEvent): TelemetryFact | undefined {
  if (ev.name === "renewed") return undefined;
  const fields: TelemetryFact["fields"] = { lease_issue: ev.issue };
  if (ev.epoch !== undefined) fields.epoch = ev.epoch;
  if (ev.lease_sha !== undefined) fields.lease_sha = ev.lease_sha;
  const event = `lease_${ev.name}`;
  const fact: TelemetryFact = {
    event,
    msg: `${event} #${ev.issue}`,
    fields,
    counter: { name: "factory_lease_events_total", labels: { kind: ev.name } },
  };
  if (ev.name === "lost") fact.level = "error";
  return fact;
}
