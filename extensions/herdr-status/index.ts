// herdr-status: report headless pi's lifecycle to herdr-core (hc) through OSC 7501,
// the Program Status Protocol hc reads from a terminal's output.
//
// Stock pi already reports OSC 7501 itself in interactive (TUI) mode. It does not in
// print/json/rpc mode, which is how factory runs workers (`hc run --bg ... pi -p "task"`).
// This extension fills only that gap, with pi's own encoder and pi's own state words,
// so `hc ls` / `hc wait` and herdr apps see the same status either way.
// No-op outside an hc terminal, in TUI mode, when stdout is not a TTY, or with PI_PROGRAM_STATUS=0.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatProgramStatus, type ProgramStatus } from "@earendil-works/pi-tui";

export interface HerdrStatusOptions {
	env?: NodeJS.ProcessEnv;
	/** Writes raw bytes to the terminal hc reads. Default: stdout, only when it is a TTY. */
	write?: (bytes: string) => void;
}

type Status = Omit<ProgramStatus, "app">;

function stdoutWriter(): ((bytes: string) => void) | undefined {
	// A pi whose stdout is piped (e.g. a nested `pi -p` run by a tool) is not the program hc watches.
	if (!process.stdout.isTTY) return undefined;
	return (bytes) => void process.stdout.write(bytes);
}

const firstLine = (text: string | undefined) => text?.split(/\r?\n/, 1)[0]?.trim() || "Error";

export function herdrStatus(pi: ExtensionAPI, opts: HerdrStatusOptions = {}): void {
	const env = opts.env ?? process.env;
	if (!env.HC_TERMINAL_ID || env.PI_PROGRAM_STATUS === "0") return;

	let write: ((bytes: string) => void) | undefined;
	let active = false;
	let result: Status = { state: "done" };
	let resting: Status = { state: "idle" };
	const prompts: Status[] = [];
	let last = "";

	const publish = () => {
		if (!write) return;
		const status: Status = prompts.at(-1) ?? (active ? { state: "working" } : resting);
		const bytes = formatProgramStatus({ ...status, app: "pi" });
		if (bytes === last) return;
		last = bytes;
		try {
			write(bytes);
		} catch {
			// Status is best effort; never break the agent over it.
		}
	};

	pi.on("session_start", (_event, ctx) => {
		write = ctx.mode === "tui" ? undefined : (opts.write ?? stdoutWriter());
		active = ctx.isIdle() === false; // a reload can land mid-run
		publish();
	});

	pi.on("agent_start", () => {
		active = true;
		result = { state: "done" };
		publish();
	});

	pi.on("message_end", (event) => {
		const m = event.message as { role?: string; stopReason?: string; errorMessage?: string };
		if (m.role !== "assistant") return;
		// Retries may follow; the last assistant message decides the outcome at agent_settled.
		result = m.stopReason === "error" ? { state: "error", message: firstLine(m.errorMessage) } : { state: "done" };
	});

	pi.on("agent_settled", (event) => {
		active = false;
		resting = event.aborted ? { state: "idle" } : result;
		publish();
	});

	pi.on("ui_prompt_start", (event) => {
		prompts.push({ state: "blocked", kind: event.kind === "confirm" ? "permission" : "question", message: event.title });
		publish();
	});

	pi.on("ui_prompt_end", () => {
		prompts.pop();
		publish();
	});
}

export default function (pi: ExtensionAPI): void {
	herdrStatus(pi);
}
