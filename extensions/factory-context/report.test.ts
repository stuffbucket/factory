import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildReport, extensionName, formatText, leadModeInContext, observePrompt, packageRoots, parseArgs, swarmClaimState, type Probe } from "./report.ts";

const CANARY = "CANARY-skill-body-text";
const CWD = "/work/proj";
const HOME = "/home/u";
const LEAD_DIR = "/f/skills/lead-mode";
const none = () => undefined;

const skill = (name: string, hidden = false) => ({
  name,
  baseDir: `/f/skills/${name}`,
  filePath: `/f/skills/${name}/SKILL.md`,
  disableModelInvocation: hidden,
});

const commandEntry = (text: string) => ({ type: "message", message: { role: "user", content: text } });
const readCall = (path: string, id = "c1") => ({
  type: "message",
  message: { role: "assistant", content: [{ type: "toolCall", id, name: "read", arguments: { path } }] },
});
const readResult = (id = "c1", isError = false) => ({
  type: "message",
  message: { role: "toolResult", toolCallId: id, isError, content: [{ type: "text", text: CANARY }] },
});

function probe(over: Partial<Probe> = {}): Probe {
  return {
    mode: "json",
    cwd: CWD,
    home: HOME,
    pid: 100,
    env: {},
    identity: { factory_id: "adhoc", agent_id: "pi-1" },
    skills: [skill("lead-mode"), skill("architect")],
    contextEntries: [],
    commands: [],
    tools: [],
    agents: [],
    heldIssues: [],
    realpath: none,
    ...over,
  };
}

describe("parseArgs", () => {
  test("flags in any order, blanks ignored", () => {
    assert.deepEqual(parseArgs(""), { json: false, probe: false });
    assert.deepEqual(parseArgs(" --probe  --json "), { json: true, probe: true });
  });
  test("unknown argument is an error", () => {
    assert.match((parseArgs("--nope") as { error: string }).error, /unknown argument --nope/);
  });
});

describe("leadModeInContext", () => {
  const skills = [skill("lead-mode")];
  const check = (entries: unknown[]) => leadModeInContext(entries, skills, CWD, HOME, none);

  test("a /skill:lead-mode user message", () => {
    const block = `<skill name="lead-mode" location="${LEAD_DIR}/SKILL.md">\n${CANARY}\n</skill>`;
    assert.deepEqual(check([commandEntry(block)]), { inContext: true, via: "command" });
  });

  test("a user message whose first text part is the skill block", () => {
    const block = `<skill name="lead-mode" location="x">\nbody\n</skill>`;
    const entry = { type: "message", message: { role: "user", content: [{ type: "text", text: block }] } };
    assert.deepEqual(check([entry]), { inContext: true, via: "command" });
  });

  test("another skill's block does not count", () => {
    assert.equal(check([commandEntry(`<skill name="architect" location="x">\nbody\n</skill>`)]).inContext, false);
  });

  test("a read of SKILL.md by absolute, relative and @ path", () => {
    for (const path of [`${LEAD_DIR}/SKILL.md`, "../../f/skills/lead-mode/SKILL.md", `@${LEAD_DIR}/SKILL.md`]) {
      assert.deepEqual(check([readCall(path), readResult()]), { inContext: true, via: "read" }, path);
    }
  });

  test("a read whose result is an error does not count", () => {
    assert.equal(check([readCall(`${LEAD_DIR}/SKILL.md`), readResult("c1", true)]).inContext, false);
  });

  test("a read of another file in the skill, or of another skill, does not count", () => {
    assert.equal(check([readCall(`${LEAD_DIR}/playbook.md`), readResult()]).inContext, false);
    assert.equal(check([readCall("/f/skills/architect/SKILL.md"), readResult()]).inContext, false);
  });

  test("neither", () => {
    assert.deepEqual(check([]), { inContext: false });
    assert.deepEqual(check([{ type: "compaction" }, null, "x"]), { inContext: false });
  });
});

describe("observePrompt", () => {
  test("present and absent", () => {
    assert.deepEqual(observePrompt("BASE\n\n# C\nbody", "# C\nbody", "probe"), { at: "probe", present: true, chars: 8, promptChars: 14 });
    assert.deepEqual(observePrompt("BASE", "# C", "last-run"), { at: "last-run", present: false, chars: 0, promptChars: 4 });
  });
});

