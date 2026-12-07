// Real-hc checks. Skipped when factory's hc is not built (CI has only node).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const hc = join(process.env.FACTORY_HOME ?? join(homedir(), ".local/state/factory"), "bin/hc");
const skip = existsSync(hc) ? false : `factory hc not built at ${hc} (scripts/build-hc.sh)`;

test("hc matches upstream at the pin (version, schema, OSC 7501 round trip)", { skip }, () => {
	const out = execFileSync(join(root, "scripts/check-hc-compat.sh"), { encoding: "utf8" });
	assert.doesNotMatch(out, /^FAIL/m, out);
	assert.match(out, /OSC 7501 from herdr-status read by hc/);
});
