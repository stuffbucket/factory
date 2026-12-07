import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, exitCode, parseAddedLines, parseNumstat } from "./risk-check.mjs";

const BODY = "## Summary\nx\n## Evidence\n```\nok\n```\n## Risk\nlow\n";
const PKG = { dependencies: { a: "1.0.0" }, devDependencies: { "@earendil-works/pi-coding-agent": "1.7.0" } };
const f = (path, added = 1, deleted = 0) => ({ path, added, deleted });
const run = (over) => classify({ files: [f("extensions/x/index.ts")], pkgBefore: PKG, pkgAfter: PKG, body: BODY, ...over });

const cases = [
  ["plain extension change is low", {}, "low", null],
  ["docs change is low", { files: [f("docs/notes.md")] }, "low", null],
  ["workflow file", { files: [f(".github/workflows/ci.yml")] }, "needs-human", "governance"],
  ["PR template", { files: [f(".github/pull_request_template.md")] }, "needs-human", "governance"],
  ["risk policy", { files: [f("docs/risk-policy.md")] }, "needs-human", "governance"],
  ["risk-check script", { files: [f("scripts/risk-check.mjs")] }, "needs-human", "governance"],
  ["git hooks", { files: [f(".githooks/pre-commit")] }, "needs-human", "governance"],
  ["CODEOWNERS", { files: [f("CODEOWNERS")] }, "needs-human", "governance"],
  ["ruleset json", { files: [f("ops/main-ruleset.json")] }, "needs-human", "governance"],
  ["secrets path", { files: [f("extensions/gw/secrets.ts")] }, "needs-human", "credentials"],
  [".env file", { files: [f(".env.local")] }, "needs-human", "credentials"],
  ["types/env.d.ts is not a secret", { files: [f("types/env.d.ts")] }, "low", null],
  ["token read in code", { addedLines: { "extensions/x/index.ts": ["const t = process.env.GH_TOKEN;"] } }, "needs-human", "credentials"],
  ["listen on all interfaces", { addedLines: { "extensions/x/index.ts": ["server.listen(8080);"] } }, "needs-human", "network-listener"],
  ["listen 0.0.0.0", { addedLines: { "extensions/x/index.ts": ['server.listen(8080, "0.0.0.0");'] } }, "needs-human", "network-listener"],
  ["listen loopback is low", { addedLines: { "extensions/x/index.ts": ['server.listen(0, "127.0.0.1");'] } }, "low", null],
  ["outbound endpoint", { addedLines: { "extensions/x/index.ts": ['await fetch("https://api.example.com/v1");'] } }, "needs-human", "outbound-endpoint"],
  ["loopback endpoint is low", { addedLines: { "extensions/x/index.ts": ['const u = "http://localhost:4141";', 'fetch("http://[::1]:1")'] } }, "low", null],
  ["URL in a comment is low", { addedLines: { "extensions/x/index.ts": ["// see https://example.com"] } }, "low", null],
  ["URL in markdown is low", { addedLines: { "README.md": ["https://example.com"] } }, "low", null],
  ["add runtime dep", { pkgAfter: { ...PKG, dependencies: { a: "1.0.0", b: "2.0.0" } } }, "needs-human", "runtime-dependency"],
  ["bump runtime dep", { pkgAfter: { ...PKG, dependencies: { a: "1.0.1" } } }, "needs-human", "runtime-dependency"],
  ["devDependency change is low", { pkgAfter: { ...PKG, devDependencies: { ...PKG.devDependencies, typescript: "6.0.0" } } }, "low", null],
  ["bump pinned pi", { pkgAfter: { ...PKG, devDependencies: { "@earendil-works/pi-coding-agent": "1.8.0" } } }, "needs-human", "pi-version"],
  ["guard extension", { files: [f("extensions/bash-guard/index.ts")] }, "needs-human", "tool-permissions"],
  ["permission extension", { files: [f("extensions/tool-permissions/policy.ts")] }, "needs-human", "tool-permissions"],
  ["pi settings", { files: [f(".pi/settings.json")] }, "needs-human", "tool-permissions"],
  ["modify vendored file", { files: [f("vendor/pstack/skill.md")], vendorBase: ["pstack"] }, "needs-human", "vendor-modified"],
  ["delete vendored upstream", { files: [f("vendor/pstack/a.md", 0, 40)], vendorBase: ["pstack"] }, "needs-human", "vendor-modified"],
  ["UPSTREAM.md update is low", { files: [f("vendor/pstack/UPSTREAM.md")], vendorBase: ["pstack"] }, "low", null],
  ["new vendored upstream is low", { files: [f("vendor/noodle/a.md", 900)], vendorBase: ["pstack"] }, "low", null],
  ["author marks needs-human", { body: BODY + "risk: needs-human\n" }, "needs-human", "author-marked"],
  ["marker inside HTML comment is ignored", { body: BODY + "<!-- risk: needs-human -->\n" }, "low", null],
];

