// One generation per process; spawns the next with no env option, as pi-subagent does.
import { execFileSync } from "node:child_process";
import { linkChildren } from "./index.ts";
import { getProcessIdentity } from "../../lib/identity.ts";

const depth = Number(process.argv[2]);
const self = getProcessIdentity();
linkChildren(process.env, self);
const copy = (await import("../../lib/identity.ts?copy")).getProcessIdentity();
const lines = [JSON.stringify({ self, copy })];
if (depth > 0) lines.push(execFileSync(process.execPath, [import.meta.filename, String(depth - 1)], { encoding: "utf8" }).trim());
console.log(lines.join("\n"));
