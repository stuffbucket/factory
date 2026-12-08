// runtime-conventions: appends factory's Cursor-to-pi runtime conventions
// (conventions.md) to the system prompt before every agent run, naming the
// lead-mode SKILL.md path that pi loaded.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TEMPLATE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "conventions.md"), "utf8").trim();
const HEADING = TEMPLATE.split("\n", 1)[0];

export interface ConventionInputs {
	sessionDir: string;
	sessionFile: string | undefined;
	/** Absolute SKILL.md of the lead-mode `/skill:lead-mode` would load; undefined when none is loaded. */
	leadModeSkill: string | undefined;
}

/** The conventions text with this session's transcript paths and lead-mode path filled in. */
export function renderConventions({ sessionDir, sessionFile, leadModeSkill }: ConventionInputs): string {
	return TEMPLATE.replaceAll("{{SESSION_DIR}}", sessionDir)
		.replaceAll("{{SESSION_FILE}}", sessionFile ?? "(none: this session is ephemeral)")
		.replaceAll("{{LEAD_MODE_SKILL}}", leadModeSkill ?? "(not loaded in this session, so skip this section)");
}

export default function runtimeConventions(pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event, ctx) => {
		if (event.systemPrompt.includes(HEADING)) return undefined;
		const conventions = renderConventions({
			sessionDir: ctx.sessionManager.getSessionDir(),
			sessionFile: ctx.sessionManager.getSessionFile(),
			leadModeSkill: event.systemPromptOptions.skills.find((s) => s.name === "lead-mode")?.filePath,
		});
		return { systemPrompt: `${event.systemPrompt}\n\n${conventions}\n` };
	});
}
