import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { fakePi } from "../../lib/testing.ts";
import { mentionsIssue, swarmFence } from "./index.ts";

interface Exec { cmd: string; args: string[] }

function setup(terminals: string[] = ["t4", "box/t9"], hcCode = 0) {
  const pi = fakePi();
  const bus = new EventEmitter();
  const execs: Exec[] = [];
  const logs: Record<string, unknown>[] = [];
  pi.api.events = { on: (n: string, h: (d: unknown) => void) => bus.on(n, h), emit: (n: string, d: unknown) => bus.emit(n, d) };
  pi.api.exec = async (cmd: string, args: string[]) => {
    execs.push({ cmd, args });
    const stdout = args[0] === "ls" ? JSON.stringify({ terminals: terminals.map((address) => ({ address })) }) : "{}";
    return { code: hcCode, stdout, stderr: hcCode ? "hc: command not found" : "", killed: false };
  };
  swarmFence(pi.api, { env: { FACTORY_ID: "a" }, hc: "hc", log: (r) => logs.push(r) });
  const lease = (issue: number, epoch = 1) => ({ factory_id: "a", agent_id: "a-lead", issue, lease_sha: `sha${issue}e${epoch}`, epoch });
  const fire = (name: string, issue: number, epoch?: number) => bus.emit(`swarm:lease-${name}`, lease(issue, epoch));
  const call = async (toolName: string, input: Record<string, unknown>) =>
    (await pi.emit("tool_call", { toolName, toolCallId: "c1", input }))[0] as { block: true; reason: string } | undefined;
  const settle = () => new Promise((r) => setTimeout(r, 10));
  return { execs, logs, fire, call, settle };
}

test("mentionsIssue matches issue-<n> and #<n>, not longer numbers", () => {
  assert.ok(mentionsIssue({ command: "cd .claude/worktrees/issue-16 && git push" }, 16));
  assert.ok(mentionsIssue({ content: "Closes #16\n" }, 16));
  assert.ok(!mentionsIssue({ command: "gh pr create --body 'Closes #160'" }, 16));
  assert.ok(!mentionsIssue({ path: "issue-1/a.ts" }, 16));
});

test("nothing is blocked while no lease was lost", async () => {
  const f = setup();
  f.fire("acquired", 16);
  assert.equal(await f.call("bash", { command: "git push origin feat/issue-16" }), undefined);
});

test("a lost lease logs swarm.lease.lost and kills hc terminals labeled issue+factory_id", async () => {
  const f = setup();
  f.fire("acquired", 16);
  f.fire("lost", 16);
  await f.settle();
  assert.deepEqual(f.execs, [
    { cmd: "hc", args: ["ls", "--json", "--label", "issue=16", "--label", "factory_id=a"] },
    { cmd: "hc", args: ["kill", "--json", "t4"] },
    { cmd: "hc", args: ["kill", "--json", "box/t9"] },
  ]);
  assert.equal(f.logs.length, 1);
  assert.deepEqual({ ...f.logs[0], _time: undefined }, {
    _msg: "swarm.lease.lost", _time: undefined, factory_id: "a", agent_id: "a-lead", issue: 16, lease_sha: "sha16e1", epoch: 1, killed: ["t4", "box/t9"],
  });
});

test("without hc the loss is still logged and fenced", async () => {
  const f = setup([], 127);
  f.fire("lost", 16);
  await f.settle();
  assert.deepEqual(f.logs[0]?.killed, []);
  assert.equal(f.logs[0]?.hc_error, "hc ls exited 127: hc: command not found");
  assert.match((await f.call("edit", { path: "README.md" }))?.reason ?? "", /lost the lease on issue #16/);
});

test("with no live lease left, every mutating tool is blocked; read-only tools are not", async () => {
  const f = setup();
  f.fire("acquired", 16);
  f.fire("lost", 16);
  for (const [tool, input] of [["bash", { command: "gh pr create --fill" }], ["write", { path: "/tmp/body.md", content: "x" }],
    ["edit", { path: "a.ts" }], ["subagent", { task: "finish it" }]] as const) {
    assert.ok((await f.call(tool, input))?.block, `${tool} blocked`);
  }
  assert.equal(await f.call("read", { path: ".claude/worktrees/issue-16/a.ts" }), undefined);
  assert.equal(await f.call("swarm_release", { issue: 16 }), undefined);
});

test("while another lease is held, only calls naming the lost issue are blocked", async () => {
  const f = setup();
  f.fire("acquired", 16);
  f.fire("acquired", 17);
  f.fire("lost", 16);
  assert.ok((await f.call("bash", { command: "cd .claude/worktrees/issue-16 && git push" }))?.block);
  assert.ok((await f.call("write", { path: "/tmp/pr.md", content: "Closes #16" }))?.block);
  assert.equal(await f.call("bash", { command: "cd .claude/worktrees/issue-17 && git push" }), undefined);
  f.fire("released", 17);
  assert.ok((await f.call("bash", { command: "ls" }))?.block, "no live lease left");
});

test("claiming the issue again (newer epoch) lifts the fence", async () => {
  const f = setup();
  f.fire("lost", 16);
  f.fire("acquired", 16, 3);
  assert.equal(await f.call("bash", { command: "git -C .claude/worktrees/issue-16 status" }), undefined);
});
