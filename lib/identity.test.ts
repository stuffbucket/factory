import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ADHOC, childAgentEnv, gitBranch, identity, getProcessIdentity, isFactoryLead, processIdentity } from "./identity.ts";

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
});

describe("getProcessIdentity", () => {
  it("is one frozen snapshot", () => {
    const a = getProcessIdentity();
    assert.ok(Object.isFrozen(a));
    assert.equal(getProcessIdentity(), a);
  });
});
