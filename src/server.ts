/**
 * MCP server assembly: catalog-generated tools + custom orchestration tools + resources.
 *
 * Transports:
 *   stdio            default, for Claude Desktop / OpenCode / Cursor / Gemini CLI
 *   streamable HTTP  `--transport http`, mounted on /mcp with optional bearer auth
 *
 * Failure contract: a Kaggle 4xx/5xx never becomes a stack trace. It becomes an isError
 * result carrying the message, the permission name Kaggle used, and the concrete next step
 * (that is what makes `datasets.get` 403s debuggable from inside an agent).
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z, type ZodRawShape } from "zod";
import fs from "node:fs";
import path from "node:path";
import { RPC_CATALOG, ENUM_VALUES } from "./api/generated/catalog.js";
import { loadConfig, type Config } from "./config.js";
import { KaggleError, kaggleErrorFrom } from "./errors.js";
import { Session } from "./auth/session.js";
import { downloadToFile, rpc } from "./api/client.js";
import { buildTools, domainsForToolsets, type BuiltTool } from "./tools/registry.js";
import { CUSTOM_TOOLS, type CustomTool, type ToolContext } from "./tools/custom.js";
import { buildDomainTools } from "./tools/domains.js";
import { ADVANCED_TOOL, createDispatcher, jsonResult } from "./tools/dispatch.js";
import { projectBody } from "./tools/registry.js";

export interface KaggleServer {
  mcp: import("@modelcontextprotocol/sdk/server/mcp.js").McpServer;
  tools: BuiltTool[];
  custom: CustomTool[];
  ctx: ToolContext;
  cfg: Config;
  /** Tool names actually exposed in this mode (grouped: <=10 domain tools). */
  exposed: { name: string; description: string }[];  mode: "grouped" | "full";
  /** The one and only implementation of a tool call, shared by MCP, CLI and tests. */
  invoke: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
}

const MAX_TEXT_BYTES = Number(process.env.KAGGLE_MCP_MAX_TEXT_BYTES ?? 400_000);

/** Domains kept by KAGGLE_MCP_TOOLSETS. Auth is always on: without login/permissions the
 *  server is unusable in any scope. */
function allowedDomains(_cfg: Config): Set<string> {
  return new Set([...domainsForToolsets(process.env.KAGGLE_MCP_TOOLSETS ?? "all"), "core"]);
}

function textResult(payload: unknown): CallToolResult {
  let text: string;
  try {
    text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  } catch {
    text = String(payload);
  }
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
    const half = Math.floor(MAX_TEXT_BYTES / 2);
    text =
      text.slice(0, half) +
      `\n\n… TRUNCATED by kaggle-mcp (${Buffer.byteLength(text)} bytes > KAGGLE_MCP_MAX_TEXT_BYTES=${MAX_TEXT_BYTES}). ` +
      `Lower pageSize / select fewer fields, or use the *_download tools which write files to disk.\n…\n` +
      text.slice(-half);
  }
  return { content: [{ type: "text", text }] };
}

function bytesResult(bytes: number, contentType: string, preview: string): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          note: `Kaggle returned ${bytes} bytes of ${contentType || "unknown type"} (a file, not JSON). Call the tool again with downloadDir/destination to save it, or use the dedicated download tool.`,
          preview: preview.slice(0, 2000),
        }, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown, rpcName?: string): CallToolResult {
  const e = err instanceof KaggleError ? err : kaggleErrorFrom("EXC", String((err as Error)?.message ?? err), rpcName);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: e.message,
            status: e.status,
            rpc: e.rpc ?? rpcName,
            permission: e.permission,
            hint: e.hint,
            remedy:
              e.permission === "datasets.get" || e.permission === "kernels.get"
                ? "kaggle_capabilities shows the live grant list; kaggle_auth_login (OAuth2 + Google) is the way to obtain one that can read datasets/notebooks."
                : undefined,
          },
          null,
          2,
        ),
      },
    ],
  };
}

