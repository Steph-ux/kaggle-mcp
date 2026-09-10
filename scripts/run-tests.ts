/** Runs every test file in its own process and prints one aggregate line per file. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const files = [
  ...fs.readdirSync(path.join(ROOT, "test", "unit")).filter((f) => f.endsWith(".test.ts")).map((f) => `test/unit/${f}`),
  ...fs.readdirSync(path.join(ROOT, "test", "integration")).filter((f) => f.endsWith(".test.ts")).map((f) => `test/integration/${f}`),
];
if (process.argv.includes("--no-live")) files.splice(files.indexOf("test/integration/live.test.ts"), 1);

let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", "--test-force-exit", "--test-timeout=60000", f], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 600_000,
    env: process.env,
  });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  const pass = Number(/^.?\s*pass (\d+)/m.exec(out)?.[1] ?? 0);
  const fail = Number(/^.?\s*fail (\d+)/m.exec(out)?.[1] ?? 0);
  const ok = r.status === 0 && fail === 0;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${f.padEnd(40)} pass=${pass} fail=${fail}`);
  if (!ok) {
    const detail = out.split("\n").filter((l) => /not ok|AssertionError|Error:/.test(l)).slice(0, 6);
    for (const d of detail) console.log(`        ${d.trim().slice(0, 160)}`);
  }
}
console.log(`\n${failed === 0 ? "ALL GREEN" : failed + " FILE(S) FAILING"} — ${files.length} files`);
process.exitCode = failed ? 1 : 0;
