/**
 * progress-log: append one short line per agent event to `$FACTORY_RUN_DIR/progress.log`, so a worker's
 * terminal can follow the run while it happens. Subagents inherit FACTORY_RUN_DIR and append to the
 * same file, each under its own label.
 *
 *   09:41:52 lead         startright#17 │ tool_end bash ok 793ms
 *   09:41:53 fast/48211   startright#17 │ turn_start 0
 */
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getProcessIdentity, isFactoryLead, type ProcessIdentity } from "../../lib/identity.ts";
import { observeAgentEvents, type LogRecord } from "../telemetry-logs/index.ts";

const LABEL_WIDTH = 12;

/**
 * `lead` for the first agent process in the tree, else `<subagent name>/<pid>`. pi-subagent passes a
 * subagent's role prompt as `--append-system-prompt <tmp>/prompt-<name>.md`; without one it is `sub/<pid>`.
 */
export function agentLabel(lead: boolean, argv: readonly string[], pid: number): string {
  if (lead) return "lead";
  const i = argv.indexOf("--append-system-prompt");
  const name = i >= 0 ? /^prompt-(.+)\.md$/.exec(basename(argv[i + 1] ?? ""))?.[1] : undefined;
  return `${name ?? "sub"}/${pid}`;
}

/** `HH:MM:SS <agent> <owner> │ <msg>`, local time, one line. */
export function progressLine(record: Pick<LogRecord, "_time" | "_msg">, agent: string): string {
  const time = new Date(record._time).toTimeString().slice(0, 8);
  return `${time} ${agent.padEnd(LABEL_WIDTH)} ${record._msg}\n`;
}

export interface ProgressLogOptions {
  file: string;
  agent: string;
  identity?: ProcessIdentity;
}

export function createProgressLog(options: ProgressLogOptions) {
  return function progressLog(pi: ExtensionAPI): void {
    const sink = (r: LogRecord) => {
      try {
        appendFileSync(options.file, progressLine(r, options.agent));
      } catch {
        // Progress is a convenience; never break the agent over it.
      }
    };
    observeAgentEvents(pi, sink, { content: false, identity: options.identity ?? getProcessIdentity() });
  };
}

export default function progressLog(pi: ExtensionAPI): void {
  const dir = process.env.FACTORY_RUN_DIR?.trim();
  if (!dir) return;
  const lead = isFactoryLead(getProcessIdentity().factory_id);
  createProgressLog({ file: join(dir, "progress.log"), agent: agentLabel(lead, process.argv, process.pid) })(pi);
}
