// Start `factory-worker.sh <id> [max]` in a terminal of the factory hc core: a herdr.app tab when the
// window shows a `factory` space, else a background hc terminal. Called by factory-worker.sh only,
// which has already cd'd into the checkout to work on. That checkout is the terminal's cwd, because pi's
// cwd picks the repo (swarm-claim reads its origin) and gh picks the GitHub account from it.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Env the worker reads that must travel in argv: a core terminal gets the core's env, not ours.
 * GH_TOKEN is never here; the worker resolves it from FACTORY_GH_USER, or the checkout's default gh
 * account, inside the core.
 */
export const FORWARD = [
	"FACTORY_GH_USER", "FACTORY_NOTES",
	"FACTORY_HOME", "FACTORY_GATEWAY_URL",
	"FACTORY_HC", "FACTORY_HC_SESSION", "FACTORY_HC_MACHINE",
	"FACTORY_KIND", "FACTORY_CAPACITY",
	"FACTORY_TELEMETRY", "FACTORY_TELEMETRY_CONTENT", "FACTORY_VLOGS_URL", "FACTORY_VM_URL", "FACTORY_METRICS_INTERVAL_MS",
	"PI_PROGRAM_STATUS",
	"PATH", // mise's node and pnpm: an already-running core's PATH may not have them
];

/**
 * FACTORY_* names that must not travel, with the reason. The drift test fails on any FACTORY_* name
 * in the repo that is in neither FORWARD nor STAY, so a new variable forces a decision here.
 */
export const STAY = {
	FACTORY_ID: "factory-worker.sh sets it from its argument",
	FACTORY_AGENT_ID: "factory-worker.sh sets it per process",
	FACTORY_RUN: "factory-worker.sh sets it per run",
	FACTORY_RUN_DIR: "factory-worker.sh sets it per run",
	FACTORY_LEAD: "process-tree identity: inherited, it would make the worker's pi a subagent",
	FACTORY_SWARM_PRESENCE: "process-tree identity: inherited, the worker would never announce itself",
	FACTORY_PARENT_AGENT_ID: "the caller is not the worker's parent agent",
	FACTORY_NO_HC: "only means something where it is set; the relaunch adds its own",
};

/**
 * `root` is the factory checkout (where scripts/hc is), `cwd` the checkout the worker works on.
 * @typedef {{ script: string, args: string[], id: string, root: string, cwd: string, session: string }} Job
 */
/** @typedef {{ kind: "app", space: string } | { kind: "hc", why: string }} Route */

/** @returns {Job} from `worker-launch.mjs <abs script> <id> [max]`; factory-worker.sh validated the id. */
export function job(argv, env, cwd = process.cwd()) {
	const [script, ...args] = argv;
	return { script, args, id: args[0], root: dirname(dirname(script)), cwd, session: env.FACTORY_HC_SESSION || "factory" };
}

/** Why this env can't be relaunched, or null. Only a bare GH_TOKEN is refused. Checked before anything starts. */
export function refusal(env) {
	if (env.FACTORY_GH_USER || !env.GH_TOKEN) return null;
	return "GH_TOKEN can't travel into the factory core because argv is readable with `hc get`. Set FACTORY_GH_USER=<gh account> and the worker resolves the token there, unset GH_TOKEN to use this checkout's default gh account, or set FACTORY_NO_HC=1 to run here.";
}

/** The program the core runs: `/usr/bin/env K=V... FACTORY_NO_HC=1 <script> <id> [max]`. */
export function workerArgv(j, env) {
	const vars = FORWARD.filter((k) => env[k] !== undefined && env[k] !== "").map((k) => `${k}=${env[k]}`);
	return ["/usr/bin/env", ...vars, "FACTORY_NO_HC=1", j.script, ...j.args];
}

/**
 * The window shows the core when herdr.app has a space named after the session on the machine of
 * that name. `ls` is the parsed `herdr-app ls` JSON, or null when it failed.
 * @returns {Route}
 */
export function route(ls, session) {
	if (!ls) return { kind: "hc", why: "herdr.app is not running" };
	const space = ls.spaces?.find((s) => s.name === session && s.machine === session);
	return space ? { kind: "app", space: space.id } : { kind: "hc", why: `herdr.app has no "${session}" space on machine "${session}"` };
}

export const tabNewArgs = (j, space, argv) => [
	"do", "tab.new", "--space", space, "--name", j.id, "--folder", j.cwd, "--argv", JSON.stringify(argv), "--focus", "false",
];

export const hcRunArgs = (j, argv) => [
	"run", "--bg", "--json", "--no-parent", "--cwd", j.cwd, "--name", j.id,
	"--label", "factory=1", "--label", `factory_id=${j.id}`, "--", ...argv,
];

// herdr.app qualifies addresses with the machine (`factory/t12`); scripts/hc, on that session, does not.
const local = (addr, session) => (addr.startsWith(`${session}/`) ? addr.slice(session.length + 1) : addr);

const run = (cmd, args, env, stderr = "pipe") => execFileSync(cmd, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", stderr] });
const tryJson = (f) => { try { return JSON.parse(f()); } catch { return null; } };

/** Returns the exit code. Throws when the hc route fails: the worker never runs in place from here. */
export function main(argv, env = process.env, say = (s) => process.stdout.write(`${s}\n`)) {
	const j = job(argv, env);
	const why = refusal(env);
	if (why) {
		console.error(`factory-worker ${j.id}: ${why}`);
		return 2;
	}
	const hc = join(j.root, "scripts/hc");
	const wargv = workerArgv(j, env);
	const r = route(tryJson(() => run("herdr-app", ["ls"], env)), j.session);
	let addr, watch;
	let note = r.kind === "hc" ? r.why : "";
	if (r.kind === "app") {
		let res;
		try { res = JSON.parse(run("herdr-app", tabNewArgs(j, r.space, wargv), env)); }
		catch (e) { res = tryJson(() => e.stdout) ?? { error: String(e.stderr || e.message).trim() }; }
		if (res?.terminal) {
			addr = local(res.terminal, j.session);
			watch = `  watch: herdr.app, space "${j.session}", tab "${j.id}"`;
		} else {
			note = "herdr.app tab.new failed";
			console.error(`factory-worker ${j.id}: ${note} (${res?.error ?? "no terminal in its reply"}); starting with hc instead`);
		}
	}
	if (!addr) {
		addr = JSON.parse(run(hc, hcRunArgs(j, wargv), env, "inherit")).address;
		if (!addr) throw new Error("hc run printed no address");
		watch = `  watch: scripts/hc attach ${addr} (${note})`;
	}
	say(`factory-worker ${j.id}: running in the ${j.session} core as ${addr}`);
	say(watch);
	say(`  wait:  scripts/hc wait ${addr}`);
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try { process.exitCode = main(process.argv.slice(2)); }
	catch (e) {
		console.error(`factory-worker: could not start in the factory core: ${e.message}`);
		process.exitCode = e.status || 1;
	}
}
