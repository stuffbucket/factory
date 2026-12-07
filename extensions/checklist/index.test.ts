import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakePi } from "../../lib/testing.ts";
import { RULES, loadContext, parseTranscript } from "../../scripts/lead-conformance.mjs";
import checklist from "./index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLAYBOOK = join(root, "skills/lead-mode/playbooks/feature.md");
const FEATURE = readFileSync(PLAYBOOK, "utf8");
const STEP_LINES = FEATURE.split("\n").filter((l) => /^\d+\.\s/.test(l));

function tools() {
  const pi = fakePi();
  const registered = new Map<string, any>();
  pi.api.registerTool = (t: any) => void registered.set(t.name, t);
  checklist(pi.api);
  return registered;
}

test("registers a tool named checklist", () => {
  assert.deepEqual([...tools().keys()], ["checklist"]);
});

test("execute echoes the items, one per line", async () => {
  const items = ["1. Read the issue", "2. skip: no UI"];
  const r = await tools().get("checklist").execute("id", { items });
  assert.deepEqual(r, { content: [{ type: "text", text: "1. Read the issue\n2. skip: no UI" }], details: { items } });
});

test("a checklist tool call with the feature playbook's steps passes R2", () => {
  assert.ok(STEP_LINES.length > 1);
  const calls: [string, Record<string, unknown>, string][] = [
    ["read", { path: PLAYBOOK }, FEATURE],
    ["checklist", { items: STEP_LINES }, STEP_LINES.join("\n")],
  ];
  const lines: Record<string, unknown>[] = [{ type: "session", version: 3, id: "s0", timestamp: "2026-12-07T00:00:00.000Z", cwd: root }];
  let parent: string | null = null;
  calls.forEach(([name, args, result], i) => {
    lines.push(
      { type: "message", id: `a${i}`, parentId: parent, timestamp: "2026-12-07T00:00:01.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: `c${i}`, name, arguments: args }] } },
      { type: "message", id: `r${i}`, parentId: `a${i}`, timestamp: "2026-12-07T00:00:02.000Z", message: { role: "toolResult", toolCallId: `c${i}`, toolName: name, content: [{ type: "text", text: result }], isError: false } },
    );
    parent = `r${i}`;
  });
  const trace = parseTranscript(lines.map((l) => JSON.stringify(l)).join("\n"));
  const v = RULES.find((r) => r.id === "R2")!.check(trace, loadContext(root));
  assert.equal(v.result, "pass", v.reason);
});
