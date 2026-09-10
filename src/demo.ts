/**
 * In-process MCP handshake harness (`kaggle-mcp demo`).
 *
 * Speaks the real protocol through the SDK's in-memory transport pair — client and server in
 * one process — so tools/list and tools/call can be verified without any MCP client installed
 * and without network access. This is the CI/acceptance path for CP11.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createKaggleServer, type KaggleServer } from "./server.js";

export interface DemoOptions {
  toolName?: string;
  args?: Record<string, unknown>;
  /** Skip live calls (offline mode). */
  offline?: boolean;
}

function short(s: string, n = 260): string {
  return s.length > n ? s.slice(0, n) + `… (+${s.length - n} chars)` : s;
}

export async function demo(opts: DemoOptions = {}): Promise<number> {
  const server: KaggleServer = await createKaggleServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.mcp.connect(serverTransport);
  const client = new Client({ name: "kaggle-mcp-demo", version: "1.0.0" });
  await client.connect(clientTransport);

  const info = client.getServerCapabilities?.() ?? {};
  const serverInfo = (client as unknown as { getServerVersion?: () => unknown }).getServerVersion?.();
  console.log("== initialize ==");
  console.log("server:", JSON.stringify(serverInfo ?? { name: "kaggle-mcp", version: "1.0.0" }));
  console.log("capabilities:", Object.keys(info).join(", "));

  const tools = await client.listTools();
  console.log(`\n== tools/list == ${tools.tools.length} tools`);
  const withSchema = tools.tools.filter((t) => t.inputSchema?.properties && Object.keys(t.inputSchema.properties).length);
  const withEnum = tools.tools.filter((t) => JSON.stringify(t.inputSchema ?? {}).includes('"enum"'));
  const withAnnot = tools.tools.filter((t) => t.annotations);
  console.log(`  ${withSchema.length} expose typed properties`);
  console.log(`  ${withEnum.length} expose enum value lists`);
  console.log(`  ${withAnnot.length} carry behaviour annotations (readOnly/destructive)`);
  console.log("  sample:", tools.tools.slice(0, 8).map((t) => t.name).join(", "));
  const listTool = tools.tools.find((t) => t.name === "kaggle_datasets_list");
  if (listTool) {
    console.log("\n== kaggle_datasets_list inputSchema ==");
    console.log(JSON.stringify(listTool.inputSchema, null, 1).slice(0, 1400));
  }

  const resources = await client.listResources().catch((e) => ({ resources: [] as Array<{ uri: string; name: string }> , _error: (e as Error).message }));
  const resList = (resources.resources ?? []) as Array<{ uri: string }>;
  console.log(`\n== resources/list == ${resList.length} entries: ${resList.map((r) => r.uri).join(", ")}`);
  const prompts = await client.listPrompts().catch(() => ({ prompts: [] }));
  console.log(`== prompts/list == ${(prompts.prompts ?? []).map((p: { name: string }) => p.name).join(", ") || "none"}`);

  const calls: Array<[string, Record<string, unknown>]> = opts.toolName
    ? [[opts.toolName, opts.args ?? {}]]
    : opts.offline
      ? [
          ["kaggle_auth_status", {}],
          ["kaggle_rpc", { rpc: "nope.Nope/Nope", body: {} }],
        ]
      : [
          ["kaggle_whoami", {}],
          ["kaggle_competitions_list", { pageSize: 2 }],
          ["kaggle_datasets_list", { pageSize: 2, group: "public", sortBy: "hottest" }],
          ["kaggle_kernels_list", { pageSize: 2, user: process.env.KAGGLE_MCP_DEMO_USER }],
          ["kaggle_competitions_files", { competitionName: "titanic" }],
          ["kaggle_competitions_leaderboard", { competitionName: "titanic", pageSize: 3 }],
          ["kaggle_competitions_download_file", { competitionName: "titanic", fileName: "gender_submission.csv" }],
          ["kaggle_models_list", { pageSize: 2 }],
          ["kaggle_search_entities", { query: "titanic", types: ["COMPETITION", "DATASET"] }],
          ["kaggle_quota", {}],
          ["kaggle_capabilities", {}],
        ];

  console.log("\n== tools/call ==");
  let failures = 0;
  for (const [name, args] of calls) {
    const t0 = Date.now();
    const res = await client.callTool({ name, arguments: args }).catch((e) => ({ isError: true, content: [{ type: "text", text: String((e as Error).message) }] }));
    const text = (res.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
    const bad = !!res.isError;
    if (bad) failures++;
    console.log(`  ${bad ? "✗" : "✓"} ${name} (${Date.now() - t0}ms) ${short(text.replace(/\s+/g, " "), 200)}`);
  }

  await client.close();
  await server.mcp.close();
  console.log(`\ndemo: ${tools.tools.length} tools, ${calls.length - failures}/${calls.length} calls ok`);
  return failures === calls.length && calls.length > 1 ? 1 : 0;
}