for (const [name, over, risk, rule] of cases) {
  test(`rule: ${name}`, () => {
    const r = run(over);
    assert.equal(r.risk, risk, JSON.stringify(r.reasons));
    if (rule) assert.ok(r.reasons.some((x) => x.startsWith(`${rule}:`)), JSON.stringify(r.reasons));
    else assert.deepEqual(r.reasons, []);
  });
}

const sizeCases = [
  ["needs-human at 300 is ok", [f(".github/x.yml", 300)], "needs-human", 300, false, 0],
  ["needs-human at 301 violates", [f(".github/x.yml", 200, 101)], "needs-human", 301, true, 2],
  ["vendor, skills, lockfiles, tests excluded", [f(".github/x.yml", 10), f("vendor/n/a", 999), f("skills/s/SKILL.md", 999), f("package-lock.json", 999), f("scripts/a.test.mjs", 999)], "needs-human", 10, false, 0],
  ["low over soft cap warns only", [f("extensions/x/a.ts", 900)], "low", 900, false, 0],
];
for (const [name, files, risk, size, violation, code] of sizeCases) {
  test(`size: ${name}`, () => {
    const r = run({ files });
    assert.deepEqual([r.risk, r.size, r.sizeViolation, exitCode(r)], [risk, size, violation, code]);
    if (size > 800) assert.match(r.warnings.join(), /soft cap/);
  });
}

test("body: missing Evidence exits 3, empty Evidence counts as missing", () => {
  assert.equal(exitCode(run({ body: "## Summary\nx\n## Risk\nlow\n" })), 3);
  assert.equal(exitCode(run({ body: "## Summary\nx\n## Evidence\n<!-- paste -->\n## Risk\nlow\n" })), 3);
  assert.equal(exitCode(run({})), 0);
});

test("body: needs-human without Decision warns", () => {
  assert.match(run({ files: [f(".github/x")] }).warnings.join(), /Decision/);
  assert.doesNotMatch(run({ files: [f(".github/x")], body: BODY + "## Decision\n- ok\n" }).warnings.join(), /Decision/);
});

test("parseNumstat handles binary and renames", () => {
  assert.deepEqual(parseNumstat("3\t1\ta.ts\n-\t-\timg.png\n2\t2\tvendor/{a => b}/x.md\n"), [
    f("a.ts", 3, 1), f("img.png", 0, 0), f("vendor/a/x.md", 2, 2), f("vendor/b/x.md", 0, 0),
  ]);
});

test("parseAddedLines collects + lines per file", () => {
  const diff = "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n--- a/gone.ts\n+++ /dev/null\n";
  assert.deepEqual(parseAddedLines(diff), { "x.ts": ["new"] });
});

test("CLI: end-to-end on a scratch repo", () => {
  const dir = mkdtempSync(join(tmpdir(), "risk-check-"));
  const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "package.json"), JSON.stringify(PKG));
  git("add", "."); git("commit", "-qm", "base");
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "body.md"), BODY);
  git("add", "a.ts"); git("commit", "-qm", "head");
  const script = new URL("./risk-check.mjs", import.meta.url).pathname;
  const out = execFileSync("node", [script, "--base", "main~1", "--head", "main", "--body-file", join(dir, "body.md")], { cwd: dir, encoding: "utf8" });
  assert.deepEqual(JSON.parse(out), { risk: "low", reasons: [], size: 1, sizeViolation: false, missingEvidence: false, warnings: [] });
});
