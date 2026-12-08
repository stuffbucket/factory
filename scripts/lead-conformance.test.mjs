import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureServer, deadUrl } from "../lib/testing.ts";
import { RULES, bashEvents, changeSize, checklistItems, citations, coveredSteps, evaluate, loadContext, main, parseTranscript, push, sourceRef, stepsOf } from "./lead-conformance.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const fixture = (name) => join(here, "fixtures/lead-conformance", `${name}.jsonl`);
const ctx = loadContext(root);
const FEATURE = readFileSync(join(root, "skills/lead-mode/playbooks/feature.md"), "utf8");

// Steps are ["user", text] | ["say", text] | ["call", name, args, result, extra].
// Returns the JSONL lines and the last id, so a test can fork the tree.
function build(steps, { name = "f1/20261207T000000Z-1" } = {}) {
  let n = 0;
  let parent = "h0";
  const lines = [{ type: "session", version: 3, id: "h0", timestamp: "2026-12-07T00:00:00.000Z", cwd: "/work/factory" }];
  const add = (type, extra) => {
    const id = `e${++n}`;
    lines.push({ type, id, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 7, 0, 0, n)).toISOString(), ...extra });
    parent = id;
  };
  if (name) add("session_info", { name });
  steps.forEach(([kind, ...rest], i) => {
    if (kind === "user") add("message", { message: { role: "user", content: rest[0] } });
    else if (kind === "system") add("message", { message: { role: "system", content: rest[0] } });
    else if (kind === "say") add("message", { message: { role: "assistant", content: [{ type: "text", text: rest[0] }] } });
    else {
      const [toolName, args, result = "", extra = {}] = rest;
      add("message", { message: { role: "assistant", content: [{ type: "toolCall", id: `c${i}`, name: toolName, arguments: args }] } });
      add("message", { message: { role: "toolResult", toolCallId: `c${i}`, toolName, content: [{ type: "text", text: result }], isError: false, ...extra } });
    }
  });
  return { lines, last: parent };
}
const jsonl = (lines) => `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
const trace = (steps, opts) => parseTranscript(jsonl(build(steps, opts).lines));

const read = (path, text = "", isError = false) => ["call", "read", { path }, text, { isError }];
const skill = (name, isError = false) => read(`skills/${name}/SKILL.md`, "", isError);
const sh = (command, out = "") => ["call", "bash", { command }, out];
const say = (text) => ["say", text];
const edit = (path, newText = "x") => ["call", "edit", { path, edits: [{ oldText: "a", newText }] }, "ok"];
const sub = (args) => ["call", "subagent", args, "done"];
const BLOCKED_PR = ["call", "bash", { command: "gh pr create --title t" }, 'a pull request for branch "x" already exists', { isError: true }];
const BLOCKED_COMMIT = ["call", "bash", { command: "git commit -m x" }, "pre-commit hook rejected the commit", { isError: true }];
// Exits 8 only because the trailing `gh pr checks` sees a pending check; the commit, push and PR all went through.
const PENDING = "check\tpending\t0\texample/factory/actions/runs/1\t\n\nCommand exited with code 8";
const SHIP_THEN_PENDING = ["call", "bash", { command: 'git commit -qm x && git push -q && gh pr create --title t --body "b" && gh pr checks 9' }, `example/factory/pull/9\n${PENDING}`, { isError: true }];
const QUIET_SHIP_THEN_PENDING = ["call", "bash", { command: "git commit -qm x && git push -q && gh pr checks 9" }, PENDING, { isError: true }];
const STAT = (files, ins, del = 0) => `[b 1a2b3c4] msg\n ${files} file${files > 1 ? "s" : ""} changed, ${ins} insertions(+), ${del} deletions(-)\n`;
const commit = (out = STAT(3, 52, 4)) => sh('git add -A && git commit -m "feat: x"', out);
const verdict = (id, steps, over = {}) => {
  const rule = RULES.find((r) => r.id === id);
  return rule.check(trace(steps), { ...ctx, ...over });
};

const REAL_CHECKLIST = [
  "Feature playbook steps, copied from `skills/lead-mode/playbooks/feature.md`:",
  "",
  "- [ ] 1. Run `how` over the affected subsystem.",
  "- [ ] 2. Run `architect` for parallel design exploration. If skipped, keep the item as `architect skipped: <reason>`. Don't let the design decision slip silently into implementation.",
  "- [ ] 3. Write the throughput checkpoint as four todo items. An item that doesn't apply stays in the list as `n/a: <reason>`.",
  "  - [ ] **Blocking first steps.** Gates that run before fan-out.",
  "  - [ ] **Independent workstreams.** Disjoint files, services, or layers run in parallel. Shared writes run one after another.",
  "  - [ ] **Shared mutable state.** Split the target by default (separate-before-serializing-shared-state). Serialize only for real invariants.",
  "  - [ ] **Smallest safe decomposition.** If one worker is best, say why.",
  "- [ ] 4. Delegate the code-writing to a subagent on the feature model (default `fast`). Give it file paths, the named data shape, and success criteria. Review its diff yourself.",
  "  - Use the **arena** skill instead when the implementation has several valid shapes.",
  "  - This step can't be skipped.",
  "  - Follow the **Comments** rules and make surgical edits.",
  "  - Re-check upstream-derived files against their source.",
  "  - When you improve a shared primitive, port the change to every consumer and verify each one.",
  "  - Commit liberally.",
  "- [ ] 5. Verify on the matching surface. An inconclusive result or a check on the wrong surface doesn't count as a pass. Flag it.",
  "- [ ] 6. Rebase into small, ordered commits and stack follow-ups. Use sequence-verifiable-units to build, verify, and commit each unit before the next.",
  "- [ ] 7. If the design is contested, run `interrogate` before shipping.",
  "- [ ] 8. Run **Opening a PR**.",
  "",
  "**Reply:** what you built, what you chose and why, and open decisions. Use tables for design alternatives.",
].join("\n");
const withoutStep2 = (text) => text.split("\n").filter((l) => !l.startsWith("- [ ] 2.")).join("\n");

const LETTERED_CHECKLIST = [
  "0. Read lead-mode Principles section in full (done)",
  "1. Claim issue via swarm_claim (done: #59)",
  "2. Read issue + AGENTS.md (done)",
  "3. Create worktree + pnpm install (done)",
  "F1. `how` over the affected subsystem (done: opus explainer)",
  "F2. architect skipped: issue states shape is decided; single ~40-line script, no design alternatives to compare",
  "F3a. Blocking first steps: data shape named (RunRow); reuse factoryHome from launcher.mjs",
  "F3b. Independent workstreams: n/a: one script + one test file, coupled",
  "F3c. Shared mutable state: n/a: read-only over FACTORY_HOME; tests use their own mkdtemp dir",
  "F3d. Smallest safe decomposition: one fast worker owns script+test (coupled, tiny)",
  "F4. Delegate code-writing to `fast` subagent; review diff",
  "F5. Verify on matching surface (node --test + script against temp FACTORY_HOME)",
  "F6. Rebase into small ordered commits",
  "F7. interrogate skipped: design not contested (issue fixes shape)",
  "F8. Run Opening a PR (draft, risk: needs-human, no auto-merge, gh credential push)",
  "deslop before commit",
  "loop-on-ci after PR",
  "swarm_release + worktree remove",
  "Final report",
].join("\n");

test("parse: header, session name, end time", () => {
  const t = trace([say("hi")]);
  assert.equal(t.sessionId, "h0");
  assert.equal(t.cwd, "/work/factory");
  assert.equal(t.factoryId, "f1");
  assert.equal(t.run, "20261207T000000Z-1");
  assert.equal(t.endedAt, "2026-12-07T00:00:02.000Z");
});

test("parse: a bad last line is dropped, a bad middle line throws", (t) => {
  t.mock.method(console, "error", () => {});
  const { lines } = build([say("hi"), say("there")]);
  const ok = lines.map((l) => JSON.stringify(l));
  assert.equal(parseTranscript(`${ok.join("\n")}\n{"type":"mess`).events.length, 2);
  assert.throws(() => parseTranscript([ok[0], "{nope", ...ok.slice(1)].join("\n")), /line 2/);
  assert.throws(() => parseTranscript(`${ok[1]}\n`), /session header/);
});

