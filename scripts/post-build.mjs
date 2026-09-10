/**
 * Post-build: make `dist/index.js` a real executable.
 *
 * package.json declares `bin: { "kaggle-mcp": "dist/index.js" }`, which npm executes directly
 * on POSIX — without a shebang the installed command fails there, and a non-executable mode is
 * just as broken. This adds the shebang and the exec bit instead of shipping a second wrapper file.
 */
import fs from "node:fs";
import path from "node:path";

const SHEBANG = "#!/usr/bin/env node\n";
const target = path.resolve(import.meta.dirname, "..", "dist", "index.js");

if (!fs.existsSync(target)) {
  console.error(`post-build: ${target} missing — run tsc first`);
  process.exit(1);
}

let src = fs.readFileSync(target, "utf8");
if (!src.startsWith("#!")) src = SHEBANG + src;
fs.writeFileSync(target, src, { mode: 0o755 });
try {
  fs.chmodSync(target, 0o755);
} catch {
  /* Windows: the exec bit is a no-op; npm handles .cmd shims itself */
}

const first = fs.readFileSync(target, "utf8").split("\n")[0];
const mode = (fs.statSync(target).mode & 0o111) !== 0;
console.log(`post-build: ${path.relative(process.cwd(), target)} first-line=${JSON.stringify(first)} executable=${mode}`);
if (!first.startsWith("#!")) process.exit(1);
