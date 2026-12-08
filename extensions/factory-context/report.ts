/**
 * Pure core of factory-context: turn plain data gathered from pi into a report and its text form.
 * No pi runtime calls, no fs, no process.env. The report holds names, counts, lengths and paths, never contents.
 */
import { parseSkillBlock } from "@earendil-works/pi-coding-agent";
import type { ProcessIdentity } from "../../lib/identity.ts";
import { buildSkillIndex, matchSkillFile, resolveModelPath, type RealPath, type SkillRef } from "../telemetry-skills/skills.ts";

export type Fact<T> = { known: true; value: T } | { known: false; why: string };
export type Mode = "tui" | "rpc" | "json" | "print";

export interface Sighting {
  at: "live" | "last-run" | "probe";
  present: boolean;
  chars: number;
  promptChars: number;
}

export type SwarmClaimState = "lead" | "not-lead" | "no-factory-id" | "not-loaded";

export interface ContextReport {
  schema: 1;
  mode: Mode;
  session: { id?: string; file?: string; cwd: string };
  identity: { factory_id: string; agent_id: string; parent_agent_id?: string; run?: string; issues: Fact<number[]> };
  /** id is "provider/id". */
  model: { id?: string; thinking?: string };
  leadMode: { inContext: boolean; via?: "command" | "read" };
  conventions: Fact<Sighting>;
  skills: { visible: number; hidden: number; hiddenLeadDeps: string[]; missingLeadDeps: string[] };
  /** model undefined means the role inherits the parent's. */
  agents: Fact<{ name: string; model?: string }[]>;
  extensions: { observed: string[]; complete: false };
  /** Package roots pi loaded extensions from, with the settings scope that named them. */
  packages: { root: string; scope: string }[];
  gates: { swarmClaim: Fact<SwarmClaimState>; leadGate: { known: false; why: string } };
}

/** sourceInfo fields copied from pi; origin is "package" or "top-level", scope is "user", "project" or "temporary". */
export interface Provenance {
  origin?: string;
  scope?: string;
  baseDir?: string;
}

/** Plain data gathered by index.ts; tests build it by hand. */
export interface Probe {
  mode: Mode;
  cwd: string;
  home: string;
  pid: number;
  env: { FACTORY_ID?: string; FACTORY_LEAD?: string };
  identity: ProcessIdentity;
  sessionId?: string;
  sessionFile?: string;
  model?: string;
  thinking?: string;
  skills: readonly (SkillRef & { disableModelInvocation: boolean })[];
  /** sessionManager.buildContextEntries(): the entries that are in the LLM context after compaction. */
  contextEntries: readonly unknown[];
  /** pi.getCommands(); path is sourceInfo.path. */
  commands: readonly ({ name: string; source: string; path?: string } & Provenance)[];
  /** pi.getAllTools(); path is sourceInfo.path. */
  tools: readonly ({ name: string; path?: string } & Provenance)[];
  agents: { name: string; model?: string }[] | Error;
  sighting?: Sighting;
  heldIssues: readonly number[];
  realpath: RealPath;
}

export function parseArgs(args: string): { json: boolean; probe: boolean } | { error: string } {
  const out = { json: false, probe: false };
  for (const word of args.split(/\s+/).filter(Boolean)) {
    if (word === "--json") out.json = true;
    else if (word === "--probe") out.probe = true;
    else return { error: `unknown argument ${word}; usage: /factory-context [--json] [--probe]` };
  }
  return out;
}

export function observePrompt(prompt: string, conventions: string, at: Sighting["at"]): Sighting {
  const present = prompt.includes(conventions);
  return { at, present, chars: present ? conventions.length : 0, promptChars: prompt.length };
}

const LEAD_MODE = "lead-mode";

function record(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
}

function userText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const first = content.map(record).find((p) => p?.type === "text");
  return typeof first?.text === "string" ? first.text : undefined;
}

