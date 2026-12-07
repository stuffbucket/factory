#!/usr/bin/env node
// Classifies a change per docs/risk-policy.md. Pure logic in classify(); main() gathers git inputs.
// Usage: node scripts/risk-check.mjs --base <ref> --head <ref> [--body-file <path>]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const NEEDS_HUMAN_MAX = 300;
export const LOW_SOFT_MAX = 800;
const PI = "@earendil-works/pi-coding-agent";
const GOVERNANCE = [/^\.github\//, /^\.githooks\//, /^docs\/risk-policy\.md$/, /^scripts\/risk-check\./, /(^|\/)CODEOWNERS$/, /ruleset/i];
const SECRET_PATH = /(^|\/)\.env(\.|$)|(^|[/._-])(secrets?|credentials?|tokens?|auth|oauth|keychain)([/._-]|$)|\.(pem|key|p12)$/i;
const SECRET_LINE = /process\.env\.\w*(TOKEN|SECRET|KEY|PASSWORD)|api[_-]?key|authorization|bearer\s|password|secret/i;
const LISTEN_LINE = /\.listen\(|WebSocketServer\(|\bserve\(|0\.0\.0\.0/;
const LOOPBACK = /localhost|127\.0\.0\.1|::1/;
const URL_LINE = /https?:\/\/(\[[^\]]*\]|[^/"'`\s:]+)/g;
const GUARD_PATH = /^extensions\/[^/]*(permission|guard|sandbox|allow|deny)[^/]*\/|(^|\/)\.(pi|claude)\/settings[^/]*\.json$/i;
const CODE = /\.(m|c)?[jt]s$/;
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/;
const TEST = /\.test\.(m|c)?[jt]s$/;

/** Parse `git diff --numstat` output; renames (`a => b`, `x/{a => b}`) yield both paths. */
export function parseNumstat(text) {
  const files = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (!m) continue;
    const added = m[1] === "-" ? 0 : Number(m[1]);
    const deleted = m[2] === "-" ? 0 : Number(m[2]);
    const r = m[3].match(/^(.*?)\{(.*) => (.*)\}(.*)$/) ?? m[3].match(/^()(.*) => (.*)()$/);
    const paths = r ? [r[1] + r[2] + r[4], r[1] + r[3] + r[4]].map((p) => p.replace(/\/\//g, "/")) : [m[3]];
    paths.forEach((path, i) => files.push({ path, added: i ? 0 : added, deleted: i ? 0 : deleted }));
  }
  return files;
}

/** Parse `git diff -U0` output into { path: [added lines] }. */
export function parseAddedLines(text) {
  const out = {};
  let cur = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ ")) cur = line.startsWith("+++ b/") ? line.slice(6) : null;
    else if (cur && line.startsWith("+")) (out[cur] ??= []).push(line.slice(1));
  }
  return out;
}

const section = (body, name) => {
  const m = body.match(new RegExp(`^#{1,6}\\s*${name}\\b[^\\n]*\\n([\\s\\S]*?)(?=^#{1,6}\\s|(?![\\s\\S]))`, "mi"));
  return m ? m[1].trim() : null;
};
const depsChanged = (a = {}, b = {}) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => a[k] !== b[k]);
};

/**
 * @param {{files: {path:string, added:number, deleted:number}[], addedLines?: Record<string,string[]>,
 *   pkgBefore?: object, pkgAfter?: object, body?: string, vendorBase?: string[]}} input
 */
export function classify({ files, addedLines = {}, pkgBefore = {}, pkgAfter = {}, body = "", vendorBase = [] }) {
  const reasons = [];
  const warnings = [];
  const fire = (rule, detail) => reasons.push(`${rule}: ${detail}`);
  for (const { path } of files) {
    if (GOVERNANCE.some((re) => re.test(path))) fire("governance", path);
    if (SECRET_PATH.test(path)) fire("credentials", `path ${path}`);
    if (GUARD_PATH.test(path)) fire("tool-permissions", path);
    const v = path.match(/^vendor\/([^/]+)\/(.+)$/);
    if (v && vendorBase.includes(v[1]) && v[2] !== "UPSTREAM.md") fire("vendor-modified", path);
  }
  for (const [path, lines] of Object.entries(addedLines)) {
    if (!CODE.test(path) || GOVERNANCE.some((re) => re.test(path))) continue; // governance already fires
    for (const raw of lines) {
      const line = raw.trim();
      if (/^(\/\/|\*|\/\*)/.test(line)) continue;
      if (SECRET_LINE.test(line)) fire("credentials", `${path}: ${line.slice(0, 80)}`);
      if (LISTEN_LINE.test(line) && (!LOOPBACK.test(line) || line.includes("0.0.0.0"))) fire("network-listener", `${path}: ${line.slice(0, 80)}`);
      for (const [, host] of line.matchAll(URL_LINE)) if (!LOOPBACK.test(host)) fire("outbound-endpoint", `${path}: ${host}`);
    }
  }
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const changed = depsChanged(pkgBefore[field], pkgAfter[field]);
    if (changed.length) fire("runtime-dependency", `${field}: ${changed.join(", ")}`);
  }
  const pin = (p) => p.dependencies?.[PI] ?? p.devDependencies?.[PI] ?? p.peerDependencies?.[PI];
  if (pin(pkgBefore) !== pin(pkgAfter)) fire("pi-version", `${pin(pkgBefore)} -> ${pin(pkgAfter)}`);
  const text = body.replace(/<!--[\s\S]*?-->/g, "");
  if (/^\s*risk:\s*needs-human\b/im.test(text)) fire("author-marked", "PR body says risk: needs-human");

  const size = files
    .filter(({ path }) => !/^(vendor|skills)\//.test(path) && !LOCKFILE.test(path) && !TEST.test(path))
    .reduce((n, f) => n + f.added + f.deleted, 0);
  const risk = reasons.length ? "needs-human" : "low";
  const sizeViolation = risk === "needs-human" && size > NEEDS_HUMAN_MAX;
  if (risk === "low" && size > LOW_SOFT_MAX) warnings.push(`size ${size} > soft cap ${LOW_SOFT_MAX}; consider splitting`);
  const evidence = section(text, "Evidence");
  const missingEvidence = !evidence;
  for (const s of ["Summary", "Risk"]) if (!section(text, s)) warnings.push(`missing ${s} section`);
  if (risk === "needs-human" && !section(text, "Decision")) warnings.push("needs-human PR is missing a Decision section");
  return { risk, reasons: [...new Set(reasons)], size, sizeViolation, missingEvidence, warnings };
}

export const exitCode = (r) => (r.sizeViolation ? 2 : r.missingEvidence ? 3 : 0);

function main(argv) {
  const arg = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
  const base = arg("base", "origin/main");
  const head = arg("head", "HEAD");
  const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
  const pkg = (ref) => { try { return JSON.parse(git("show", `${ref}:package.json`)); } catch { return {}; } };
  const mergeBase = git("merge-base", base, head).trim();
  const bodyFile = arg("body-file");
  const result = classify({
    files: parseNumstat(git("diff", "--numstat", "--no-renames", `${base}...${head}`)),
    addedLines: parseAddedLines(git("diff", "-U0", "--no-color", "--no-renames", `${base}...${head}`)),
    pkgBefore: pkg(mergeBase),
    pkgAfter: pkg(head),
    body: bodyFile ? readFileSync(bodyFile, "utf8") : (process.env.PR_BODY ?? ""),
    vendorBase: (() => { try { return git("ls-tree", "-d", "--name-only", `${mergeBase}:vendor`).split("\n").filter(Boolean); } catch { return []; } })(),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = exitCode(result);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
