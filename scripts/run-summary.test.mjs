import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatRow, listRuns, main } from "./run-summary.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "run-summary.mjs");
const tmp = mkdtempSync(join(tmpdir(), "run-summary-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const run = (id, name, conformance, home = tmp) => {
  const dir = join(home, "runs", id, name);
  mkdirSync(dir, { recursive: true });
  if (conformance !== undefined) writeFileSync(join(dir, "conformance.json"), conformance);
};
run("alpha", "20260102T000000Z-10", JSON.stringify({ summary: { pass: 7, fail: 1, "n/a": 0 } }));
run("alpha", "20260101T000000Z-11");
run("beta", "20260103T000000Z-12", "");
run("beta", "20260102T000000Z-09", JSON.stringify({ summary: { pass: 3, fail: 0, "n/a": 2 } }));
writeFileSync(join(tmp, "runs", "alpha", "stray.txt"), "ignore me");

const rows = [
  { factoryId: "beta", run: "20260103T000000Z-12", summary: null },
  { factoryId: "alpha", run: "20260102T000000Z-10", summary: { pass: 7, fail: 1, "n/a": 0 } },
  { factoryId: "beta", run: "20260102T000000Z-09", summary: { pass: 3, fail: 0, "n/a": 2 } },
  { factoryId: "alpha", run: "20260101T000000Z-11", summary: null },
];
const expected = [
  "beta 20260103T000000Z-12 ungraded",
  "alpha 20260102T000000Z-10 pass=7 fail=1 n/a=0",
  "beta 20260102T000000Z-09 pass=3 fail=0 n/a=2",
  "alpha 20260101T000000Z-11 ungraded",
  "",
].join("\n");

test("listRuns returns directories newest first and skips stray files", () => {
  assert.deepEqual(listRuns(tmp), rows);
});

test("listRuns breaks run ties by factory id ascending", () => {
  const home = join(tmp, "tie");
  for (const id of ["zeta", "beta", "aaa"]) run(id, "20260103T000000Z-12", undefined, home);
  assert.deepEqual(listRuns(home).map((r) => r.factoryId), ["aaa", "beta", "zeta"]);
});

test("listRuns returns [] when there is no runs dir", () => {
  assert.deepEqual(listRuns(join(tmp, "nothing-here")), []);
});

test("formatRow prints graded and ungraded rows", () => {
  assert.equal(formatRow(rows[1]), "alpha 20260102T000000Z-10 pass=7 fail=1 n/a=0");
  assert.equal(formatRow(rows[0]), "beta 20260103T000000Z-12 ungraded");
});

test("main prints one line per run and returns 0", async () => {
  let out = "";
  const code = await main([], { env: { FACTORY_HOME: tmp }, out: (s) => (out += s), err: () => assert.fail("unexpected error") });
  assert.equal(code, 0);
  assert.equal(out, expected);
});

test("main reports errors on err and returns 2", async () => {
  let msg = "";
  const code = await main([], { env: { FACTORY_HOME: tmp }, out: () => { throw new Error("boom"); }, err: (s) => (msg = s) });
  assert.equal(code, 2);
  assert.equal(msg, "run-summary: boom");
});

test("script runs end to end", () => {
  const r = spawnSync(process.execPath, [script], { env: { ...process.env, FACTORY_HOME: tmp }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, expected);
});
