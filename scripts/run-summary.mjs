#!/usr/bin/env node
/** Lists worker runs under $FACTORY_HOME/runs, newest first, with each run's conformance pass/fail/n/a counts. */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { factoryHome } from "./launcher.mjs";

function dirs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function readSummary(file) {
  try {
    const { summary } = JSON.parse(readFileSync(file, "utf8"));
    return summary && typeof summary === "object" && !Array.isArray(summary) ? summary : null;
  } catch {
    return null;
  }
}

export function listRuns(home) {
  const root = join(home, "runs");
  const runs = dirs(root).flatMap((factoryId) =>
    dirs(join(root, factoryId)).map((run) => ({
      factoryId,
      run,
      summary: readSummary(join(root, factoryId, run, "conformance.json")),
    })),
  );
  return runs.sort((a, b) => cmp(b.run, a.run) || cmp(a.factoryId, b.factoryId));
}

export function formatRun({ factoryId, run, summary }) {
  if (!summary) return `${factoryId} ${run} ungraded`;
  return `${factoryId} ${run} pass=${summary.pass} fail=${summary.fail} n/a=${summary["n/a"]}`;
}

// realpath: the worker may call this through a symlinked path (macOS /tmp, a linked checkout); import.meta.url is resolved.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const lines = listRuns(factoryHome()).map(formatRun);
  if (lines.length) process.stdout.write(`${lines.join("\n")}\n`);
}
