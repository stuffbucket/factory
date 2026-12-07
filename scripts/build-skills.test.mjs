import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { build, diff, repoRoot } from "./build-skills.mjs";

const SHIPPED = ["skills", "agents", "extensions/runtime-conventions"];

function walk(dir) {
	return readdirSync(dir).flatMap((name) => {
		const full = join(dir, name);
		return statSync(full).isDirectory() ? walk(full) : [full];
	});
}

const skillDirs = () =>
	readdirSync(join(repoRoot, "skills")).filter((n) => statSync(join(repoRoot, "skills", n)).isDirectory());

test('nothing shipped says "poteto" (paths or contents)', () => {
	const hits = [];
	for (const top of SHIPPED) {
		for (const file of walk(join(repoRoot, top))) {
			const rel = relative(repoRoot, file);
			if (/poteto/i.test(rel) || /poteto/i.test(readFileSync(file, "utf8"))) hits.push(rel);
		}
	}
	assert.deepEqual(hits, []);
});

test("every SKILL.md has name and description, and name matches its directory", () => {
	const dirs = skillDirs();
	assert.ok(dirs.length > 50, `only ${dirs.length} skills`);
	for (const dir of dirs) {
		const { frontmatter } = parseFrontmatter(readFileSync(join(repoRoot, "skills", dir, "SKILL.md"), "utf8"));
		assert.equal(frontmatter.name, dir, `skills/${dir}`);
		assert.equal(typeof frontmatter.description, "string", `skills/${dir} description`);
		assert.ok(frontmatter.description.trim().length > 0, `skills/${dir} description empty`);
	}
});

test("pi's own loader finds every skill with no diagnostics and unique names", () => {
	const { skills, diagnostics } = loadSkillsFromDir({ dir: join(repoRoot, "skills"), source: "test" });
	assert.deepEqual(diagnostics, []);
	const names = skills.map((s) => s.name);
	assert.equal(new Set(names).size, names.length, "duplicate skill names");
	assert.deepEqual([...names].sort(), skillDirs().sort());
});

test("every agent has name and description; names unique and match file names", () => {
	const seen = new Set();
	for (const file of readdirSync(join(repoRoot, "agents")).filter((f) => f.endsWith(".md"))) {
		const { frontmatter } = parseFrontmatter(readFileSync(join(repoRoot, "agents", file), "utf8"));
		assert.equal(frontmatter.name, file.slice(0, -3), file);
		assert.equal(typeof frontmatter.description, "string", file);
		if (frontmatter.model !== undefined) assert.match(frontmatter.model, /^maximal\/[\w.-]+(:\w+)?$/, file);
		assert.ok(!seen.has(frontmatter.name));
		seen.add(frontmatter.name);
	}
	for (const role of ["lead-agent", "fast", "opus", "gpt", "gemini", "generalPurpose"]) assert.ok(seen.has(role), role);
});

test("generated output is up to date (build-skills --check)", () => {
	assert.deepEqual(diff(repoRoot, build(repoRoot)), []);
	const out = execFileSync(process.execPath, [join(repoRoot, "scripts/build-skills.mjs"), "--check"], { encoding: "utf8" });
	assert.match(out, /^ok: /);
});

test("build is deterministic", () => {
	const a = build(repoRoot);
	const b = build(repoRoot);
	assert.deepEqual([...a.keys()], [...b.keys()]);
	for (const [k, v] of a) assert.ok(v.equals(b.get(k)), k);
});