/** Did the model get lead-mode's SKILL.md, by `/skill:lead-mode` or by reading the file? Only live context entries count. */
export function leadModeInContext(
  entries: readonly unknown[],
  skills: readonly SkillRef[],
  cwd: string,
  home: string,
  realpath: RealPath,
): { inContext: boolean; via?: "command" | "read" } {
  const index = buildSkillIndex(skills, realpath);
  const readCalls = new Set<string>();
  const failed = new Set<string>();
  for (const entry of entries) {
    const e = record(entry);
    const message = e?.type === "message" ? record(e.message) : undefined;
    if (!message) continue;
    if (message.role === "user") {
      const text = userText(message.content);
      if (text && parseSkillBlock(text)?.name === LEAD_MODE) return { inContext: true, via: "command" };
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const item of message.content.map(record)) {
        const args = record(item?.arguments);
        if (item?.type !== "toolCall" || item.name !== "read" || typeof item.id !== "string" || typeof args?.path !== "string") continue;
        const hit = matchSkillFile(index, resolveModelPath(args.path, cwd, home), realpath);
        if (hit?.skill === LEAD_MODE && hit.file === "SKILL.md") readCalls.add(item.id);
      }
    } else if (message.role === "toolResult" && message.isError && typeof message.toolCallId === "string") {
      failed.add(message.toolCallId);
    }
  }
  const read = [...readCalls].some((id) => !failed.has(id));
  return read ? { inContext: true, via: "read" } : { inContext: false };
}

/** .../extensions/<x>/index.ts, .../extensions/<x>.ts and .../vendor/<x>/index.ts name <x>; anything else is named by its directory. */
export function extensionName(sourcePath: string): string {
  const parts = sourcePath.split(/[\\/]+/).filter(Boolean);
  const root = Math.max(parts.lastIndexOf("extensions"), parts.lastIndexOf("vendor"));
  if (root >= 0 && root + 1 < parts.length) {
    const next = parts[root + 1]!;
    return root + 2 < parts.length ? next : next.replace(/\.[cm]?[jt]s$/, "");
  }
  return parts.length >= 2 ? parts[parts.length - 2]! : (parts[0] ?? sourcePath);
}

export function swarmClaimState(p: Probe): SwarmClaimState {
  const id = p.env.FACTORY_ID?.trim();
  const registered = p.commands.some((c) => c.name === "swarm-claim");
  const mark = id ? p.env.FACTORY_LEAD === `${id}@${p.pid}` : false;
  if (registered && id && mark) return "lead";
  if (registered && !id) return "no-factory-id";
  if (!registered && id && p.env.FACTORY_LEAD && !mark) return "not-lead";
  return "not-loaded";
}

/** pi's own tools and extensions (`builtin:read`, `builtin:mcp`), not factory's. */
const BUILTIN = "builtin:";

const isLeadDep = (name: string) => name === LEAD_MODE || name === "architect" || name.startsWith("principle-");

const byValue = <T extends string | number>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);

/** The distinct package roots (with scope) that tools and commands came from; top-level sources and rootless ones are ignored. */
export function packageRoots(p: Pick<Probe, "commands" | "tools">): { root: string; scope: string }[] {
  const seen = new Map<string, { root: string; scope: string }>();
  for (const item of [...p.commands, ...p.tools]) {
    if (item.origin !== "package" || !item.baseDir) continue;
    const scope = item.scope ?? "unknown";
    seen.set(`${scope}\0${item.baseDir}`, { root: item.baseDir, scope });
  }
  return [...seen.values()].sort((a, b) => byValue(a.root, b.root) || byValue(a.scope, b.scope));
}

