import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatRun, listRuns } from "./run-summary.mjs";

const tmp = mkdtempSync(join(tmpdir(), "run-summary-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const script = join(dirname(fileURLToPath(import.meta.url)), "run-summary.mjs");

const home = join(tmp, "home");
const run = (factory, name, conformance) => {
	const dir = join(home, "runs", factory, name);
	mkdirSync(dir, { recursive: true });
	if (conformance !== undefined) writeFileSync(join(dir, "conformance.json"), conformance);
};
run("fa", "20261201T000000Z-1", JSON.stringify({ summary: { pass: 7, fail: 1, "n/a": 0 } }));
run("fa", "20261203T000000Z-3");
run("fb", "20261202T000000Z-2", "");
run("fb", "20261203T000000Z-3", "{");
writeFileSync(join(home, "runs", "fb", "notes.txt"), "ignore me");

const expected = [
	{ factory: "fa", run: "20261203T000000Z-3", summary: null },
	{ factory: "fb", run: "20261203T000000Z-3", summary: null },
	{ factory: "fb", run: "20261202T000000Z-2", summary: null },
	{ factory: "fa", run: "20261201T000000Z-1", summary: { pass: 7, fail: 1, "n/a": 0 } },
];
const lines = [
	"fa 20261203T000000Z-3 ungraded",
	"fb 20261203T000000Z-3 ungraded",
	"fb 20261202T000000Z-2 ungraded",
	"fa 20261201T000000Z-1 pass=7 fail=1 n/a=0",
];

describe("run-summary", () => {
	test("listRuns returns every run newest first, ties by factory id, and skips stray files", () => {
		assert.deepEqual(listRuns(home), expected);
	});

	test("formatRun prints counts for graded runs and ungraded otherwise", () => {
		assert.deepEqual(expected.map(formatRun), lines);
	});

	test("listRuns is empty when runs/ is missing", () => {
		assert.deepEqual(listRuns(join(tmp, "nothing")), []);
	});

	test("cli prints one line per run for FACTORY_HOME", () => {
		const out = execFileSync(process.execPath, [script], { env: { ...process.env, FACTORY_HOME: home }, encoding: "utf8" });
		assert.equal(out, `${lines.join("\n")}\n`);
	});
});
