#!/usr/bin/env node
// Prints one line per worker run, newest first, with its conformance counts or "ungraded".
// Layout: $FACTORY_HOME/runs/<factory-id>/<run>/conformance.json
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { factoryHome } from "./launcher.mjs";

/** @typedef {{ pass: number, fail: number, "n/a": number }} SummaryCounts */
/** @typedef {{ factoryId: string, run: string, summary: SummaryCounts | null }} RunRow */

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

/**
 * Counts from `<runDir>/conformance.json`, or null when the run is ungraded.
 * A failed grade leaves an empty file behind, so unreadable, empty, malformed
 * and incomplete files all count as ungraded.
 * @param {string} runDir
 * @returns {SummaryCounts | null}
 */
export function readSummary(runDir) {
	try {
		const s = JSON.parse(readFileSync(join(runDir, "conformance.json"), "utf8"))?.summary;
		if (!isCount(s?.pass) || !isCount(s.fail) || !isCount(s["n/a"])) return null;
		return { pass: s.pass, fail: s.fail, "n/a": s["n/a"] };
	} catch {
		return null;
	}
}

const subdirs = (dir) =>
	readdirSync(dir, { withFileTypes: true })
		.filter((e) => e.isDirectory() && !e.name.startsWith("."))
		.map((e) => e.name);

/**
 * Runs under `<runsDir>/<factory-id>/<run>/`, sorted by run descending, then factory id ascending.
 * The run name is a fixed-width UTC stamp, so string order is time order.
 * @param {string} runsDir
 * @returns {RunRow[]}
 */
export function listRuns(runsDir) {
	let factoryIds;
	try {
		factoryIds = subdirs(runsDir);
	} catch (err) {
		if (err.code === "ENOENT") return [];
		throw err;
	}
	const rows = factoryIds.flatMap((factoryId) =>
		subdirs(join(runsDir, factoryId)).map((run) => ({ factoryId, run, summary: readSummary(join(runsDir, factoryId, run)) })),
	);
	return rows.sort((a, b) =>
		a.run < b.run ? 1 : a.run > b.run ? -1 : a.factoryId < b.factoryId ? -1 : a.factoryId > b.factoryId ? 1 : 0,
	);
}

/**
 * @param {RunRow} row
 * @returns {string}
 */
export function formatRun(row) {
	const head = `${row.factoryId} ${row.run}`;
	if (!row.summary) return `${head} ungraded`;
	return `${head} pass=${row.summary.pass} fail=${row.summary.fail} n/a=${row.summary["n/a"]}`;
}

export function main() {
	for (const row of listRuns(join(factoryHome(process.env), "runs"))) console.log(formatRun(row));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
