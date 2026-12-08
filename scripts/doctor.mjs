/** `factory doctor`: can factory start here? Failures exit 1; optional services only warn. */
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import {
	agentDir,
	buildLaunch,
	DEFAULT_MODEL,
	ensureAgentDir,
	factoryHome,
	findPi,
	hasGhToken,
	ROOT,
} from "./launcher.mjs";

export function versionAtLeast(version, min) {
	const a = version.replace(/^v/, "").split(".").map(Number);
	const b = min.split(".").map(Number);
	for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
	return true;
}

async function getJson(url) {
	const res = await fetch(url, { signal: AbortSignal.timeout(3_000) });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	return res.headers.get("content-type")?.includes("json") ? res.json() : res.text();
}

export async function runChecks(env = process.env) {
	const checks = [];
	const add = (status, name, detail) => checks.push({ status, name, detail });

	const minNode = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).engines.node.replace(/^>=/, "");
	add(versionAtLeast(process.versions.node, minNode) ? "ok" : "fail", "node", `${process.versions.node} (need >=${minNode})`);

	try {
		const pi = findPi();
		add("ok", "pi", `${pi.version} at ${pi.cli}`);
	} catch (err) {
		add("fail", "pi", err.message);
	}

	const dir = agentDir(env);
	const link = join(dir, "agents");
	const linked = lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(link) === join(ROOT, "agents");
	add(linked ? "ok" : "warn", "agent dir", linked ? `${dir} (agents -> ${join(ROOT, "agents")})` : `${dir} not set up yet; any factory run sets it up`);

	const gateway = (env.FACTORY_GATEWAY_URL || "http://localhost:4141").replace(/\/+$/, "");
	try {
		const ids = (await getJson(`${gateway}/v1/models`)).data.map((m) => m.id);
		const hasDefault = ids.includes(DEFAULT_MODEL);
		add(hasDefault ? "ok" : "warn", "gateway", `${gateway}: ${ids.length} models; default ${DEFAULT_MODEL} ${hasDefault ? "present" : "MISSING"}`);
		add("ok", "models", ids.join(", "));
	} catch (err) {
		add("fail", "gateway", `${gateway} unreachable: ${err.cause?.code ?? err.message}`);
	}

	for (const [name, port] of [["victorialogs", 9428], ["victoriametrics", 8428]]) {
		const url = `http://127.0.0.1:${port}/health`;
		await getJson(url).then(
			() => add("ok", name, url),
			(err) => add("warn", name, `${url} unreachable: ${err.cause?.code ?? err.message}`),
		);
	}

	const hc = join(factoryHome(env), "bin", "hc");
	add(existsSync(hc) ? "ok" : "warn", "hc", existsSync(hc) ? hc : `${hc} not found`);
	if (hasGhToken(env)) add("ok", "git auth", "GH_TOKEN set: git uses gh auth git-credential for github.com");
	else add("warn", "git auth", "GH_TOKEN unset: git pushes use your own git credential helpers");
	return checks;
}

export async function doctor(args = [], env = process.env) {
	if (args.includes("--context")) return doctorContext(env, { json: args.includes("--json") });
	const checks = await runChecks(env);
	for (const c of checks) console.log(`${c.status.padEnd(4)}  ${c.name.padEnd(15)}  ${c.detail}`);
	return checks.some((c) => c.status === "fail") ? 1 : 0;
}

/** The headless child must never become this factory's lead or presence announcer: it would adopt its leases and delete its presence record on exit. */
export function contextEnv(env) {
	const out = { ...env };
	const id = env.FACTORY_ID?.trim();
	if (id) out.FACTORY_LEAD = out.FACTORY_SWARM_PRESENCE = `${id}@doctor`;
	return out;
}

/** The report in pi's `--mode json` output: the `details` of the factory-context message_end. */
export function reportFromJsonLines(stdout) {
	for (const line of stdout.split("\n")) {
		let event;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (event?.type === "message_end" && event.message?.customType === "factory-context" && event.message.details?.report?.schema === 1) {
			return event.message.details;
		}
	}
	return undefined;
}

/** `factory doctor --context`: ask a headless pi, run with no session, for its factory context. No model request is made. */
export async function doctorContext(env = process.env, { json = false, pi = findPi(), timeoutMs = 60_000 } = {}) {
	ensureAgentDir(env);
	const launch = buildLaunch(["--mode", "json", "--no-session", "-p", "/factory-context --json --probe"], contextEnv(env), pi);
	// stdin is ignored: piped stdin would be prepended to the message.
	const child = spawn(launch.command, launch.args, { stdio: ["ignore", "pipe", "pipe"], env: launch.env, cwd: process.cwd() });
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (c) => (stdout += c));
	child.stderr.on("data", (c) => (stderr += c));
	const timer = setTimeout(() => child.kill(), timeoutMs);
	const code = await new Promise((resolve) => {
		child.on("error", () => resolve(null));
		child.on("close", resolve);
	});
	clearTimeout(timer);

	const details = reportFromJsonLines(stdout);
	if (details) {
		console.log(json ? JSON.stringify(details.report, null, 2) : details.text);
		return 0;
	}
	console.log(`fail  context  no factory-context report from pi (exit ${code})`);
	for (const line of stderr.trim().split("\n").slice(-10)) if (line) console.log(line);
	return 1;
}