test("parse: only the active path counts, not an abandoned branch", () => {
  const { lines, last } = build([skill("lead-mode")]);
  const stamp = "2026-12-07T01:00:00.000Z";
  lines.push(
    { type: "message", id: "x1", parentId: last, timestamp: stamp, message: { role: "assistant", content: [{ type: "toolCall", id: "cx", name: "bash", arguments: { command: "git commit -m x" } }] } },
    { type: "message", id: "x2", parentId: "x1", timestamp: stamp, message: { role: "toolResult", toolCallId: "cx", toolName: "bash", content: [{ type: "text", text: STAT(1, 2) }], isError: false } },
    { type: "message", id: "y1", parentId: last, timestamp: stamp, message: { role: "assistant", content: [{ type: "text", text: "taking another route" }] } },
  );
  const kinds = parseTranscript(jsonl(lines)).events.map((e) => e.kind);
  assert.deepEqual(kinds, ["skill", "say"]);
});

test("parse: /skill expansion counts, the system prompt's available_skills does not", () => {
  const listing = '<available_skills>\n<skill>\n<name>lead-mode</name>\n</skill>\n</available_skills>\n<skill name="lead-mode" location="/x/SKILL.md">';
  const t = trace([
    ["system", listing],
    ["user", [{ type: "text", text: '<skill name="deslop" location="/x/skills/deslop/SKILL.md">\nbody\n</skill>' }]],
  ]);
  assert.deepEqual(t.events, [{ kind: "skill", name: "deslop", via: "expand", ok: true }]);
});

