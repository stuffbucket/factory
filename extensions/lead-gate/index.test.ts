import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeCtx, fakePi } from "../../lib/testing.ts";
import { RULES } from "../../scripts/lead-conformance.mjs";
import { type Exec, leadGate, sizeOf } from "./index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLAYBOOK = join(root, "skills/lead-mode/playbooks/bug-fix.md");
const BUG_FIX = readFileSync(PLAYBOOK, "utf8");
const STEP_LINES = BUG_FIX.split("\n").filter((l) => /^\d+\.\s/.test(l));
const CHECKLIST = STEP_LINES.join("\n");
const UNSLOP = join(root, "skills/unslop/SKILL.md");

type Step = ["say", string] | ["call", string, Record<string, unknown>, string?, boolean?];
type Block = { block: true; reason: string } | undefined;

function entries(steps: Step[]) {
  let n = 0;
  let parent: string | null = null;
  const out: Record<string, unknown>[] = [{ type: "session", version: 3, id: "s0", timestamp: "2026-12-07T00:00:00.000Z", cwd: root }];
  const add = (message: Record<string, unknown>) => {
    const id = `e${++n}`;
    out.push({ type: "message", id, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 7, 0, 0, n)).toISOString(), message });
    parent = id;
  };
  for (const [kind, ...rest] of steps) {
    if (kind === "say") add({ role: "assistant", content: [{ type: "text", text: rest[0] }] });
    else {
      const [name, args, result = "", isError = false] = rest as [string, Record<string, unknown>, string?, boolean?];
      add({ role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name, arguments: args }] });
      add({ role: "toolResult", toolCallId: `c${n - 1}`, toolName: name, content: [{ type: "text", text: result }], isError });
    }
  }
  return { out, add };
}

const readPlaybook: Step = ["call", "read", { path: PLAYBOOK }, BUG_FIX];
const readUnslop: Step = ["call", "read", { path: UNSLOP }, "unslop"];
const say = (text: string): Step => ["say", text];
const EDIT = { path: "a.ts", edits: [{ oldText: "a", newText: "b" }] };
const SUB = { agent: "fast", task: "fix it" };
const PR = { command: "gh pr create --title t --body 'Closes #1'" };

const HOW = join(root, "skills/how/SKILL.md");
const ARCHITECT = join(root, "skills/architect/SKILL.md");
const readHow: Step = ["call", "read", { path: HOW }, "how"];
const readArchitect: Step = ["call", "read", { path: ARCHITECT }, "architect"];
const COMMIT = { command: "git add -A && git commit -m x" };

type Calls = { cmd: string; args: string[]; cwd: string }[];
/** A git fake: `numstat` is the diff output, `untracked` the ls-files -z output. */
function fakeExec(numstat = "1\t1\ta.ts\n", untracked = "", code = 0): Exec & { calls: Calls } {
  const calls: Calls = [];
  const exec = (async (cmd, args, o) => {
    calls.push({ cmd, args, cwd: o.cwd });
    return { stdout: args[0] === "diff" ? numstat : untracked, code };
  }) as Exec & { calls: Calls };
  exec.calls = calls;
  return exec;
}

function setup(env: NodeJS.ProcessEnv = { FACTORY_RUN_DIR: "/tmp/run", FACTORY_ID: "c" }, exec: Exec = fakeExec()) {
  const pi = fakePi();
  const logs: Record<string, unknown>[] = [];
  leadGate(pi.api, { env, root, log: (r) => logs.push(r), exec });
  // The pending call is already in the branch: pi persists the assistant message before tool_call fires.
  const call = async (history: Step[], toolName: string, input: Record<string, unknown>, text?: string): Promise<Block> => {
    const { out, add } = entries(history);
    add({ role: "assistant", content: [...(text ? [{ type: "text", text }] : []), { type: "toolCall", id: "pending", name: toolName, arguments: input }] });
    const sessionManager = { getHeader: () => out[0], getBranch: () => out.slice(1) };
    return (await pi.emit("tool_call", { toolName, toolCallId: "pending", input }, fakeCtx({ sessionManager, cwd: root })))[0] as Block;
  };
  return { pi, logs, call };
}

