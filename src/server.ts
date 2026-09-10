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
import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import { RPC_CATALOG, ENUM_VALUES } from "./api/generated/catalog.js";
import { loadConfig, type Config } from "./config.js";
import { KaggleError, kaggleErrorFrom } from "./errors.js";
import { Session } from "./auth/session.js";
import { downloadToFile, rpc } from "./api/client.js";
import { buildTools, domainsForToolsets, projectBody, type BuiltTool } from "./tools/registry.js";
import { CUSTOM_TOOLS, type CustomTool, type ToolContext } from "./tools/custom.js";

export interface KaggleServer {
  mcp: import("@modelcontextprotocol/sdk/server/mcp.js").McpServer;
  tools: BuiltTool[];
  custom: CustomTool[];
  ctx: ToolContext;
  cfg: Config;
  /** The one and only implementation of a tool call, shared by MCP, CLI and tests. */
  invoke: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
}

const MAX_TEXT_BYTES = Number(process.env.KAGGLE_MCP_MAX_TEXT_BYTES ?? 400_000);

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

  const tools = buildTools({ reserved: new Set(CUSTOM_TOOLS.map((t) => t.name)), toolsets: process.env.KAGGLE_MCP_TOOLSETS });
  /**
   * Single implementation per tool, shared by the MCP registration and the CLI/demo.
   * Duplicating this logic in `kaggle-mcp call` is how the two paths drift (the CLI once
   * ignored downloadDir and printed a preview where the tool saved a file).
   */
  const invokers = new Map<string, (args: Record<string, unknown>) => Promise<CallToolResult>>();

  for (const t of tools) {
    const invoke = async (args: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        const [service, method] = t.rpc.split("/");
        const body = projectBody(t, args ?? {});
        const wantsFile = t.binary || args.destination || args.downloadDir;
        if (wantsFile) {
          // Let downloadToFile derive the name (content-disposition, then .zip/.bin)
          // when only a directory is given; an explicit destination always wins.
          let target: string;
          if (args.destination) {
            target = path.resolve(String(args.destination));
            fs.mkdirSync(path.dirname(target), { recursive: true });
          } else {
            target = path.resolve(String(args.downloadDir ?? cfg.downloadDir));
            fs.mkdirSync(target, { recursive: true });
          }
          const saved = await downloadToFile(cfg, session, service, method, body, target);
          return textResult({ saved: saved.path, bytes: saved.bytes, contentType: saved.contentType, rpc: t.rpc });
        }
        const res = await rpc(cfg, session, service, method, body);
        if (res.buffer) {
          return bytesResult(res.buffer.length, res.contentType, res.buffer.subarray(0, 4000).toString("utf8"));
        }
        return textResult(res.json);
      } catch (e) {
        return errorResult(e, t.rpc);
      }
    };
    invokers.set(t.name, invoke);
    mcp.registerTool(t.name, { title: t.annotations.title, description: t.description, inputSchema: t.shape, annotations: t.annotations }, invoke);
  }

  const wanted = new Set([...domainsForToolsets(process.env.KAGGLE_MCP_TOOLSETS ?? "all"), "core"]);
  for (const t of CUSTOM_TOOLS) {
    // Hand-written orchestration tools follow the same KAGGLE_MCP_TOOLSETS scope as the
    // generated ones; `core` (auth, diagnostics, raw RPC) is always available.
    if (t.domain && !wanted.has(t.domain) && !wanted.has("all")) continue;
    const invoke = async (args: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        return textResult(await t.handler(args ?? {}, ctx));
      } catch (e) {
        return errorResult(e, t.name);
      }
    };
    invokers.set(t.name, invoke);
    mcp.registerTool(t.name, { title: t.annotations.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }, invoke);
  }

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
    tools,
    custom: CUSTOM_TOOLS,
    ctx,
    cfg,
    invoke: async (name, args) => {
      const fn = invokers.get(name);
      if (!fn) {
        return errorResult(new KaggleError({ status: 404, message: `Unknown tool "${name}"`, rpc: name, hint: "See `kaggle-mcp tools` or the tools/list response." }), name);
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