const LEAD_MODE = readFileSync(join(root, "skills/lead-mode/SKILL.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
// The first user message exactly as pi stores a `/skill:lead-mode <prompt>` command (scripts/factory-worker.sh sends one).
const SKILL_COMMAND = `<skill name="lead-mode" location="/work/factory/skills/lead-mode/SKILL.md">\nReferences are relative to /work/factory/skills/lead-mode.\n\n${LEAD_MODE.trim()}\n</skill>\n\nYou are factory worker \`f1\`. Work at most 1 issue(s), then stop.`;

test("R1 passes when the first user message is a /skill:lead-mode expansion", () => {
  const steps = [
    ["user", [{ type: "text", text: SKILL_COMMAND }]],
    read("/work/factory/skills/lead-mode/playbooks/feature.md", FEATURE),
    read("/work/factory/skills/lead-mode/../principle-laziness-protocol/SKILL.md"),
    sh("git worktree add .claude/worktrees/issue-1 -b feat/issue-1 origin/main"),
  ];
  const t = trace(steps);
  assert.deepEqual(
    t.events.filter((e) => e.kind !== "say").map((e) => e.kind === "skill" ? `${e.kind}:${e.name}:${e.via}` : e.kind === "playbook" ? `playbook:${e.file}` : e.kind),
    ["skill:lead-mode:expand", "playbook:feature.md", "skill:principle-laziness-protocol:read", "mutate"],
  );
  assert.equal(verdict("R1", steps).result, "pass");
  assert.equal(verdict("R1", steps.slice(1)).result, "fail");
});

test("parse: failed calls still emit events, a failed read is not a load, swarm tools emit nothing", () => {
  const t = trace([
    ["call", "swarm_claim", { issue: 1 }, "claimed"],
    ["call", "bash", { command: "git push" }, "rejected", { isError: true }],
    skill("lead-mode", true),
    ["call", "subagent", { tasks: [{ agent: "fast", task: "a" }, { task: "b" }] }, "x", { details: { results: [{ agent: "gpt" }] } }],
    ["call", "update_todos", { todos: ["1. read lead-mode", { text: "2. `how`" }] }],
  ]);
  assert.deepEqual(t.events, [
    { kind: "push", ok: false },
    { kind: "skill", name: "lead-mode", via: "read", ok: false },
    { kind: "subagent", agents: ["fast", "gpt"], unnamed: 1, ok: true },
    { kind: "say", text: "1. read lead-mode\n2. `how`" },
  ]);
});

const kindsOf = (command, out = "") => bashEvents(command, out, true).map((e) => e.kind);
const segmentCases = [
  ["quoted text is not a command", 'git commit -m "then gh pr create && git push"', ["commit"]],
  ["single quotes too", "git commit -m 'then gh pr checks'", ["commit"]],
  ["heredoc body is dropped", "git commit -F - <<'EOF'\ngh pr create\ngit push\nEOF", ["commit"]],
  ["heredoc inside a quoted substitution", 'git commit -m "$(cat <<\'EOF\'\nline one\ngit push\nEOF\n)"', ["commit"]],
  ["2>&1 is not a mutation", "pnpm test 2>&1 | tail -5", []],
  ["redirect to /dev/null is not a mutation", "ls > /dev/null 2>&1; cat x &> /dev/null", []],
  ["redirect to a file is", "echo hi > out.txt", ["mutate"]],
  ["append is", "echo hi >> out.txt", ["mutate"]],
  ["&& keeps commit, push, checks in order", "git commit -m x && git push && gh pr checks 7", ["commit", "push", "pr-checks"]],
  ["pipe and semicolon split", "git push; gh pr checks 7 | tee log", ["push", "pr-checks", "mutate"]],
  ["env prefix is ignored", "GIT_TERMINAL_PROMPT=0 git push", ["push"]],
  ["env prefix with a command substitution", "GH_HOST=$(hostname -s) gh pr create --fill", ["pr-create"]],
  ["git -C", "git -C /work/factory commit -m x", ["commit"]],
  ["a worktree add is a mutation", "git worktree add ../w -b feat/x", ["mutate"]],
  ["git status is not", "git status && git log --oneline | head", []],
  ["cat of a skill is a load", "cat skills/deslop/SKILL.md | head -20", ["skill"]],
  ["sed -n of a playbook is a load", "sed -n '1,40p' skills/lead-mode/playbooks/feature.md", ["playbook"]],
  ["grep of a skill is not a load", "grep -n x skills/deslop/SKILL.md", []],
  ["a subshell group opens the commit (#56)", 'cd /tmp/x && git add README.md && (git commit -m "msg" 2>&1 || echo "COMMIT_FAILED")', ["mutate", "commit"]],
];
for (const [name, command, kinds] of segmentCases) test(`bash segmentation: ${name}`, () => assert.deepEqual(kindsOf(command), kinds));

const shell = (command) => bashEvents(command, "", true);
const skillNames = (command) => shell(command).filter((e) => e.kind === "skill").map((e) => e.name);
test("bash: a cd before a reader resolves the path against it (#45)", () => {
  assert.deepEqual(skillNames("cd skills && sed -n 1,60p how/SKILL.md"), ["how"]);
  assert.deepEqual(skillNames("cd skills && cat how/SKILL.md"), ["how"]);
  assert.deepEqual(skillNames("cd /r/skills && cat how/SKILL.md"), ["how"]);
  assert.deepEqual(skillNames("cd $X && cat how/SKILL.md"), []);
  assert.deepEqual(skillNames("cd /x && cd /r/skills && cat how/SKILL.md"), ["how"]);
});

test("bash: a plain NAME=value assignment is expanded in later segments", () => {
  assert.deepEqual(skillNames("L=/r/skills; cat $L/how/SKILL.md; cat ${L}/architect/SKILL.md | head -80"), ["how", "architect"]);
  const play = shell("cd /x && pnpm install 2>&1 | tail -3; L=/r/skills; cat $L/lead-mode/playbooks/feature.md").filter((e) => e.kind === "playbook");
  assert.deepEqual(play.map((e) => e.file), ["feature.md"]);
  assert.deepEqual(skillNames('L="/r/skills"; cat $L/how/SKILL.md'), ["how"]);
  assert.deepEqual(skillNames("L=$(pwd); cat $L/how/SKILL.md"), []);
  assert.deepEqual(skillNames("L=/r/skills; L=$(pwd); cat $L/how/SKILL.md"), []);
  assert.deepEqual(skillNames("cat $L/how/SKILL.md"), []);
});

test("bash: pr-create takes the PR number from the output and the body from the raw command", () => {
  const command = 'gh pr create --title t --body "$(cat <<\'EOF\'\n## Summary\nKept `a.ts` small.\nEOF\n)"';
  const [e] = bashEvents(command, "example/factory/pull/12\n", true);
  assert.equal(e.kind, "pr-create");
  assert.equal(e.pr, 12);
  assert.match(e.body, /Kept `a\.ts` small\./);
});

test("bash: a failing trailing gh pr checks does not fail the commit, push and PR before it", () => {
  const [, , { command }, out] = SHIP_THEN_PENDING;
  const ok = (cmd, o) => bashEvents(cmd, o, false).map((e) => `${e.kind}:${e.ok}`);
  assert.deepEqual(ok(command, out), ["commit:true", "push:true", "pr-create:true", "pr-checks:false"]);
  assert.deepEqual(ok(QUIET_SHIP_THEN_PENDING[2].command, QUIET_SHIP_THEN_PENDING[3]), ["commit:true", "push:true", "pr-checks:false"]);
  assert.deepEqual(ok(command, "lead-gate: blocked"), ["commit:false", "push:false", "pr-create:false", "pr-checks:false"]);
  const missingBody = "remote:      example/factory/pull/new/b        \nremote: \nopen /tmp/body.md: no such file or directory\n\nCommand exited with code 1";
  assert.deepEqual(ok("git push -q -u origin b 2>&1 | tail -2; gh pr create --body-file /tmp/body.md", missingBody), ["push:true", "pr-create:false"]);
});

test("bash: stat lines are read from commit output only", () => {
  assert.deepEqual(bashEvents("git commit -m x", STAT(3, 52, 4), true).at(-1), { kind: "stat", files: 3, lines: 56 });
  assert.deepEqual(bashEvents("git diff --stat", STAT(3, 52, 4), true), []);
});

const ruleCases = [
  ["R1 pass", "R1", [skill("lead-mode"), edit("a.ts")], "pass"],
  ["R1 pass via expansion", "R1", [["user", '<skill name="lead-mode" location="x">'], edit("a.ts")], "pass"],
  ["R1 fail, mutation first", "R1", [edit("a.ts"), skill("lead-mode")], "fail", /after the first mutation/],
  ["R1 fail, never loaded", "R1", [sh("git commit -m x")], "fail", /never loaded/],
  ["R1 fail, a failed read is not a load", "R1", [skill("lead-mode", true), edit("a.ts")], "fail"],
  ["R1 n/a, claiming is not mutating", "R1", [["call", "swarm_claim", {}, "ok"], sh("git status"), say("hi")], "n/a"],
  ["R2 n/a without a playbook", "R2", [skill("lead-mode")], "n/a"],
  ["R2 pass on the real paraphrase", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say(REAL_CHECKLIST)], "pass", /all 8 steps/],
  ["R2 skips opening-a-pr.md", "R2", [read("skills/lead-mode/playbooks/opening-a-pr.md", "1. `gh pr create`."), read("skills/lead-mode/playbooks/feature.md", FEATURE), say(REAL_CHECKLIST)], "pass"],
  ["R2 fail without step 2", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say(withoutStep2(REAL_CHECKLIST))], "fail", /step 2 \(architect\)/],
  ["R2 fail with a bespoke plan", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say("- [ ] 1. Run `how`.\n- [ ] 2. Write the code.\n- [ ] 3. Test it.")], "fail", /step 2 \(architect\)/],
  ["R2 pass with a reasoned skip", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say(withoutStep2(REAL_CHECKLIST).replace("- [ ] 3.", "- [ ] 2. skip: one-file change\n- [ ] 3."))], "pass"],
  ["R2 fail when the skip has no reason", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say(withoutStep2(REAL_CHECKLIST).replace("- [ ] 3.", "- [ ] 2. skip:\n- [ ] 3."))], "fail"],
  ["R2 pass with letter-prefixed labels", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say(LETTERED_CHECKLIST)], "pass"],
  ["R2 fail when a letter-prefixed list drops a step", "R2", [read("skills/lead-mode/playbooks/feature.md", FEATURE), say(LETTERED_CHECKLIST.replace(/^F2\..*\n/m, ""))], "fail", /step 2 \(architect\)/],
  ["R2 ignores a checklist written before the read", "R2", [say(REAL_CHECKLIST), read("skills/lead-mode/playbooks/feature.md", FEATURE)], "fail"],
  ["R2 uses the file when the result has no steps", "R2", [read("skills/lead-mode/playbooks/feature.md", "(truncated)"), say(REAL_CHECKLIST)], "pass"],
  ["R3 n/a with nothing changed", "R3", [skill("lead-mode"), sub({ agent: "fast", task: "x" })], "n/a"],
  ["R3 n/a below the thresholds", "R3", [commit(STAT(1, 5, 1))], "n/a", /below/],
  ["R3 pass with how and architect", "R3", [skill("how"), skill("architect"), commit()], "pass"],
  ["R3 fail without how", "R3", [skill("architect"), commit()], "fail", /how not loaded/],
  ["R3 fail without architect when crossing", "R3", [skill("how"), commit()], "fail", /architect not loaded/],
  ["R3 pass with a reasoned architect skip", "R3", [skill("how"), say("architect skipped: one call site"), commit()], "pass"],
  ["R3 fail on an empty architect skip", "R3", [skill("how"), say("architect skipped:"), commit()], "fail"],
  ["R3 one nontrivial file needs only how", "R3", [skill("how"), commit(STAT(1, 25, 2))], "pass"],
  ["R3 fail when how came after the commit", "R3", [commit(), skill("how"), skill("architect")], "fail"],
  ["R3 size unknown is n/a with a reason", "R3", [skill("how"), commit("[b 1a2b3c4] msg\n")], "n/a", /size unknown/],
  ["R3 grades the PR size when the commits printed no stat", "R3", [skill("how"), commit("[b 1a2b3c4] msg\n")], "fail", /7 files, 268 lines; architect not loaded/, { prSize: { files: 7, lines: 268 } }],
  ["R3 PR size wins over commit stats", "R3", [skill("how"), commit(STAT(1, 5, 1))], "fail", /7 files, 268 lines/, { prSize: { files: 7, lines: 268 } }],
  ["R3 PR size below threshold is n/a", "R3", [commit()], "n/a", /below/, { prSize: { files: 1, lines: 3 } }],
  ["R3 a failed commit is not a commit", "R3", [["call", "bash", { command: "git commit -m x" }, "hook rejected", { isError: true }]], "n/a"],
  ["R3 a blocked commit, then how, then the commit passes", "R3", [BLOCKED_COMMIT, skill("how"), skill("architect"), commit()], "pass"],
  ["R3 a blocked commit is not a ship, so how after it still counts", "R3", [BLOCKED_COMMIT, skill("how")], "pass", undefined, { prSize: { files: 1, lines: 25 } }],
  ["R3 fail when how is read after a ship whose trailing checks failed", "R3", [SHIP_THEN_PENDING, skill("how"), skill("architect")], "fail", /how and architect not loaded/, { prSize: { files: 3, lines: 80 } }],
  ["R4 fail when deslop is read after a quiet commit whose trailing checks failed", "R4", [QUIET_SHIP_THEN_PENDING, skill("deslop")], "fail"],
  ["R5 fail when unslop is read after a PR whose trailing checks failed", "R5", [SHIP_THEN_PENDING, skill("unslop")], "fail"],
  ["R6 pass when the PR's own call ends in a failing checks", "R6", [SHIP_THEN_PENDING], "pass"],
  ["R3 counts the lead's own edits", "R3", [edit("a.ts"), edit("b.ts")], "fail", /2 files/],
  ["R4 pass", "R4", [skill("deslop"), commit()], "pass"],
  ["R4 fail", "R4", [commit()], "fail"],
  ["R4 fail, deslop after the commit", "R4", [commit(), skill("deslop")], "fail"],
  ["R4 n/a without a commit", "R4", [sh("git push")], "n/a"],
  ["R5 pass", "R5", [skill("unslop"), sh("gh pr create --title t", "example/factory/pull/7")], "pass"],
  ["R5 fail", "R5", [sh("gh pr create --title t", "example/factory/pull/7")], "fail"],
  ["R5 n/a", "R5", [say("no pr")], "n/a"],
  ["R5 pass when unslop is read after a blocked gh pr create", "R5", [BLOCKED_PR, skill("unslop"), sh("gh pr create --title t", "example/factory/pull/7")], "pass"],
  ["R6 n/a when the only gh pr create was blocked", "R6", [BLOCKED_PR, sh("gh pr checks 7")], "n/a"],
  ["R6 pass", "R6", [sh("gh pr create", "pull/7"), sh("gh pr checks 7 --watch")], "pass"],
  ["R6 pass with the push before the PR", "R6", [sh("git push && gh pr create", "pull/7"), sh("gh pr checks 7")], "pass"],
  ["R6 fail, never checked", "R6", [sh("gh pr create", "pull/7")], "fail", /never checked/],
  ["R6 fail, a push follows the last checks", "R6", [sh("gh pr create", "pull/7"), sh("gh pr checks 7"), sh("git push")], "fail", /push came after/],
  ["R6 pass again after checking post-push", "R6", [sh("gh pr create", "pull/7"), sh("gh pr checks 7"), sh("git push"), sh("gh pr checks 7")], "pass"],
  ["R6 pass when the push after the last checks was rejected", "R6", [sh("gh pr create", "pull/7"), sh("gh pr checks 7"), ["call", "bash", { command: "git push" }, " ! [rejected]        b -> b (fetch first)\nerror: failed to push some refs", { isError: true }]], "pass"],
  ["R6 a failing checks call still counts", "R6", [sh("gh pr create", "pull/7"), ["call", "bash", { command: "gh pr checks 7" }, "1 failing", { isError: true }]], "pass"],
  ["R6 ci-watcher counts", "R6", [sh("gh pr create", "pull/7"), sub({ agent: "ci-watcher", task: "watch" })], "pass"],
  ["R6 n/a", "R6", [say("no pr")], "n/a"],
  ["R7 pass", "R7", [sub({ agent: "fast", task: "x" }), commit()], "pass", /fast/],
  ["R7 pass with lead-agent in tasks", "R7", [sub({ tasks: [{ agent: "lead-agent", task: "x" }] }), edit("a.ts")], "pass"],
  ["R7 fail without a subagent", "R7", [edit("a.ts")], "fail", /no subagent/],
  ["R7 fail with an unknown agent", "R7", [sub({ agent: "codex-fast", task: "x" }), commit()], "fail", /unknown agent codex-fast/],
  ["R7 fail with an unnamed agent", "R7", [sub({ task: "x" }), commit()], "fail", /named no agent/],
  ["R7 n/a without changes", "R7", [say("investigated")], "n/a"],
  ["R7 grades a subagent that did the work itself", "R7", [sub({ agent: "lead-agent", task: "edit and commit" })], "pass", /lead-agent/],
];
for (const [name, id, steps, expected, reason, over] of ruleCases) {
  test(`rule ${name}`, () => {
    const v = verdict(id, steps, over);
    assert.equal(v.result, expected, v.reason);
    if (reason) assert.match(v.reason, reason);
  });
}

