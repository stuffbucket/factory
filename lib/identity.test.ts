import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ADHOC, childAgentEnv, getProcessIdentity, gitBranch, identity, isFactoryLead, processIdentity, publishLineage } from "./identity.ts";

describe("identity", () => {
  it("prefers env vars", () => {
    const id = processIdentity({
      FACTORY_ID: "fac",
      FACTORY_AGENT_ID: "agent-7",
      FACTORY_PARENT_AGENT_ID: "lead-1",
      FACTORY_RUN: " run-1 ",
      HC_TERMINAL_ID: "web-2",
      HC_SESSION: "default",
    });
    assert.deepEqual(id, { factory_id: "fac", agent_id: "agent-7", parent_agent_id: "lead-1", run: "run-1", herdr_terminal: "web-2", herdr_session: "default" });
  });

  it("falls back to `adhoc` and a per-process generated agent id", () => {
    const a = processIdentity({});
    const b = processIdentity({});
    assert.equal(a.factory_id, ADHOC);
    assert.equal(a.run, undefined);
    assert.match(a.agent_id, /^pi-\d+-[0-9a-f]{6}$/);
    assert.equal(a.agent_id, b.agent_id, "agent id must be stable within a process");
    assert.equal(a.parent_agent_id, undefined);
    assert.equal(a.herdr_terminal, undefined);
  });

  it("reads git branch from HEAD, including worktree .git files", () => {
    const root = mkdtempSync(join(tmpdir(), "ident-"));
    mkdirSync(join(root, "repo/.git"), { recursive: true });
    writeFileSync(join(root, "repo/.git/HEAD"), "ref: refs/heads/feat/telemetry\n");
    mkdirSync(join(root, "repo/sub"));
    assert.equal(gitBranch(join(root, "repo/sub")), "feat/telemetry");

    mkdirSync(join(root, "gitdirs/wt"), { recursive: true });
    writeFileSync(join(root, "gitdirs/wt/HEAD"), "0123456789abcdef0123\n");
    mkdirSync(join(root, "wt"));
    writeFileSync(join(root, "wt/.git"), `gitdir: ${join(root, "gitdirs/wt")}\n`);
    assert.equal(gitBranch(join(root, "wt")), "0123456789ab");
  });

  it("merges session labels from the pi context", () => {
    const base = processIdentity({ FACTORY_ID: "f", FACTORY_AGENT_ID: "a" });
    const id = identity({ cwd: "/nonexistent", sessionManager: { getSessionId: () => "s-1" }, model: { provider: "local", id: "m" } }, base);
    assert.deepEqual(id, { factory_id: "f", agent_id: "a", session_id: "s-1", cwd: "/nonexistent", model: "local/m" });
    assert.deepEqual(identity(undefined, base), base);
  });

  it("isFactoryLead: the first process to ask for a factory is its lead, descendants are not", () => {
    const env: Record<string, string | undefined> = {};
    assert.equal(isFactoryLead("f", env, 1), true);
    assert.equal(env.FACTORY_LEAD, "f@1");
    assert.equal(isFactoryLead("f", env, 1), true, "same pid asking again (/reload) stays lead");
    assert.equal(isFactoryLead("f", env, 2), false, "a child inheriting the mark is not lead");
    assert.equal(env.FACTORY_LEAD, "f@1");
  });

  it("isFactoryLead: another factory's mark or a blank mark does not block", () => {
    const env: Record<string, string | undefined> = { FACTORY_LEAD: "f@1" };
    assert.equal(isFactoryLead("g", env, 2), true);
    assert.equal(env.FACTORY_LEAD, "g@2");
    const blank: Record<string, string | undefined> = { FACTORY_LEAD: "   " };
    assert.equal(isFactoryLead("f", blank, 3), true);
    assert.equal(blank.FACTORY_LEAD, "f@3");
  });

  it("childAgentEnv links a child back to this agent", () => {
    assert.deepEqual(childAgentEnv({ factory_id: "f", agent_id: "a" }), { FACTORY_ID: "f", FACTORY_PARENT_AGENT_ID: "a" });
    assert.deepEqual(childAgentEnv({ factory_id: ADHOC, agent_id: "a" }), { FACTORY_PARENT_AGENT_ID: "a" }, "adhoc is never passed on as an explicit FACTORY_ID");
  });

  it("publishLineage makes children inherit the parent link and no agent id", () => {
    const self = { factory_id: "fac", agent_id: "agent-7" };
    const env: Record<string, string | undefined> = { FACTORY_ID: "fac", FACTORY_AGENT_ID: "agent-7", FACTORY_RUN: "r1" };
    publishLineage(env, self);
    assert.deepEqual(env, { FACTORY_ID: "fac", FACTORY_PARENT_AGENT_ID: "agent-7", FACTORY_RUN: "r1" });
    publishLineage(env, self);
    assert.deepEqual(env, { FACTORY_ID: "fac", FACTORY_PARENT_AGENT_ID: "agent-7", FACTORY_RUN: "r1" });
  });

  it("publishLineage does not pass on an adhoc factory id", () => {
    const env: Record<string, string | undefined> = { FACTORY_AGENT_ID: "a" };
    publishLineage(env, { factory_id: ADHOC, agent_id: "a" });
    assert.deepEqual(env, { FACTORY_PARENT_AGENT_ID: "a" });
  });

  it("links parent, child and grandchild through inherited env", () => {
    const parentEnv: Record<string, string | undefined> = { FACTORY_ID: "fac", FACTORY_AGENT_ID: "parent-1" };
    const parent = processIdentity(parentEnv);
    publishLineage(parentEnv, parent);

    const child = processIdentity({ ...parentEnv });
    assert.notEqual(child.agent_id, "parent-1");
    assert.equal(child.parent_agent_id, "parent-1");
    assert.equal(child.factory_id, "fac");

    // generatedAgentId is process-global, so the child's own id is pinned here to model its separate process.
    const childEnv: Record<string, string | undefined> = { ...parentEnv, FACTORY_AGENT_ID: child.agent_id };
    publishLineage(childEnv, processIdentity(childEnv));
    assert.equal(childEnv.FACTORY_AGENT_ID, undefined);
    assert.equal(processIdentity({ ...childEnv }).parent_agent_id, child.agent_id);
  });

  it("getProcessIdentity is a frozen snapshot that later env changes do not alter", () => {
    const keys = ["FACTORY_ID", "FACTORY_AGENT_ID", "FACTORY_PARENT_AGENT_ID"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      const first = getProcessIdentity();
      process.env.FACTORY_AGENT_ID = "changed";
      process.env.FACTORY_PARENT_AGENT_ID = "changed";
      publishLineage();
      assert.equal(getProcessIdentity(), first);
      assert.notEqual(first.agent_id, "changed");
      assert.ok(Object.isFrozen(first));
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
