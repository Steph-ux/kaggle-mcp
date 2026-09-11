/**
 * kaggle-mcp CLI.
 *
 *   kaggle-mcp                       serve over stdio (default, what MCP clients spawn)
 *   kaggle-mcp serve --transport http --port 7777
 *   kaggle-mcp auth login|status|refresh|logout|whoami|permissions|discover
 *   kaggle-mcp tools                 list every generated tool + the RPC it maps to
 *   kaggle-mcp call <tool> [json]    invoke one tool and print the result (no MCP client needed)
 *   kaggle-mcp demo                  in-process MCP handshake: initialize + tools/list + 2 calls
 */
import { parseArgs } from "node:util";
import { pathToFileURL, fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";

const HELP = `kaggle-mcp — full Kaggle MCP server (OAuth2 + PKCE, 150 tools over 143 Kaggle RPCs)

USAGE
  kaggle-mcp                                Serve over stdio (default).
  kaggle-mcp serve [--transport stdio|http] [--port N] [--host H]
  kaggle-mcp auth login [--manual] [--code <CODE>] [--redirect loopback|kaggle-page|URL]
                        [--port N] [--scopes "a b"] [--client-name N]
  kaggle-mcp auth status | whoami | refresh | logout | permissions | discover
  kaggle-mcp tools [--filter substr]         Print the tool surface.
  kaggle-mcp call <tool> ['{"json":...}']    Call one tool locally and print the result.
  kaggle-mcp demo                            Full MCP handshake in-process (self-test).
  kaggle-mcp codegen                         Regenerate the RPC catalog from kagglesdk.
  kaggle-mcp tools [--filter substr]        Print the tool surface.
  kaggle-mcp call <tool> ['{"json":...}']    Call one tool locally and print the result.
  kaggle-mcp demo                            Full MCP handshake in-process (self-test).
  kaggle-mcp codegen                         Regenerate the RPC catalog from kagglesdk.

ENVIRONMENT
  KAGGLE_API_TOKEN        KGAT_ token / any bearer token (highest priority).
  KAGGLE_CONFIG_DIR       Where credentials.json / access_token / kaggle.json live (~/.kaggle).
  KAGGLE_USERNAME/KEY     Legacy API key pair (HTTP Basic).
  KAGGLE_MCP_TOOLSETS     all (default) | core | auth | agentarena | <domain>
  KAGGLE_MCP_DOWNLOAD_DIR Where downloads land (./kaggle-downloads).
  KAGGLE_MCP_CLIENT_ID    OAuth client name to register (kaggle-mcp).
  KAGGLE_MCP_SCOPES       Requested scopes ("resources.admin:*").
  KAGGLE_MCP_HTTP_TOKEN   Require this bearer token on the HTTP transport.
  KAGGLE_MCP_TIMEOUT_MS   Per-request timeout (120000).
  KAGGLE_MCP_VERBOSE      1 = log every request to stderr.
`;

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? "serve";
  const { values } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      transport: { type: "string", default: "stdio" },
      port: { type: "string" },
      host: { type: "string", default: "127.0.0.1" },
      manual: { type: "boolean", default: false },
      scopes: { type: "string" },
      "client-name": { type: "string" },
      code: { type: "string" },
      redirect: { type: "string" },
      filter: { type: "string" },
      revoke: { type: "boolean", default: true },
      duration: { type: "string" },
      json: { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || cmd === "--help" || cmd === "-h" || cmd === "help") {
    process.stdout.write(HELP);
    return 0;
  }

  const { loadConfig } = await import("./config.js");
  const cfg = loadConfig();

  if (cmd === "auth") {
    const sub = argv[1] ?? "status";
    const { Session } = await import("./auth/session.js");
    const session = Session.create(cfg);
    const { introspect, login, startLogin, finishLogin, loadPending, clearPending, discoverOauth, registerClient, revokeToken, refreshAccessToken } = await import("./auth/oauth.js");
    const { loadCredentials, deleteCredentials } = await import("./auth/store.js");
    const print = (o: unknown) => process.stdout.write(JSON.stringify(o, null, 2) + "\n");

    if (sub === "login") {
      const scopes = values.scopes ? values.scopes.split(/\s+/) : cfg.scopes;
      // Step 2: finish a login that was started in manual/headless mode.
      if (values.code) {
        const pending = loadPending();
        if (!pending) {
          process.stderr.write("No pending login. Run `kaggle-mcp auth login --manual` first.\n");
          return 2;
        }
        const done = await finishLogin(cfg, pending, values.code);
        print({ loggedInAs: done.credentials.username, expiresAt: done.credentials.access_token_expiration, identity: done.introspection });
        return 0;
      }
      if (values.manual) {
        // Kaggle's own /account/api/oauth/token page *displays* the code, so this works over
        // SSH, in a container, or whenever a localhost callback cannot be reached.
        const start = await startLogin(cfg, {
          scopes, clientName: values["client-name"], manual: true, redirect: values.redirect,
        });
        print({ step: 1, authorizeUrl: start.authorizeUrl, clientId: start.clientId, redirectUri: start.redirectUri });
        process.stdout.write(
          `\n1) Open that URL and sign in (Google works).\n` +
            `2) Kaggle will show an authorization code at ${start.redirectUri}\n` +
            `3) Copy it and run:\n\n  kaggle-mcp auth login --code <CODE>\n\n` +
            `Note: a code obtained without actually signing in is refused ("OAuth flow not completed").\n\n`,
        );
        return 0;
      }
      const res = await login(cfg, {
        scopes,
        timeoutMs: 300_000,
        openBrowser: async (url) => {
          const { spawn } = await import("node:child_process");
          const pair: [string, string[]] =
            process.platform === "win32"
              ? ["cmd", ["/c", "start", "", url]]
              : process.platform === "darwin"
                ? ["open", [url]]
                : ["xdg-open", [url]];
          try {
            const child = spawn(pair[0], pair[1], { stdio: "ignore", detached: true });
            child.unref();
          } catch {
            /* printed below anyway */
          }
          process.stdout.write(`If your browser did not open, visit:\n  ${url}\n\n`);
        },
        log: (m) => process.stderr.write(m + "\n"),
      });
      print({ loggedInAs: res.credentials.username, expiresAt: res.credentials.access_token_expiration, identity: res.introspection });
      return 0;
    }
    if (sub === "status") {
      const stored = loadCredentials(cfg);
      const out: Record<string, unknown> = { ...session.status(), credentialsFile: path.join(cfg.configDir, "credentials.json") };
      if (stored?.access_token) {
        try {
          out.identity = await introspect(cfg, stored.access_token);
        } catch (e) {
          out.identity = { error: (e as Error).message };
        }
      }
      print(out);
      return 0;
    }
    if (sub === "whoami") {
      const headers = await session.authHeaders();
      const token = (headers.Authorization ?? "").replace(/^Bearer\s+/i, "");
      if (!token) {
        process.stderr.write("No access token available (legacy key only). Run kaggle-mcp auth login.\n");
        return 1;
      }
      print({ identity: await introspect(cfg, token), kind: token.startsWith("KGAT_") ? "settings-page API token (expires ~3h, cannot self-renew)" : "OAuth access token", session: session.status() });
      return 0;
    }
    if (sub === "refresh") {
      const stored = loadCredentials(cfg);
      if (!stored?.refresh_token) {
        process.stderr.write("No refresh token stored. A KGAT_ token cannot self-renew — run `kaggle-mcp auth login` once.\n");
        return 1;
      }
      const t = await refreshAccessToken(cfg, stored.refresh_token, (values.duration as string) ?? "3h");
      print({ username: t.username, expiresAt: new Date(Date.now() + t.expires_in * 1000).toISOString(), scope: t.scope });
      return 0;
    }
    if (sub === "logout") {
      const stored = loadCredentials(cfg);
      const revoked = stored?.refresh_token && values.revoke ? await revokeToken(cfg, stored.refresh_token).catch(() => false) : false;
      print({ revoked, removedLocal: deleteCredentials(cfg), pendingCleared: (clearPending(), true) });
      return 0;
    }
    if (sub === "discover") {
      print({ discovery: await discoverOauth(cfg), client: await registerClient(cfg).catch((e) => ({ error: (e as Error).message })) });
      return 0;
    }
    if (sub === "permissions" || sub === "capabilities") {
      const { CUSTOM_TOOLS } = await import("./tools/custom.js");
      const tool = CUSTOM_TOOLS.find((t) => t.name === "kaggle_capabilities")!;
      const r = await tool.handler({ includeWrites: true }, { cfg, session, log: (m) => process.stderr.write(m + "\n") });
      process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      return 0;
    }
    process.stderr.write(`Unknown auth subcommand "${sub}".\n\n${HELP}`);
    return 2;
  }

  if (cmd === "tools") {
    const { buildTools, domainsForToolsets } = await import("./tools/registry.js");
    const { buildDomainTools } = await import("./tools/domains.js");
    const { CUSTOM_TOOLS } = await import("./tools/custom.js");
    const needle = (values.filter as string | undefined)?.toLowerCase();
    const flat = buildTools({ reserved: new Set(CUSTOM_TOOLS.map((c) => c.name)) });
    const mode = (process.env.KAGGLE_MCP_TOOL_MODE ?? "grouped").toLowerCase();

    if (mode === "full") {
      for (const t of flat) {
        if (needle && !(t.name + t.rpc + t.description).toLowerCase().includes(needle)) continue;
        process.stdout.write(`${t.name.padEnd(52)} ${t.rpc}${t.binary ? "  [file]" : ""}\n`);
      }
      for (const c of CUSTOM_TOOLS) {
        if (needle && !(c.name + c.description).toLowerCase().includes(needle)) continue;
        process.stdout.write(`${c.name.padEnd(52)} ${c.domain ?? "core"} (orchestration)\n`);
      }
      process.stdout.write(`\nfull mode: ${flat.length} generated + ${CUSTOM_TOOLS.length} orchestration = ${flat.length + CUSTOM_TOOLS.length} tools.\n`);
      return 0;
    }

    const domains = buildDomainTools(flat, new Set(domainsForToolsets(process.env.KAGGLE_MCP_TOOLSETS ?? "all")));
    for (const d of domains) {
      if (needle && !(d.name + d.description).toLowerCase().includes(needle)) continue;
      process.stdout.write(`${d.name.padEnd(22)} ${String(d.actions.length).padStart(3)} actions   ${d.description.split("\n")[0]}\n`);
      if (needle) {
        for (const a of d.actions) if ((a.action + a.description).toLowerCase().includes(needle)) {
          process.stdout.write(`    · ${a.action.padEnd(30)} ${a.rpc ?? a.custom}\n`);
        }
      }
    }
    process.stdout.write(`${"kaggle_advanced".padEnd(22)}   4 actions   raw rpc · describe · list_rpc · list_enums\n`);
    process.stdout.write(`\ngrouped mode: ${domains.length + 1} tools over ${flat.length} Kaggle RPC methods + ${CUSTOM_TOOLS.length} multi-step flows.\n`);
    process.stdout.write(`set KAGGLE_MCP_TOOL_MODE=full for one tool per method (same behaviour, ~2.4x more prompt).\n`);
    return 0;
  }

  if (cmd === "call") {
    const name = argv[1];
    if (!name) {
      process.stderr.write("usage: kaggle-mcp call <tool> ['{...}']\n");
      return 2;
    }
    const raw = argv[2] ?? "{}";
    let args: Record<string, unknown>;
    try {
      args = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(fs.existsSync(raw) ? fs.readFileSync(raw, "utf8") : raw);
    } catch (e) {
      process.stderr.write(`Bad JSON for arguments: ${(e as Error).message}\n`);
      return 2;
    }
    const { createKaggleServer } = await import("./server.js");
    const srv = await createKaggleServer();
    if (!srv.tools.some((t) => t.name === name) && !srv.custom.some((t) => t.name === name)) {
      process.stderr.write(`Unknown tool "${name}". Try: kaggle-mcp tools --filter …\n`);
      return 2;
    }
    // Same code path an MCP client hits — no second, divergent implementation.
    const result = await srv.invoke(name, args);
    const text = (result.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
    process.stdout.write(text + "\n");
    return result.isError ? 1 : 0;
  }

  if (cmd === "demo") {
    const { demo } = await import("./demo.js");
    const rest = argv.slice(1).filter((a) => !a.startsWith("-"));
    const hasCred = !!cfg.token || fs.existsSync(path.join(cfg.configDir, "credentials.json")) || fs.existsSync(path.join(cfg.configDir, "access_token"));
    return demo({
      toolName: rest[0],
      args: rest[1] ? safeJson(rest[1]) : {},
      offline: argv.includes("--offline") || (!rest[0] && !hasCred),
    });
  }

  if (cmd === "codegen") {
    const { spawnSync } = await import("node:child_process");
    const py = process.env.PYTHON ?? "python";
    const r = spawnSync(py, [path.join(process.cwd(), "scripts", "codegen-catalog.py")], { stdio: "inherit" });
    return r.status ?? 1;
  }

  // default: serve
  const { createKaggleServer, runStdio, runHttp } = await import("./server.js");
  const server = await createKaggleServer();
  if (values.transport === "http") {
    await runHttp(server, {
      port: Number(values.port ?? 7777),
      host: String(values.host ?? "127.0.0.1"),
      token: process.env.KAGGLE_MCP_HTTP_TOKEN,
    });
    return 0;
  }
  await runStdio(server);
  return 0;
}

function safeJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Is this module the program being run?
 *
 * Comparing `import.meta.url` to `pathToFileURL(process.argv[1])` looked fine in the repo but
 * broke in a real install: Windows hands back 8.3 short paths (C:\Users\STEPHA~1\…) from some
 * launchers, and npm's .cmd shims resolve differently, so the comparison failed and the CLI
 * silently did nothing. realpath normalises both sides.
 */
function isEntrypoint(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    const here = realpathSync(fileURLToPath(import.meta.url));
    const invoked = realpathSync(path.resolve(arg));
    return here === invoked;
  } catch {
    return import.meta.url === pathToFileURL(arg).href;
  }
}

if (isEntrypoint()) {
  // Setting exitCode (instead of process.exit) lets in-flight sockets drain, which avoids
  // libuv's "handle->flags & UV_HANDLE_CLOSING" assertion on Windows that would otherwise
  // print a stack trace into an MCP client's stderr.
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`\nkaggle-mcp failed: ${(err as Error)?.message ?? err}\n`);
      if (process.env.KAGGLE_MCP_VERBOSE) process.stderr.write(`${(err as Error)?.stack ?? ""}\n`);
      if (err instanceof Error && "hint" in err) process.stderr.write(`hint: ${(err as { hint?: string }).hint}\n`);
      process.exitCode = 1;
    },
  );
}
