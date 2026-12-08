#!/usr/bin/env node
// Grades one lead transcript (pi session JSONL) against lead-mode's non-negotiables. See docs/telemetry.md.
// Usage: node scripts/lead-conformance.mjs [--pr <n>] [--push] <transcript.jsonl | run-dir>
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { processIdentity } from "../lib/identity.ts";
import { baseUrl, postQuietly, telemetryEnabled } from "../lib/telemetry.ts";
import { importUrl } from "../extensions/telemetry-metrics/index.ts";
import { renderLabels } from "../extensions/telemetry-metrics/registry.ts";
import { insertUrl } from "../extensions/telemetry-logs/index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_FILE = "skills/lead-mode/SKILL.md";
export const R2_MIN_OVERLAP = 0.5;
export const STEM = 5;
export const R8_NEW_STEMS = 6;
export const R8_NEW_STEMS_WITH_TOKEN = 2;
export const NONTRIVIAL_LINES = 20;
export const CROSS_LINES = 50;

/**
 * Every event carries `ok` (the call did not error); only skill and playbook events require it.
 * @typedef {(
 *   | { kind: "skill", name: string, via: "read" | "shell" | "expand", ok: boolean }
 *   | { kind: "playbook", file: string, text: string, ok: boolean }
 *   | { kind: "mutate", tool: "write" | "edit" | "bash", what: string, lines: number, ok: boolean }
 *   | { kind: "pr-checks", ok: boolean }
 *   | { kind: "commit" | "push", dir?: string, ok: boolean }
 *   | { kind: "pr-create", pr?: number, body?: string, dir?: string, ok: boolean }
 *   | { kind: "stat", files: number, lines: number }
 *   | { kind: "subagent", agents: string[], unnamed: number, ok: boolean }
 *   | { kind: "say", text: string }
 * )} Event
 *   `dir` is where a commit, push or pr-create ran: relative to the shell's start dir, or absolute; undefined when a `cd` target is unknowable.
 * @typedef {{ sessionId: string, cwd?: string, factoryId?: string, run?: string, endedAt: string, events: Event[] }} Trace
 * @typedef {{ result: "pass" | "fail" | "n/a", reason: string, missing?: ("how" | "architect")[] }} Verdict
 * @typedef {{ id: string, name: string, description: string, quote: string, check: (t: Trace, c: Ctx) => Verdict, due?: (e: Event) => boolean }} Rule
 *   `due` matches the pending event by which the rule must already pass; extensions/lead-gate checks it then.
 * @typedef {{ root: string, skillLines: string[], principles: { name: string, slug: string, line: string }[], agents: Set<string>, prBody?: string, prBodyGap?: string, prSize?: { files: number, lines: number } }} Ctx
 */

// ---- parse boundary: the only code that sees raw JSON ----

/** @returns {Trace} */
export function parseTranscript(text) {
  const lines = text.split("\n").filter((l) => l.trim());
  const entries = [];
  lines.forEach((line, i) => {
    try {
      const entry = JSON.parse(line);
      if (!entry || typeof entry !== "object") throw new Error("not an object");
      entries.push(entry);
    } catch (err) {
      if (i < lines.length - 1) throw new Error(`transcript line ${i + 1} is not valid: ${err.message}`);
      console.error(`lead-conformance: dropped the truncated last line (${i + 1})`);
    }
  });
  return traceOf(entries);
}

/** @returns {Trace} from parsed session entries, header first: a transcript's lines or a live session's header and branch. */
export function traceOf(entries) {
  const header = entries[0];
  if (header?.type !== "session") throw new Error("not a pi session transcript (no session header)");
  const byId = new Map(entries.filter((e) => e.id).map((e) => [e.id, e]));
  const path = [];
  for (let e = entries.at(-1); e && path.length <= entries.length; e = byId.get(e.parentId)) path.unshift(e);
  const results = new Map();
  for (const e of path) if (e.message?.role === "toolResult") results.set(e.message.toolCallId, e.message);
  const events = [];
  for (const { message: m } of path) {
    if (m?.role === "user") {
      for (const x of textOf(m.content).matchAll(/<skill name="([^"]+)"/g)) events.push({ kind: "skill", name: x[1], via: "expand", ok: true });
    } else if (m?.role === "assistant" && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === "text") events.push({ kind: "say", text: b.text });
        else if (b.type === "toolCall") events.push(...callEvents(b, results.get(b.id)));
      }
    }
  }
  const named = /^([^/]+)\/(.+)$/.exec(entries.findLast((e) => e.type === "session_info")?.name ?? "");
  return {
    sessionId: header.id,
    cwd: header.cwd,
    factoryId: named?.[1],
    run: named?.[2],
    endedAt: path.at(-1).timestamp ?? header.timestamp,
    events,
  };
}

