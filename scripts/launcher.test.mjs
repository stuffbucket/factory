import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { adhocRun, agentDir, buildLaunch, DEFAULT_MODEL, ensureAgentDir, factoryHome, findPi, ghCredentialEnv, mergeSettings, ROOT } from "./launcher.mjs";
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

	test("ghCredentialEnv is empty without a GH_TOKEN", () => {
		assert.deepEqual(ghCredentialEnv({}), {});
		assert.deepEqual(ghCredentialEnv({ GH_TOKEN: " " }), {});
	});

	test("ghCredentialEnv resets then sets the gh helper for github.com after the caller's entries", () => {
		const key = "credential.https://github.com.helper";
		assert.deepEqual(ghCredentialEnv({ GH_TOKEN: "t" }), {
			GIT_CONFIG_COUNT: "2",
			GIT_CONFIG_KEY_0: key,
			GIT_CONFIG_VALUE_0: "",
			GIT_CONFIG_KEY_1: key,
			GIT_CONFIG_VALUE_1: "!gh auth git-credential",
		});
		const overlay = ghCredentialEnv({ GH_TOKEN: "t", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "c" });
		assert.equal(overlay.GIT_CONFIG_COUNT, "3");
		assert.equal(overlay.GIT_CONFIG_KEY_1, key);
		assert.equal(overlay.GIT_CONFIG_VALUE_1, "");
		assert.equal(overlay.GIT_CONFIG_KEY_2, key);
		assert.equal(overlay.GIT_CONFIG_VALUE_2, "!gh auth git-credential");
		assert.equal("GIT_CONFIG_KEY_0" in overlay, false);
	});

	test("ghCredentialEnv leaves a malformed GIT_CONFIG_COUNT alone so git refuses to run", () => {
		for (const bad of ["x", "-1", "1.5", ""]) assert.deepEqual(ghCredentialEnv({ GH_TOKEN: "t", GIT_CONFIG_COUNT: bad }), {}, JSON.stringify(bad));
	});

	test("buildLaunch appends the gh credential entries only when GH_TOKEN is set", () => {
		const pi = { cli: "/pi/cli.js" };
		const withToken = buildLaunch([], { GH_TOKEN: "t", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "c" }, pi).env;
		assert.equal(withToken.GIT_CONFIG_KEY_0, "a.b");
		assert.equal(withToken.GIT_CONFIG_COUNT, "3");
		assert.equal("GIT_CONFIG_COUNT" in buildLaunch([], {}, pi).env, false);
	});

	test("git asks only gh for github.com credentials, and other hosts keep the repo's helpers", () => {
		const dir = join(tmp, "git-auth");
		const bin = join(dir, "bin");
		const repo = join(dir, "repo");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "gh"), '#!/bin/sh\n[ "$1 $2 $3" = "auth git-credential get" ] && printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"\n');
		chmodSync(join(bin, "gh"), 0o755);
		const base = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
		execFileSync("git", ["init", "-q", repo], { env: base });
		execFileSync("git", ["-C", repo, "config", "credential.helper", "!f() { echo username=u; echo password=stale; }; f"], { env: base });
		const fill = (host, env) =>
			execFileSync("git", ["credential", "fill"], { cwd: repo, env, input: `protocol=https\nhost=${host}\n\n`, encoding: "utf8" });
		const env = { ...base, GH_TOKEN: "tok" };
		Object.assign(env, ghCredentialEnv(env));
		const github = fill("github.com", env);
		assert.match(github, /^password=tok$/m);
		assert.doesNotMatch(github, /stale/);
		assert.match(fill("gitlab.com", env), /^password=stale$/m);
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

	test("#76: launches from two checkouts get separate agent dirs and leave each other's package and agents alone", () => {
		const env = { FACTORY_HOME: join(tmp, "home-76") };
		const other = join(tmp, "checkout-b");
		mkdirSync(join(other, "agents"), { recursive: true });
		writeFileSync(join(other, "package.json"), JSON.stringify({ name: "@stuffbucket/factory" }));
		ensureAgentDir(env, ROOT);
		const ours = agentDir(env, ROOT);
		const before = readFileSync(join(ours, "settings.json"), "utf8");
		ensureAgentDir(env, other);
		assert.notEqual(agentDir(env, other), ours);
		assert.equal(readFileSync(join(ours, "settings.json"), "utf8"), before);
		assert.equal(readlinkSync(join(ours, "agents")), join(ROOT, "agents"));
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir(env, other), "settings.json"), "utf8")).packages, [other]);
	});

	test("#76: no project settings declare the package, so the agent dir is the only place pi finds it", () => {
		assert.equal(existsSync(join(ROOT, ".pi", "settings.json")), false);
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
