import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONTEXT_CHANNEL, TELEMETRY_CHANNEL } from "../../lib/telemetry.ts";
import { fakePi } from "../../lib/testing.ts";
import telemetrySwarmDefault, { createTelemetrySwarm } from "./index.ts";

function wire() {
  const pi = fakePi();
  createTelemetrySwarm()(pi.api);
  const seen: string[] = [];
  pi.events.on(TELEMETRY_CHANNEL, (d) => seen.push(`fact ${(d as { event: string }).event} #${(d as { fields: { lease_issue: number } }).fields.lease_issue}`));
  pi.events.on(CONTEXT_CHANNEL, (d) => seen.push(`context [${(d as { issues: number[] }).issues.join(",")}]`));
  const lease = (name: string, issue: unknown, extra: Record<string, unknown> = {}) => pi.events.emit(`swarm:lease-${name}`, { issue, epoch: 1, lease_sha: "abc", ...extra });
  return { pi, seen, lease };
}

describe("telemetry-swarm", () => {
  it("publishes facts and the held set in order across two leases, a release and a loss", () => {
    const { seen, lease } = wire();
    lease("acquired", 23);
    lease("acquired", 17);
    lease("released", 23);
    lease("lost", 17);
    assert.deepEqual(seen, [
      "context [23]",
      "fact lease_acquired #23",
      "context [17,23]",
      "fact lease_acquired #17",
      "fact lease_released #23",
      "context [17]",
      "fact lease_lost #17",
      "context []",
    ]);
  });

  it("repeated renewed publishes nothing; a renewed for an unknown lease (adopt) publishes the context once, with no fact", () => {
    const { seen, lease } = wire();
    lease("renewed", 17);
    lease("renewed", 17);
    lease("acquired", 17);
    lease("renewed", 17);
    assert.deepEqual(seen, ["context [17]", "fact lease_acquired #17"]);
  });

  it("releasing or losing an issue that is not held publishes the fact but no context", () => {
    const { seen, lease } = wire();
    lease("lost", 5);
    assert.deepEqual(seen, ["fact lease_lost #5"]);
  });

  it("ignores malformed payloads and survives a throwing subscriber", () => {
    const { pi, seen, lease } = wire();
    pi.events.on(TELEMETRY_CHANNEL, () => {
      throw new Error("sink down");
    });
    lease("acquired", "17");
    lease("acquired", 0);
    pi.events.emit("swarm:lease-acquired", null);
    assert.deepEqual(seen, []);
    assert.doesNotThrow(() => lease("acquired", 9));
  });

  it("the default export does nothing when telemetry is disabled", () => {
    const prev = process.env.FACTORY_TELEMETRY;
    process.env.FACTORY_TELEMETRY = "0";
    try {
      const pi = fakePi();
      telemetrySwarmDefault(pi.api);
      const got: unknown[] = [];
      pi.events.on(CONTEXT_CHANNEL, (d) => got.push(d));
      pi.events.emit("swarm:lease-acquired", { issue: 3 });
      assert.deepEqual(got, []);
    } finally {
      if (prev === undefined) delete process.env.FACTORY_TELEMETRY;
      else process.env.FACTORY_TELEMETRY = prev;
    }
  });
});