export async function createKaggleServer(overrides: Partial<Config> = {}): Promise<KaggleServer> {
  const cfg = loadConfig(overrides);
  const session = Session.create(cfg);
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const mcp = new McpServer(
    { name: "kaggle-mcp", title: "Kaggle", version: "1.0.0" },
    {
      instructions: [
        "Kaggle MCP server. Talks to api.kaggle.com/v1/<Service>/<Method> with your credential.",
        "Start with kaggle_whoami then kaggle_capabilities: Kaggle grants permissions per token, so a kaggle.com/settings/api token cannot read dataset contents while an OAuth login can.",
        "Reads: *_list / *_get / *_files / *_download. Writes: *_create, *_push, *_upload, *_submit (they really change your account).",
        "If a needed RPC has no dedicated tool, call kaggle_rpc with the exact name from kaggle_catalog.",
      ].join(" "),
      capabilities: { tools: {}, resources: {}, prompts: {} },
    },
  );

  const ctx: ToolContext = {
    cfg,
    session,
    log: (msg: string) => {
      process.stderr.write(`[kaggle-mcp] ${msg}\n`);
    },
  };

  // ---------------------------------------------------------------- tool surface
  // Two shapes over one implementation. Grouped (default) exposes <=10 domain tools that take
  // { action, params }; `full` exposes one tool per Kaggle method. Both route through the same
  // dispatcher, so grouping cannot change behaviour — only the prompt cost.
  const mode = (process.env.KAGGLE_MCP_TOOL_MODE ?? "grouped").toLowerCase();
  const dispatcher = createDispatcher(cfg, session, ctx);
  const invokers = new Map<string, (args: Record<string, unknown>) => Promise<CallToolResult>>();
  let registeredTools: { name: string; description: string; shape: ZodRawShape; annotations: Record<string, unknown> }[];

  if (mode === "full") {
    for (const t of dispatcher.flat) {
      mcp.registerTool(t.name, { title: t.annotations.title, description: t.description, inputSchema: t.shape, annotations: t.annotations }, (args) => dispatcher.invoke(t.name, args ?? {}));
    }
    for (const c of CUSTOM_TOOLS) {
      mcp.registerTool(c.name, { title: c.annotations.title, description: c.description, inputSchema: c.inputSchema, annotations: c.annotations }, (args) => dispatcher.invoke(c.name, args ?? {}));
    }
    registeredTools = [
      ...dispatcher.flat.map((t) => ({ name: t.name, description: t.description, shape: t.shape, annotations: t.annotations })),
      ...CUSTOM_TOOLS.map((c) => ({ name: c.name, description: c.description, shape: c.inputSchema, annotations: c.annotations })),
    ];
    ctx.log(`tool mode: full (${dispatcher.flat.length} generated + ${CUSTOM_TOOLS.length} orchestration)`);
  } else {
    const domains = buildDomainTools(dispatcher.flat, allowedDomains(cfg));
    for (const d of domains) {
      mcp.registerTool(d.name, { title: d.title, description: d.description, inputSchema: d.shape, annotations: d.annotations }, (args) => dispatcher.invoke(d.name, args ?? {}));
    }
    const advanced = {
      name: ADVANCED_TOOL,
      title: "Kaggle Advanced",
      description: [
        "Direct access to Kaggle's RPC layer and the self-documenting entry point of this server.",
        "Actions:",
        "  rpc        — call any Kaggle method as { rpc: \"<Service>.<Name>/<Method>\", body: {...}, saveTo?, timeoutSeconds? }",
        "  describe   — full parameter contract for a domain tool or one RPC (incl. every enum value)",
        "  list_rpc   — every Kaggle method (filter by keyword) — nothing is reachable only here",
        "  list_enums — enum member lists used by request fields",
        "Nothing is lost by the grouped surface: any of Kaggle's 143 methods works through this tool.",
      ].join("\n"),
      shape: {
        action: z.enum(["rpc", "describe", "list_rpc", "list_enums"]).describe("Required operation."),
        params: z.record(z.unknown()).optional().describe("rpc/describe/list_rpc/list_enums arguments, e.g. { rpc, body } or { tool }."),
      },
      annotations: { title: "Kaggle Advanced", openWorldHint: true, destructiveHint: true, readOnlyHint: false },
    } as const;
    mcp.registerTool(advanced.name, { title: advanced.title, description: advanced.description, inputSchema: advanced.shape, annotations: advanced.annotations }, (args) => dispatcher.invoke(advanced.name, args ?? {}));
    registeredTools = [...domains, advanced].map((d) => ({ name: d.name, description: d.description, shape: d.shape as ZodRawShape, annotations: (d as unknown as { annotations: Record<string, unknown> }).annotations }));
    ctx.log(`tool mode: grouped (${registeredTools.length} tools over ${dispatcher.flat.length} RPC methods + ${CUSTOM_TOOLS.length} flows)`);
  }

  /**
   * Single implementation per call, shared by the MCP registration and the CLI/demo.
   * Duplicating this logic is how the two paths once drifted (the CLI ignored downloadDir and
   * printed a preview where the tool saved a file).
   */
  for (const t of registeredTools) invokers.set(t.name, (args) => dispatcher.invoke(t.name, args));


  // ------------------------------------------------------------ resources
  mcp.registerResource(
    "rpc-catalog",
    "kaggle://catalog/rpc",
    { title: "Kaggle RPC catalog", description: "All 143 RPC methods with their request fields (JSON)." },
    async () => ({ contents: [{ uri: "kaggle://catalog/rpc", mimeType: "application/json", text: JSON.stringify(RPC_CATALOG, null, 1) }] }),
  );
  mcp.registerResource(
    "enum-catalog",
    "kaggle://catalog/enums",
    { title: "Kaggle RPC enums", description: "Every enum a request field accepts (values Kaggle will honour)." },
    async () => ({ contents: [{ uri: "kaggle://catalog/enums", mimeType: "application/json", text: JSON.stringify(ENUM_VALUES, null, 1) }] }),
  );
  mcp.registerResource(
    "auth-status",
    "kaggle://auth/status",
    { title: "Kaggle credential status", description: "Which credential is active and when it expires." },
    async () => ({ contents: [{ uri: "kaggle://auth/status", mimeType: "application/json", text: JSON.stringify(session.status(), null, 2) }] }),
  );
  mcp.registerResource(
    "permissions-guide",
    "kaggle://docs/permissions",
    { title: "Kaggle permission model", mimeType: "text/markdown", description: "What each credential kind can do, measured." },
    async () => ({
      contents: [{ uri: "kaggle://docs/permissions", mimeType: "text/markdown", text: PERMISSIONS_DOC }],
    }),
  );

  // ------------------------------------------------------------- prompts
  mcp.registerPrompt(
    "kaggle-competition-starter",
    {
      title: "Start a competition",
      description: "Plan working a Kaggle competition end to end: data, notebook, submission, leaderboard.",
      argsSchema: { competition: z.string().describe("Competition slug, e.g. `titanic`") },
    },
    (args) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `I want to work on the Kaggle competition "${args.competition}".`,
              "Please: (1) read the competition page and rules, (2) list and download the data files,",
              "(3) look at the most voted public notebooks for that competition as references,",
              "(4) check my submission limits, (5) propose a first baseline and tell me exactly which",
              "kaggle_* tools you would call for each step, in order.",
            ].join(" "),
          },
        },
      ],
    }),
  );

  return {
    mcp,
    tools: dispatcher.flat,
    custom: CUSTOM_TOOLS,
    ctx,
    cfg,
    mode: mode === "full" ? "full" : "grouped",
    exposed: registeredTools.map((t) => ({ name: t.name, description: t.description })),
    invoke: async (name, args) => {
      const fn = invokers.get(name);
      if (!fn) {
        return errorResult(new KaggleError({ status: 404, message: `Unknown tool "${name}"`, rpc: name, hint: "kaggle_advanced list_rpc shows every Kaggle method; grouped tools take { action, params }." }), name);
      }
      return fn(args ?? {});
    },
  };
}

