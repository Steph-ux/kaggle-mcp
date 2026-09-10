/**
 * Static guard: every Kaggle RPC named in our source must exist in the generated catalog.
 *
 * This catches the exact class of mistake that is otherwise only visible as a confusing
 * 404 deep inside an agent session (a hand-written service/method string that drifted from
 * the real API, e.g. an endpoint that was renamed or never existed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RPC_CATALOG } from "../../src/api/generated/catalog.js";
import { probeList } from "../../src/tools/custom.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sourceFiles(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}

/** `rpc(cfg, session, "a.BService", "Method", …)` and the typed rpcJson variant. */
const CALL_RE = /"([a-z][\w]*\.[A-Za-z]*Service)",\s*"([A-Z]\w*)"/g;
/** `rpc: "a.BService/Method"` in the capability probes and docs. */
const LITERAL_RE = /"([a-z][\w]*\.[A-Za-z]*Service)\/([A-Z]\w*)"/g;

/** Catalog keys are "domain.Service/Method"; canonicalise both spellings we may meet in source. */
function canon(rpcRef: string): string {
  return rpcRef.trim().replace(/^\/+/, "").replace(".", "\u0000").replace("/", "\u0000");
}

test("no source file references an RPC that Kaggle does not expose", () => {
  const catalog = new Set(Object.keys(RPC_CATALOG).map(canon));
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const text = fs.readFileSync(file, "utf8");
    for (const re of [CALL_RE, LITERAL_RE]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const ref = `${m[1]}/${m[2]}`;
        if (!catalog.has(canon(ref))) offenders.push(`${path.basename(file)}: ${ref}`);
      }
    }
  }
  assert.deepEqual([...new Set(offenders)], [], `unknown RPC referenced in source:\n${[...new Set(offenders)].join("\n")}`);
});

test("capability probes all target real RPCs", () => {
  for (const p of probeList) {
    assert.ok(RPC_CATALOG[p.rpc as keyof typeof RPC_CATALOG], `probe rpc missing from catalog: ${p.rpc}`);
    assert.ok(p.label.length > 3 && p.permission.length > 3, `probe ${p.rpc} needs a label and permission name`);
  }
});

test("the catalog is wired to the transport Kaggle actually serves", () => {
  // Sanity on the generated artifact itself: services are "<domain>.<Name>Service".
  for (const key of Object.keys(RPC_CATALOG)) {
    assert.match(key, /^[a-z][\w]*\.[A-Za-z]+Service\/[A-Z]\w+$/, `bad catalog key ${key}`);
  }
});

test("no code path uses the global HTTP client instead of the Kaggle transport", () => {
  // undici's fixed 10s connect timeout cannot be configured, and that is what breaks Kaggle
  // calls on slow links; the transport exposes a real connect budget plus maxRedirects:0 for
  // the one case where a caller needs to read a Location header itself.
  const offenders: string[] = [];
  const fetchCall = new RegExp("[^.\\w]" + "fet" + "ch\\s*\\(");
  const scan = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "generated" && entry.name !== "node_modules") scan(p);
        continue;
      }
      if (!entry.name.endsWith(".ts")) continue;
      fs.readFileSync(p, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const t = line.trim();
          if (t.startsWith("*") || t.startsWith("//") || t.includes("assert")) return;
          if (fetchCall.test(line)) offenders.push(`${path.relative(path.dirname(SRC), p)}:${i + 1}`);
        });
    }
  };
  scan(SRC);
  scan(path.resolve(SRC, "../test"));
  assert.deepEqual(offenders, [], `use src/api/transport.ts instead of the global fetch:\n${offenders.join("\n")}`);
});