const prBodyCases = [
  ["tied in the same sentence", "Boundary Discipline: kept the parse in `parseTranscript`.", "pass"],
  ["tied by the next sentence", "**Laziness Protocol.** Dropped the wrapper class in lib/x.ts.", "pass"],
  ["tied later in the same list item", "- **Boundary Discipline.** The parser owns the JSON. I removed the guard around `push` because it never throws.", "pass"],
  ["verb and token split across sentences", "- **Boundary Discipline.** I removed a guard. It lived in `push`.", "pass"],
  ["slug alias", "principle-prove-it-works made me run it, because the 3 fixtures disagreed.", "pass"],
  ["cited without a decision", "Laziness Protocol applied throughout.", "fail", /Laziness Protocol/],
  ["decision verb without a concrete token", "Boundary Discipline mattered because it did.", "fail"],
  ["one tied and one loose", "Boundary Discipline. Kept guards in `parse.ts`.\nFix Root Causes helped.", "fail", /Fix Root Causes/],
  ["no principle named", "Summary of the change.", "fail", /names no principle/],
  ["a bare list of names", "Principles: Laziness Protocol, Prove It Works, Boundary Discipline.", "fail", /cited without a decision/],
];
for (const [name, prBody, expected, reason] of prBodyCases) {
  test(`rule R8 ${name}`, () => {
    const v = verdict("R8", [say("x")], { prBody });
    assert.equal(v.result, expected, v.reason);
    if (reason) assert.match(v.reason, reason);
  });
}

