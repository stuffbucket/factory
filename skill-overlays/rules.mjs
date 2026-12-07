// Build rules for scripts/build-skills.mjs: which vendored skills and agents ship,
// under which names, and which text rewrites carry them from Cursor to pi.
// Every exclusion and rename says why. Whole-file overrides live next to this
// file under skill-overlays/skills/<name>/ and skill-overlays/agents/.

/** Vendored roots, in precedence order. `skills/*\/SKILL.md` and `agents/*.md` are read from each. */
export const sources = [
	{ id: "pstack", root: "vendor/poteto-plugins/pstack" },
	{ id: "cursor-team-kit", root: "vendor/poteto-plugins/cursor-team-kit" },
	{ id: "thermos", root: "vendor/poteto-plugins/thermos" },
	{ id: "orchestrate", root: "vendor/poteto-plugins/orchestrate" },
	{ id: "continual-learning", root: "vendor/poteto-plugins/continual-learning" },
	{ id: "cli-for-agent", root: "vendor/poteto-plugins/cli-for-agent" },
	{ id: "teaching", root: "vendor/poteto-plugins/teaching" },
	{ id: "noodle", root: "vendor/noodle-skills" },
];

/** `<source>/<skill dir>` -> reason it does not ship. */
export const excludedSkills = {
	"cursor-team-kit/pr-review-canvas": "Renders into a Cursor Canvas, which pi has no equivalent for.",
	"cursor-team-kit/thermo-nuclear-code-quality-review":
		"Byte-identical duplicate of thermos/thermo-nuclear-code-quality-review; the thermos copy ships next to the thermos skill that drives it.",
	"orchestrate/orchestrate": "Spawns Cursor cloud agents through @cursor/sdk and needs a Cursor API key; nothing to run against outside Cursor.",
	"noodle/unslop":
		"Name collision with pstack/unslop. pstack's is the later revision of the same text and is the one lead-mode routes to.",
	"noodle/noodle": "Operates the Noodle CLI and .noodle.toml; factory does not run Noodle.",
	"noodle/schedule": "Noodle's order scheduler (.noodle/mise.json, orders-next.json); Noodle-runtime only.",
	"noodle/quality": "Noodle post-cook stage gate that emits Noodle stage_message events; Noodle-runtime only.",
	"noodle/execute": "Built on `noodle worktree` and `noodle event emit`; lead-mode playbooks cover implementation.",
	"noodle/worktree": "Every step is a `noodle worktree` command; factory's worktree rules live in AGENTS.md and runtime-conventions.",
	"noodle/testing": "TDD for Noodle's own Go fixture layout (testdata/), not a general workflow.",
	"noodle/codex": "Delegates to the Codex CLI; factory delegates through pi's subagent tool and the Maximal model seats.",
	"noodle/adversarial-review":
		"Hard-requires shelling out to the `codex`/`claude` CLIs and forbids subagents; pstack's interrogate/arena give cross-model review on factory's seats.",
	"noodle/find-skills": "Installs third-party skills ad hoc, bypassing factory's vendor-plus-overlay policy.",
};

/** `<source>/<skill dir>` -> new skill name, for collisions where both skills ship. */
export const renamedSkills = {
	"noodle/reflect": {
		to: "noodle-reflect",
		why: "Name collision with pstack/reflect (transcript review with reviewer subagents), which lead-mode routes to. Noodle's persists learnings into the brain/ vault, a different job, so it ships under a prefixed name.",
	},
};

/** `<source>/<agent file stem>` -> reason it does not ship. */
export const excludedAgents = {
	"pstack/poteto-agent": "Replaced by the hand-written agents/lead-agent.md.",
	"cursor-team-kit/thermo-nuclear-code-quality-review":
		"Same role as thermos/thermo-nuclear-code-quality-review-subagent, which thermos names; shipping both would duplicate the reviewer.",
};

/** Agent frontmatter keys with no pi meaning. Dropped so agents inherit the parent model. */
export const droppedAgentKeys = ["model", "is_background"];

/**
 * The hard rule: the role is "lead". Applied to every generated path and text file,
 * before the Cursor translations below.
 */
export const leadRename = [
	[/poteto's/g, "the lead's"],
	[/Poteto's/g, "The lead's"],
	[/POTETO/g, "LEAD"],
	[/Poteto/g, "Lead"],
	[/poteto/g, "lead"],
];

/**
 * Cursor -> pi rewrites for generated Markdown. Only rewrites that read correctly
 * everywhere they match. Everything else (Task, AskQuestion, /loop, readonly,
 * agent-transcripts) is explained once by extensions/runtime-conventions.
 */
export const markdownRewrites = [
	// Model roles become factory agents (agents/*.md pins each seat's model).
	[/`claude-opus-4-8-thinking-xhigh`, `gpt-5\.5-high-fast`, `composer-2\.5-fast`/g, "`opus`, `gpt`, `gemini`"],
	[/claude-opus-4-8-thinking-xhigh/g, "opus"],
	[/gpt-5\.5-high-fast/g, "gpt"],
	[/composer-2\.5-fast/g, "fast"],
	// Skill locations.
	[/~\/\.cursor\/skills\//g, "~/.pi/agent/skills/"],
	[/\.cursor\/skills\//g, ".pi/skills/"],
	[/plugin-installed paths under `~\/\.cursor\/plugins\/`/g, "package-installed skills listed in your system prompt"],
	// Cursor's built-in authoring skill -> the shipped skill-creator skill.
	[/Cursor's built-in `create-skill` skill/g, "the `skill-creator` skill"],
	[/Cursor's built-in `create-skill`/g, "the `skill-creator` skill"],
	[/\(Cursor's built-in for authoring SKILL\.md files\)/g, "(the skill for authoring SKILL.md files)"],
	[/\bcreate-skill\b/g, "skill-creator"],
	// Transcripts: pi keeps sessions per cwd; runtime-conventions names the directory.
	[/`~\/\.cursor\/projects\/<workspace-slug>\/agent-transcripts\/`/g, "the workspace's `agent-transcripts/` directory (the system prompt names the path)"],
	[/~\/\.cursor\/projects\//g, "~/.pi/agent/sessions/"],
	// Plugin names and Cursor built-ins in prose.
	[/ from the `cursor-team-kit` plugin/g, ""],
	[/`cursor-team-kit` publishes/g, "factory ships"],
	[/Cursor's built-in \*\*babysit\*\* skill/g, "the **loop-on-ci** skill"],
	[/a Cursor restart/g, "a session restart"],
	[/"restart Cursor"/g, '"restart the session"'],
	[/recent Cursor chats/g, "recent pi sessions"],
	[/list the available MCPs from the Cursor environment/g, "list the MCP tools available in this session"],
	[/Otherwise inspect the `mcps\/` directory Cursor exposes for enabled MCP servers\./g, "Otherwise treat the tools in your system prompt as the full set."],
	[/the built-in \*\*babysit\*\* skill/g, "the **get-pr-comments** skill"],
	// continual-learning state lives under .pi/ instead of Cursor's hook state dir.
	[/\.cursor\/hooks\/state\//g, ".pi/state/"],
];
