// runtime-conventions: appends factory's Cursor-to-pi runtime conventions
// (conventions.md) to the system prompt before every agent run.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TEMPLATE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "conventions.md"), "utf8").trim();
const HEADING = TEMPLATE.split("\n", 1)[0];

export interface SessionPaths {
	sessionDir: string;
	sessionFile: string | undefined;
}

/** The conventions text with this session's transcript paths filled in. */
export function renderConventions({ sessionDir, sessionFile }: SessionPaths): string {
	return TEMPLATE.replaceAll("{{SESSION_DIR}}", sessionDir).replaceAll(
		"{{SESSION_FILE}}",
		sessionFile ?? "(none: this session is ephemeral)",
	);
}

export default function runtimeConventions(pi: ExtensionAPI) {
	pi.on("before_agent_start", async (event, ctx) => {
		if (event.systemPrompt.includes(HEADING)) return undefined;
		const conventions = renderConventions({
			sessionDir: ctx.sessionManager.getSessionDir(),
			sessionFile: ctx.sessionManager.getSessionFile(),
		});
		return { systemPrompt: `${event.systemPrompt}\n\n${conventions}\n` };
	});
}
