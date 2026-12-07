import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  buildSkillIndex,
  commandExpanded,
  matchSkillFile,
  requestedRoles,
  resolveModelPath,
  skillCommandName,
  skillFileOf,
  skillLoadedFact,
  subagentSpawnedFact,
  type RealPath,
} from "./skills.ts";

const realpath: RealPath = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return undefined;
  }
};

describe("resolveModelPath", () => {
  const cwd = "/work/repo";
  const home = "/home/me";
  it("strips one leading @", () => assert.equal(resolveModelPath("@skills/x.md", cwd, home), "/work/repo/skills/x.md"));
  it("expands ~", () => assert.equal(resolveModelPath("~", cwd, home), "/home/me"));
  it("expands ~/x", () => assert.equal(resolveModelPath("~/x/y.md", cwd, home), "/home/me/x/y.md"));
  it("resolves relative paths against cwd", () => assert.equal(resolveModelPath("a/../b.md", cwd, home), "/work/repo/b.md"));
  it("keeps absolute paths", () => assert.equal(resolveModelPath("/etc/x", cwd, home), "/etc/x"));
});

describe("matchSkillFile", () => {
  let tmp: string;
  let skills: string;
  before(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telemetry-skills-")));
    skills = path.join(tmp, "skills");
    for (const f of ["arch/SKILL.md", "arch/playbooks/feature.md", "architect2/SKILL.md", "outer/SKILL.md", "outer/inner/SKILL.md", "flat/a.md", "flat/b.md", "flat/other.md"]) {
      fs.mkdirSync(path.dirname(path.join(skills, f)), { recursive: true });
      fs.writeFileSync(path.join(skills, f), "x");
    }
    fs.writeFileSync(path.join(tmp, "outside.md"), "x");
    fs.symlinkSync(path.join(skills, "arch"), path.join(tmp, "arch-link"));
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const ref = (name: string, rel: string, baseRel = name) => ({ name, baseDir: path.join(skills, baseRel), filePath: path.join(skills, rel) });
  const index = () =>
    buildSkillIndex(
      [
        ref("arch", "arch/SKILL.md"),
        ref("architect2", "architect2/SKILL.md"),
        ref("outer", "outer/SKILL.md"),
        ref("inner", "outer/inner/SKILL.md", "outer/inner"),
        ref("a", "flat/a.md", "flat"),
        ref("b", "flat/b.md", "flat"),
      ],
      realpath,
    );

  it("matches SKILL.md and nested playbook files", () => {
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "arch/SKILL.md"), realpath), { skill: "arch", file: "SKILL.md" });
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "arch/playbooks/feature.md"), realpath), { skill: "arch", file: "playbooks/feature.md" });
  });

  it("does not confuse a sibling that shares a name prefix", () => {
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "architect2/SKILL.md"), realpath), { skill: "architect2", file: "SKILL.md" });
    assert.equal(matchSkillFile(index(), path.join(skills, "archive/SKILL.md"), realpath), undefined);
  });

  it("rejects paths that escape the root, the root itself, and paths outside any skill", () => {
    assert.equal(matchSkillFile(index(), path.join(skills, "arch/../../outside.md"), realpath), undefined);
    assert.equal(matchSkillFile(index(), path.join(skills, "arch"), realpath), undefined);
    assert.equal(matchSkillFile(index(), path.join(tmp, "outside.md"), realpath), undefined);
    assert.equal(matchSkillFile(index(), "/", realpath), undefined);
  });

  it("gives the same answer through a symlinked root and through the real dir", () => {
    const viaLink = matchSkillFile(index(), path.join(tmp, "arch-link/playbooks/feature.md"), realpath);
    const viaReal = matchSkillFile(index(), path.join(skills, "arch/playbooks/feature.md"), realpath);
    assert.deepEqual(viaLink, { skill: "arch", file: "playbooks/feature.md" });
    assert.deepEqual(viaLink, viaReal);
  });

  it("matches a skill whose baseDir is itself a symlink, read through the real dir", () => {
    const linked = buildSkillIndex([{ name: "arch", baseDir: path.join(tmp, "arch-link"), filePath: path.join(tmp, "arch-link/SKILL.md") }], realpath);
    assert.deepEqual(matchSkillFile(linked, path.join(tmp, "arch-link/SKILL.md"), realpath), { skill: "arch", file: "SKILL.md" });
    assert.deepEqual(matchSkillFile(linked, path.join(skills, "arch/SKILL.md"), realpath), { skill: "arch", file: "SKILL.md" });
  });

  it("flat skills sharing a baseDir match only their own file", () => {
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "flat/a.md"), realpath), { skill: "a", file: "a.md" });
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "flat/b.md"), realpath), { skill: "b", file: "b.md" });
    assert.equal(matchSkillFile(index(), path.join(skills, "flat/other.md"), realpath), undefined);
  });

  it("nested roots: the longest wins", () => {
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "outer/inner/SKILL.md"), realpath), { skill: "inner", file: "SKILL.md" });
    assert.deepEqual(matchSkillFile(index(), path.join(skills, "outer/SKILL.md"), realpath), { skill: "outer", file: "SKILL.md" });
  });

  it("an empty index matches nothing", () => {
    assert.equal(matchSkillFile(buildSkillIndex([], realpath), path.join(skills, "arch/SKILL.md"), realpath), undefined);
  });

  it("skillFileOf is the file relative to baseDir", () => {
    assert.equal(skillFileOf(ref("arch", "arch/SKILL.md")), "SKILL.md");
    assert.equal(skillFileOf({ name: "x", baseDir: path.join(skills, "arch"), filePath: path.join(skills, "architect2/SKILL.md") }), undefined);
  });
});

