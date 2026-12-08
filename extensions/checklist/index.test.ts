import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePi } from "../../lib/testing.ts";
import checklist from "./index.ts";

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