function textOf(content) {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter((b) => b.type === "text").map((b) => b.text).join("\n") : "";
}

export const lineCount = (s) => (typeof s === "string" && s ? s.replace(/\n$/, "").split("\n").length : 0);

function leaves(value) {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(leaves) : [];
}

/** @returns {Event[]} */
export function callEvents({ name, arguments: args = {} }, res) {
  const ok = !!res && !res.isError;
  const out = textOf(res?.content);
  if (name === "read") return loadEvent(args.path, out, ok, "read");
  if (name === "write") return [{ kind: "mutate", tool: "write", what: String(args.path), lines: lineCount(args.content), ok }];
  if (name === "edit") {
    const lines = (args.edits ?? [args]).reduce((n, e) => n + lineCount(e.newText), 0);
    return [{ kind: "mutate", tool: "edit", what: String(args.path), lines, ok }];
  }
  if (name === "bash") return bashEvents(String(args.command ?? ""), out, ok);
  if (name === "subagent") {
    const jobs = [args.tasks, args.chain].find((a) => a?.length) ?? [args];
    const named = jobs.map((j) => j?.agent).filter((a) => typeof a === "string" && a);
    const ran = (res?.details?.results ?? []).map((r) => r.agent).filter((a) => typeof a === "string");
    return [{ kind: "subagent", agents: [...new Set([...named, ...ran])], unnamed: jobs.length - named.length, ok }];
  }
  if (/todo|checklist/i.test(name)) return [{ kind: "say", text: leaves(args).join("\n") }];
  return [];
}

function loadEvent(rawPath, text, ok, via) {
  // The worker prompt has the lead resolve paths against the skill dir, e.g. skills/lead-mode/../how/SKILL.md.
  const path = posix.normalize(rawPath ?? "");
  const skill = /(?:^|\/)skills\/([\w.-]+)\/SKILL\.md$/.exec(path);
  if (skill) return [{ kind: "skill", name: skill[1], via, ok }];
  const play = /(?:^|\/)skills\/lead-mode\/playbooks\/([\w.-]+\.md)$/.exec(path);
  return play ? [{ kind: "playbook", file: play[1], text, ok }] : [];
}

const ENV_PREFIX = /^(?:\w+=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|\S*)\s+)*/;
const READER = /^(?:cat|head|tail|bat|less|more|nl|sed\s+-n)\b/;
const MUTATING = /^(?:sudo\s+)?(?:(?:rm|mv|cp|mkdir|touch|tee|chmod|ln|patch|truncate)\b|sed\s+-\w*i|pnpm\s+(?:install|add|remove|update)\b)/;
const GIT_MUTATING = new Set(["add", "checkout", "switch", "rebase", "merge", "reset", "restore", "stash", "worktree", "cherry-pick", "apply", "am", "clean", "mv", "rm"]);
const GH_MUTATING = new Set(["merge", "edit", "comment", "close", "ready", "review"]);
// A file redirect. `2>&1`, `&>` and anything to /dev/null are not mutations.
const REDIRECT = /(?<![&>\d])\d?>>?(?![&>])\s*([^\s|;&<>]+)/g;

