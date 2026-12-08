/**
 * `factory` launcher: runs the locally installed stock pi with factory's package loaded. Each checkout gets its
 * own agent dir (`$FACTORY_HOME/checkouts/<key>`), the only place that names the package, so it works in any repo
 * without writing `.pi/` there and launches from other checkouts can't change what this one loads. User state
 * (auth, trust, sessions) stays in `$FACTORY_HOME/agent` and is linked in.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_PROVIDER = "maximal";
export const DEFAULT_MODEL = "claude-opus-5-5-20260301";
const PI_PACKAGE = "@earendil-works/pi-coding-agent";

export const factoryHome = (env = process.env) => env.FACTORY_HOME || join(homedir(), ".local", "state", "factory");
/** Shared user state, the dir every launch used before there was one per checkout. */
export const sharedDir = (env = process.env) => join(factoryHome(env), "agent");

/** A readable, collision-free directory name for a checkout: its basename plus a hash of its full path. */
export function checkoutKey(root) {
	const label = basename(root)
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	return `${label || "root"}-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`;
}

/** PI_CODING_AGENT_DIR for one checkout. */
export const agentDir = (env = process.env, root = ROOT) => join(factoryHome(env), "checkouts", checkoutKey(root));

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
 * Settings for a checkout's agent dir the first time it is set up: the legacy shared settings, minus package
 * entries that would register the factory package from somewhere other than this checkout. Those are other
 * factory checkouts and paths that no longer exist. Later launches keep the checkout's own settings.
 */
export function seedSettings(shared, root = ROOT) {
	const settings = { ...shared };
	if (!Array.isArray(settings.packages)) return settings;
	const ours = packageName(root);
	settings.packages = settings.packages.filter(
		(p) => !(typeof p === "string" && isAbsolute(p) && (packageName(p) === ours || !existsSync(p))),
	);
	return settings;
}

/** Fill factory defaults into agent-dir settings without overriding the user's choices, and name this checkout's package. */
export function mergeSettings(existing, root = ROOT) {
	const settings = { ...existing };
	settings.defaultProvider ??= DEFAULT_PROVIDER;
	settings.defaultModel ??= DEFAULT_MODEL;
	const packages = Array.isArray(settings.packages) ? [...settings.packages] : [];
	if (!packages.includes(root)) packages.push(root);
	settings.packages = packages;
	return settings;
}

/**
 * Make `link` a symlink to `target`. A real file or directory there is left alone with a warning, and so is a
 * link a concurrent launch of the same checkout pointed elsewhere.
 */
function ensureLink(link, target, warnings, note = "") {
	const warn = () => warnings.push(`${link} is not a link to ${target}${note}`);
	const stat = lstatSync(link, { throwIfNoEntry: false });
	if (stat && !stat.isSymbolicLink()) return warn();
	if (stat && readlinkSync(link) === target) return;
	if (stat) unlinkSync(link);
	try {
		symlinkSync(target, link);
	} catch (err) {
		if (err.code !== "EEXIST") throw err;
		if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(link) === target) return;
		warn();
	}
}

/** Names this checkout's agent dir owns instead of sharing. */
const OWNED = new Set(["settings.json", "agents", "models-store.json"]);
/** Shared state pi creates through the links when the shared dir lacks it. */
const ALWAYS_SHARED = ["trust.json", "auth.json", "sessions"];

/**
 * Set up this checkout's agent dir (settings.json, the `agents` link, links to the shared user state). Only
 * launches from this checkout write it. Returns warnings.
 */
export function ensureAgentDir(env = process.env, root = ROOT) {
	const shared = sharedDir(env);
	const dir = agentDir(env, root);
	const warnings = [];
	mkdirSync(join(shared, "sessions"), { recursive: true });
	mkdirSync(dir, { recursive: true });

	ensureLink(join(dir, "agents"), join(root, "agents"), warnings, "; factory agents are not loaded");
	const names = new Set([...ALWAYS_SHARED, ...readdirSync(shared)]);
	for (const name of names) {
		if (!OWNED.has(name) && !name.endsWith(".lock")) ensureLink(join(dir, name), join(shared, name), warnings);
	}

	const file = join(dir, "settings.json");
	const sharedFile = join(shared, "settings.json");
	const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
	const current = before !== undefined ? JSON.parse(before) : seedSettings(existsSync(sharedFile) ? readJson(sharedFile) : {}, root);
	const after = `${JSON.stringify(mergeSettings(current, root), null, 2)}\n`;
	if (after !== before) {
		const tmp = `${file}.${process.pid}.tmp`;
		writeFileSync(tmp, after);
		renameSync(tmp, file);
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