test("inactive without FACTORY_RUN_DIR, without FACTORY_ID, or in a non-lead process", async () => {
  for (const env of [{ FACTORY_ID: "c" }, { FACTORY_RUN_DIR: "/tmp/run" }, { FACTORY_RUN_DIR: "/tmp/run", FACTORY_ID: "c", FACTORY_LEAD: "c@1" }]) {
    const g = setup(env);
    assert.equal(g.pi.handlers.get("tool_call"), undefined, JSON.stringify(env));
  }
});

test("reads and plain bash pass before the checklist", async () => {
  const g = setup();
  assert.equal(await g.call([readPlaybook], "read", { path: "a.ts" }), undefined);
  assert.equal(await g.call([readPlaybook], "bash", { command: "git worktree add .claude/worktrees/issue-1 -b fix/issue-1 origin/main" }), undefined);
  assert.equal(await g.call([readPlaybook], "bash", { command: "pnpm install" }), undefined);
});

test("edit and subagent are blocked after a playbook read with no checklist; the reason lists the missing steps", async () => {
  const g = setup();
  for (const [tool, input] of [["edit", EDIT], ["subagent", SUB]] as const) {
    const r = await g.call([readPlaybook, say("Let me delegate.")], tool, input);
    assert.ok(r?.block, tool);
    assert.match(r.reason, /^lead-gate: R2 playbook-copied: bug-fix\.md step 1 .* not in the checklist\. Call the `checklist` tool with these steps of playbooks\/bug-fix\.md, one item each/);
    assert.match(r.reason, /a checklist written as text does not count\.\n/);
    for (const line of STEP_LINES) assert.ok(r.reason.includes(`\n${line}`), line);
  }
  assert.deepEqual(g.logs.map((l) => [l._msg, l.rule_id, l.tool]), [["lead.gate.block", "R2", "edit"], ["lead.gate.block", "R2", "subagent"]]);
});

test("passes once the checklist is in assistant text, including the call's own message", async () => {
  const g = setup();
  assert.equal(await g.call([readPlaybook, say(CHECKLIST)], "edit", EDIT), undefined);
  assert.equal(await g.call([readPlaybook], "subagent", SUB, CHECKLIST), undefined);
  const skips = STEP_LINES.map((l) => `${l.split(".")[0]}. skip: covered upstream`).join("\n");
  assert.equal(await g.call([readPlaybook, say(skips)], "edit", EDIT), undefined);
});

test("a checklist tool call satisfies R2", async () => {
  const g = setup();
  const recorded: Step = ["call", "checklist", { items: STEP_LINES }, CHECKLIST];
  assert.equal(await g.call([readPlaybook, recorded], "edit", EDIT), undefined);
  assert.equal(await g.call([readPlaybook, recorded], "subagent", SUB), undefined);
});

test("only the missing steps are listed", async () => {
  const g = setup();
  const r = await g.call([readPlaybook, say(STEP_LINES.slice(0, -1).join("\n"))], "edit", EDIT);
  assert.ok(r?.block);
  assert.ok(r.reason.endsWith(`\n${STEP_LINES.at(-1)}`));
  assert.ok(!r.reason.includes(`\n${STEP_LINES[0]}`));
});

test("a checklist written before the playbook read does not count", async () => {
  const g = setup();
  assert.ok((await g.call([say(CHECKLIST), readPlaybook], "edit", EDIT))?.block);
});

test("without a playbook read R2 is n/a and nothing is blocked", async () => {
  const g = setup();
  assert.equal(await g.call([say("plan")], "edit", EDIT), undefined);
  assert.equal(await g.call([], "subagent", SUB), undefined);
});

test("gh pr create is blocked without unslop, then passes after a blocked attempt and the unslop read", async () => {
  const g = setup();
  const first = await g.call([], "bash", PR);
  assert.ok(first?.block);
  assert.equal(first.reason, `lead-gate: R5 unslop-on-prose: no unslop load before the PR was opened. Read ${UNSLOP} with the read tool, apply it to the PR body, then run gh pr create again.`);
  const blocked: Step = ["call", "bash", PR, first.reason, true];
  assert.ok((await g.call([blocked], "bash", PR))?.block);
  assert.equal(await g.call([blocked, readUnslop], "bash", PR), undefined);
});

