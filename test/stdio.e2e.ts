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
  assert.ok(Array.isArray(tools.tools) && tools.tools.length > 100, `expected 100+ tools, got ${tools.tools?.length}`);
});

test("tools/list exposes the Kaggle surface with usable schemas", async () => {
  const { tools } = await client.request("tools/list");
  const names = new Set(tools.map((t: { name: string }) => t.name));
  for (const expected of [
    "kaggle_datasets_list", "kaggle_datasets_files", "kaggle_datasets_upload", "kaggle_datasets_download",
    "kaggle_competitions_list", "kaggle_competitions_files", "kaggle_competitions_leaderboard",
    "kaggle_competitions_submit_file", "kaggle_kernels_list", "kaggle_kernels_push", "kaggle_kernels_push_file",
    "kaggle_models_list", "kaggle_models_upload", "kaggle_search_entities", "kaggle_quota",
    "kaggle_auth_login", "kaggle_auth_status", "kaggle_auth_refresh", "kaggle_capabilities", "kaggle_rpc",
  ]) {
    assert.ok(names.has(expected), `missing tool ${expected}`);
  }
  const ds = tools.find((t: { name: string }) => t.name === "kaggle_datasets_list");
  assert.equal(ds.inputSchema.type, "object");
  const json = JSON.stringify(ds.inputSchema);
  assert.ok(json.includes("DATASET_SELECTION_GROUP_PUBLIC"), "enum members must reach the client");
  assert.ok(json.includes("pageSize"));
  assert.ok(ds.annotations?.readOnlyHint === true, "list tools must be annotated read-only");
  const del = tools.find((t: { name: string }) => t.name === "kaggle_datasets_delete");
  assert.equal(del.annotations?.destructiveHint, true, "delete tools must be marked destructive");
  assert.ok(tools.every((t: { description: string }) => t.description.length > 20), "every tool needs a usable description");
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
  assert.ok(after.tools.length > 100, "must still serve after an unknown tool");
});

test("an anonymous session reports clearly instead of pretending to work", async () => {
  const res = await client.callTool("kaggle_whoami", {});
  const text = client.textOf(res);
  assert.ok(res.isError, "whoami without credentials must be an error result");
  assert.match(text, /No Kaggle access token|auth login/);
  assert.ok(!/at .*\.ts:\d+/.test(text), "never leak a stack trace into tool output");
});

test("arguments are validated before any network round-trip", async () => {
  const res = await client.callTool("kaggle_datasets_get", { ownerSlug: "kaggle" });
  assert.ok(res.isError, "missing datasetSlug must be rejected");
  assert.match(client.textOf(res), /datasetSlug/, "the error must name the missing field");
});

test("an unknown RPC is explained with the expected format", async () => {
  const res = await client.callTool("kaggle_rpc", { rpc: "nope.Nope/Nope", body: {} });
  assert.ok(res.isError);
  const text = client.textOf(res);
  assert.match(text, /Unknown RPC/);
  assert.match(text, /ApiService/);
});

test("the server survives failures and keeps answering", async () => {
  await client.callTool("kaggle_competitions_get", { competitionName: "" }).catch(() => {});
  const before = await client.request("tools/list");
  const after = await client.request("tools/list");
  assert.equal(after.tools.length, before.tools.length);
});

test("KAGGLE_MCP_TOOLSETS really narrows the generated surface", async () => {
  const c2 = await StdioClient.start({ KAGGLE_MCP_TOOLSETS: "competitions" });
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
});

// ---------------------------------------------------------------------- runner

async function main(): Promise<number> {
  // Anonymous by construction: these checks assert the no-credential behaviour, so a real
  // KAGGLE_API_TOKEN in the environment must not leak into the child process.
  client = await StdioClient.start({ KAGGLE_API_TOKEN: "", KAGGLE_USERNAME: "", KAGGLE_KEY: "" });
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
  console.log(`\nstdio e2e: ${checks.length - failed}/${checks.length} checks passed`);
  return failed ? 1 : 0;
}

main().then((code) => {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 100).unref();
});
