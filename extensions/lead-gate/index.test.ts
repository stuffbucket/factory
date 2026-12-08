import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeCtx, fakePi } from "../../lib/testing.ts";
import { RULES } from "../../scripts/lead-conformance.mjs";
import { leadGate } from "./index.ts";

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

function setup(env: NodeJS.ProcessEnv = { FACTORY_RUN_DIR: "/tmp/run", FACTORY_ID: "c" }) {
  const pi = fakePi();
  const logs: Record<string, unknown>[] = [];
  leadGate(pi.api, { env, root, log: (r) => logs.push(r) });
  // The pending call is already in the branch: pi persists the assistant message before tool_call fires.
  const call = async (history: Step[], toolName: string, input: Record<string, unknown>, text?: string): Promise<Block> => {
    const { out, add } = entries(history);
    add({ role: "assistant", content: [...(text ? [{ type: "text", text }] : []), { type: "toolCall", id: "pending", name: toolName, arguments: input }] });
    const sessionManager = { getHeader: () => out[0], getBranch: () => out.slice(1) };
    return (await pi.emit("tool_call", { toolName, toolCallId: "pending", input }, fakeCtx({ sessionManager })))[0] as Block;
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
