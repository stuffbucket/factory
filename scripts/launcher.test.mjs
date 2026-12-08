import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { adhocRun, agentDir, buildLaunch, checkoutKey, DEFAULT_MODEL, ensureAgentDir, factoryHome, findPi, ghCredentialEnv, mergeSettings, ROOT, seedSettings, sharedDir } from "./launcher.mjs";
import { versionAtLeast } from "./doctor.mjs";

const tmp = mkdtempSync(join(tmpdir(), "factory-launcher-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("launcher", () => {
	test("shared state lives under FACTORY_HOME/agent and each checkout's agent dir under FACTORY_HOME/checkouts", () => {
		assert.equal(sharedDir({ FACTORY_HOME: "/x" }), "/x/agent");
		assert.equal(agentDir({ FACTORY_HOME: "/x" }), join("/x", "checkouts", checkoutKey(ROOT)));
		assert.match(factoryHome({}), /\.local\/state\/factory$/);
	});

	test("checkoutKey is a label-safe basename plus a hash of the full path, so same-named checkouts differ", () => {
		assert.match(checkoutKey("/work/factory"), /^factory-[0-9a-f]{12}$/);
		assert.match(checkoutKey("/work/my repo (2)"), /^my-repo-2-[0-9a-f]{12}$/);
		assert.match(checkoutKey("/"), /^root-[0-9a-f]{12}$/);
		assert.match(checkoutKey(`/work/${"x".repeat(40)}`), /^x{32}-[0-9a-f]{12}$/);
		assert.equal(checkoutKey("/a/factory"), checkoutKey("/a/factory"));
		assert.notEqual(checkoutKey("/a/factory"), checkoutKey("/b/factory"));
	});

	test("buildLaunch runs the installed pi cli with args passed through and PI_CODING_AGENT_DIR set", () => {
		const launch = buildLaunch(["--no-session", "-p", "hi there"], { FACTORY_HOME: "/x", KEEP: "1" }, { cli: "/pi/cli.js" });
		assert.equal(launch.command, process.execPath);
		assert.deepEqual(launch.args, ["/pi/cli.js", "--no-session", "-p", "hi there"]);
		assert.equal(launch.env.PI_CODING_AGENT_DIR, agentDir({ FACTORY_HOME: "/x" }));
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

	test("mergeSettings fills defaults, keeps user choices and packages, and appends the package once", () => {
		const merged = mergeSettings({ defaultModel: "mine", packages: ["npm:x@1", ROOT] });
		assert.equal(merged.defaultProvider, "maximal");
		assert.equal(merged.defaultModel, "mine");
		assert.deepEqual(merged.packages, ["npm:x@1", ROOT]);
		assert.deepEqual(mergeSettings({ packages: ["npm:x@1", "/some/other/checkout"] }).packages, ["npm:x@1", "/some/other/checkout", ROOT]);
		assert.deepEqual(mergeSettings({}).packages, [ROOT]);
		assert.equal(mergeSettings({}).defaultModel, DEFAULT_MODEL);
	});

	test("seedSettings keeps prefs and non-factory packages, and drops other factory checkouts and missing absolute paths", () => {
		const other = join(tmp, "seed-other");
		const kept = join(tmp, "seed-kept");
		mkdirSync(other);
		mkdirSync(kept);
		writeFileSync(join(other, "package.json"), JSON.stringify({ name: "@stuffbucket/factory" }));
		writeFileSync(join(kept, "package.json"), JSON.stringify({ name: "something-else" }));
		const seeded = seedSettings(
			{ theme: "dark", defaultModel: "mine", packages: ["npm:x@1", other, kept, join(tmp, "seed-gone"), ROOT, { source: "npm:y" }] },
			ROOT,
		);
		assert.equal(seeded.theme, "dark");
		assert.equal(seeded.defaultModel, "mine");
		assert.deepEqual(seeded.packages, ["npm:x@1", kept, { source: "npm:y" }]);
		assert.deepEqual(seedSettings({ theme: "dark" }), { theme: "dark" });
		assert.deepEqual(seedSettings({}), {});
	});

	test("ensureAgentDir writes this checkout's settings and links agents/ idempotently", () => {
		const env = { FACTORY_HOME: join(tmp, "home") };
		assert.deepEqual(ensureAgentDir(env), []);
		assert.deepEqual(ensureAgentDir(env), []);
		const dir = agentDir(env);
		assert.equal(dir, join(env.FACTORY_HOME, "checkouts", checkoutKey(ROOT)));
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
		assert.equal(lstatSync(join(agentDir(env), "agents")).isSymbolicLink(), false);
	});

	test("ensureAgentDir replaces an agents link that points elsewhere", () => {
		const env = { FACTORY_HOME: join(tmp, "home-stale") };
		ensureAgentDir(env);
		const link = join(agentDir(env), "agents");
		rmSync(link);
		symlinkSync(join(tmp, "elsewhere"), link, "dir");
		assert.deepEqual(ensureAgentDir(env), []);
		assert.equal(readlinkSync(link), join(ROOT, "agents"));
	});

	test("first launch of a checkout seeds its settings from the legacy shared settings, later launches keep its own", () => {
		const env = { FACTORY_HOME: join(tmp, "home-seed") };
		const gone = join(tmp, "home-seed-gone");
		mkdirSync(sharedDir(env), { recursive: true });
		writeFileSync(join(sharedDir(env), "settings.json"), JSON.stringify({ theme: "dark", defaultModel: "mine", packages: ["npm:x@1", gone] }));
		ensureAgentDir(env);
		const file = join(agentDir(env), "settings.json");
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { theme: "dark", defaultModel: "mine", packages: ["npm:x@1", ROOT], defaultProvider: "maximal" });
		writeFileSync(join(sharedDir(env), "settings.json"), JSON.stringify({ theme: "light" }));
		writeFileSync(file, JSON.stringify({ theme: "solarized", packages: [ROOT] }));
		ensureAgentDir(env);
		const settings = JSON.parse(readFileSync(file, "utf8"));
		assert.equal(settings.theme, "solarized");
		assert.deepEqual(settings.packages, [ROOT]);
		assert.equal(settings.defaultModel, DEFAULT_MODEL);
		assert.equal(lstatSync(file).isSymbolicLink(), false);
		assert.equal(JSON.parse(readFileSync(join(sharedDir(env), "settings.json"), "utf8")).theme, "light");
	});

	test("the agent dir links user state into FACTORY_HOME/agent, but not its own files or lock files", () => {
		const env = { FACTORY_HOME: join(tmp, "home-links") };
		const shared = sharedDir(env);
		mkdirSync(shared, { recursive: true });
		for (const name of ["keybindings.json", "settings.json", "models-store.json", "auth.json.lock"]) writeFileSync(join(shared, name), "{}");
		assert.deepEqual(ensureAgentDir(env), []);
		const dir = agentDir(env);
		for (const name of ["trust.json", "auth.json", "sessions", "keybindings.json"]) {
			assert.equal(readlinkSync(join(dir, name)), join(shared, name), name);
		}
		assert.ok(statSync(join(shared, "sessions")).isDirectory());
		for (const name of ["models-store.json", "auth.json.lock"]) assert.equal(existsSync(join(dir, name)), false, name);
		assert.equal(lstatSync(join(dir, "settings.json")).isSymbolicLink(), false);
		// pi creates the targets through the links
		writeFileSync(join(dir, "trust.json"), "{}");
		assert.equal(readFileSync(join(shared, "trust.json"), "utf8"), "{}");
		writeFileSync(join(dir, "sessions", "s.jsonl"), "x");
		assert.equal(realpathSync(join(dir, "sessions", "s.jsonl")), realpathSync(join(shared, "sessions", "s.jsonl")));
	});

	test("ensureAgentDir leaves a real file at a shared-link path alone with a warning", () => {
		const env = { FACTORY_HOME: join(tmp, "home-real") };
		mkdirSync(agentDir(env), { recursive: true });
		writeFileSync(join(agentDir(env), "auth.json"), "{}");
		const warnings = ensureAgentDir(env);
		assert.equal(warnings.length, 1);
		assert.match(warnings[0], /auth\.json/);
		assert.equal(lstatSync(join(agentDir(env), "auth.json")).isSymbolicLink(), false);
	});

	test("a second ensureAgentDir run writes nothing", () => {
		const env = { FACTORY_HOME: join(tmp, "home-idem") };
		mkdirSync(sharedDir(env), { recursive: true });
		writeFileSync(join(sharedDir(env), "keybindings.json"), "{}");
		ensureAgentDir(env);
		const dir = agentDir(env);
		const names = ["settings.json", "agents", "trust.json", "keybindings.json"];
		const stamp = () => names.map((n) => `${lstatSync(join(dir, n)).ino}:${lstatSync(join(dir, n)).mtimeMs}`);
		const text = readFileSync(join(dir, "settings.json"), "utf8");
		const before = stamp();
		assert.deepEqual(ensureAgentDir(env), []);
		assert.deepEqual(stamp(), before);
		assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), text);
		assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), []);
	});

	test("doctor compares versions numerically", () => {
		assert.ok(versionAtLeast("22.19.0", "22.19.0"));
		assert.ok(versionAtLeast("v24.1.0", "22.19.0"));
		assert.ok(!versionAtLeast("22.9.9", "22.19.0"));
	});
});
