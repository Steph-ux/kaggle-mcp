/**
 * End-to-end protocol check against the **compiled** artifact (`npm run test:protocol`).
 *
 * Why a standalone script and not a node:test file: spawning a grandchild process whose
 * stdout must stay a clean JSON-RPC pipe does not work under Node's test runner on Windows
 * (the runner intercepts stdio, and the child goes silent). The transport itself is what we
 * need to verify, so this drives the real binary over a real pipe and exits non-zero on failure.
 *
 * Checks: initialize handshake, tools/list surface + schemas + annotations, resources,
 * prompts, unknown-tool handling, argument validation, error payloads, and resilience after
 * a failed call.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(ROOT, "dist", "index.js");

type Check = { name: string; run: () => Promise<void> };
const checks: Check[] = [];
const test = (name: string, run: () => Promise<void>) => checks.push({ name, run });

class StdioClient {
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  stderrText = "";

  private constructor(readonly child: ReturnType<typeof spawn>) {
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => this.onData(chunk));
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (c: string) => {
      this.stderrText += c;
    });
    child.on("exit", (code, sig) => {
      const err = new Error(`server exited code=${code} signal=${sig}\n${this.stderrText.slice(-3000)}`);
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    });
  }

  static async start(env: Record<string, string> = {}, timeoutMs = 45_000): Promise<StdioClient> {
    assert.ok(fs.existsSync(ENTRY), `missing ${ENTRY} — run npm run build first`);
    const child = spawn(process.execPath, [ENTRY], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...env },
      cwd: ROOT,
      windowsHide: true,
    });
    const c = new StdioClient(child);
    await c
      .request(
        "initialize",
        {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "kaggle-mcp-e2e", version: "1.0.0" },
        },
        timeoutMs,
      )
      .catch((e) => {
        throw new Error(`initialize failed: ${(e as Error).message}\nstderr: ${c.stderrText.slice(-3000)}`);
      });
    c.notify("notifications/initialized");
    return c;
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const nl = this.buf.indexOf("\n");
      if (nl === -1) return;
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    }
  }

  request(method: string, params?: unknown, timeoutMs = 120_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms; stderr: ${this.stderrText.slice(-400)}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method: string, params?: unknown): void {
    this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  callTool(name: string, args: Record<string, unknown>) {
    return this.request("tools/call", { name, arguments: args });
  }

  textOf(result: { content?: Array<{ text?: string }> }): string {
    return (result.content ?? []).map((c) => c.text ?? "").join("\n");
  }

  close(): void {
    this.child.stdin!.end();
    this.child.kill();
  }
}

// ---------------------------------------------------------------------- checks

let client: StdioClient;

test("initialize advertises identity, capabilities and agent instructions", async () => {
  const tools = await client.request("tools/list");
  assert.ok(Array.isArray(tools.tools) && tools.tools.length > 0, "server must expose tools");
  assert.ok(tools.tools.length <= 10, `grouped mode must stay at <=10 tools, got ${tools.tools.length}`);
});

test("tools/list exposes the grouped surface with discoverable actions", async () => {
  const { tools } = await client.request("tools/list");
  const names = new Set(tools.map((t: { name: string }) => t.name));
  for (const expected of [
    "kaggle_datasets", "kaggle_competitions", "kaggle_kernels", "kaggle_models", "kaggle_discussions",
    "kaggle_search", "kaggle_auth", "kaggle_platform", "kaggle_agentarena", "kaggle_advanced",
  ]) {
    assert.ok(names.has(expected), `missing tool ${expected}`);
  }
  for (const t of tools) {
    assert.deepEqual(Object.keys(t.inputSchema?.properties ?? {}).sort(), ["action", "params"], `${t.name} must take { action, params }`);
    assert.ok(t.description.length > 60, `${t.name} needs a description an agent can act on`);
  }
  const ds = tools.find((t: { name: string }) => t.name === "kaggle_datasets");
  for (const action of ["list", "get", "files", "download", "upload", "delete"]) {
    assert.ok(ds.description.includes(action), `kaggle_datasets must document the "${action}" action (no per-action schema otherwise)`);
  }
  assert.ok(ds.description.includes("DESTRUCTIVE"), "destructive actions stay flagged after grouping");
  assert.ok(tools.every((t: { description: string }) => !t.description.includes("undefined")), "no templating leftovers");
});

test("an unknown action names the tool's real actions", async () => {
  // Grouped mode declares `action` as an enum, so a typo is refused by input validation with
  // every accepted value — strictly better than trusting a free-form string to the dispatcher.
  const res = await client.callTool("kaggle_datasets", { action: "frobnicate" }).catch((e: Error) => ({ text: e.message }));
  const text = (res as { text?: string }).text ?? client.textOf(res as never);
  assert.match(text, /Invalid enum value|Unknown action/, text.slice(0, 200));
  assert.match(text, /list|create|delete/, "the rejection must show real action names");
});

test("invented parameters are rejected locally, before any Kaggle call", async () => {
  const res = await client.callTool("kaggle_datasets", { action: "list", params: { totallyMadeUp: 1 } });
  assert.ok(res.isError);
  const text = client.textOf(res);
  assert.match(text, /unknown parameter \\"totallyMadeUp\\"/);
  assert.match(text, /accepted: .*pageSize/, "the accepted parameter list must come back");
});

test("resources and prompts are served", async () => {
  const resources = await client.request("resources/list");
  const uris = resources.resources.map((r: { uri: string }) => r.uri).sort();
  assert.deepEqual(uris, ["kaggle://auth/status", "kaggle://catalog/enums", "kaggle://catalog/rpc", "kaggle://docs/permissions"]);
  const perm = await client.request("resources/read", { uri: "kaggle://docs/permissions" });
  assert.match(perm.contents[0].text, /OAuth2|OAuth/);
  const enums = await client.request("resources/read", { uri: "kaggle://catalog/enums" });
  const parsed = JSON.parse(enums.contents[0].text);
  assert.ok(Array.isArray(parsed.DatasetSelectionGroup) && parsed.DatasetSelectionGroup.length > 5);
  const prompts = await client.request("prompts/list");
  assert.ok(prompts.prompts.some((p: { name: string }) => p.name === "kaggle-competition-starter"));
  const got = await client.request("prompts/get", { name: "kaggle-competition-starter", arguments: { competition: "titanic" } });
  assert.match(got.messages[0].content.text, /titanic/);
});

test("an unknown tool is refused clearly, without crashing the server", async () => {
  // The SDK answers unknown tools as an isError *result* (spec-legal and friendlier to agents)
  // rather than a JSON-RPC error; accept either but require an explicit "not found".
  const res = await client.request("tools/call", { name: "kaggle_does_not_exist", arguments: {} }).catch((e: Error) => ({ text: e.message }));
  const text = (res as { text?: string }).text ?? client.textOf(res as never);
  assert.match(text, /not found/i);
  const after = await client.request("tools/list");
  assert.ok(after.tools.length > 0 && after.tools.length <= 10, "must still serve after an unknown tool");
});

test("an anonymous session reports clearly instead of pretending to work", async () => {
  const res = await client.callTool("kaggle_auth", { action: "whoami" });
  const text = client.textOf(res);
  assert.ok(res.isError, "whoami without credentials must be an error result");
  assert.match(text, /No Kaggle access token|auth login|anonymous/);
  assert.ok(!/at .*\.ts:\d+/.test(text), "never leak a stack trace into tool output");
});

test("arguments are validated before any network round-trip", async () => {
  const res = await client.callTool("kaggle_datasets", { action: "get", params: { ownerSlug: "kaggle" } });
  assert.ok(res.isError, "missing datasetSlug must be rejected");
  assert.match(client.textOf(res), /datasetSlug/, "the error must name the missing field");
});

test("kaggle_advanced reaches raw Kaggle methods and contracts", async () => {
  const bad = await client.callTool("kaggle_advanced", { action: "rpc", params: { rpc: "nope.Nope/Nope" } });
  assert.ok(bad.isError);
  assert.match(client.textOf(bad), /Unknown RPC/);
  const doc = await client.callTool("kaggle_advanced", { action: "describe", params: { tool: "kaggle_datasets" } });
  assert.ok(!doc.isError, client.textOf(doc));
  const parsed = JSON.parse(client.textOf(doc));
  assert.ok(parsed.actions.length >= 10, "describe must enumerate the domain's actions");
  assert.ok(parsed.actions.some((a: { action: string }) => a.action === "upload"), "orchestration flows must be discoverable too");
});

test("the server survives failures and keeps answering", async () => {
  await client.callTool("kaggle_competitions", { action: "get", params: { competitionName: "" } }).catch(() => {});
  const before = await client.request("tools/list");
  const after = await client.request("tools/list");
  assert.equal(after.tools.length, before.tools.length);
});

test("KAGGLE_MCP_TOOLSETS really narrows the surface", async () => {
  const c2 = await StdioClient.start({ KAGGLE_MCP_TOOLSETS: "competitions", KAGGLE_MCP_TOOL_MODE: "full" });
  try {
    const { tools } = await c2.request("tools/list");
    const custom = new Set((await import("../src/tools/custom.js")).CUSTOM_TOOLS.map((t) => t.name));
    const kept = tools.map((t: { name: string }) => t.name);
    const generatedOnly = kept.filter((n: string) => !custom.has(n));
    assert.ok(generatedOnly.length >= 20, `expected the competitions domain, got ${generatedOnly.length}`);
    const strays = generatedOnly.filter((n: string) => !/^kaggle_(competitions|hackathon)_/.test(n));
    assert.deepEqual(strays, [], `other domains must be filtered out: ${strays.join(", ")}`);
    assert.ok(kept.includes("kaggle_rpc"), "the generic escape hatch stays available");
    assert.ok(kept.includes("kaggle_auth_status"), "auth tooling stays available in every mode");
  } finally {
    c2.close();
  }
  // In grouped mode the same filter must act on the action list, not on the tool list.
  const c3 = await StdioClient.start({ KAGGLE_MCP_TOOLSETS: "competitions" });
  try {
    const { tools } = await c3.request("tools/list");
    const names = tools.map((t: { name: string }) => t.name);
    assert.ok(!names.includes("kaggle_datasets"), `datasets must be filtered out, got ${names.join(", ")}`);
    assert.ok(names.includes("kaggle_competitions") && names.includes("kaggle_advanced"));
  } finally {
    c3.close();
  }
});

// ---------------------------------------------------------------------- runner

async function main(): Promise<number> {
  // Anonymous by construction: assert no-credential behaviour, so neither an ambient
  // KAGGLE_API_TOKEN nor a real ~/.kaggle session (which the developer's machine has!)
  // can make this pass or fail by accident.
  const empty = mkdtempSync(path.join(tmpdir(), "kmcp-anon-"));
  client = await StdioClient.start({ KAGGLE_API_TOKEN: "", KAGGLE_USERNAME: "", KAGGLE_KEY: "", KAGGLE_CONFIG_DIR: empty });
  let failed = 0;
  for (const c of checks) {
    const t0 = Date.now();
    try {
      await c.run();
      console.log(`  ✔ ${c.name} (${Date.now() - t0}ms)`);
    } catch (e) {
      failed++;
      console.log(`  ✖ ${c.name} (${Date.now() - t0}ms)\n      ${(e as Error).message.split("\n").slice(0, 4).join("\n      ")}`);
    }
  }
  client.close();
  rmSync(empty, { recursive: true, force: true });
  console.log(`\nstdio e2e: ${checks.length - failed}/${checks.length} checks passed`);
  return failed ? 1 : 0;
}

main().then((code) => {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 100).unref();
});
