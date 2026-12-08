/**
 * lead-gate: block a graded worker lead's tool call until the lead-mode rules due at that call pass.
 * It runs the grader's own rule checks (scripts/lead-conformance.mjs), so the gate and the grade agree.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isFactoryLead } from "../../lib/identity.ts";
import { RULES, callEvents, loadContext, playbookGap, traceOf } from "../../scripts/lead-conformance.mjs";

export interface LeadGateOptions {
  env?: NodeJS.ProcessEnv;
  /** Factory checkout holding skills/ and agents/. Default: this repo. */
  root?: string;
  /** One structured log record. Default: a JSON line on stderr. */
  log?: (record: Record<string, unknown>) => void;
}

export const GATED_TOOLS = new Set(["write", "edit", "bash", "subagent"]);

const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function leadGate(pi: ExtensionAPI, opts: LeadGateOptions = {}): void {
  const env = opts.env ?? process.env;
  const root = opts.root ?? defaultRoot;
  const log = opts.log ?? ((r) => void process.stderr.write(`${JSON.stringify(r)}\n`));
  // Only scripts/factory-worker.sh sets FACTORY_RUN_DIR; subagent children inherit it but are not the lead.
  const id = env.FACTORY_ID?.trim();
  if (!env.FACTORY_RUN_DIR || !id || !isFactoryLead(id, env)) return;
  let grade: ReturnType<typeof loadContext> | undefined;

  const advice = (ruleId: string, trace: ReturnType<typeof traceOf>, c: ReturnType<typeof loadContext>): string => {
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

  pi.on("tool_call", (event, ctx) => {
    if (!GATED_TOOLS.has(event.toolName)) return;
    try {
      const pending = callEvents({ name: event.toolName, arguments: event.input }, { isError: false, content: [] });
      const due = RULES.filter((r) => r.due && pending.some(r.due));
      if (!due.length) return;
      const trace = traceOf([ctx.sessionManager.getHeader(), ...ctx.sessionManager.getBranch()]);
      trace.events.push(...pending);
      grade ??= loadContext(root);
      for (const rule of due) {
        const v = rule.check(trace, grade);
        if (v.result !== "fail") continue;
        const reason = `lead-gate: ${rule.id} ${rule.name}: ${v.reason}. ${advice(rule.id, trace, grade)}`.trim();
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
