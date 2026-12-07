// Every bare import in factory code must be declared in package.json.
// pnpm doesn't hoist transitive deps, so an undeclared import works under npm and then breaks on CI.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("..", import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);

function* walk(dir) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name === "node_modules") continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) yield* walk(p);
		else if (/\.(ts|mjs|js)$/.test(e.name)) yield p;
	}
}

test("bare imports are declared dependencies", () => {
	const missing = [];
	for (const dir of ["extensions", "lib", "scripts", "bin"]) {
		let files;
		try { files = [...walk(join(root, dir))]; } catch { continue; }
		for (const file of files) {
			const src = readFileSync(file, "utf8");
			for (const [, spec] of src.matchAll(/(?:from|import)\s*\(?\s*["']([^"'./][^"']*)["']/g)) {
				if (spec.startsWith("node:")) continue;
				const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
				if (!declared.has(name)) missing.push(`${file.slice(root.length)}: ${name}`);
			}
		}
	}
	assert.deepEqual(missing, []);
});
