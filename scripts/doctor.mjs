/** `factory doctor`: can factory start here? Failures exit 1; optional services only warn. */
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { agentDir, DEFAULT_MODEL, factoryHome, findPi, ROOT } from "./launcher.mjs";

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
	return checks;
}

export async function doctor(env = process.env) {
	const checks = await runChecks(env);
	for (const c of checks) console.log(`${c.status.padEnd(4)}  ${c.name.padEnd(15)}  ${c.detail}`);
	return checks.some((c) => c.status === "fail") ? 1 : 0;
}
