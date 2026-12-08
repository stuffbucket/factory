#!/usr/bin/env node
// Lists worker runs under <FACTORY_HOME>/runs, newest first, with each run's conformance summary.
// Usage: node scripts/run-summary.mjs
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { factoryHome } from "./launcher.mjs";

/** @typedef {{ pass: number, fail: number, "n/a": number }} Summary */
/** @typedef {{ factoryId: string, run: string, summary: Summary | null }} Row */

const dirs = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
};

/** @returns {Summary | null} */
const readSummary = (file) => {
  try {
    const { summary } = JSON.parse(readFileSync(file, "utf8"));
    return summary && typeof summary === "object" ? summary : null;
  } catch {
    // Missing, or a failed grade left a 0-byte file: both mean ungraded.
    return null;
  }
};

/** @returns {Row[]} */
export function listRuns(home) {
  const runsDir = join(home, "runs");
  const rows = dirs(runsDir).flatMap((factoryId) =>
    dirs(join(runsDir, factoryId)).map((run) => ({
      factoryId,
      run,
      summary: readSummary(join(runsDir, factoryId, run, "conformance.json")),
    })),
  );
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort((a, b) => cmp(b.run, a.run) || cmp(a.factoryId, b.factoryId));
}

/** @param {Row} row */
export function formatRow({ factoryId, run, summary }) {
  if (!summary) return `${factoryId} ${run} ungraded`;
  return `${factoryId} ${run} pass=${summary.pass} fail=${summary.fail} n/a=${summary["n/a"]}`;
}

export async function main(argv, deps = {}) {
  const { env = process.env, out = (s) => process.stdout.write(s), err = console.error } = deps;
  try {
    for (const row of listRuns(factoryHome(env))) out(`${formatRow(row)}\n`);
    return 0;
  } catch (e) {
    err(`run-summary: ${e.message}`);
    return 2;
  }
}

// realpath: import.meta.url is resolved, so a symlinked invocation (macOS /tmp, a linked checkout) would not match.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
