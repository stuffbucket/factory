/**
 * factory-context: `/factory-context [--json] [--probe]` reports this session's effective factory
 * context, read from pi at runtime. This file is the only one that touches pi; report.ts is pure.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getProcessIdentity, modelLabel } from "../../lib/identity.ts";
import { discoverAgents } from "../../vendor/pi-subagent/agents.ts";
import { renderConventions } from "../runtime-conventions/index.ts";
import { buildReport, type ContextReport, formatText, observePrompt, parseArgs, type Probe, type Sighting } from "./report.ts";

const realpath = (p: string) => {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
};

type Skills = readonly { name: string; filePath: string }[] | undefined;

/** The exact text runtime-conventions adds for this session, rendered from the same inputs it uses. */
const conventionsFor = (ctx: ExtensionContext, skills: Skills) =>
  renderConventions({
    sessionDir: ctx.sessionManager.getSessionDir(),
    sessionFile: ctx.sessionManager.getSessionFile(),
    leadModeSkill: skills?.find((s) => s.name === "lead-mode")?.filePath,
  }).trim();

function agentsFor(cwd: string): Probe["agents"] {
  try {
    return discoverAgents(cwd, "user").agents.map((a) => (a.model ? { name: a.name, model: a.model } : { name: a.name }));
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/** origin, scope and baseDir from sourceInfo, only those present. */
const provenance = (info: { origin?: string; scope?: string; baseDir?: string } | undefined) => ({
  ...(info?.origin ? { origin: info.origin } : {}),
  ...(info?.scope ? { scope: info.scope } : {}),
  ...(info?.baseDir ? { baseDir: info.baseDir } : {}),
});

export default function factoryContext(pi: ExtensionAPI) {
  let sighting: Sighting | undefined;
  let runSkills: Skills;
  let probing = false;
  const held = new Set<number>();

  // A new, resumed or reloaded session: an earlier run no longer describes it.
  pi.on("session_start", () => {
    sighting = undefined;
  });

  // agent_start's context has no prompt options, so keep the run's skills (runtime-conventions names lead-mode's path from them).
  pi.on("before_agent_start", (event) => {
    runSkills = event.systemPromptOptions?.skills;
  });

  // agent_start comes after every before_agent_start result, so this is the run's effective prompt;
  // pi resets it to the base prompt once the run settles, which is why it is sampled here.
  pi.on("agent_start", (_event, ctx) => {
    try {
      sighting = observePrompt(ctx.getSystemPrompt(), conventionsFor(ctx, runSkills), probing ? "probe" : "last-run");
      if (probing) ctx.abort();
    } catch {
      // Reporting must never break a run.
    }
  });

  for (const name of ["acquired", "renewed"]) pi.events.on(`swarm:lease-${name}`, (d) => track(d, true));
  for (const name of ["released", "lost"]) pi.events.on(`swarm:lease-${name}`, (d) => track(d, false));
  function track(data: unknown, add: boolean) {
    const issue = (data as { issue?: unknown } | undefined)?.issue;
    if (typeof issue !== "number") return;
    if (add) held.add(issue);
    else held.delete(issue);
  }

  function gather(ctx: ExtensionCommandContext, seen: Sighting | undefined): Probe {
    const probe: Probe = {
      mode: ctx.mode,
      cwd: ctx.cwd,
      home: homedir(),
      pid: process.pid,
      env: { FACTORY_ID: process.env.FACTORY_ID, FACTORY_LEAD: process.env.FACTORY_LEAD },
      identity: getProcessIdentity(),
      skills: ctx.getSystemPromptOptions().skills ?? [],
      contextEntries: ctx.sessionManager.buildContextEntries(),
      commands: pi.getCommands().map((c) => ({ name: c.name, source: c.source, path: c.sourceInfo?.path, ...provenance(c.sourceInfo) })),
      tools: pi.getAllTools().map((t) => ({ name: t.name, path: t.sourceInfo?.path, ...provenance(t.sourceInfo) })),
      agents: agentsFor(ctx.cwd),
      heldIssues: [...held],
      realpath,
    };
    const model = modelLabel(ctx.model);
    if (model) probe.model = model;
    const thinking = pi.getThinkingLevel();
    if (thinking) probe.thinking = thinking;
    const sessionId = ctx.sessionManager.getSessionId();
    if (sessionId) probe.sessionId = sessionId;
    const sessionFile = ctx.sessionManager.getSessionFile();
    if (sessionFile) probe.sessionFile = sessionFile;
    if (seen) probe.sighting = seen;
    return probe;
  }

  function emit(ctx: ExtensionCommandContext, out: string, details: { report?: ContextReport; text: string } = { text: out }) {
    if (ctx.mode === "json") {
      pi.sendMessage({ customType: "factory-context", content: "factory-context report", display: false, details });
    } else if (ctx.mode === "print") {
      // stdout is pi's answer channel and notify is a no-op here.
      process.stderr.write(`${out}\n`);
    } else {
      ctx.ui.notify(out, "info");
    }
  }

  pi.registerCommand("factory-context", {
    description: "Report this session's effective factory context (names, counts, lengths; never contents)",
    handler: async (args, ctx) => {
      const opts = parseArgs(args);
      if ("error" in opts) return emit(ctx, opts.error);
      let seen = sighting;
      if (!ctx.isIdle()) seen = observePrompt(ctx.getSystemPrompt(), conventionsFor(ctx, ctx.getSystemPromptOptions().skills), "live");
      if (opts.probe) {
        if (ctx.sessionManager.getSessionFile() || !ctx.isIdle()) return emit(ctx, "--probe needs an ephemeral session (--no-session)");
        probing = true;
        try {
          pi.sendMessage(
            { customType: "factory-context-probe", content: "factory-context probe run (aborted before any model call)", display: false },
            { triggerTurn: true },
          );
          await ctx.waitForIdle();
        } finally {
          probing = false;
        }
        seen = sighting;
      }
      const report = buildReport(gather(ctx, seen));
      const text = formatText(report);
      emit(ctx, opts.json ? JSON.stringify(report, null, 2) : text, { report, text });
    },
  });
}