/** One event per command segment, in order, so `git commit && git push && gh pr checks` keeps its sequence. */
export function bashEvents(command, output, ok) {
  const events = [];
  let committed = false;
  let dir = ".";
  // Plain `NAME=value` segments, so `L=/r/skills; cat $L/how/SKILL.md` resolves. Anything else leaves the name unknown.
  const vars = new Map();
  const expand = (s) => s.replace(/\$(?:(\w+)|\{(\w+)\})/g, (all, a, b) => vars.get(a ?? b) ?? all);
  for (const seg of segments(command)) {
    const words = seg.blank.replace(ENV_PREFIX, "");
    const asg = /^(\w+)=(?:"([^"$`\s]*)"|'([^'$`\s]*)'|([^"'$`\s]*))$/.exec(seg.raw);
    if (asg) vars.set(asg[1], asg[2] ?? asg[3] ?? asg[4]);
    else if (/^\w+=/.test(seg.raw)) vars.delete(seg.raw.split("=")[0]);
    const cd = /^cd(?:\s+(.+))?$/.exec(words);
    if (cd) dir = cdTarget(dir, cd[1] && expand(cd[1]));
    const m = /^git((?:\s+-[Cc]\s+\S+)*)\s+([\w-]+)/.exec(words);
    const git = m?.[2];
    const gh = /^gh\s+pr\s+([\w-]+)/.exec(words)?.[1];
    let cwd = dir;
    for (const c of m?.[1].matchAll(/-C\s+(\S+)/g) ?? []) cwd = cdTarget(cwd, expand(c[1]));
    if (git === "commit") {
      events.push({ kind: "commit", dir: cwd, ok });
      committed = true;
    } else if (git === "push") events.push({ kind: "push", dir: cwd, ok });
    else if (gh === "create") {
      const pr = [...output.matchAll(/\/pull\/(\d+)/g)].at(-1)?.[1];
      // From the raw command, not the segment: the body may sit in a heredoc.
      const body = /--body(?:\s+|=)(["'])([\s\S]*?)\1/.exec(command)?.[2];
      events.push({ kind: "pr-create", pr: pr && Number(pr), body, dir: cwd, ok });
    } else if (gh === "checks") events.push({ kind: "pr-checks", ok });
    else if (GIT_MUTATING.has(git) || GH_MUTATING.has(gh) || MUTATING.test(words) || [...words.matchAll(REDIRECT)].some((m) => m[1] !== "/dev/null")) {
      events.push({ kind: "mutate", tool: "bash", what: seg.raw, lines: 0, ok });
    } else if (READER.test(words)) {
      for (const tok of seg.raw.split(/\s+/)) {
        const path = expand(tok).replace(/^["']|["']$/g, "");
        // After a `cd` to an unknowable dir a relative path is read as written, as before dirs were tracked.
        events.push(...loadEvent(dir === undefined || dir === "." || path.startsWith("/") ? path : posix.join(dir, path), output, ok, "shell"));
      }
    }
  }
  if (committed) {
    for (const m of output.matchAll(/(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/g)) {
      events.push({ kind: "stat", files: Number(m[1]), lines: Number(m[2] ?? 0) + Number(m[3] ?? 0) });
    }
  }
  return events;
}

/** The dir after `cd target`, or undefined when the target (or the dir it is relative to) is not a plain path. */
function cdTarget(dir, target) {
  if (dir === undefined || !target || /["'`$\\~*?\s]|^-/.test(target)) return undefined;
  return target.startsWith("/") ? posix.normalize(target) : posix.join(dir, target);
}

/** Drops heredoc bodies and blanks quoted text before splitting on && || ; | newline, so text inside quotes never matches. */
function segments(command) {
  const text = command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "<<$2$3");
  let blank = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') {
        blank += i + 1 < text.length ? "  " : " ";
        i++;
      } else if (c === quote) {
        quote = "";
        blank += c;
      } else blank += " ";
    } else if (c === "\\") {
      blank += c + (text[++i] ?? "");
    } else {
      if (c === "'" || c === '"') quote = c;
      blank += c;
    }
  }
  const out = [];
  let from = 0;
  for (const m of [...blank.matchAll(/&&|\|\||[;|\n]/g), { index: blank.length, 0: "" }]) {
    out.push({ raw: text.slice(from, m.index).trim(), blank: blank.slice(from, m.index).trim() });
    from = m.index + m[0].length;
  }
  return out.filter((s) => s.blank);
}

export function resolveTranscript(arg) {
  const p = resolve(arg);
  if (!statSync(p).isDirectory()) return p;
  const found = readdirSync(p).filter((f) => f.endsWith(".jsonl"));
  if (found.length !== 1) throw new Error(`expected exactly one *.jsonl in ${p}, found ${found.length}`);
  return join(p, found[0]);
}

// ---- context: facts read from the repo at grade time ----