test("rule R8 is n/a without a PR body and says why", () => {
  const v = verdict("R8", [say("x")], { prBody: undefined, prBodyGap: "no PR was opened" });
  assert.deepEqual(v, { result: "n/a", reason: "no PR was opened" });
});

test("citations: a principle named in two places is tied if either is", () => {
  const body = "Prove It Works.\n\nLater, Prove It Works again. Moved the check into `scripts/x.mjs`.";
  assert.deepEqual(citations(body, ctx.principles), [{ name: "Prove It Works", tied: true }]);
});

const body = (name) => readFileSync(join(here, "fixtures/lead-conformance", `${name}.md`), "utf8");
const byName = (cs) => [...cs].sort((a, b) => a.name.localeCompare(b.name));

test("R8 ties every citation in PR #39's body", () => {
  const prBody = body("pr39-body");
  const tied = (name) => ({ name, tied: true });
  assert.deepEqual(
    byName(citations(prBody, ctx.principles)),
    byName(["Separate Before Serializing Shared State", "Make Operations Idempotent", "Laziness Protocol", "Boundary Discipline", "Prove It Works"].map(tied)),
  );
  const v = verdict("R8", [say("x")], { prBody });
  assert.equal(v.result, "pass", v.reason);
});

test("R8 fails a body whose citations only restate the principles", () => {
  const prBody = body("decorative-body");
  const names = ["Laziness Protocol", "Prove It Works", "Boundary Discipline", "Fix Root Causes", "Make Operations Idempotent"];
  assert.deepEqual(byName(citations(prBody, ctx.principles)), byName(names.map((name) => ({ name, tied: false }))));
  const v = verdict("R8", [say("x")], { prBody });
  assert.equal(v.result, "fail", v.reason);
  for (const n of names) assert.match(v.reason, new RegExp(n));
});

