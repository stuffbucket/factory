import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";
import runtimeConventions, { renderConventions } from "./index.ts";

type Event = { systemPrompt: string; systemPromptOptions: { skills: Skill[] } };
type Handler = (event: Event, ctx: unknown) => Promise<{ systemPrompt: string } | undefined>;

function load() {
	const handlers = new Map<string, Handler>();
	const pi = { on: (name: string, fn: Handler) => handlers.set(name, fn) };
	runtimeConventions(pi as never);
	return handlers;
}

const ctx = (sessionFile: string | undefined) => ({
	sessionManager: { getSessionDir: () => "/s/--work--", getSessionFile: () => sessionFile },
});

const event = (systemPrompt: string, skills: Skill[] = []): Event => ({ systemPrompt, systemPromptOptions: { skills } });

const repoRoot = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repoRoot), "utf8");
const realSkills = () => loadSkillsFromDir({ dir: fileURLToPath(new URL("skills", repoRoot)), source: "test" }).skills;

const LEAD_RULES = [
	"- Read lead-mode, then its Principles section, before anything else.",
	"- Match a playbook, read its file (`playbooks/feature.md`, `bug-fix.md`, …) and copy its steps into the todo list, with the `checklist` tool if loaded, else a markdown checklist.",
	"- Use `architect` for code that crosses a function boundary, and `how` for nontrivial changes. A written `how` skip does not count.",
	"- Run `deslop` before commit, `unslop` on prose, and `loop-on-ci` after opening a PR.",
	"- Spawn subagents as `lead-agent`, `fast` or `opus` as each step says.",
	"- Cite in the PR the principles that drove real decisions.",
];

test("registers only before_agent_start", () => {
	assert.deepEqual([...load().keys()], ["before_agent_start"]);
});

test("appends the conventions with this session's transcript paths", async () => {
	const handler = load().get("before_agent_start")!;
	const result = await handler(event("BASE"), ctx("/s/--work--/a.jsonl"));
	assert.ok(result);
	assert.ok(result.systemPrompt.startsWith("BASE\n\n# Factory runtime conventions"));
	assert.match(result.systemPrompt, /pi session directory: `\/s\/--work--`/);
	assert.match(result.systemPrompt, /the current one is `\/s\/--work--\/a\.jsonl`/);
	assert.doesNotMatch(result.systemPrompt, /\{\{/);
});

test("does not append twice", async () => {
	const handler = load().get("before_agent_start")!;
	const once = await handler(event("BASE"), ctx(undefined));
	assert.equal(await handler(event(once!.systemPrompt), ctx(undefined)), undefined);
});

test("names an ephemeral session", () => {
	assert.match(renderConventions({ sessionDir: "/d", sessionFile: undefined, leadModeSkill: undefined }), /ephemeral/);
});

test("names the lead-mode file pi loaded", async () => {
	const skills = realSkills();
	const leadMode = skills.find((s) => s.name === "lead-mode");
	assert.ok(leadMode, "pi loads a skill named lead-mode from skills/");
	assert.ok(isAbsolute(leadMode.filePath), `${leadMode.filePath} is absolute`);
	assert.ok(existsSync(leadMode.filePath), `${leadMode.filePath} exists`);
	assert.ok(leadMode.filePath.endsWith("skills/lead-mode/SKILL.md"), `${leadMode.filePath} ends with skills/lead-mode/SKILL.md`);

	const result = await load().get("before_agent_start")!(event("BASE", skills), ctx(undefined));
	assert.ok(result);
	assert.ok(result.systemPrompt.includes(`\`${leadMode.filePath}\``), "prompt names the path in backticks");
	assert.ok(result.systemPrompt.includes("/skill:lead-mode"), "prompt names /skill:lead-mode");
	assert.doesNotMatch(result.systemPrompt, /\{\{/);
});

test("states the six lead rules", async () => {
	const result = await load().get("before_agent_start")!(event("BASE", realSkills()), ctx(undefined));
	assert.ok(result);
	for (const rule of LEAD_RULES) assert.ok(result.systemPrompt.includes(rule), `missing rule: ${rule}`);
});

test("says when lead-mode is not loaded", async () => {
	const result = await load().get("before_agent_start")!(event("BASE", []), ctx(undefined));
	assert.ok(result);
	assert.match(result.systemPrompt, /not loaded in this session/);
});

test("conventions stay short", () => {
	const text = readFileSync(new URL("./conventions.md", import.meta.url), "utf8");
	assert.ok(text.length < 4000, `conventions.md is ${text.length} chars`);
});

test("the lead rules section is at most 8 lines", () => {
	const text = read("extensions/runtime-conventions/conventions.md");
	const start = text.indexOf("## How work is done here");
	assert.ok(start >= 0, "conventions.md has a 'How work is done here' section");
	const lines = text.slice(start).split("\n").filter((l) => l.trim() !== "");
	assert.ok(lines.length <= 8, `section is ${lines.length} non-blank lines`);
});

test("the worker prompt points at the rules instead of restating them", () => {
	const full = read("prompts/factory-worker.md");
	const prompt = full.slice(0, full.indexOf("For each issue:"));
	assert.ok(prompt.includes("How work is done here"), "worker prompt names the section");
	for (const restated of ["Principles section", "deslop", "loop-on-ci", "architect", "cite"]) {
		assert.ok(!prompt.includes(restated), `worker prompt restates "${restated}"`);
	}
});
