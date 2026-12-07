import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatRun, listRuns, readSummary } from "./run-summary.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "run-summary.mjs");
const tmp = mkdtempSync(join(tmpdir(), "run-summary-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const runsDir = join(tmp, "runs");
const mkDir = (dir, conformance) => {
	mkdirSync(dir, { recursive: true });
	if (conformance !== undefined) writeFileSync(join(dir, "conformance.json"), conformance);
	return dir;
};
const summary = (pass, fail, na) => JSON.stringify({ results: [{ id: "a", result: "pass" }], summary: { pass, fail, "n/a": na } });

mkDir(join(runsDir, "beta", "20260102T030405Z-111"), summary(7, 2, 1));
mkDir(join(runsDir, "alpha", "20260102T030405Z-111"));
mkDir(join(runsDir, "alpha", "20251231T235959Z-222"), summary(0, 0, 0));
mkDir(join(runsDir, "alpha", "20260301T000000Z-333"), "");
writeFileSync(join(runsDir, ".DS_Store"), "");
writeFileSync(join(runsDir, "alpha", "notes.txt"), "");
mkDir(join(runsDir, ".hidden", "20270101T000000Z-1"));
mkDir(join(runsDir, "alpha", ".hidden-run"));

test("listRuns is newest-first across factories, ties by factory id, skipping files and dot entries", () => {
	assert.deepEqual(
		listRuns(runsDir).map((r) => [r.factoryId, r.run, r.summary]),
		[
			["alpha", "20260301T000000Z-333", null],
			["alpha", "20260102T030405Z-111", null],
			["beta", "20260102T030405Z-111", { pass: 7, fail: 2, "n/a": 1 }],
			["alpha", "20251231T235959Z-222", { pass: 0, fail: 0, "n/a": 0 }],
		],
	);
});

test("missing runs dir gives []", () => {
	assert.deepEqual(listRuns(join(tmp, "nope")), []);
});

test("readSummary is null for every ungraded shape", () => {
	const bad = {
		missing: undefined,
		empty: "",
		"invalid json": "{not json",
		"null document": "null",
		"no summary": JSON.stringify({ results: [] }),
		"summary missing n/a": JSON.stringify({ summary: { pass: 1, fail: 0 } }),
		"negative count": summary(-1, 0, 0),
		"fractional count": summary(1.5, 0, 0),
		"string count": summary("1", 0, 0),
	};
	for (const [name, content] of Object.entries(bad)) {
		assert.equal(readSummary(mkDir(join(tmp, "bad", name), content)), null, name);
	}
});

test("formatRun prints graded and ungraded rows", () => {
	const run = "20260101T000000Z-1";
	assert.equal(formatRun({ factoryId: "f", run, summary: { pass: 3, fail: 1, "n/a": 2 } }), `f ${run} pass=3 fail=1 n/a=2`);
	assert.equal(formatRun({ factoryId: "f", run, summary: null }), `f ${run} ungraded`);
});

test("script prints one line per run under FACTORY_HOME", () => {
	const out = execFileSync(process.execPath, [SCRIPT], { env: { ...process.env, FACTORY_HOME: tmp }, encoding: "utf8" });
	assert.equal(
		out,
		[
			"alpha 20260301T000000Z-333 ungraded",
			"alpha 20260102T030405Z-111 ungraded",
			"beta 20260102T030405Z-111 pass=7 fail=2 n/a=1",
			"alpha 20251231T235959Z-222 pass=0 fail=0 n/a=0",
			"",
		].join("\n"),
	);
});
