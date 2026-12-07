/**
 * Pure helpers for telemetry-skills: map a path the model read to the skill it belongs to,
 * and turn `subagent` tool input into role names. Nothing here reads file contents or task text.
 */
import path from "node:path";
import type { TelemetryFact } from "../../lib/telemetry.ts";

export interface SkillRef {
  name: string;
  baseDir: string;
  filePath: string;
}

/** A path relative to a skill root, "/"-separated, never "..", never absolute. Only this module mints it. */
export type SkillRelPath = string & { readonly __brand: "SkillRelPath" };

export interface SkillHit {
  skill: string;
  file: SkillRelPath;
}

export type RealPath = (p: string) => string | undefined;

export interface SkillRoot {
  name: string;
  root: string;
  /** Set when several skills share this root (flat .md skills): only this root-relative file matches. */
  only?: string;
}

export interface SkillIndex {
  /** Longest root first, so nested skill dirs win. */
  roots: readonly SkillRoot[];
  byName: ReadonlyMap<string, SkillRef>;
}

export const EMPTY_INDEX: SkillIndex = { roots: [], byName: new Map() };

function relWithin(root: string, abs: string): string | undefined {
  const rel = path.relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join("/");
}

export function skillFileOf(skill: SkillRef): SkillRelPath | undefined {
  return relWithin(path.resolve(skill.baseDir), path.resolve(skill.filePath)) as SkillRelPath | undefined;
}

export function buildSkillIndex(skills: readonly SkillRef[], realpath: RealPath): SkillIndex {
  const byName = new Map<string, SkillRef>();
  const sharing = new Map<string, number>();
  for (const s of skills) {
    if (!byName.has(s.name)) byName.set(s.name, s);
    const dir = path.resolve(s.baseDir);
    sharing.set(dir, (sharing.get(dir) ?? 0) + 1);
  }
  const roots: SkillRoot[] = [];
  for (const s of skills) {
    const dir = path.resolve(s.baseDir);
    const file = path.resolve(s.filePath);
    const shared = (sharing.get(dir) ?? 0) > 1;
    const real = realpath(dir);
    const forms: [string, string][] = [[dir, file]];
    if (real && real !== dir) forms.push([real, realpath(file) ?? path.join(real, path.relative(dir, file))]);
    for (const [root, rootFile] of forms) {
      const only = shared ? (relWithin(root, rootFile) ?? path.basename(rootFile)) : undefined;
      roots.push(only === undefined ? { name: s.name, root } : { name: s.name, root, only });
    }
  }
  roots.sort((a, b) => b.root.length - a.root.length);
  return { roots, byName };
}

/** What a `read` path means: strip one leading "@", expand "~", resolve against cwd. */
export function resolveModelPath(raw: string, cwd: string, home: string): string {
  let p = raw.startsWith("@") ? raw.slice(1) : raw;
  if (p === "~") p = home;
  else if (p.startsWith("~/")) p = path.join(home, p.slice(2));
  return path.resolve(cwd, p);
}

function matchLexical(index: SkillIndex, abs: string): SkillHit | undefined {
  for (const r of index.roots) {
    const rel = relWithin(r.root, abs);
    if (rel === undefined) continue;
    if (r.only !== undefined && rel !== r.only) continue;
    return { skill: r.name, file: rel as SkillRelPath };
  }
  return undefined;
}

/** Lexical match first, then once more through realpath(abs). undefined means: not a skill file, record nothing. */
export function matchSkillFile(index: SkillIndex, abs: string, realpath: RealPath): SkillHit | undefined {
  if (index.roots.length === 0) return undefined;
  const direct = matchLexical(index, abs);
  if (direct) return direct;
  const real = realpath(abs);
  return real && real !== abs ? matchLexical(index, real) : undefined;
}

/** "/skill:foo args" -> "foo". The name is only ever looked up, never used as a label. */
export function skillCommandName(text: string): string | undefined {
  const m = /^\/skill:(\S+)/.exec(text);
  return m?.[1];
}

/** pi wraps an expanded skill command as `<skill name="x" ...>`; unknown names pass through unexpanded. */
export function commandExpanded(prompt: string, name: string): boolean {
  return prompt.startsWith(`<skill name="${name}"`);
}

export type SpawnMode = "single" | "parallel" | "chain";

const ROLE_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;

function role(name: unknown): string | undefined {
  return typeof name === "string" ? (ROLE_RE.test(name) ? name : "invalid") : undefined;
}

function rolesOf(items: unknown[]): string[] | undefined {
  const out: string[] = [];
  for (const item of items) {
    const r = item && typeof item === "object" ? role((item as { agent?: unknown }).agent) : undefined;
    if (r === undefined) return undefined;
    out.push(r);
  }
  return out;
}

/** Roles a `subagent` call asked for. Reads only `agent`, `tasks[].agent`, `chain[].agent`; never task text or cwd. */
export function requestedRoles(input: unknown): { mode: SpawnMode; roles: string[] } | undefined {
  if (!input || typeof input !== "object") return undefined;
  const { agent, tasks, chain } = input as { agent?: unknown; tasks?: unknown; chain?: unknown };
  const hasTasks = Array.isArray(tasks) && tasks.length > 0;
  const hasChain = Array.isArray(chain) && chain.length > 0;
  const hasSingle = typeof agent === "string" && agent !== "";
  if (Number(hasTasks) + Number(hasChain) + Number(hasSingle) !== 1) return undefined;
  if (hasSingle) return { mode: "single", roles: [role(agent)!] };
  const roles = rolesOf((hasTasks ? tasks : chain) as unknown[]);
  return roles && { mode: hasTasks ? "parallel" : "chain", roles };
}

export function skillLoadedFact(hit: SkillHit, via: "read" | "command", ids: { tool_call_id?: string; parent_tool_call_id?: string } = {}): TelemetryFact {
  const fields: TelemetryFact["fields"] = { skill: hit.skill, file: hit.file, via };
  if (ids.tool_call_id) fields.tool_call_id = ids.tool_call_id;
  if (ids.parent_tool_call_id) fields.parent_tool_call_id = ids.parent_tool_call_id;
  return {
    event: "skill_loaded",
    msg: `skill_loaded ${hit.skill} ${hit.file} ${via}`,
    fields,
    counter: { name: "factory_skill_loads_total", labels: { skill: hit.skill, file: hit.file, via } },
  };
}

export function subagentSpawnedFact(agent: string, mode: SpawnMode, ok: boolean, ids: { tool_call_id: string; parent_tool_call_id?: string }): TelemetryFact {
  const fields: TelemetryFact["fields"] = { agent, mode, ok, tool_call_id: ids.tool_call_id };
  if (ids.parent_tool_call_id) fields.parent_tool_call_id = ids.parent_tool_call_id;
  return {
    event: "subagent_spawned",
    msg: `subagent_spawned ${agent} ${mode}`,
    fields,
    counter: { name: "factory_subagent_spawns_total", labels: { agent } },
  };
}
