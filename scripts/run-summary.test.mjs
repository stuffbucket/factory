import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatRun, listRuns } from "./run-summary.mjs";

const SCRIPT = join(import.meta.dirname, "run-summary.mjs");
const SUMMARY = { pass: 3, fail: 1, "n/a": 2 };

const fixture = (t) => {
  const home = mkdtempSync(join(tmpdir(), "run-summary-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const add = (factoryId, run, conformance) => {
    const dir = join(home, "runs", factoryId, run);
    mkdirSync(dir, { recursive: true });
    if (conformance !== undefined) writeFileSync(join(dir, "conformance.json"), conformance);
  };
  return { home, add };
};

test("sorts newest first across factories, factoryId ascending on ties", (t) => {
  const { home, add } = fixture(t);
  add("b", "20260102T000000Z-1");
  add("a", "20260101T000000Z-2");
  add("a", "20260103T000000Z-3");
  add("a", "20260102T000000Z-1");
  assert.deepEqual(
    listRuns(home).map((r) => `${r.factoryId}/${r.run}`),
    ["a/20260103T000000Z-3", "a/20260102T000000Z-1", "b/20260102T000000Z-1", "a/20260101T000000Z-2"],
  );
});

test("reads summary from conformance.json; missing, empty, invalid, or summary-less is null", (t) => {
  const { home, add } = fixture(t);
  add("f", "20260101T000000Z-1", JSON.stringify({ summary: SUMMARY }));
  add("f", "20260102T000000Z-1");
  add("f", "20260103T000000Z-1", "");
  add("f", "20260104T000000Z-1", JSON.stringify({ results: [] }));
  add("f", "20260105T000000Z-1", "{not json");
  assert.deepEqual(
    listRuns(home).map((r) => r.summary),
    [null, null, null, null, SUMMARY],
  );
});

test("ignores stray files under runs/ and runs/<id>/", (t) => {
  const { home, add } = fixture(t);
  add("f", "20260101T000000Z-1");
  writeFileSync(join(home, "runs", "f", "notes.txt"), "x");
  writeFileSync(join(home, "runs", "stray.txt"), "x");
  assert.deepEqual(listRuns(home), [{ factoryId: "f", run: "20260101T000000Z-1", summary: null }]);
});

test("missing runs dir returns []", (t) => {
  assert.deepEqual(listRuns(fixture(t).home), []);
});

test("formatRun graded and ungraded", () => {
  assert.equal(formatRun({ factoryId: "f", run: "20260101T000000Z-1", summary: SUMMARY }), "f 20260101T000000Z-1 pass=3 fail=1 n/a=2");
  assert.equal(formatRun({ factoryId: "f", run: "20260101T000000Z-1", summary: null }), "f 20260101T000000Z-1 ungraded");
});

test("CLI prints one line per run from FACTORY_HOME", (t) => {
  const { home, add } = fixture(t);
  add("a", "20260101T000000Z-1", JSON.stringify({ summary: SUMMARY }));
  add("b", "20260102T000000Z-1", "");
  const stdout = execFileSync(process.execPath, [SCRIPT], { env: { ...process.env, FACTORY_HOME: home }, encoding: "utf8" });
  assert.equal(stdout, "b 20260102T000000Z-1 ungraded\na 20260101T000000Z-1 pass=3 fail=1 n/a=2\n");
});