describe("extensionName", () => {
  test("extensions/, vendor/ and other layouts", () => {
    assert.equal(extensionName("/r/extensions/swarm-claim/index.ts"), "swarm-claim");
    assert.equal(extensionName("/r/extensions/swarm-claim/sub/x.ts"), "swarm-claim");
    assert.equal(extensionName("/r/vendor/pi-subagent/index.ts"), "pi-subagent");
    assert.equal(extensionName("/n/node_modules/pi-foo/index.ts"), "pi-foo");
    assert.equal(extensionName("/r/extensions/one.ts"), "one");
  });
});

describe("swarmClaimState", () => {
  const registered = [{ name: "swarm-claim", source: "extension" }];
  test("all four states", () => {
    assert.equal(swarmClaimState(probe({ commands: registered, env: { FACTORY_ID: "fa", FACTORY_LEAD: "fa@100" } })), "lead");
    assert.equal(swarmClaimState(probe({ commands: registered })), "no-factory-id");
    assert.equal(swarmClaimState(probe({ env: { FACTORY_ID: "fa", FACTORY_LEAD: "fa@999" } })), "not-lead");
    assert.equal(swarmClaimState(probe()), "not-loaded");
  });
});

describe("buildReport", () => {
  test("issues are known only when swarm-claim is lead", () => {
    const lead = buildReport(probe({ commands: [{ name: "swarm-claim", source: "extension" }], env: { FACTORY_ID: "fa", FACTORY_LEAD: "fa@100" }, heldIssues: [49, 48] }));
    assert.deepEqual(lead.identity.issues, { known: true, value: [48, 49] });
    assert.equal(buildReport(probe({ heldIssues: [48] })).identity.issues.known, false);
  });

  test("conventions are unknown without a sighting", () => {
    const r = buildReport(probe());
    assert.equal(r.conventions.known, false);
    const seen = { at: "live" as const, present: true, chars: 5, promptChars: 9 };
    assert.deepEqual(buildReport(probe({ sighting: seen })).conventions, { known: true, value: seen });
  });

  test("skill counts, hidden lead deps and missing lead deps", () => {
    const r = buildReport(probe({ skills: [skill("lead-mode", true), skill("principle-b", true), skill("principle-a", true), skill("principle-c"), skill("other", true)] }));
    assert.deepEqual(r.skills, {
      visible: 1,
      hidden: 4,
      hiddenLeadDeps: ["lead-mode", "principle-a", "principle-b"],
      missingLeadDeps: ["architect"],
    });
    assert.deepEqual(buildReport(probe({ skills: [] })).skills.missingLeadDeps, ["lead-mode", "architect"]);
  });

  test("agents are sorted, and a discovery error becomes unknown", () => {
    const r = buildReport(probe({ agents: [{ name: "b", model: "m/x:low" }, { name: "a" }] }));
    assert.deepEqual(r.agents, { known: true, value: [{ name: "a" }, { name: "b", model: "m/x:low" }] });
    assert.deepEqual(buildReport(probe({ agents: new Error("boom") })).agents, { known: false, why: "boom" });
  });

  test("extensions come from extension commands and tools, are sorted, and are never complete", () => {
    const r = buildReport(
      probe({
        commands: [
          { name: "a", source: "extension", path: "/r/extensions/zeta/index.ts" },
          { name: "skill:x", source: "skill", path: "/r/skills/x/SKILL.md" },
        ],
        tools: [
          { name: "t", path: "/r/vendor/pi-subagent/index.ts" },
          { name: "u", path: "/r/extensions/zeta/index.ts" },
          { name: "read", path: "builtin:read" },
          { name: "builtin" },
        ],
      }),
    );
    assert.deepEqual(r.extensions, { observed: ["pi-subagent", "zeta"], complete: false });
  });

  test("lead-gate is unknown", () => {
    assert.equal(buildReport(probe()).gates.leadGate.known, false);
  });

  test("optional fields appear only when set", () => {
    const r = buildReport(probe({ identity: { factory_id: "fa", agent_id: "a", run: "r1", parent_agent_id: "p" }, sessionId: "s1", model: "maximal/m", thinking: "high" }));
    assert.deepEqual(r.session, { id: "s1", cwd: CWD });
    assert.deepEqual(r.model, { id: "maximal/m", thinking: "high" });
    assert.equal(r.identity.run, "r1");
    assert.equal("run" in buildReport(probe()).identity, false);
  });
});