test("R2 helpers: steps, anchors and checklist items", () => {
  const steps = stepsOf(FEATURE);
  assert.deepEqual(steps.map((s) => s.n), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(steps.map((s) => s.anchors), [["how"], ["architect"], [], [], [], [], ["interrogate"], ["opening a pr"]]);
  const items = checklistItems(REAL_CHECKLIST);
  assert.equal(items.find((i) => i.n === 4).text.includes("Commit liberally."), true);
  assert.deepEqual(coveredSteps(steps, REAL_CHECKLIST), { covered: [1, 2, 3, 4, 5, 6, 7, 8], missing: [] });
  assert.deepEqual(coveredSteps(steps, withoutStep2(REAL_CHECKLIST)).missing.map((s) => s.n), [2]);
  assert.deepEqual(checklistItems("F1. a\nB2) b\nF3a. c\nx. d").map((i) => i.n), [1, 2, 3]);
  assert.deepEqual(coveredSteps(steps, "4. Delegate code-writing to `fast` subagent; review diff").covered, [4]);
});

test("R3 size is the max of commit stats and edits, files by the largest stat", () => {
  const t = trace([commit(STAT(1, 10)), commit(STAT(1, 15, 3))]);
  assert.deepEqual(changeSize(t), { files: 1, lines: 28 });
  assert.deepEqual(changeSize(trace([commit(STAT(4, 1))])), { files: 4, lines: 1 });
  assert.deepEqual(changeSize(trace([edit("a.ts", "1\n2\n3"), edit("a.ts", "4")])), { files: 1, lines: 4 });
  assert.equal(changeSize(trace([say("x")])), undefined);
});

test("every rule quote resolves to a line of lead-mode's SKILL.md", () => {
  assert.equal(RULES.length, 8);
  for (const r of RULES) assert.match(sourceRef(r, ctx), /^skills\/lead-mode\/SKILL\.md:\d+$/, r.id);
});

test("evaluate wraps a throwing check as a failure", () => {
  const rules = [{ id: "RX", name: "boom", description: "", quote: RULES[0].quote, check: () => { throw new Error("bad"); } }];
  const { results, summary } = evaluate(trace([say("x")]), ctx, rules);
  assert.equal(results[0].result, "fail");
  assert.equal(results[0].reason, "check error: bad");
  assert.deepEqual(summary, { pass: 0, fail: 1, "n/a": 0 });
});

const REPORT = {
  factory_id: "f1",
  run: "20261207T000000Z-1",
  session_id: "s1",
  pr: 7,
  ended_at: "2026-12-07T00:00:00.000Z",
  results: [
    { id: "R1", name: "lead-first", result: "pass", reason: "ok" },
    { id: "R2", name: "playbook-copied", result: "fail", reason: "step 2 missing" },
  ],
};

test("push sends the Prometheus lines and the jsonline records", async () => {
  const srv = await captureServer();
  try {
    const env = { FACTORY_VM_URL: srv.url, FACTORY_VLOGS_URL: srv.url, FACTORY_AGENT_ID: "f1-lead-9" };
    assert.deepEqual(await push(REPORT, env), { metrics: true, logs: true });
    const ms = Date.parse(REPORT.ended_at);
    const [metrics, logs] = srv.requests;
    assert.equal(metrics.url, "/api/v1/import/prometheus");
    assert.equal(metrics.headers["content-type"], "text/plain");
    assert.equal(
      metrics.body,
      `factory_lead_conformance{factory_id="f1",result="pass",rule="lead-first",run="20261207T000000Z-1"} 1 ${ms}\n` +
        `factory_lead_conformance{factory_id="f1",result="fail",rule="playbook-copied",run="20261207T000000Z-1"} 1 ${ms}\n`,
    );
    assert.match(logs.url, /^\/insert\/jsonline\?/);
    assert.equal(logs.headers["content-type"], "application/stream+json");
    assert.ok(logs.body.endsWith("\n"));
    const records = logs.body.trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(records[1], {
      _time: "2026-12-07T00:00:00.000Z",
      _msg: "R2 playbook-copied fail: step 2 missing",
      event: "lead_conformance",
      factory_id: "f1",
      agent_id: "f1-lead-9",
      run: "20261207T000000Z-1",
      session_id: "s1",
      rule: "playbook-copied",
      rule_id: "R2",
      result: "fail",
      reason: "step 2 missing",
      pr: 7,
    });
  } finally {
    await srv.close();
  }
});

test("push to dead backends reports false and does not throw", async () => {
  const url = await deadUrl();
  assert.deepEqual(await push(REPORT, { FACTORY_VM_URL: url, FACTORY_VLOGS_URL: url }), { metrics: false, logs: false });
});

test("push is a no-op when telemetry is off", async () => {
  const srv = await captureServer();
  try {
    const env = { FACTORY_VM_URL: srv.url, FACTORY_VLOGS_URL: srv.url };
    assert.deepEqual(await push(REPORT, { ...env, FACTORY_TELEMETRY: "0" }), { metrics: false, logs: false });
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

async function run(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), env: { FACTORY_TELEMETRY: "0" }, ...deps });
  return { code, report: out.length ? JSON.parse(out.join("")) : undefined, err: err.join("\n") };
}
const BODY = "Laziness Protocol. Dropped the wrapper in `lease.ts` because it had one caller.";

test("main grades the conforming fixture: all eight pass", async () => {
  const calls = [];
  const { code, report } = await run([fixture("conforming")], { fetchPr: (n, cwd) => (calls.push([n, cwd]), { body: BODY }) });
  assert.equal(code, 0);
  assert.deepEqual(calls, [[4207, "/work/factory"]]);
  assert.deepEqual(report.summary, { pass: 8, fail: 0, "n/a": 0 });
  assert.equal(report.factory_id, "f1");
  assert.equal(report.run, "20261207T000000Z-1");
  assert.equal(report.pr, 4207);
  assert.equal(report.pushed, undefined);
});

test("main grades R3 on the PR's size", async () => {
  const { report } = await run([fixture("conforming")], { fetchPr: () => ({ body: BODY, additions: 263, deletions: 5, changedFiles: 7 }) });
  assert.match(report.results.find((r) => r.id === "R3").reason, /7 files, 268 lines/);
});

test("main grades the violating fixture: exit 0 with the expected failures", async () => {
  const { code, report } = await run([fixture("violating")], { fetchPr: () => ({ body: BODY }) });
  assert.equal(code, 0);
  const failed = report.results.filter((r) => r.result === "fail");
  assert.deepEqual(failed.map((r) => r.id), ["R1", "R4", "R5", "R6", "R7"]);
  assert.deepEqual(report.summary, { pass: 3, fail: 5, "n/a": 0 });
  assert.match(failed[4].reason, /codex-fast/);
});

test("main falls back to the inline PR body when the fetch fails, and --pr wins", async () => {
  const seen = [];
  const { report } = await run(["--pr", "9", fixture("conforming")], {
    fetchPr: (n) => {
      seen.push(n);
      throw new Error("gh missing");
    },
  });
  assert.deepEqual(seen, [9]);
  assert.equal(report.pr, 9);
  assert.equal(report.results.find((r) => r.id === "R8").result, "pass");
});

test("main reports R8 n/a when a PR's body can not be had", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lc-"));
  const bare = jsonl(build([skill("lead-mode"), sh("gh pr create --title t", "example/factory/pull/3")], { name: null }).lines);
  writeFileSync(join(dir, "a.jsonl"), bare);
  const r = await run([dir], { fetchPr: () => { throw new Error("x"); } });
  assert.match(r.report.results.find((x) => x.id === "R8").reason, /PR #3 could not be fetched/);
});

test("main accepts a run dir with one transcript, falls back to env and the dir name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lc-"));
  const lines = build([say("hi")], { name: null }).lines;
  writeFileSync(join(dir, "t.jsonl"), jsonl(lines));
  const { code, report } = await run([dir], { env: { FACTORY_TELEMETRY: "0", FACTORY_ID: "f9" } });
  assert.equal(code, 0);
  assert.equal(report.factory_id, "f9");
  assert.equal(report.run, dir.split("/").at(-1));
});

