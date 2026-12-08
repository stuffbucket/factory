/**
 * lead-gate: block a graded worker lead's tool call until the lead-mode rules due at that call pass.
 * It runs the grader's own rule checks (scripts/lead-conformance.mjs), so the gate and the grade agree.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isFactoryLead } from "../../lib/identity.ts";
import { RULES, callEvents, isShip, isShipped, lineCount, loadContext, playbookGap, traceOf } from "../../scripts/lead-conformance.mjs";

export interface LeadGateOptions {
  env?: NodeJS.ProcessEnv;
  /** Factory checkout holding skills/ and agents/. Default: this repo. */
  root?: string;
  /** One structured log record. Default: a JSON line on stderr. */
  log?: (record: Record<string, unknown>) => void;
  /** Runs git for the R3 size. Default: pi.exec. */
  exec?: Exec;
}

export type Exec = (cmd: string, args: string[], o: { cwd: string; timeout: number }) => Promise<{ stdout: string; code: number }>;

export const GATED_TOOLS = new Set(["write", "edit", "bash", "subagent"]);

const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Files and lines changed in `cwd` against origin/main, untracked files included, as R3 sizes a PR. Undefined if git or a read fails. */
export async function sizeOf(exec: Exec, cwd: string): Promise<{ files: number; lines: number } | undefined> {
  try {
    const o = { cwd, timeout: 5000 };
    const diff = await exec("git", ["diff", "--numstat", "--merge-base", "origin/main"], o);
    const others = await exec("git", ["ls-files", "-z", "--others", "--exclude-standard"], o);
    if (diff.code || others.code) return undefined;
    const rows = diff.stdout.split("\n").filter(Boolean);
    const untracked = others.stdout.split("\0").filter(Boolean);
    let lines = 0;
    for (const row of rows) lines += row.split("\t").slice(0, 2).reduce((n, x) => n + (Number(x) || 0), 0);
    for (const f of untracked) lines += lineCount(readFileSync(join(cwd, f), "utf8"));
    return { files: rows.length + untracked.length, lines };
  } catch {
    // A failed size must not skip the other rules due at this call.
    return undefined;
  }
}

export function leadGate(pi: ExtensionAPI, opts: LeadGateOptions = {}): void {
  const env = opts.env ?? process.env;
  const root = opts.root ?? defaultRoot;
  const exec = opts.exec ?? ((c, a, o) => pi.exec(c, a, o));
  const log = opts.log ?? ((r) => void process.stderr.write(`${JSON.stringify(r)}\n`));
  // Only scripts/factory-worker.sh sets FACTORY_RUN_DIR; subagent children inherit it but are not the lead.
  const id = env.FACTORY_ID?.trim();
  if (!env.FACTORY_RUN_DIR || !id || !isFactoryLead(id, env)) return;
  let grade: ReturnType<typeof loadContext> | undefined;

  const advice = (ruleId: string, trace: ReturnType<typeof traceOf>, c: ReturnType<typeof loadContext>, missing: string[] = []): string => {
    if (ruleId === "R3") {
      const read = (skill: string) => `Read ${join(root, "skills", skill, "SKILL.md")} with the read tool`;
      return [
        missing.includes("how") && `${read("how")} and apply it to this change before committing. A written how skip does not count.`,
        missing.includes("architect") && `${read("architect")}, or record \`architect skipped: <reason>\` with the checklist tool.`,
        "Then run the command again.",
      ].filter(Boolean).join(" ");
    }
    if (ruleId === "R5") return `Read ${join(root, "skills/unslop/SKILL.md")} with the read tool, apply it to the PR body, then run gh pr create again.`;
    if (ruleId !== "R2") return "";
    const gap = playbookGap(trace, c);
    if (!gap) return "";
    return [
      `Call the \`checklist\` tool with these steps of playbooks/${gap.file}, one item each, keeping their numbers. ` +
        "A step you will not do stays as `<n>. skip: <reason>`. " +
        "Text you write between tool calls reaches the transcript only as a summary, so a checklist written as text does not count.",
      ...gap.missing.map((s: { n: number; line: string }) => `${s.n}. ${s.line}`),
    ].join("\n");
  };

  pi.on("tool_call", async (event, ctx) => {
    if (!GATED_TOOLS.has(event.toolName)) return;
    try {
      const pending = callEvents({ name: event.toolName, arguments: event.input }, { isError: false, content: [] });
      const due = RULES.filter((r) => r.due && pending.some(r.due));
      if (!due.length) return;
      const trace = traceOf([ctx.sessionManager.getHeader(), ...ctx.sessionManager.getBranch()]);
      // The pending call is already in the branch, once, unfinished (ok: false).
      const shipped = trace.events.some(isShipped);
      trace.events.push(...pending);
      grade ??= loadContext(root);
      for (const rule of due) {
        let c = grade;
        if (rule.id === "R3") {
          // R3 grades how against the first successful ship; once one happened, a block could never be satisfied.
          const dir = (pending.find(isShip) as { dir?: string } | undefined)?.dir;
          if (shipped || dir === undefined) continue;
          const size = await sizeOf(exec, resolve(ctx.cwd, dir));
          if (!size) continue;
          c = { ...grade, prSize: size };
        }
        const v = rule.check(trace, c);
        if (v.result !== "fail") continue;
        const reason = `lead-gate: ${rule.id} ${rule.name}: ${v.reason}. ${advice(rule.id, trace, c, v.missing)}`.trim();
        log({ _msg: "lead.gate.block", _time: new Date().toISOString(), rule: rule.name, rule_id: rule.id, tool: event.toolName, reason });
        return { block: true, reason };
      }
    } catch (err) {
      // Fail open: a gate bug must not stop the worker, and the grader still grades the run.
      log({ _msg: "lead.gate.error", _time: new Date().toISOString(), tool: event.toolName, error: (err as Error).message });
    }
  });
}

export default function (pi: ExtensionAPI): void {
  leadGate(pi);
}
