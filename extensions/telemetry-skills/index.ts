/**
 * telemetry-skills: report which skills and subagent roles this agent uses, as facts on
 * `pi.events` channel `factory:telemetry`. telemetry-logs and telemetry-metrics ship them.
 *
 * Counted on `tool_result` (it never fires for blocked calls and carries the validated
 * input and isError), so there is no pending-call bookkeeping.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { publishTelemetry, telemetryEnabled } from "../../lib/telemetry.ts";
import {
  buildSkillIndex,
  commandExpanded,
  EMPTY_INDEX,
  matchSkillFile,
  requestedRoles,
  resolveModelPath,
  skillCommandName,
  skillFileOf,
  skillLoadedFact,
  subagentSpawnedFact,
  type RealPath,
  type SkillIndex,
} from "./skills.ts";

export interface TelemetrySkillsOptions {
  /** Home directory for `~` in read paths. Default: os.homedir(). */
  home?: string;
  realpath?: RealPath;
}

const defaultRealpath: RealPath = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
};

export function createTelemetrySkills(options: TelemetrySkillsOptions = {}) {
  return function telemetrySkills(pi: ExtensionAPI): void {
    const home = options.home ?? homedir();
    const realpath = options.realpath ?? defaultRealpath;
    let index: SkillIndex = EMPTY_INDEX;
    let pendingCommand: string | undefined;

    /** Register a handler that can never throw into pi and never returns a value. */
    const on = (name: string, fn: (event: any, ctx: any) => void) => {
      (pi.on as (n: string, h: (e: any, c: any) => void) => void)(name, (event, ctx) => {
        try {
          fn(event, ctx);
        } catch {
          // Telemetry must never break the agent.
        }
      });
    };

    const publishCommand = (name: string) => {
      const ref = index.byName.get(name);
      const file = ref && skillFileOf(ref);
      if (ref && file) publishTelemetry(pi.events, skillLoadedFact({ skill: ref.name, file }, "command"));
    };

    on("before_agent_start", (e) => {
      index = buildSkillIndex(e.systemPromptOptions?.skills ?? [], realpath);
      const name = pendingCommand;
      pendingCommand = undefined;
      if (name && typeof e.prompt === "string" && commandExpanded(e.prompt, name)) publishCommand(name);
    });

    on("input", (e) => {
      const name = skillCommandName(e.text);
      if (!name) return;
      if (e.streamingBehavior) publishCommand(name);
      else pendingCommand = name;
    });

    on("tool_result", (e, ctx) => {
      const ids = { tool_call_id: e.toolCallId, parent_tool_call_id: e.parentToolCallId };
      if (e.toolName === "read" && !e.isError && typeof e.input?.path === "string") {
        const hit = matchSkillFile(index, resolveModelPath(e.input.path, ctx.cwd, home), realpath);
        if (hit) publishTelemetry(pi.events, skillLoadedFact(hit, "read", ids));
      } else if (e.toolName === "subagent") {
        const req = requestedRoles(e.input);
        if (!req) return;
        for (const agent of req.roles) publishTelemetry(pi.events, subagentSpawnedFact(agent, req.mode, !e.isError, ids));
      }
    });
  };
}

export default function telemetrySkills(pi: ExtensionAPI): void {
  if (!telemetryEnabled()) return;
  createTelemetrySkills()(pi);
}