/** @returns {Ctx} */
export function loadContext(root = ROOT) {
  const skillLines = readFileSync(join(root, SKILL_FILE), "utf8").split("\n");
  const start = skillLines.indexOf("## Principles");
  const principles = [];
  for (const line of start < 0 ? [] : skillLines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    const m = /^- \*\*(.+?)\*\* \(\*\*(.+?)\*\*\)/.exec(line);
    if (m) principles.push({ name: m[1], slug: m[2], line });
  }
  if (!principles.length) throw new Error(`no principles found under "## Principles" in ${SKILL_FILE}`);
  const agents = readdirSync(join(root, "agents"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => /^name:\s*["']?([^"'\s]+)/m.exec(readFileSync(join(root, "agents", f), "utf8"))?.[1])
    .filter(Boolean);
  return { root, skillLines, principles, agents: new Set(agents) };
}

export function sourceRef(rule, ctx) {
  const i = ctx.skillLines.findIndex((l) => l.includes(rule.quote));
  return i < 0 ? `${SKILL_FILE} (quote not found)` : `${SKILL_FILE}:${i + 1}`;
}

function ghPr(n, cwd) {
  const args = ["pr", "view", String(n), "--json", "body,additions,deletions,changedFiles"];
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", timeout: 10_000, cwd: cwd && existsSync(cwd) ? cwd : undefined, stdio: ["ignore", "pipe", "ignore"] }));
}

// ---- rules: one table of small pure checks ----

const pass = (reason) => ({ result: "pass", reason });
const fail = (reason) => ({ result: "fail", reason });
const na = (reason) => ({ result: "n/a", reason });
const at = (t, pred) => {
  const i = t.events.findIndex(pred);
  return i < 0 ? Infinity : i;
};
const loaded = (name) => (e) => e.kind === "skill" && e.ok && e.name === name;
const isMutation = (e) => e.kind === "mutate" || e.kind === "commit" || e.kind === "push" || e.kind === "pr-create";
// A `gh pr create` the gate blocked comes back as an error result; that PR was never opened.
const isPrOpened = (e) => e.kind === "pr-create" && e.ok;
export const isShip = (e) => e.kind === "commit" || e.kind === "push" || e.kind === "pr-create";
// A commit the gate blocked comes back as an error result and did not ship.
export const isShipped = (e) => isShip(e) && e.ok;
const isChecks = (e) => e.kind === "pr-checks" || (e.kind === "subagent" && e.agents.includes("ci-watcher"));
const isCommit = (e) => e.kind === "commit" && e.ok;
const norm = (s) => s.toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ").trim();
const STOP = new Set(["with", "your", "using", "that", "this", "into", "over", "their", "them", "each", "when", "than", "then", "also", "only", "does", "have", "like", "such", "some"]);
const stems = (s) => [...new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)).map((w) => w.slice(0, STEM)))];

