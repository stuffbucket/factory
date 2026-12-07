import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import runtimeConventions, { renderConventions } from "./index.ts";

type Handler = (event: { systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string } | undefined>;

function load() {
	const handlers = new Map<string, Handler>();
	const pi = { on: (name: string, fn: Handler) => handlers.set(name, fn) };
	runtimeConventions(pi as never);
	return handlers;
}

const ctx = (sessionFile: string | undefined) => ({
	sessionManager: { getSessionDir: () => "/s/--work--", getSessionFile: () => sessionFile },
});

test("registers only before_agent_start", () => {
	assert.deepEqual([...load().keys()], ["before_agent_start"]);
});

test("appends the conventions with this session's transcript paths", async () => {
	const handler = load().get("before_agent_start")!;
	const result = await handler({ systemPrompt: "BASE" }, ctx("/s/--work--/a.jsonl"));
	assert.ok(result);
	assert.ok(result.systemPrompt.startsWith("BASE\n\n# Factory runtime conventions"));
	assert.match(result.systemPrompt, /pi session directory: `\/s\/--work--`/);
	assert.match(result.systemPrompt, /the current one is `\/s\/--work--\/a\.jsonl`/);
	assert.doesNotMatch(result.systemPrompt, /\{\{/);
});

test("does not append twice", async () => {
	const handler = load().get("before_agent_start")!;
	const once = await handler({ systemPrompt: "BASE" }, ctx(undefined));
	assert.equal(await handler({ systemPrompt: once!.systemPrompt }, ctx(undefined)), undefined);
});

test("names an ephemeral session", () => {
	assert.match(renderConventions({ sessionDir: "/d", sessionFile: undefined }), /ephemeral/);
});

test("conventions stay short", () => {
	const text = readFileSync(new URL("./conventions.md", import.meta.url), "utf8");
	assert.ok(text.length < 4000, `conventions.md is ${text.length} chars`);
});