test("a rule other than R2 and R5 gets no playbook advice", async () => {
  RULES.unshift({ id: "R9", name: "fake", description: "", quote: "", due: (e: { kind: string }) => e.kind === "mutate", check: () => ({ result: "fail", reason: "always" }) });
  try {
    const r = await setup().call([readPlaybook], "edit", EDIT);
    assert.equal(r?.reason, "lead-gate: R9 fake: always.");
  } finally {
    RULES.shift();
  }
});

test("a throwing session manager allows the call and logs the error", async () => {
  const g = setup();
  const sessionManager = { getHeader: () => { throw new Error("torn down"); }, getBranch: () => [] };
  const r = await g.pi.emit("tool_call", { toolName: "edit", toolCallId: "x", input: EDIT }, fakeCtx({ sessionManager }));
  assert.deepEqual(r, [undefined]);
  assert.deepEqual(g.logs.map((l) => [l._msg, l.error]), [["lead.gate.error", "torn down"]]);
});

const BIG = "30\t2\ta.ts\n";

test("R3: a nontrivial commit without how is blocked, sized in the worktree the command cd's into", async () => {
  const exec = fakeExec(BIG);
  const g = setup(undefined, exec);
  const r = await g.call([], "bash", { command: "cd .claude/worktrees/issue-9 && git add -A && git commit -m x" });
  assert.ok(r?.block);
  assert.match(r.reason, /^lead-gate: R3 how-architect: 1 files, 32 lines; how not loaded before shipping\. Read /);
  assert.ok(r.reason.includes(`Read ${HOW} with the read tool and apply it to this change before committing. A written how skip does not count.`));
  assert.ok(r.reason.endsWith("Then run the command again."));
  assert.ok(!r.reason.includes(ARCHITECT));
  assert.deepEqual(exec.calls.map((c) => [c.cmd, c.args[0], c.cwd]), [["git", "diff", resolve(root, ".claude/worktrees/issue-9")], ["git", "ls-files", resolve(root, ".claude/worktrees/issue-9")]]);
  assert.deepEqual(g.logs.map((l) => [l._msg, l.rule_id]), [["lead.gate.block", "R3"]]);
});

test("R3: two files need architect as well, and push and gh pr create are due too", async () => {
  const g = setup(undefined, fakeExec("1\t0\ta.ts\n1\t0\tb.ts\n"));
  for (const command of ["git push", "gh pr create --title t --body x"]) {
    const r = await g.call([readHow], "bash", { command });
    assert.ok(r?.block, command);
    assert.ok(r.reason.includes(`Read ${ARCHITECT} with the read tool, or record \`architect skipped: <reason>\` with the checklist tool.`));
    assert.ok(!r.reason.includes(HOW));
  }
});

test("R3: passes once how and architect are read, or architect is skipped with a reason", async () => {
  const g = setup(undefined, fakeExec(BIG));
  assert.equal(await g.call([readHow], "bash", COMMIT), undefined);
  const two = setup(undefined, fakeExec("1\t0\ta.ts\n1\t0\tb.ts\n"));
  assert.equal(await two.call([readHow, readArchitect], "bash", COMMIT), undefined);
  const skipped: Step = ["call", "checklist", { items: ["architect skipped: one call site"] }, "ok"];
  assert.equal(await two.call([readHow, skipped], "bash", COMMIT), undefined);
});

test("R3: a written how skip does not satisfy how", async () => {
  const g = setup(undefined, fakeExec(BIG));
  const skip: Step = ["call", "checklist", { items: ["how skip: repro confirms it"] }, "ok"];
  assert.ok((await g.call([skip], "bash", COMMIT))?.block);
  assert.ok((await g.call([say("how skip: repro confirms it")], "bash", COMMIT))?.block);
});

