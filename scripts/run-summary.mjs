#!/usr/bin/env node
// Lists worker runs under <FACTORY_HOME>/runs/<factory-id>/<run>/, newest first, with their conformance summary.
// Usage: node scripts/run-summary.mjs
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { factoryHome } from "./launcher.mjs";

/** @typedef {{ factory: string, run: string, summary: { pass: number, fail: number, "n/a": number } | null }} RunRow */

const dirs = (path) => {
	try {
		return readdirSync(path, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	} catch {
		return [];
	}
};

// The worker truncates conformance.json before grading, so it can be empty or partial.
const readSummary = (file) => {
	try {
		return JSON.parse(readFileSync(file, "utf8")).summary ?? null;
	} catch {
		return null;
	}
};

const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

/** @returns {RunRow[]} */
export function listRuns(home) {
	const runs = join(home, "runs");
	const rows = dirs(runs).flatMap((factory) =>
		dirs(join(runs, factory)).map((run) => ({ factory, run, summary: readSummary(join(runs, factory, run, "conformance.json")) })),
	);
	return rows.sort((a, b) => cmp(b.run, a.run) || cmp(a.factory, b.factory));
}

export function formatRun({ factory, run, summary }) {
	return summary ? `${factory} ${run} pass=${summary.pass} fail=${summary.fail} n/a=${summary["n/a"]}` : `${factory} ${run} ungraded`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	const rows = listRuns(factoryHome());
	if (rows.length) process.stdout.write(`${rows.map(formatRun).join("\n")}\n`);
}