describe("skill commands", () => {
  it("skillCommandName", () => {
    assert.equal(skillCommandName("/skill:lead-mode do X"), "lead-mode");
    assert.equal(skillCommandName("/skill:solo"), "solo");
    assert.equal(skillCommandName("/skill:"), undefined);
    assert.equal(skillCommandName("hello /skill:x"), undefined);
    assert.equal(skillCommandName("/other:x"), undefined);
  });

  it("commandExpanded needs the closing quote, so a name prefix does not match", () => {
    assert.equal(commandExpanded('<skill name="lead-mode" location="/x">', "lead-mode"), true);
    assert.equal(commandExpanded('<skill name="lead-mode" location="/x">', "lead"), false);
    assert.equal(commandExpanded("/skill:lead-mode", "lead-mode"), false);
  });
});

describe("requestedRoles", () => {
  it("single", () => assert.deepEqual(requestedRoles({ agent: "fast", task: "t" }), { mode: "single", roles: ["fast"] }));
  it("parallel", () =>
    assert.deepEqual(requestedRoles({ tasks: [{ agent: "fast", task: "a" }, { agent: "opus", task: "b" }] }), { mode: "parallel", roles: ["fast", "opus"] }));
  it("chain", () => assert.deepEqual(requestedRoles({ chain: [{ agent: "scout", task: "a" }, { agent: "worker", task: "{previous}" }] }), { mode: "chain", roles: ["scout", "worker"] }));

  it("invalid shapes give undefined", () => {
    for (const bad of [undefined, null, "x", 1, [], {}, { agent: 3 }, { tasks: [] }, { tasks: "x" }, { tasks: [{ task: "a" }] }, { tasks: [null] }, { agent: "a", tasks: [{ agent: "b" }] }, { chain: [{ agent: "a" }], tasks: [{ agent: "b" }] }]) {
      assert.equal(requestedRoles(bad), undefined, JSON.stringify(bad));
    }
  });

  it("bad role names become invalid", () => {
    assert.deepEqual(requestedRoles({ agent: "/etc/passwd" }), { mode: "single", roles: ["invalid"] });
    assert.deepEqual(requestedRoles({ tasks: [{ agent: "x".repeat(65) }, { agent: "ok.v-2_x" }, { agent: "" }] }), { mode: "parallel", roles: ["invalid", "ok.v-2_x", "invalid"] });
  });

  it("output never contains task text", () => {
    const out = requestedRoles({ agent: "fast", task: "CANARY", cwd: "/CANARY-CWD", tasks: undefined });
    assert.ok(!JSON.stringify(out).includes("CANARY"));
  });
});

describe("facts", () => {
  it("skill_loaded carries the counter labels and optional ids", () => {
    const f = skillLoadedFact({ skill: "s", file: "SKILL.md" as never }, "read", { tool_call_id: "c1", parent_tool_call_id: "p1" });
    assert.equal(f.event, "skill_loaded");
    assert.equal(f.msg, "skill_loaded s SKILL.md read");
    assert.deepEqual(f.fields, { skill: "s", file: "SKILL.md", via: "read", tool_call_id: "c1", parent_tool_call_id: "p1" });
    assert.deepEqual(f.counter, { name: "factory_skill_loads_total", labels: { skill: "s", file: "SKILL.md", via: "read" } });
    assert.deepEqual(skillLoadedFact({ skill: "s", file: "SKILL.md" as never }, "command").fields, { skill: "s", file: "SKILL.md", via: "command" });
  });

  it("subagent_spawned counts per agent", () => {
    const f = subagentSpawnedFact("fast", "parallel", false, { tool_call_id: "c1" });
    assert.equal(f.msg, "subagent_spawned fast parallel");
    assert.deepEqual(f.fields, { agent: "fast", mode: "parallel", ok: false, tool_call_id: "c1" });
    assert.deepEqual(f.counter, { name: "factory_subagent_spawns_total", labels: { agent: "fast" } });
  });
});