test("R3: a trivial change passes, untracked files count toward the size", async () => {
  assert.equal(await setup(undefined, fakeExec("3\t2\ta.ts\n")).call([], "bash", COMMIT), undefined);
  const dir = mkdtempSync(join(tmpdir(), "lead-gate-"));
  try {
    writeFileSync(join(dir, "new.ts"), "x\n".repeat(25));
    const exec = fakeExec("", "new.ts\0");
    const g = setup(undefined, exec);
    assert.equal(await sizeOf(exec, dir).then((s) => s?.lines), 25);
    assert.ok((await g.call([], "bash", { command: `cd ${dir} && git commit -m x` }))?.block);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R3 fails open: exec error, nonzero exit, unknown directory", async () => {
  const throwing: Exec = async () => { throw new Error("no git"); };
  assert.equal(await setup(undefined, throwing).call([], "bash", COMMIT), undefined);
  assert.equal(await setup(undefined, fakeExec(BIG, "", 1)).call([], "bash", COMMIT), undefined);
  const exec = fakeExec(BIG);
  assert.equal(await setup(undefined, exec).call([], "bash", { command: "cd $WT && git commit -m x" }), undefined);
  assert.equal(exec.calls.length, 0);
});

test("R3: block, read how, retry passes; the blocked attempt is not a ship", async () => {
  const g = setup(undefined, fakeExec(BIG));
  const first = await g.call([], "bash", COMMIT);
  assert.ok(first?.block);
  const blocked: Step = ["call", "bash", COMMIT, first.reason, true];
  assert.ok((await g.call([blocked], "bash", COMMIT))?.block);
  assert.equal(await g.call([blocked, readHow], "bash", COMMIT), undefined);
});

test("R3: not re-checked after a successful ship", async () => {
  const exec = fakeExec(BIG);
  const g = setup(undefined, exec);
  const shipped: Step = ["call", "bash", COMMIT, " 1 file changed, 30 insertions(+)"];
  assert.equal(await g.call([shipped], "bash", { command: "git push" }), undefined);
  assert.equal(exec.calls.length, 0);
});

test("R3: only ship calls run git", async () => {
  const exec = fakeExec(BIG);
  const g = setup(undefined, exec);
  assert.equal(await g.call([], "edit", EDIT), undefined);
  assert.equal(await g.call([], "bash", { command: "pnpm test" }), undefined);
  assert.equal(exec.calls.length, 0);
});

test("R2 blocks before R3 and costs no git", async () => {
  const exec = fakeExec(BIG);
  const g = setup(undefined, exec);
  const r = await g.call([readPlaybook], "bash", COMMIT);
  assert.match(r?.reason ?? "", /^lead-gate: R2 /);
  assert.equal(exec.calls.length, 0);
});

const realExec: Exec = (cmd, args, o) =>
  new Promise((done) => execFile(cmd, args, { cwd: o.cwd, timeout: o.timeout }, (err, stdout) => done({ stdout, code: err ? ((err as { code?: number }).code ?? 1) : 0 })));

test("sizeOf counts tracked changes against origin/main and untracked files, with real git", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lead-gate-git-"));
  const git = async (...args: string[]) => assert.equal((await realExec("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, timeout: 10000 })).code, 0, args.join(" "));
  try {
    await git("init", "-q");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\n");
    writeFileSync(join(dir, "b.txt"), "keep\n");
    await git("add", "-A");
    await git("commit", "-q", "-m", "base");
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    assert.deepEqual(await sizeOf(realExec, dir), { files: 0, lines: 0 });
    writeFileSync(join(dir, "a.txt"), "one\nTWO\nthree\nfour\n");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub/new.txt"), "x\ny\nz\n");
    // a.txt: +2 -1 = 3, new.txt: 3
    assert.deepEqual(await sizeOf(realExec, dir), { files: 2, lines: 6 });
    await git("add", "-A");
    await git("commit", "-q", "-m", "work");
    assert.deepEqual(await sizeOf(realExec, dir), { files: 2, lines: 6 });
    assert.equal(await sizeOf(realExec, join(dir, "missing")), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