const PERMISSIONS_DOC = `# Kaggle permission model (measured)

Kaggle authorises **per permission**, not per scope. Both token kinds report
\`scope: "resources.admin:*"\` yet behave differently:

| Capability | KGAT_ token from kaggle.com/settings/api | OAuth2 login (\`kaggle-mcp auth login\`) |
|---|---|---|
| List/search datasets, competitions, notebooks, models | yes | yes |
| Read dataset **contents** (\`datasets.get\`: get/files/status/download/metadata) | **403 Permission denied** | yes |
| Read notebook source (\`kernels.get\`) | **403** | yes |
| Competition data + leaderboard + submissions | yes | yes |
| Create dataset / push notebook (argument stage) | reaches business logic | yes |
| Delete dataset (\`datasets.delete\`) | **403** | usually yes |

Also: access tokens live **3 hours**; only the OAuth flow yields a refresh token, so only
that session can self-renew (\`kaggle_auth_refresh\`, or automatically on expiry).

Run \`kaggle_capabilities\` for your own live answer, and \`kaggle_whoami\` for identity.
`;

// z is imported at the top of this file.

export async function runStdio(server: KaggleServer): Promise<void> {
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const transport = new StdioServerTransport();
  await server.mcp.connect(transport);
  server.ctx.log(`ready on stdio — ${server.tools.length + server.custom.length} tools (${server.ctx.session.status().kind} credential)`);
}

export async function runHttp(server: KaggleServer, opts: { port: number; host: string; token?: string }): Promise<import("node:http").Server> {
  const http = await import("node:http");
  const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const sessions = new Map<string, InstanceType<typeof import("@modelcontextprotocol/sdk/server/streamableHttp.js").StreamableHTTPServerTransport>>();

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${opts.host}:${opts.port}`);
    if (opts.token) {
      const auth = req.headers.authorization ?? "";
      const provided = auth.replace(/^Bearer\s+/i, "");
      const query = url.searchParams.get("token") ?? "";
      if (provided !== opts.token && query !== opts.token) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized", hint: `Set Authorization: Bearer <KAGGLE_MCP_HTTP_TOKEN>` }));
        return;
      }
    }
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, tools: server.tools.length + server.custom.length, credential: server.ctx.session.status() }));
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "MCP endpoint is /mcp" }));
      return;
    }
    try {
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      let transport = sessionId ? sessions.get(sessionId) : undefined;
      if (!transport) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => Math.random().toString(36).slice(2),
          onsessionclosed: (id: string) => {
            sessions.delete(id);
          },
        });
        await server.mcp.connect(transport);
        if (transport.sessionId) sessions.set(transport.sessionId, transport);
      }
      await transport.handleRequest(req, res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
    }
  });

  httpServer.on("error", (e) => server.ctx.log(`http error: ${(e as Error).message}`));
  await new Promise<void>((resolve) => httpServer.listen(opts.port, opts.host, resolve));
  server.ctx.log(`streamable HTTP MCP on http://${opts.host}:${opts.port}/mcp (auth: ${opts.token ? "bearer required" : "open — bind to 127.0.0.1"})`);
  return httpServer;
}
