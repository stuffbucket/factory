import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const REAL = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "factory-worker-prompt-")));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A fake factory root: the real script and prompt, with bin/factory and the conformance grader stubbed.
const root = join(tmp, "factory");
const seen = join(tmp, "seen.json");
mkdirSync(join(root, "scripts"), { recursive: true });
mkdirSync(join(root, "prompts"));
mkdirSync(join(root, "bin"));
copyFileSync(join(REAL, "scripts/factory-worker.sh"), join(root, "scripts/factory-worker.sh"));
copyFileSync(join(REAL, "prompts/factory-worker.md"), join(root, "prompts/factory-worker.md"));
writeFileSync(join(root, "scripts/lead-conformance.mjs"), "process.exit(0);\n");
writeFileSync(join(root, "bin/factory"), `#!${process.execPath}
const { writeFileSync } = require("node:fs");
const argv = process.argv.slice(2);
writeFileSync(process.env.STUB_SEEN, JSON.stringify({ cwd: process.cwd(), prompt: argv[argv.indexOf("-p") + 1] }));
`);
chmodSync(join(root, "bin/factory"), 0o755);

const home = join(tmp, "home");
mkdirSync(home);
const git = (...args) => execFileSync("git", args, { env: { PATH: "/usr/bin:/bin", HOME: home }, encoding: "utf8" });
let n = 0;
const repo = (gitignore) => {
	const dir = join(tmp, `repo${n++}`);
	mkdirSync(join(dir, "sub/dir"), { recursive: true });
	git("init", "-q", dir);
	if (gitignore) writeFileSync(join(dir, ".gitignore"), gitignore);
	return dir;
};
const run = (cwd, extra = {}) => {
	rmSync(seen, { force: true });
	const r = spawnSync(join(root, "scripts/factory-worker.sh"), ["w7", "3"], {
		encoding: "utf8",
		cwd,
		env: {
			PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, FACTORY_HOME: join(tmp, "fhome"),
			FACTORY_NO_HC: "1", GH_TOKEN: "stub", STUB_SEEN: seen, ...extra,
		},
	});
	return { r, seen: existsSync(seen) ? JSON.parse(readFileSync(seen, "utf8")) : null };
};
const exclude = (dir) => {
	const p = join(dir, ".git/info/exclude");
	return existsSync(p) ? readFileSync(p, "utf8") : "";
};

describe("factory-worker.sh prompt and target", () => {
	test("runs pi in the toplevel of the checkout it was started from, with the id and max substituted", () => {
		const dir = repo();
		const { r, seen: s } = run(join(dir, "sub/dir"));
		assert.equal(r.status, 0, r.stderr);
		assert.equal(s.cwd, dir);
		assert.ok(s.prompt.startsWith("/skill:lead-mode "), s.prompt.slice(0, 40));
		assert.match(s.prompt, /factory worker `w7`/);
		assert.match(s.prompt, /at most 3 issue/);
		assert.ok(!s.prompt.includes("{{"));
	});

	test("the shipped prompt names no factory-only commands", () => {
		const { seen: s } = run(repo());
		for (const word of ["pnpm", "vendor/", "pr-gate"]) assert.ok(!s.prompt.includes(word), `prompt mentions ${word}`);
	});

	test("FACTORY_NOTES is appended at the end, relative to where the script was started, and never substituted", () => {
		const dir = repo();
		writeFileSync(join(dir, "notes.md"), "Only touch cmd/. Id is {{FACTORY_ID}}.\n");
		const { r, seen: s } = run(join(dir, "sub"), { FACTORY_NOTES: "../notes.md" });
		assert.equal(r.status, 0, r.stderr);
		assert.ok(s.prompt.endsWith("\n\n## Notes from the user\n\nOnly touch cmd/. Id is {{FACTORY_ID}}."), s.prompt.slice(-120));
	});

	test("a missing notes file exits 2 and nothing runs", () => {
		const { r, seen: s } = run(repo(), { FACTORY_NOTES: "nope.md" });
		assert.equal(r.status, 2);
		assert.match(r.stderr, /FACTORY_NOTES.*nope\.md/);
		assert.equal(s, null);
	});

	test("worktrees are excluded once, in info/exclude, and never when already ignored", () => {
		const fresh = repo();
		run(fresh);
		run(fresh);
		assert.equal(exclude(fresh).split("\n").filter((l) => l === "/.claude/worktrees/").length, 1);
		assert.equal(git("-C", fresh, "status", "--porcelain"), "");
		const ignored = repo(".claude/worktrees/\n");
		const before = exclude(ignored);
		run(ignored);
		assert.equal(exclude(ignored), before);
	});
});
