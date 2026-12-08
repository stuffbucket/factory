/**
 * Stable identity labels attached to every telemetry signal (logs and metrics).
 *
 * Process-level labels are computed once; session-level labels are read from the pi
 * context each time they are needed, because /new, /resume and /fork change them.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Env = Record<string, string | undefined>;

/** Labels fixed for the life of the process. */
export interface ProcessIdentity {
  /** Which factory. Env FACTORY_ID, else `adhoc`. */
  factory_id: string;
  /** This pi process. Env FACTORY_AGENT_ID, else generated once per process. */
  agent_id: string;
  /** The agent that spawned this one. Env FACTORY_PARENT_AGENT_ID. */
  parent_agent_id?: string;
  /** The worker run this process belongs to. Env FACTORY_RUN; absent when pi runs without bin/factory. */
  run?: string;
  /** herdr-core terminal address (HC_TERMINAL_ID) when running under `hc`. */
  herdr_terminal?: string;
  /** herdr-core session (HC_SESSION) when running under `hc`. */
  herdr_session?: string;
}

/** Labels that can change while the process runs. */
export interface SessionIdentity {
  session_id?: string;
  cwd?: string;
  branch?: string;
  model?: string;
}

export type Identity = ProcessIdentity & SessionIdentity;

/** The subset of pi's ExtensionContext identity needs; kept structural so tests can fake it. */
export interface IdentityContext {
  cwd?: string;
  sessionManager?: { getSessionId?: () => string | undefined };
  model?: { provider?: string; id?: string } | undefined;
}

function clean(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

/** The factory_id of a process nobody configured. */
export const ADHOC = "adhoc";

function firstEnv(env: Env, names: string[]): string | undefined {
  for (const name of names) {
    const v = clean(env[name]);
    if (v) return v;
  }
  return undefined;
}

/** herdr-core sets HC_TERMINAL_ID for every program it spawns; HERDR_* are fallbacks. */
const HERDR_TERMINAL_VARS = ["HC_TERMINAL_ID", "HERDR_TERMINAL_ID", "HERDR_TERMINAL"];
const HERDR_SESSION_VARS = ["HC_SESSION", "HERDR_SESSION"];

export function processIdentity(env: Env = process.env): ProcessIdentity {
  const id: ProcessIdentity = {
    factory_id: clean(env.FACTORY_ID) ?? ADHOC,
    agent_id: clean(env.FACTORY_AGENT_ID) ?? generatedAgentId(),
  };
  const parent = clean(env.FACTORY_PARENT_AGENT_ID);
  if (parent) id.parent_agent_id = parent;
  const run = clean(env.FACTORY_RUN);
  if (run) id.run = run;
  const terminal = firstEnv(env, HERDR_TERMINAL_VARS);
  if (terminal) id.herdr_terminal = terminal;
  const session = firstEnv(env, HERDR_SESSION_VARS);
  if (session) id.herdr_session = session;
  return id;
}

let cachedAgentId: string | undefined;
/** One id per process, shared by every extension that asks (survives separate module loads). */
function generatedAgentId(): string {
  const g = globalThis as Record<symbol, unknown>;
  const key = Symbol.for("factory.identity.agent_id");
  cachedAgentId ??= (g[key] as string | undefined) ?? `pi-${process.pid}-${randomBytes(3).toString("hex")}`;
  g[key] = cachedAgentId;
  return cachedAgentId;
}

const PROCESS_IDENTITY = Symbol.for("factory.identity.process");
/**
 * Process identity from process.env, computed once by whichever module instance asks first.
 * pi loads each extension with its own copy of this module, so the snapshot lives on globalThis.
 */
export function getProcessIdentity(): ProcessIdentity {
  const g = globalThis as Record<symbol, unknown>;
  g[PROCESS_IDENTITY] ??= Object.freeze(processIdentity());
  return g[PROCESS_IDENTITY] as ProcessIdentity;
}

/**
 * Make children spawned from now on inherit FACTORY_PARENT_AGENT_ID=self.agent_id and generate their
 * own agent_id. Must run after the snapshot is taken, or this process would lose its configured id;
 * the default `self` guarantees that. Idempotent.
 */
export function publishLineage(env: Env = process.env, self: ProcessIdentity = getProcessIdentity()): void {
  delete env.FACTORY_AGENT_ID;
  Object.assign(env, childAgentEnv(self));
}

/** Env var naming the process that acts for a factory, `<factory_id>@<pid>`. Child processes inherit it. */
const FACTORY_LEAD = "FACTORY_LEAD";

/**
 * True if this process is its factory's lead: the first process in its tree to ask for `factoryId`.
 * It marks `env`, so processes it spawns later (pi-subagent children inherit the environment) see
 * another pid and get false. The same pid asking again (/reload, /new, /resume) gets true.
 */
export function isFactoryLead(factoryId: string, env: Env = process.env, pid = process.pid): boolean {
  const mark = clean(env[FACTORY_LEAD]);
  if (mark?.startsWith(`${factoryId}@`)) return mark === `${factoryId}@${pid}`;
  env[FACTORY_LEAD] = `${factoryId}@${pid}`;
  return true;
}

const branchCache = new Map<string, { branch: string | undefined; at: number }>();

/** Current git branch for `cwd` by reading HEAD directly (no subprocess). Short sha when detached. */
export function gitBranch(cwd: string): string | undefined {
  const hit = branchCache.get(cwd);
  if (hit && Date.now() - hit.at < 30_000) return hit.branch;
  let branch: string | undefined;
  try {
    branch = readBranch(cwd);
  } catch {
    branch = undefined;
  }
  branchCache.set(cwd, { branch, at: Date.now() });
  return branch;
}

function readBranch(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      let gitDir = dotGit;
      if (statSync(dotGit).isFile()) {
        // Worktree or submodule: ".git" is a file containing "gitdir: <path>".
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
        if (!m) return undefined;
        gitDir = resolve(dir, m[1]!.trim());
      }
      const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
      const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
      return ref ? ref[1] : head.slice(0, 12);
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function sessionIdentity(ctx: IdentityContext | undefined): SessionIdentity {
  const out: SessionIdentity = {};
  if (!ctx) return out;
  try {
    const sid = ctx.sessionManager?.getSessionId?.();
    if (sid) out.session_id = sid;
  } catch {
    // Session manager may be torn down during shutdown.
  }
  if (ctx.cwd) {
    out.cwd = ctx.cwd;
    const branch = gitBranch(ctx.cwd);
    if (branch) out.branch = branch;
  }
  const model = modelLabel(ctx.model);
  if (model) out.model = model;
  return out;
}

/** "provider/id" for a pi model object, or undefined. */
export function modelLabel(model: { provider?: string; id?: string } | undefined): string | undefined {
  if (!model?.id) return undefined;
  return model.provider ? `${model.provider}/${model.id}` : model.id;
}

export function identity(ctx: IdentityContext | undefined, base: ProcessIdentity = getProcessIdentity()): Identity {
  return { ...base, ...sessionIdentity(ctx) };
}

/**
 * Environment a spawner should give a child agent so its telemetry links back here.
 * The child generates its own agent_id unless the spawner also sets FACTORY_AGENT_ID.
 */
export function childAgentEnv(base: ProcessIdentity = getProcessIdentity()): Record<string, string> {
  // A child given FACTORY_ID=adhoc would look configured to swarm-claim; it derives `adhoc` itself.
  if (base.factory_id === ADHOC) return { FACTORY_PARENT_AGENT_ID: base.agent_id };
  return { FACTORY_ID: base.factory_id, FACTORY_PARENT_AGENT_ID: base.agent_id };
}