export function buildReport(p: Probe): ContextReport {
  const swarmClaim = swarmClaimState(p);
  const loaded = new Set(p.skills.map((s) => s.name));
  const observed = new Set<string>();
  const ours = (path?: string): path is string => !!path && !path.startsWith(BUILTIN);
  for (const c of p.commands) if (c.source === "extension" && ours(c.path)) observed.add(extensionName(c.path));
  for (const t of p.tools) if (ours(t.path)) observed.add(extensionName(t.path));

  const identity: ContextReport["identity"] = {
    factory_id: p.identity.factory_id,
    agent_id: p.identity.agent_id,
    issues:
      swarmClaim === "lead"
        ? { known: true, value: [...p.heldIssues].sort(byValue) }
        : { known: false, why: "swarm-claim is not lead in this process" },
  };
  if (p.identity.parent_agent_id) identity.parent_agent_id = p.identity.parent_agent_id;
  if (p.identity.run) identity.run = p.identity.run;

  const model: ContextReport["model"] = {};
  if (p.model) model.id = p.model;
  if (p.thinking) model.thinking = p.thinking;

  const session: ContextReport["session"] = { cwd: p.cwd };
  if (p.sessionId) session.id = p.sessionId;
  if (p.sessionFile) session.file = p.sessionFile;

  return {
    schema: 1,
    mode: p.mode,
    session,
    identity,
    model,
    leadMode: leadModeInContext(p.contextEntries, p.skills, p.cwd, p.home, p.realpath),
    conventions: p.sighting
      ? { known: true, value: p.sighting }
      : { known: false, why: "no agent run in this session yet; the conventions are added per run (doctor --context probes one)" },
    skills: {
      visible: p.skills.filter((s) => !s.disableModelInvocation).length,
      hidden: p.skills.filter((s) => s.disableModelInvocation).length,
      hiddenLeadDeps: p.skills.filter((s) => s.disableModelInvocation && isLeadDep(s.name)).map((s) => s.name).sort(byValue),
      missingLeadDeps: [LEAD_MODE, "architect"].filter((n) => !loaded.has(n)),
    },
    agents:
      p.agents instanceof Error
        ? { known: false, why: p.agents.message }
        : { known: true, value: [...p.agents].sort((a, b) => byValue(a.name, b.name)) },
    extensions: { observed: [...observed].sort(byValue), complete: false },
    packages: packageRoots(p),
    gates: {
      swarmClaim: { known: true, value: swarmClaim },
      leadGate: { known: false, why: "lead-gate registers only event handlers; pi cannot show whether it armed" },
    },
  };
}

const unknown = (f: { known: false; why: string }) => `unknown (${f.why})`;
const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");

const PROMPT_OF: Record<Sighting["at"], string> = { live: "the live prompt", "last-run": "the last run's prompt", probe: "the probe's prompt" };

export function formatText(r: ContextReport): string {
  const issues = r.identity.issues.known ? (r.identity.issues.value.map((n) => `#${n}`).join(",") || "none") : unknown(r.identity.issues);
  const identity = [`factory=${r.identity.factory_id}`, `agent=${r.identity.agent_id}`];
  if (r.identity.parent_agent_id) identity.push(`parent=${r.identity.parent_agent_id}`);
  identity.push(`run=${r.identity.run ?? "-"}`, `issues=${issues}`);

  const c = r.conventions;
  const conventions = !c.known
    ? unknown(c)
    : c.value.present
      ? `present, ${c.value.chars} chars of a ${c.value.promptChars}-char prompt (${c.value.at})`
      : `absent from ${PROMPT_OF[c.value.at]} (${c.value.promptChars} chars)`;

  const s = r.skills;
  const principles = s.hiddenLeadDeps.filter((n) => n.startsWith("principle-")).length;
  const hiddenDeps = [...s.hiddenLeadDeps.filter((n) => !n.startsWith("principle-")), ...(principles ? [`principle-* (${principles})`] : [])];
  const g = r.gates;
  const rows: [string, string][] = [
    ["identity", identity.join(" ")],
    ["model", `${r.model.id ?? "unknown"} thinking=${r.model.thinking ?? "-"}`],
    [
      "lead-mode",
      r.leadMode.inContext ? `in context (via ${r.leadMode.via === "command" ? "/skill:lead-mode" : "read of SKILL.md"})` : "not in context",
    ],
    ["conventions", conventions],
    ["skills", `${s.visible} model-visible, ${s.hidden} hidden; hidden lead deps: ${list(hiddenDeps)}; missing: ${list(s.missingLeadDeps)}`],
    [
      "agents",
      r.agents.known ? `${r.agents.value.length} roles: ${list(r.agents.value.map((a) => `${a.name}=${a.model ?? "inherit"}`))}` : unknown(r.agents),
    ],
    ["extensions", `${list(r.extensions.observed)} (only those with commands or tools; handler-only extensions and pi built-ins are not listed)`],
    ["package", r.packages.length ? r.packages.map((k) => `${k.root} (${k.scope})`).join(", ") : "none seen"],
    [
      "gates",
      `swarm-claim: ${g.swarmClaim.known ? g.swarmClaim.value : unknown(g.swarmClaim)}; lead-gate: ${unknown(g.leadGate)}`,
    ],
  ];
  const head = `factory-context  ${r.mode}  session=${r.session.file ?? "ephemeral"}  cwd=${r.session.cwd}`;
  return [head, ...rows.map(([label, value]) => `${label.padEnd(12)} ${value}`)].join("\n");
}
