# telemetry-skills

Reports which skills and subagent roles this agent uses, as facts on `pi.events` channel `factory:telemetry`; telemetry-logs and telemetry-metrics ship them.

- **Skill load** (`skill_loaded`, `factory_skill_loads_total{skill,file,via}`): a successful `read` of a file inside a loaded skill's directory (`via=read`), or a `/skill:<name>` prompt that pi expanded (`via=command`). `file` is relative to the skill directory, e.g. `playbooks/feature.md`. Reads through `@`, `~`, relative paths and symlinks resolve to the same skill.
- **Subagent spawn** (`subagent_spawned`, `factory_subagent_spawns_total{agent}`): one per role in an executed `subagent` call (`agent`, each `tasks[]` or `chain[]` entry), with `mode` and `ok`. Role names that aren't plain identifiers are recorded as `invalid`.

Never recorded: file contents, prompts, command arguments, task text, or any path outside a skill directory. Blocked calls and failed reads are not counted. `FACTORY_TELEMETRY_CONTENT` changes nothing here.

Env: `FACTORY_TELEMETRY=0` disables. Schema and queries: [docs/telemetry.md](../../docs/telemetry.md).