test("main --push reports what was delivered", async () => {
  const srv = await captureServer();
  try {
    const env = { FACTORY_VM_URL: srv.url, FACTORY_VLOGS_URL: srv.url };
    const { code, report } = await run(["--push", fixture("conforming")], { env, fetchPr: () => ({ body: BODY }) });
    assert.equal(code, 0);
    assert.deepEqual(report.pushed, { metrics: true, logs: true });
    assert.equal(srv.requests.length, 2);
  } finally {
    await srv.close();
  }
});

test("main exits 2 on usage, read and parse errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lc-"));
  copyFileSync(fixture("conforming"), join(dir, "a.jsonl"));
  copyFileSync(fixture("conforming"), join(dir, "b.jsonl"));
  const broken = join(dir, "c.txt");
  const lines = readFileSync(fixture("conforming"), "utf8").split("\n");
  writeFileSync(broken, [lines[0], "{nope", ...lines.slice(1)].join("\n"));
  for (const argv of [[], ["--pr", "x", fixture("conforming")], [join(dir, "missing.jsonl")], [dir], [broken]]) {
    const r = await run(argv);
    assert.equal(r.code, 2, JSON.stringify(argv));
    assert.match(r.err, /^lead-conformance: /);
  }
});

test("the CLI runs when invoked through a symlink", () => {
  const link = join(mkdtempSync(join(tmpdir(), "lc-")), "lead-conformance.mjs");
  symlinkSync(join(here, "lead-conformance.mjs"), link);
  const r = spawnSync(process.execPath, [link, fixture("violating")], { encoding: "utf8", env: { FACTORY_TELEMETRY: "0", PATH: "" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).summary, { pass: 3, fail: 5, "n/a": 0 });
});
