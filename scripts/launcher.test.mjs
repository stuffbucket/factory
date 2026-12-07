import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { adhocRun, agentDir, buildLaunch, DEFAULT_MODEL, ensureAgentDir, factoryHome, findPi, mergeSettings, ROOT } from "./launcher.mjs";
import { versionAtLeast } from "./doctor.mjs";

const tmp = mkdtempSync(join(tmpdir(), "factory-launcher-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("launcher", () => {
	test("agent dir lives under FACTORY_HOME, defaulting to ~/.local/state/factory", () => {
		assert.equal(agentDir({ FACTORY_HOME: "/x" }), "/x/agent");
		assert.match(factoryHome({}), /\.local\/state\/factory$/);
	});

	test("buildLaunch runs the installed pi cli with args passed through and PI_CODING_AGENT_DIR set", () => {
		const launch = buildLaunch(["--no-session", "-p", "hi there"], { FACTORY_HOME: "/x", KEEP: "1" }, { cli: "/pi/cli.js" });
		assert.equal(launch.command, process.execPath);
		assert.deepEqual(launch.args, ["/pi/cli.js", "--no-session", "-p", "hi there"]);
		assert.equal(launch.env.PI_CODING_AGENT_DIR, "/x/agent");
		assert.equal(launch.env.KEEP, "1");
	});

	test("adhocRun is the label-safe cwd basename and a UTC stamp", () => {
		const now = new Date("2026-03-04T05:06:07.890Z");
		const cases = [
			["/work/factory", "factory-20260304T050607Z"],
			["/work/my repo (2)", "my-repo-2-20260304T050607Z"],
			["/", "root-20260304T050607Z"],
			["/work/" + "x".repeat(40), `${"x".repeat(32)}-20260304T050607Z`],
		];
		for (const [cwd, want] of cases) assert.equal(adhocRun(cwd, now), want, cwd);
	});

	test("buildLaunch sets FACTORY_RUN when absent or blank, keeps it when present, and never sets FACTORY_ID", () => {
		const now = new Date("2026-03-04T05:06:07Z");
		const pi = { cli: "/pi/cli.js" };
		assert.equal(buildLaunch([], {}, pi, now, "/work/w").env.FACTORY_RUN, "w-20260304T050607Z");
		assert.equal(buildLaunch([], { FACTORY_RUN: " " }, pi, now, "/work/w").env.FACTORY_RUN, "w-20260304T050607Z");
		assert.equal(buildLaunch([], { FACTORY_RUN: "r-1" }, pi, now, "/work/w").env.FACTORY_RUN, "r-1");
		assert.equal("FACTORY_ID" in buildLaunch([], {}, pi, now, "/work/w").env, false);
	});

	test("findPi resolves the pinned local pi", () => {
		const pi = findPi();
		const pinned = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).devDependencies["@earendil-works/pi-coding-agent"];
		assert.equal(pi.version, pinned);
		assert.ok(pi.cli.startsWith(ROOT));
	});

	test("mergeSettings fills defaults, keeps user choices, and dedupes factory checkouts", () => {
		const other = join(tmp, "other-checkout");
		mkdirSync(other);
		writeFileSync(join(other, "package.json"), JSON.stringify({ name: "@stuffbucket/factory" }));
		const merged = mergeSettings({ defaultModel: "mine", packages: ["npm:x@1", other, ROOT] });
		assert.equal(merged.defaultProvider, "maximal");
		assert.equal(merged.defaultModel, "mine");
		assert.deepEqual(merged.packages, ["npm:x@1", ROOT]);
		assert.deepEqual(mergeSettings({}).packages, [ROOT]);
		assert.equal(mergeSettings({}).defaultModel, DEFAULT_MODEL);
	});

	test("ensureAgentDir writes settings and links agents/ idempotently", () => {
		const env = { FACTORY_HOME: join(tmp, "home") };
		assert.deepEqual(ensureAgentDir(env), []);
		assert.deepEqual(ensureAgentDir(env), []);
		const dir = agentDir(env);
		const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
		assert.deepEqual(settings, { defaultProvider: "maximal", defaultModel: DEFAULT_MODEL, packages: [ROOT] });
		assert.ok(lstatSync(join(dir, "agents")).isSymbolicLink());
		assert.equal(readlinkSync(join(dir, "agents")), join(ROOT, "agents"));
	});

	test("ensureAgentDir warns rather than replacing a real agents directory", () => {
		const env = { FACTORY_HOME: join(tmp, "home2") };
		mkdirSync(join(agentDir(env), "agents"), { recursive: true });
		assert.equal(ensureAgentDir(env).length, 1);
	});

	test("doctor compares versions numerically", () => {
		assert.ok(versionAtLeast("22.19.0", "22.19.0"));
		assert.ok(versionAtLeast("v24.1.0", "22.19.0"));
		assert.ok(!versionAtLeast("22.9.9", "22.19.0"));
	});
});
