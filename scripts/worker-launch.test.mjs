import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { FORWARD, STAY, hcRunArgs, job, refusal, route, tabNewArgs, workerArgv } from "./worker-launch.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/factory-worker.sh");
const tmp = mkdtempSync(join(tmpdir(), "factory-worker-launch-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const nodeDir = dirname(process.execPath);

describe("worker-launch pure pieces", () => {
	const j = job([SCRIPT, "w1", "3"], {});

	test("job derives repo and session", () => {
		assert.deepEqual(j, { script: SCRIPT, args: ["w1", "3"], id: "w1", repo: ROOT, session: "factory" });
		assert.equal(job([SCRIPT, "w1"], { FACTORY_HC_SESSION: "x" }).session, "x");
	});

	test("workerArgv runs through /usr/bin/env, forwards set vars, and never carries secrets or identity", () => {
		const env = { FACTORY_GH_USER: "u", PATH: "/p", FACTORY_HOME: "", GH_TOKEN: "tok-SECRET", FACTORY_LEAD: "x@1" };
		const argv = workerArgv(j, env);
		assert.equal(argv[0], "/usr/bin/env");
		assert.ok(argv.includes("FACTORY_NO_HC=1"));
		assert.ok(argv.includes("FACTORY_GH_USER=u") && argv.includes("PATH=/p"));
		assert.ok(!argv.some((a) => a.startsWith("FACTORY_HOME=")), "empty vars are skipped");
		assert.deepEqual(argv.slice(-3), [SCRIPT, "w1", "3"]);
		const flat = JSON.stringify(argv);
		assert.ok(!flat.includes("tok-SECRET") && !flat.includes("FACTORY_LEAD"));
	});

	test("refusal wants FACTORY_GH_USER and names the way out", () => {
		assert.equal(refusal({ FACTORY_GH_USER: "u" }), null);
		assert.equal(refusal({ FACTORY_GH_USER: "u", GH_TOKEN: "t" }), null);
		assert.match(refusal({ GH_TOKEN: "t" }), /hc get.*FACTORY_GH_USER.*FACTORY_NO_HC=1/);
		assert.match(refusal({}), /FACTORY_GH_USER/);
	});

	test("route picks the app only for a space named after the session on the machine of that name", () => {
		assert.equal(route(null, "factory").kind, "hc");
		assert.deepEqual(route({ spaces: [{ id: "factory/spc3", name: "factory", machine: "factory" }] }, "factory"), { kind: "app", space: "factory/spc3" });
		assert.equal(route({ spaces: [{ id: "spc1", name: "factory", machine: null }] }, "factory").kind, "hc");
		assert.equal(route({ spaces: [] }, "factory").kind, "hc");
		const ls = { spaces: [{ id: "a", name: "factory", machine: "factory" }, { id: "b", name: "x", machine: "x" }] };
		assert.deepEqual(route(ls, "x"), { kind: "app", space: "b" });
	});

	test("tab.new and hc run argument lists", () => {
		const argv = ["/usr/bin/env", "FACTORY_NO_HC=1", SCRIPT, "w1"];
		assert.deepEqual(tabNewArgs(j, "factory/spc3", argv), [
			"do", "tab.new", "--space", "factory/spc3", "--name", "w1", "--folder", ROOT, "--argv", JSON.stringify(argv), "--focus", "false",
		]);
		assert.deepEqual(hcRunArgs(j, argv), [
			"run", "--bg", "--json", "--no-parent", "--cwd", ROOT, "--name", "w1", "--label", "factory=1", "--label", "factory_id=w1", "--", ...argv,
		]);
	});
});

describe("worker-launch env drift", () => {
	test("every FACTORY_* name in the repo is in FORWARD or STAY", () => {
		const known = new Set([...FORWARD, ...Object.keys(STAY)]);
		const seen = new Map();
		const walk = (dir) => {
			for (const e of readdirSync(dir, { withFileTypes: true })) {
				if (e.name === "node_modules" || e.name === "vendor" || e.name === "skills") continue;
				const p = join(dir, e.name);
				if (e.isDirectory()) walk(p);
				else if (e.isFile()) for (const m of readFileSync(p, "utf8").matchAll(/FACTORY_[A-Z_]+/g)) seen.set(m[0], p);
			}
		};
		for (const d of ["bin", "lib", "extensions", "scripts", "prompts", "docs"]) walk(join(ROOT, d));
		const unknown = [...seen].filter(([name]) => !known.has(name)).map(([name, p]) => `${name} (${p})`);
		assert.deepEqual(unknown, [], "classify each in FORWARD or STAY in scripts/worker-launch.mjs");
	});
});

// Nothing here has GH_TOKEN or FACTORY_GH_USER, so neither path gets past its own refusal and nothing starts.
describe("factory-worker.sh guard", () => {
	const HERE = /error: set GH_TOKEN or FACTORY_GH_USER\n$/;
	const RELAUNCH = /factory-worker w1: set FACTORY_GH_USER=.*\n$/;
	const home = join(tmp, "home");
	mkdirSync(home);
	const run = (extra, id = "w1") => spawnSync(SCRIPT, [id], {
		encoding: "utf8",
		env: { PATH: `${nodeDir}:/usr/bin:/bin`, HOME: home, ...extra },
	});
	const cases = [
		["no HC_* relaunches", {}, RELAUNCH],
		["another session's terminal relaunches", { HC_SESSION: "default", HC_TERMINAL_ID: "t5" }, RELAUNCH],
		["a terminal of the factory core stays", { HC_SESSION: "factory", HC_TERMINAL_ID: "t5" }, HERE],
		["HC_SESSION without a terminal relaunches", { HC_SESSION: "factory" }, RELAUNCH],
		["FACTORY_NO_HC=1 stays", { FACTORY_NO_HC: "1" }, HERE],
	];
	for (const [name, env, want] of cases) {
		test(name, () => {
			const r = run(env);
			assert.equal(r.status, 2, r.stderr);
			assert.match(r.stderr, want);
		});
	}

	test("a bad id fails before either path", () => {
		const r = run({}, "Bad ID");
		assert.equal(r.status, 2);
		assert.match(r.stderr, /factory id must match/);
	});
});

describe("factory-worker.sh relaunch with stubs", () => {
	const stubs = join(tmp, "stubs");
	const fhome = join(tmp, "fhome");
	const log = join(tmp, "calls.log");
	mkdirSync(stubs);
	mkdirSync(join(fhome, "bin"), { recursive: true });
	const logger = (name) => `node -e 'require("node:fs").appendFileSync(process.env.STUB_LOG, JSON.stringify(process.argv.slice(1)) + "\\n")' -- ${name} "$@"`;
	const stub = (path, body) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };
	stub(join(stubs, "herdr-app"), `${logger("herdr-app")}
case "$1" in
ls)
	[ "$STUB_LS" = fail ] && exit 1
	echo '{"spaces":[{"id":"factory/spc7","name":"factory","machine":"factory"}]}' ;;
do)
	if [ "$STUB_TABNEW" = error ]; then echo '{"error":"x"}'; exit 1; fi
	echo '{"terminal":"factory/t12"}' ;;
esac`);
	stub(join(fhome, "bin/hc"), `${logger("hc")}
echo '{"address":"t3","name":"w1","state":"live"}'`);

	const launch = (extra) => {
		rmSync(log, { force: true });
		const r = spawnSync(SCRIPT, ["w1"], {
			encoding: "utf8",
			env: {
				PATH: `${stubs}:${nodeDir}:/usr/bin:/bin`, HOME: tmp, FACTORY_HOME: fhome, STUB_LOG: log,
				FACTORY_GH_USER: "u", GH_TOKEN: "tok-SECRET", ...extra,
			},
		});
		let calls = [];
		try { calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch {}
		return { r, calls };
	};
	const flag = (call, name) => call[call.indexOf(name) + 1];

	test("opens a tab in the factory space when herdr.app shows it", () => {
		const { r, calls } = launch({});
		assert.equal(r.status, 0, r.stderr);
		const tabs = calls.filter((c) => c[0] === "herdr-app" && c[1] === "do" && c[2] === "tab.new");
		assert.equal(tabs.length, 1);
		assert.equal(flag(tabs[0], "--space"), "factory/spc7");
		assert.equal(flag(tabs[0], "--name"), "w1");
		assert.equal(flag(tabs[0], "--folder"), ROOT);
		assert.equal(flag(tabs[0], "--focus"), "false");
		const argv = flag(tabs[0], "--argv");
		assert.ok(argv.includes("FACTORY_GH_USER=u") && argv.includes("FACTORY_NO_HC=1"));
		assert.ok(!argv.includes("tok-SECRET"));
		assert.ok(!calls.some((c) => c[0] === "hc" && c[1] === "run"));
		assert.match(r.stdout, /running in the factory core as t12/);
		assert.match(r.stdout, /tab "w1"/);
		assert.match(r.stdout, /scripts\/hc wait t12\n/);
	});

	test("falls back to hc run when herdr-app ls fails", () => {
		const { r, calls } = launch({ STUB_LS: "fail" });
		assert.equal(r.status, 0, r.stderr);
		assert.ok(!calls.some((c) => c[1] === "do"));
		const runs = calls.filter((c) => c[0] === "hc" && c[1] === "run");
		assert.equal(runs.length, 1);
		const run = runs[0];
		assert.deepEqual(run.slice(1, 5), ["run", "--bg", "--json", "--no-parent"]);
		assert.equal(flag(run, "--name"), "w1");
		const labels = run.flatMap((a, i) => (a === "--label" ? [run[i + 1]] : []));
		assert.deepEqual(labels, ["factory=1", "factory_id=w1"]);
		assert.deepEqual(run.slice(run.indexOf("--") + 1, run.indexOf("--") + 2), ["/usr/bin/env"]);
		assert.ok(!JSON.stringify(run).includes("tok-SECRET"));
		assert.match(r.stdout, /as t3/);
		assert.match(r.stdout, /scripts\/hc attach t3/);
	});

	test("falls back to hc run, saying why, when tab.new fails", () => {
		const { r, calls } = launch({ STUB_TABNEW: "error" });
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stderr, /tab\.new failed \(x\)/);
		assert.equal(calls.filter((c) => c[0] === "hc" && c[1] === "run").length, 1);
	});

	test("a bare GH_TOKEN is refused before anything starts", () => {
		const { r, calls } = launch({ FACTORY_GH_USER: "" });
		assert.equal(r.status, 2);
		assert.match(r.stderr, /FACTORY_GH_USER/);
		assert.deepEqual(calls, []);
	});
});
