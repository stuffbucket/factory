/**
 * Pure pieces of a telemetry-logs record: its severity and the owner tag that prefixes `_msg`.
 */
import { basename } from "node:path";
import { ADHOC } from "../../lib/identity.ts";
import type { Level } from "../../lib/telemetry.ts";

type Fields = Readonly<Record<string, unknown>>;

/** Severity of a record from its event and fields. First matching rule wins. */
export function levelOf(event: string, fields: Fields): Level {
  const status = fields.status;
  const dropped = fields.telemetry_dropped;
  switch (event) {
    case "llm_response":
      if (fields.stop_reason === "error") return "error";
      if (fields.stop_reason === "aborted") return "warn";
      break;
    case "provider_response":
      if (status === 408 || status === 429) return "warn";
      if (typeof status === "number" && status >= 400) return "error";
      break;
    case "compaction":
      if (fields.ok === false) return fields.aborted ? "warn" : "error";
      break;
    case "agent_settled":
      if (fields.aborted === true) return "warn";
      break;
    case "session_shutdown":
      if (typeof dropped === "number" && dropped > 0) return "warn";
      break;
  }
  return fields.ok === false ? "warn" : "info";
}

/** `basename(cwd)` as a label: [A-Za-z0-9._-] only, at most `max` characters, "?" when there is no cwd. */
function cwdLabel(cwd: string | undefined, max: number): string {
  if (!cwd) return "?";
  return (
    basename(cwd)
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max) || "root"
  );
}

const TAG_ISSUES = 3;

/** `owner[#n,n,n[+k]]`: the factory (or, for an unconfigured run, its directory) and the issues held. */
export function ownerTag(factoryId: string, cwd: string | undefined, issues: readonly number[]): string {
  const owner = factoryId === ADHOC ? `${ADHOC}:${cwdLabel(cwd, 24)}` : factoryId;
  if (issues.length === 0) return owner;
  const more = issues.length > TAG_ISSUES ? `+${issues.length - TAG_ISSUES}` : "";
  return `${owner}#${issues.slice(0, TAG_ISSUES).join(",")}${more}`;
}
