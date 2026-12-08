import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatRun, listRuns } from "./run-summary.mjs";

const tmp = mkdtempSync(join(tmpdir(), "factory-run-summary-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const SCRIPT = fileURLToPath(new URL("./run-summary.mjs", import.meta.url));
const empty = join(tmp, "empty");
const full = join(tmp, "full");
const tie = join(tmp, "tie");

function addRun(home, factoryId, run, conformance) {
  const dir = join(home, "runs", factoryId, run);
  mkdirSync(dir, { recursive: true });
  if (conformance !== undefined) writeFileSync(join(dir, "conformance.json"), conformance);
}

addRun(full, "alpha", "20260101T000000Z-1", JSON.stringify({ summary: { pass: 3, fail: 1, "n/a": 2 } }));
addRun(full, "beta", "20260103T000000Z-2", JSON.stringify({ summary: { pass: 5, fail: 0, "n/a": 0 } }));
addRun(full, "alpha", "20260102T000000Z-3");
addRun(full, "beta", "20260104T000000Z-4", "");
addRun(full, "alpha", "20260105T000000Z-5", '{"summary": {');
addRun(full, "beta", "20260106T000000Z-6", JSON.stringify({ summary: 7 }));
writeFileSync(join(full, "runs", "stray.txt"), "x");
writeFileSync(join(full, "runs", "alpha", "stray.txt"), "x");
addRun(tie, "b", "20260101T000000Z-1");
addRun(tie, "a", "20260101T000000Z-1");

const expected = [
  "beta 20260106T000000Z-6 ungraded",
  "alpha 20260105T000000Z-5 ungraded",
  "beta 20260104T000000Z-4 ungraded",
  "beta 20260103T000000Z-2 pass=5 fail=0 n/a=0",
  "alpha 20260102T000000Z-3 ungraded",
  "alpha 20260101T000000Z-1 pass=3 fail=1 n/a=2",
];

const cli = (home) => spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, FACTORY_HOME: home }, encoding: "utf8" });

describe("run-summary", () => {
  test("missing runs dir lists nothing", () => {
    assert.deepEqual(listRuns(empty), []);
  });

  test("lists runs newest first across factories; missing, empty, partial or malformed conformance is ungraded; stray files skipped", () => {
    assert.deepEqual(listRuns(full).map(formatRun), expected);
  });

  test("ties on run name break by factory id ascending", () => {
    assert.deepEqual(listRuns(tie).map(formatRun), ["a 20260101T000000Z-1 ungraded", "b 20260101T000000Z-1 ungraded"]);
  });

  test("CLI prints one line per run from FACTORY_HOME", () => {
    const r = cli(full);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${expected.join("\n")}\n`);
  });

  test("CLI prints nothing when there are no runs", () => {
    const r = cli(empty);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });
});
