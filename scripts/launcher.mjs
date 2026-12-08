/**
 * `factory` launcher: runs the locally installed stock pi with factory's package loaded, using a
 * factory-owned agent dir so it works in any repo without writing `.pi/` into it.
 */
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_PROVIDER = "maximal";
export const DEFAULT_MODEL = "claude-opus-5-5-20260301";
const PI_PACKAGE = "@earendil-works/pi-coding-agent";

export const factoryHome = (env = process.env) => env.FACTORY_HOME || join(homedir(), ".local", "state", "factory");
export const agentDir = (env = process.env) => join(factoryHome(env), "agent");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const packageName = (dir) => {
	try {
		return readJson(join(dir, "package.json")).name;
	} catch {
		return undefined;
	}
};

/** The installed pi: its CLI entry and version. */
export function findPi() {
	let dir = dirname(fileURLToPath(import.meta.resolve(PI_PACKAGE)));
	while (packageName(dir) !== PI_PACKAGE) {
		if (dirname(dir) === dir) throw new Error(`cannot locate ${PI_PACKAGE}; run pnpm install in ${ROOT}`);
		dir = dirname(dir);
	}
	const pkg = readJson(join(dir, "package.json"));
	return { cli: join(dir, pkg.bin.pi), version: pkg.version };
}

/**
 * Fill factory defaults into agent-dir settings without overriding the user's choices. The package
 * entry points at this checkout; entries for other factory checkouts are dropped so the provider
 * and subagent tool are never registered twice.
 */
export function mergeSettings(existing, root = ROOT) {
	const settings = { ...existing };
	settings.defaultProvider ??= DEFAULT_PROVIDER;
	settings.defaultModel ??= DEFAULT_MODEL;
	const ours = packageName(root);
	const packages = (Array.isArray(settings.packages) ? settings.packages : []).filter(
		(p) => !(typeof p === "string" && isAbsolute(p) && p !== root && packageName(p) === ours),
	);
	if (!packages.includes(root)) packages.push(root);
	settings.packages = packages;
	return settings;
}

/** Ensure settings.json and the `agents` link exist. Returns warnings. */
export function ensureAgentDir(env = process.env, root = ROOT) {
	const dir = agentDir(env);
	const warnings = [];
	mkdirSync(dir, { recursive: true });

	const settingsFile = join(dir, "settings.json");
	const before = existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : "{}";
	const after = `${JSON.stringify(mergeSettings(JSON.parse(before), root), null, 2)}\n`;
	if (after !== before) writeFileSync(settingsFile, after);

	const link = join(dir, "agents");
	const target = join(root, "agents");
	const stat = lstatSync(link, { throwIfNoEntry: false });
	if (stat && !stat.isSymbolicLink()) {
		warnings.push(`${link} is not a link to ${target}; factory agents are not loaded`);
	} else if (!stat || readlinkSync(link) !== target) {
		if (stat) unlinkSync(link);
		symlinkSync(target, link, "dir");
	}
	return warnings;
}

/** A run id for pi started without the worker: `<cwd basename>-<UTC yyyymmddThhmmssZ>`. */
export function adhocRun(cwd, now) {
	const label = basename(cwd)
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	return `${label || "root"}-${now.toISOString().replace(/[-:]|\.\d+/g, "")}`;
}

export const hasGhToken = (env = process.env) => Boolean(env.GH_TOKEN?.trim());

/**
 * Env entries, appended after the caller's GIT_CONFIG_* ones, that make gh git's only credential helper for
 * github.com. The empty value drops every helper configured before it. {} without GH_TOKEN, or when
 * GIT_CONFIG_COUNT is not a count (git then refuses to run at all).
 */
export function ghCredentialEnv(env = process.env) {
	if (!hasGhToken(env)) return {};
	const raw = env.GIT_CONFIG_COUNT ?? "0";
	if (!/^\d+$/.test(raw)) return {};
	const n = Number(raw);
	const key = "credential.https://github.com.helper";
	return {
		GIT_CONFIG_COUNT: String(n + 2),
		[`GIT_CONFIG_KEY_${n}`]: key,
		[`GIT_CONFIG_VALUE_${n}`]: "",
		[`GIT_CONFIG_KEY_${n + 1}`]: key,
		[`GIT_CONFIG_VALUE_${n + 1}`]: "!gh auth git-credential",
	};
}

/** The pi command line and environment for `factory <args>`. An existing FACTORY_RUN wins. */
export function buildLaunch(args, env = process.env, pi = findPi(), now = new Date(), cwd = process.cwd()) {
	const run = env.FACTORY_RUN?.trim() ? {} : { FACTORY_RUN: adhocRun(cwd, now) };
	return {
		command: process.execPath,
		args: [pi.cli, ...args],
		env: { ...env, ...run, ...ghCredentialEnv(env), PI_CODING_AGENT_DIR: agentDir(env) },
	};
}

export async function main(argv) {
	if (argv[0] === "doctor") {
		const { doctor } = await import("./doctor.mjs");
		process.exit(await doctor(argv.slice(1)));
	}
	for (const warning of ensureAgentDir()) console.error(`factory: warning: ${warning}`);
	const launch = buildLaunch(argv);
	const child = spawn(launch.command, launch.args, { stdio: "inherit", env: launch.env });
	child.on("exit", (code, signal) => {
		if (signal) process.kill(process.pid, signal);
		else process.exit(code ?? 1);
	});
}