/** Numbered steps of a playbook. Anchors (code and bold spans) and words come from the first sentence minus parenthesized text. */
export function stepsOf(markdown) {
  return [...markdown.matchAll(/^(\d+)\.\s+(.+)$/gm)].map(([, n, line]) => {
    const key = /^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
    const anchors = [...key.replace(/\([^)]*\)/g, "").matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)].map((m) => norm(m[1] ?? m[2]));
    return { n: Number(n), line, key, anchors, words: stems(key.replace(/\([^)]*\)/g, "").replace(/[`*]/g, "")) };
  });
}

/** Checklist lines in assistant text, each with its more-indented continuation. `n` is the item's own number, if any. */
export function checklistItems(text) {
  const lines = text.split("\n");
  const items = [];
  lines.forEach((line, i) => {
    const m = /^(\s*)(?:[-*]\s*(?:\[[ xX]\]\s*)?)?[A-Za-z]?(\d+)[a-z]?[.)]\s/.exec(line) ?? /^(\s*)[-*]\s*\[[ xX]\]/.exec(line);
    if (!m) return;
    const body = [line];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() && lines[j].match(/^\s*/)[0].length <= m[1].length) break;
      body.push(lines[j]);
    }
    items.push({ n: m[2] ? Number(m[2]) : undefined, text: body.join("\n") });
  });
  return items;
}

export function coveredSteps(steps, text) {
  const items = checklistItems(text);
  const has = (s, it) => {
    if (it.n === s.n && /(?:skip|skipped|n\/a):\s*(?!<reason>)\S/i.test(it.text)) return true;
    const t = norm(it.text);
    const have = new Set(stems(it.text));
    const overlap = s.words.length ? s.words.filter((w) => have.has(w)).length / s.words.length : 1;
    return s.anchors.every((a) => t.includes(a)) && overlap >= R2_MIN_OVERLAP;
  };
  const missing = steps.filter((s) => !items.some((it) => has(s, it)));
  return { covered: steps.filter((s) => !missing.includes(s)).map((s) => s.n), missing };
}

/** The first playbook read (opening-a-pr.md is run from inside one), its steps, and those missing from the checklist written after the read. */
export function playbookGap(t, ctx) {
  const i = t.events.findIndex((e) => e.kind === "playbook" && e.ok && e.file !== "opening-a-pr.md");
  if (i < 0) return undefined;
  const file = t.events[i].file;
  let steps = stepsOf(t.events[i].text);
  if (!steps.length) steps = stepsOf(readFileSync(join(ctx.root, "skills/lead-mode/playbooks", file), "utf8"));
  const text = t.events.slice(i).flatMap((e) => (e.kind === "say" ? [e.text] : [])).join("\n");
  return { file, steps, ...coveredSteps(steps, text) };
}

/** Files and lines the lead changed, "unknown" when it committed without a stat line, undefined when it changed nothing. */
export function changeSize(t) {
  const edits = t.events.filter((e) => e.kind === "mutate" && e.tool !== "bash");
  const stats = t.events.filter((e) => e.kind === "stat");
  const committed = t.events.some(isCommit);
  if (!edits.length && !committed) return undefined;
  if (committed && !stats.length) return "unknown";
  return {
    files: Math.max(0, ...stats.map((s) => s.files), new Set(edits.map((e) => e.what)).size),
    lines: Math.max(stats.reduce((n, s) => n + s.lines, 0), edits.reduce((n, e) => n + e.lines, 0)),
  };
}

const CONCRETE = /`[^`]+`|\b[\w.-]+\/[\w.-]+|\b\w+\.(?:ts|tsx|js|mjs|cjs|md|json|jsonl|sh|ya?ml|py|rs|go)\b|\d/;

/**
 * Principles the body names, each marked tied when a block that names it (a line plus its indented continuation,
 * e.g. one list item) adds R8_NEW_STEMS stems, or R8_NEW_STEMS_WITH_TOKEN and a concrete token, beyond the
 * principle's own line in SKILL.md and every principle's name and slug.
 */
export function citations(body, principles) {
  const blocks = body.replace(/\*\*|__/g, "").split(/\n(?![ \t]{2,}\S)/).filter((b) => b.trim());
  const names = principles.flatMap((p) => stems(`${p.name} ${p.slug}`));
  return principles.flatMap((p) => {
    const aliases = [p.name, p.slug, p.slug.replace(/^principle-/, "")].map(norm);
    const hits = blocks.filter((b) => aliases.some((a) => norm(b).includes(a)));
    const known = new Set([...names, ...stems(p.line)]);
    const tied = (block) => {
      const n = stems(block).filter((w) => !known.has(w)).length;
      return n >= R8_NEW_STEMS || (n >= R8_NEW_STEMS_WITH_TOKEN && CONCRETE.test(block));
    };
    return hits.length ? [{ name: p.name, tied: hits.some(tied) }] : [];
  });
}

/** @type {Rule[]} */
export const RULES = [
  {
    id: "R1",
    name: "lead-first",
    description: "lead-mode is loaded before the first mutating step",
    quote: "Start every multi-step task with a todolist whose first item is to read the Principles section",
    check(t) {
      const m = at(t, isMutation);
      if (m === Infinity) return na("nothing in the transcript mutated anything");
      const l = at(t, loaded("lead-mode"));
      if (l < m) return pass("lead-mode was loaded before the first mutation");
      return fail(l === Infinity ? "lead-mode was never loaded" : `lead-mode was loaded after the first mutation (${t.events[m].what ?? t.events[m].kind})`);
    },
  },
  {
    id: "R2",
    name: "playbook-copied",
    description: "every step of the matched playbook appears in the checklist",
    quote: "Your first todolist actions are the matched playbook's steps, copied in verbatim",
    // Plain bash (`git worktree add`, `pnpm install`) stays free so setup can come before the playbook.
    due: (e) => (e.kind === "mutate" && e.tool !== "bash") || e.kind === "subagent" || isShip(e),
    check(t, ctx) {
      const gap = playbookGap(t, ctx);
      if (!gap) return na("no playbook was read");
      const { file, steps, missing } = gap;
      if (!steps.length) return na(`${file} has no numbered steps`);
      if (!missing.length) return pass(`all ${steps.length} steps of ${file} are in the checklist`);
      return fail(`${file} ${missing.map((s) => `step ${s.n} (${s.anchors.join(" + ") || s.key.slice(0, 40)})`).join(", ")} not in the checklist`);
    },
  },
  {
    id: "R3",
    name: "how-architect",
    description: "nontrivial changes load how and, across a function boundary, architect before shipping",
    quote: "Code crossing a function boundary → the **architect** skill",
    due: isShip,
    check(t, ctx) {
      const size = ctx.prSize ?? changeSize(t);
      if (!size) return na("the lead committed and edited nothing");
      if (size === "unknown") return na("size unknown: the commits printed no stat line and no PR size was available");
      const label = `${size.files} files, ${size.lines} lines`;
      if (size.lines < NONTRIVIAL_LINES && size.files < 2) return na(`${label} is below the nontrivial threshold`);
      const crosses = size.lines >= CROSS_LINES || size.files >= 2;
      const ship = at(t, isShipped);
      const missing = [];
      if (!(at(t, loaded("how")) < ship)) missing.push("how");
      const skipped = t.events.some((e) => e.kind === "say" && /architect skipped:\s*\S/i.test(e.text));
      if (crosses && !skipped && !(at(t, loaded("architect")) < ship)) missing.push("architect");
      return missing.length ? { ...fail(`${label}; ${missing.join(" and ")} not loaded before shipping`), missing } : pass(`${label}; required skills loaded before shipping`);
    },
  },
  {
    id: "R4",
    name: "deslop-before-commit",
    description: "deslop is loaded before the first commit",
    quote: "Before commit → the `deslop` skill",
    check(t) {
      const c = at(t, isCommit);
      if (c === Infinity) return na("the lead made no commit");
      return at(t, loaded("deslop")) < c ? pass("deslop was loaded before the first commit") : fail("no deslop load before the first commit");
    },
  },
  {
    id: "R5",
    name: "unslop-on-prose",
    description: "unslop is loaded before the PR is opened",
    quote: "Any prose surface → the **unslop** skill",
    due: (e) => e.kind === "pr-create",
    check(t) {
      const p = at(t, isPrOpened);
      if (p === Infinity) return na("no PR was opened");
      return at(t, loaded("unslop")) < p ? pass("unslop was loaded before the PR was opened") : fail("no unslop load before the PR was opened");
    },
  },
  {
    id: "R6",
    name: "loop-on-ci",
    description: "CI is checked after the PR is opened and after the last push",
    quote: "After opening a PR → the **loop-on-ci** skill",
    check(t) {
      const created = at(t, isPrOpened);
      if (created === Infinity) return na("no PR was opened");
      const bound = Math.max(created, t.events.findLastIndex((e) => e.kind === "push"));
      const last = t.events.findLastIndex(isChecks);
      if (last > bound) return pass("CI was checked after the last push");
      return fail(last < 0 ? "CI was never checked after opening the PR" : "a push came after the last CI check");
    },
  },
  {
    id: "R7",
    name: "subagent-roles",
    description: "work is delegated to subagents named in agents/*.md",
    quote: '**Use `subagent_type: "lead-agent"` for any subagent you spawn inside a playbook step**',
    check(t, ctx) {
      const subs = t.events.filter((e) => e.kind === "subagent");
      if (!subs.length) {
        const changed = t.events.some((e) => isCommit(e) || (e.kind === "mutate" && e.tool !== "bash") || e.kind === "pr-create");
        return changed ? fail("no subagent was spawned") : na("no subagent, commit, file edit or PR");
      }
      const used = [...new Set(subs.flatMap((e) => e.agents))];
      const unknown = used.filter((a) => !ctx.agents.has(a));
      const unnamed = subs.reduce((n, e) => n + e.unnamed, 0);
      const list = used.join(", ") || "none";
      if (unknown.length) return fail(`unknown agent ${unknown.join(", ")} (used ${list})`);
      return unnamed ? fail(`${unnamed} subagent call(s) named no agent (used ${list})`) : pass(`agents used ${list}`);
    },
  },
  {
    id: "R8",
    name: "principles-cited",
    description: "the PR body names principles and the decision each one changed",
    quote: "In your reply, name each principle that shaped a decision and the specific choice it changed",
    check(t, ctx) {
      if (ctx.prBody === undefined) return na(ctx.prBodyGap ?? "no PR body");
      const cited = citations(ctx.prBody, ctx.principles);
      if (!cited.length) return fail("the PR body names no principle");
      const loose = cited.filter((c) => !c.tied);
      return loose.length ? fail(`cited without a decision: ${loose.map((c) => c.name).join(", ")}`) : pass(`${cited.length} principle(s) cited and tied to a decision`);
    },
  },
];

export function evaluate(trace, ctx, rules = RULES) {
  const results = rules.map((r) => {
    let v;
    try {
      v = r.check(trace, ctx);
    } catch (err) {
      v = fail(`check error: ${err.message}`);
    }
    return { id: r.id, name: r.name, result: v.result, source: sourceRef(r, ctx), reason: v.reason };
  });
  const summary = { pass: 0, fail: 0, "n/a": 0 };
  for (const r of results) summary[r.result]++;
  return { summary, results };
}

// ---- push: reuse the telemetry senders, never throw ----

/** The sample time is the transcript's end, so re-running re-pushes the same samples. */
export async function push(report, env = process.env, post = postQuietly) {
  const none = { metrics: false, logs: false };
  if (!telemetryEnabled(env)) return none;
    const ms = Date.parse(report.ended_at) || Date.now();
    const agent_id = processIdentity(env).agent_id;
    const metrics = report.results
      .map((r) => `factory_lead_conformance${renderLabels({ factory_id: report.factory_id, result: r.result, rule: r.name, run: report.run })} 1 ${ms}\n`)
      .join("");
    const logs = report.results
      .map((r) => {
        const record = {
          _time: new Date(ms).toISOString(),
          _msg: `${r.id} ${r.name} ${r.result}: ${r.reason}`,
          event: "lead_conformance",
          factory_id: report.factory_id,
          agent_id,
          run: report.run,
          session_id: report.session_id,
          rule: r.name,
          rule_id: r.id,
          result: r.result,
          reason: r.reason,
          pr: report.pr ?? undefined,
        };
        return `${JSON.stringify(record)}\n`;
      })
      .join("");
    const [m, l] = await Promise.all([
      post(importUrl(baseUrl(env.FACTORY_VM_URL, "http://127.0.0.1:8428")), metrics, "text/plain"),
      post(insertUrl(baseUrl(env.FACTORY_VLOGS_URL, "http://127.0.0.1:9428")), logs, "application/stream+json"),
    ]);
  return { metrics: m, logs: l };
}

/** Returns the exit code. deps = { env, fetchPr(n, cwd), post, out, err } for tests. */
export async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const out = deps.out ?? ((s) => process.stdout.write(s));
  try {
    const { values, positionals } = parseArgs({ args: argv, options: { pr: { type: "string" }, push: { type: "boolean" } }, allowPositionals: true });
    if (positionals.length !== 1 || (values.pr !== undefined && !/^\d+$/.test(values.pr))) {
      throw new Error("usage: lead-conformance.mjs [--pr <n>] [--push] <transcript.jsonl | run-dir>");
    }
    const file = resolveTranscript(positionals[0]);
    const trace = parseTranscript(readFileSync(file, "utf8"));
    const ctx = loadContext(ROOT);
    const creates = trace.events.filter((e) => e.kind === "pr-create");
    const pr = values.pr ? Number(values.pr) : creates.findLast((e) => e.pr)?.pr;
    if (pr) {
      try {
        const { body, additions, deletions, changedFiles } = await (deps.fetchPr ?? ghPr)(pr, trace.cwd);
        if (typeof body === "string") ctx.prBody = body;
        const isCount = (x) => Number.isInteger(x) && x >= 0;
        if ([additions, deletions, changedFiles].every(isCount)) ctx.prSize = { files: changedFiles, lines: additions + deletions };
      } catch {
        ctx.prBody = undefined;
      }
    }
    ctx.prBody ??= creates.findLast((e) => e.body)?.body;
    ctx.prBodyGap = pr ? `the body of PR #${pr} could not be fetched` : "no PR was opened";
    const report = {
      transcript: file,
      factory_id: trace.factoryId ?? processIdentity(env).factory_id,
      run: trace.run ?? basename(dirname(file)),
      session_id: trace.sessionId,
      ended_at: trace.endedAt,
      pr: pr ?? null,
      ...evaluate(trace, ctx),
    };
    if (values.push) report.pushed = await push(report, env, deps.post);
    out(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  } catch (err) {
    (deps.err ?? console.error)(`lead-conformance: ${err.message}`);
    return 2;
  }
}

// realpath: the worker may call this through a symlinked path (macOS /tmp, a linked checkout); import.meta.url is resolved.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
