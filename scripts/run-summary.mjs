#!/usr/bin/env node
// Lists factory runs, newest first, with their conformance pass/fail/n-a counts.
// Usage: node scripts/run-summary.mjs
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dirs = (path) => {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};

// factory-worker.sh leaves an empty conformance.json when grading fails, so unparseable means ungraded.
const readSummary = (dir) => {
  try {
    const { summary } = JSON.parse(readFileSync(join(dir, "conformance.json"), "utf8"));
    return summary && typeof summary === "object" ? summary : null;
  } catch {
    return null;
  }
};

export function listRuns(home) {
  const root = join(home, "runs");
  const runs = dirs(root).flatMap((factoryId) =>
    dirs(join(root, factoryId)).map((run) => ({ factoryId, run, summary: readSummary(join(root, factoryId, run)) })),
  );
  return runs.sort((a, b) => b.run.localeCompare(a.run) || a.factoryId.localeCompare(b.factoryId));
}

export function formatRun({ factoryId, run, summary }) {
  if (!summary) return `${factoryId} ${run} ungraded`;
  return `${factoryId} ${run} pass=${summary.pass} fail=${summary.fail} n/a=${summary["n/a"]}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const home = process.env.FACTORY_HOME || join(homedir(), ".local/state/factory");
  for (const r of listRuns(home)) console.log(formatRun(r));
}
