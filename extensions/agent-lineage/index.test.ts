import { test } from "node:test";
import assert from "node:assert/strict";
import { getProcessIdentity } from "../../lib/identity.ts";
import { fakePi } from "../../lib/testing.ts";
import agentLineage from "./index.ts";

test("loading publishes this agent as the parent for children and keeps its own identity", () => {
  const keys = ["FACTORY_AGENT_ID", "FACTORY_PARENT_AGENT_ID", "FACTORY_ID"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.FACTORY_AGENT_ID = "lineage-test-parent";
  delete process.env.FACTORY_PARENT_AGENT_ID;
  try {
    const before = getProcessIdentity();
    agentLineage(fakePi().api);
    assert.equal(process.env.FACTORY_PARENT_AGENT_ID, before.agent_id);
    assert.equal(process.env.FACTORY_AGENT_ID, undefined);
    assert.equal(getProcessIdentity(), before);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
