import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { getProcessIdentity } from "../../lib/identity.ts";
import { fakePi } from "../../lib/testing.ts";
import agentLineage, { linkChildren } from "./index.ts";

describe("agent-lineage", () => {
  it("replaces the inherited agent id with a parent link, idempotently", () => {
    const env: Record<string, string | undefined> = { FACTORY_ID: "f", FACTORY_AGENT_ID: "f-lead-1" };
    const self = { factory_id: "f", agent_id: "f-lead-1" };
    linkChildren(env, self);
    const once = { ...env };
    linkChildren(env, self);
    assert.deepEqual(once, { FACTORY_ID: "f", FACTORY_PARENT_AGENT_ID: "f-lead-1" });
    assert.deepEqual(env, once);
  });

  it("never gives children FACTORY_ID=adhoc", () => {
    const env: Record<string, string | undefined> = {};
    linkChildren(env, { factory_id: "adhoc", agent_id: "pi-1" });
    assert.deepEqual(env, { FACTORY_PARENT_AGENT_ID: "pi-1" });
  });

  it("links process.env at session_start without changing this agent's identity", async () => {
    const pi = fakePi();
    agentLineage(pi.api);
    const self = getProcessIdentity();
    assert.notEqual(process.env.FACTORY_PARENT_AGENT_ID, self.agent_id);
    await pi.emit("session_start", { reason: "startup" });
    assert.equal(process.env.FACTORY_PARENT_AGENT_ID, self.agent_id);
    assert.equal(process.env.FACTORY_AGENT_ID, undefined);
    assert.equal(getProcessIdentity(), self);
  });

  it("links three real process generations, and each keeps its own snapshot", () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FACTORY_|HC_|HERDR_)/.test(k)));
    Object.assign(env, { FACTORY_ID: "f", FACTORY_AGENT_ID: "f-lead-1" });
    const out = execFileSync(process.execPath, [join(import.meta.dirname, "lineage-fixture.mjs"), "2"], { env, encoding: "utf8" });
    const gens = out.trim().split("\n").map((l) => JSON.parse(l) as { self: Record<string, string>; copy: unknown });
    const [lead, child, grandchild] = gens.map((g) => g.self);
    assert.equal(gens.length, 3);
    assert.deepEqual(lead, { factory_id: "f", agent_id: "f-lead-1" });
    assert.equal(child!.parent_agent_id, "f-lead-1");
    assert.equal(grandchild!.parent_agent_id, child!.agent_id);
    assert.equal(new Set([lead!.agent_id, child!.agent_id, grandchild!.agent_id]).size, 3);
    for (const g of gens) assert.deepEqual(g.copy, g.self);
  });
});