describe("packageRoots", () => {
  const pkg = (baseDir: string, scope: string) => ({ origin: "package", scope, baseDir });

  test("one root from user scope", () => {
    const tools = [{ name: "t", path: "/f/extensions/x/index.ts", ...pkg("/f", "user") }];
    assert.deepEqual(packageRoots(probe({ tools })), [{ root: "/f", scope: "user" }]);
    assert.deepEqual(buildReport(probe({ tools })).packages, [{ root: "/f", scope: "user" }]);
  });

  test("a user root and a project root both appear (issue 76)", () => {
    const r = buildReport(
      probe({
        commands: [{ name: "c", source: "extension", ...pkg("/b/factory", "project") }],
        tools: [{ name: "t", ...pkg("/a/factory", "user") }],
      }),
    );
    assert.deepEqual(r.packages, [
      { root: "/a/factory", scope: "user" },
      { root: "/b/factory", scope: "project" },
    ]);
    assert.match(formatText(r), /^package {6}\/a\/factory \(user\), \/b\/factory \(project\)$/m);
  });

  test("top-level sources and sources without a baseDir are ignored", () => {
    const r = packageRoots(
      probe({
        commands: [{ name: "c", source: "extension", origin: "top-level", scope: "user", baseDir: "/home/u/.pi/agent" }],
        tools: [{ name: "t", origin: "package", scope: "user" }, { name: "u" }],
      }),
    );
    assert.deepEqual(r, []);
    assert.match(formatText(buildReport(probe())), /^package {6}none seen$/m);
  });

  test("duplicates collapse, but the same root in two scopes stays two", () => {
    const tools = [
      { name: "a", ...pkg("/f", "user") },
      { name: "b", ...pkg("/f", "user") },
      { name: "c", ...pkg("/f", "project") },
    ];
    const commands = [{ name: "d", source: "extension", ...pkg("/f", "user") }];
    assert.deepEqual(packageRoots(probe({ tools, commands })), [
      { root: "/f", scope: "project" },
      { root: "/f", scope: "user" },
    ]);
  });
});

describe("formatText", () => {
  const entries = [
    commandEntry(`<skill name="lead-mode" location="${LEAD_DIR}/SKILL.md">\n${CANARY}\n</skill>`),
    readCall(`${LEAD_DIR}/SKILL.md`),
    readResult(),
  ];

  test("one aligned line per fact", () => {
    const r = buildReport(
      probe({
        identity: { factory_id: "fa", agent_id: "a1", run: "r1" },
        sessionId: "s1",
        sessionFile: "/s/a.jsonl",
        model: "maximal/m",
        thinking: "high",
        contextEntries: entries,
        sighting: { at: "probe", present: true, chars: 2431, promptChars: 24833 },
        agents: [{ name: "fast", model: "maximal/claude:medium" }, { name: "lead-agent" }],
        skills: [skill("lead-mode", true), skill("architect", true), skill("principle-a", true), skill("principle-b", true)],
      }),
    );
    const lines = formatText(r).split("\n");
    assert.equal(lines[0], `factory-context  json  session=/s/a.jsonl  cwd=${CWD}`);
    assert.match(lines[1]!, /^identity {5}factory=fa agent=a1 run=r1 issues=unknown \(swarm-claim is not lead/);
    assert.equal(lines[2], "model        maximal/m thinking=high");
    assert.equal(lines[3], "lead-mode    in context (via /skill:lead-mode)");
    assert.equal(lines[4], "conventions  present, 2431 chars of a 24833-char prompt (probe)");
    assert.equal(lines[5], "skills       0 model-visible, 4 hidden; hidden lead deps: architect, lead-mode, principle-* (2); missing: none");
    assert.equal(lines[6], "agents       2 roles: fast=maximal/claude:medium, lead-agent=inherit");
    assert.match(lines[7]!, /^extensions {3}none \(only those with commands or tools; handler-only extensions and pi built-ins are not listed\)$/);
    assert.equal(lines[8], "package      none seen");
    assert.match(lines[9]!, /^gates {8}swarm-claim: not-loaded; lead-gate: unknown \(/);
  });

  test("absent conventions and unknown ones", () => {
    const absent = buildReport(probe({ sighting: { at: "last-run", present: false, chars: 0, promptChars: 24000 } }));
    assert.match(formatText(absent), /conventions {2}absent from the last run's prompt \(24000 chars\)/);
    assert.match(formatText(buildReport(probe())), /conventions {2}unknown \(no agent run/);
  });

  test("neither text nor JSON carries skill or file contents", () => {
    const r = buildReport(probe({ contextEntries: entries }));
    assert.equal(r.leadMode.inContext, true);
    assert.ok(!formatText(r).includes(CANARY));
    assert.ok(!JSON.stringify(r).includes(CANARY));
  });
});
