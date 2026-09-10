/**
 * Kaggle OAuth2 + token management.
 *
 * Measured behaviour (2026-09), all reproducible with `kaggle-mcp auth doctor`:
 *   - Discovery:      GET  https://www.kaggle.com/.well-known/oauth-authorization-server
 *   - Registration:   POST /api/v1/oauth2/register   (RFC 7591, self-service, returns client_id)
 *   - Authorize:      GET  /api/v1/oauth2/authorize  (response_type=code, response_mode=query, PKCE S256)
 *   - Exchange:       POST security.OAuthService/ExchangeOAuthToken {code, codeVerifier, grantType}
 *   - Introspect:     POST security.OAuthService/IntrospectToken {token} -> {active, username, scope}
 *   - Refresh:        POST users.AccountService/GenerateAccessToken {refreshToken, apiVersion, expirationDuration}
 *   - Revoke:         POST /api/v1/tokens/revoke {token, reason}
 * Access tokens expire after 3 hours; the refresh token is the long-lived secret.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DEFAULT_SCOPES, kaggleDir, type Config } from "../config.js";
import { KaggleError, kaggleErrorFrom } from "../errors.js";
import { readAll, request } from "../api/transport.js";
import { createPkce, createState, type PkcePair } from "./pkce.js";
import { expirationFromSeconds, mirrorAccessTokenFile, saveCredentials, type StoredCredentials } from "./store.js";

export interface OAuthEndpoints {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  grant_types_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface RegisteredClient {
  client_id: string;
  redirect_uris: string[];
  grant_types?: string[];
  response_types?: string[];
  token_endpoint_auth_method?: string;
  scope?: string;
  authorization_url?: string;
  token_url?: string;
  revocation_url?: string;
  userinfo_url?: string;
  client_secret?: string;
  code_challenge_methods_supported?: string[];
}

export interface TokenSet {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in: number;
  username?: string;
  user_id?: number;
  scope?: string;
}

/** JSON POST over the shared transport (same slow-network resilience as the API client). */
async function postJson(cfg: Config, url: string, body: unknown, rpcName: string) {
  const res = await request({
    method: "POST",
    url,
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "kaggle-mcp/1.0" },
    body: JSON.stringify(body),
    connectTimeoutMs: cfg.connectTimeoutMs,
    timeoutMs: cfg.timeoutMs,
  }).catch((e) => {
    throw new KaggleError({ status: "NETWORK", message: (e as Error).message, rpc: rpcName });
  });
  const text = (await readAll(res)).toString("utf8");
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, text, json };
}

async function getJson(cfg: Config, url: string, rpcName: string) {
  const res = await request({
    method: "GET",
    url,
    headers: { Accept: "application/json", "User-Agent": "kaggle-mcp/1.0" },
    connectTimeoutMs: cfg.connectTimeoutMs,
    timeoutMs: cfg.timeoutMs,
  }).catch((e) => {
    throw new KaggleError({ status: "NETWORK", message: (e as Error).message, rpc: rpcName });
  });
  const text = (await readAll(res)).toString("utf8");
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, text, json };
}

export async function discoverOauth(cfg: Config): Promise<OAuthEndpoints> {
  const { status, text, json } = await getJson(cfg, `${cfg.webBase}/.well-known/oauth-authorization-server`, "oauth/discover");
  if (status !== 200 || !json?.authorization_endpoint) throw kaggleErrorFrom(status, text, "oauth/discover");
  return json as OAuthEndpoints;
}

/**
 * Self-service dynamic client registration (RFC 7591). Kaggle mirrors `client_name` into
 * `client_id`. Without this step, /authorize answers 403 "Permission 'oauthClients.use' was denied".
 */
export async function registerClient(
  cfg: Config,
  opts: { clientName?: string; redirectUris?: string[]; scopes?: string[] } = {},
): Promise<RegisteredClient> {
  const clientName = opts.clientName ?? cfg.clientId;
  const redirectUris = opts.redirectUris ?? [`http://localhost:${cfg.callbackPort || 33317}/callback`];
  const body = {
    clientName,
    redirectUris,
    grantTypes: ["authorization_code", "refresh_token"],
    tokenEndpointAuthMethod: "none",
    scope: (opts.scopes ?? cfg.scopes ?? DEFAULT_SCOPES).join(" "),
    codeChallengeMethod: ["S256"],
  };
  const { status, text, json } = await postJson(cfg, `${cfg.webBase}/api/v1/oauth2/register`, body, "oauth/register");
  if ((status === 200 || status === 201) && json?.client_id) return json as RegisteredClient;
  throw kaggleErrorFrom(status, text, "oauth/register");
}

export function buildAuthorizeUrl(params: {
  authorizeEndpoint: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  codeChallenge: string;
}): string {
  const u = new URL(params.authorizeEndpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", params.clientId);
  u.searchParams.set("redirect_uri", params.redirectUri);
  u.searchParams.set("scope", params.scopes.join(" "));
  u.searchParams.set("state", params.state);
  u.searchParams.set("code_challenge", params.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("response_mode", "query");
  return u.toString();
}

/** Exchanges an authorization code for tokens. Tries the RPC host, then the documented REST endpoint. */
export async function exchangeCode(cfg: Config, args: {
  code: string; codeVerifier: string; clientId: string; redirectUri: string;
}): Promise<TokenSet> {
  const attempts: Array<{ url: string; body: unknown; rpc: string }> = [
    {
      url: `${cfg.apiBase}/v1/security.OAuthService/ExchangeOAuthToken`,
      rpc: "oauth/exchange(rpc)",
      body: { code: args.code, codeVerifier: args.codeVerifier, grantType: "authorization_code", clientId: args.clientId, redirectUri: args.redirectUri },
    },
    {
      url: `${cfg.webBase}/api/v1/oauth2/token`,
      rpc: "oauth/exchange(rest)",
      body: { code: args.code, code_verifier: args.codeVerifier, grant_type: "authorization_code", client_id: args.clientId, redirect_uri: args.redirectUri },
    },
  ];
  let lastErr: Error = new KaggleError({ status: 500, message: "token exchange not attempted", rpc: "oauth/exchange" });
  for (const a of attempts) {
    try {
      const { status, text, json } = await postJson(cfg, a.url, a.body, a.rpc);
      if (status === 200 && json?.access_token) return json as TokenSet;
      lastErr = kaggleErrorFrom(status, text, a.rpc);
    } catch (e) {
      lastErr = e instanceof Error ? e : new KaggleError({ status: "EXC", message: String(e), rpc: a.rpc });
    }
  }
  throw lastErr;
}

/** Refresh: the SDK's account endpoint first, then the standard OAuth refresh grant. */
export async function refreshAccessToken(cfg: Config, refreshToken: string, duration = "3h"): Promise<TokenSet> {
  const attempts: Array<{ url: string; body: unknown; rpc: string }> = [
    { url: `${cfg.apiBase}/v1/users.AccountService/GenerateAccessToken`, rpc: "oauth/refresh(GenerateAccessToken)", body: { refreshToken, apiVersion: "API_VERSION_V1", expirationDuration: duration } },
    { url: `${cfg.webBase}/api/v1/oauth2/token`, rpc: "oauth/refresh(grant)", body: { grant_type: "refresh_token", refresh_token: refreshToken } },
    { url: `${cfg.apiBase}/v1/security.OAuthService/ExchangeOAuthToken`, rpc: "oauth/refresh(ExchangeOAuthToken)", body: { grantType: "refresh_token", refreshToken } },
  ];
  let lastErr: Error = new KaggleError({ status: 500, message: "refresh not attempted", rpc: "oauth/refresh" });
  for (const a of attempts) {
    try {
      const { status, text, json } = await postJson(cfg, a.url, a.body, a.rpc);
      const token = json?.token ?? json?.access_token;
      if (status === 200 && token) {
        return {
          access_token: token,
          refresh_token: json.refresh_token ?? json.refreshToken ?? refreshToken,
          expires_in: Number(json.expiresIn ?? json.expires_in ?? 10800),
          username: json.userName ?? json.username,
          user_id: json.userId ?? json.user_id,
          scope: json.scope,
          token_type: "Bearer",
        };
      }
      lastErr = kaggleErrorFrom(status, text, a.rpc);
    } catch (e) {
      lastErr = e instanceof Error ? e : new KaggleError({ status: "EXC", message: String(e), rpc: a.rpc });
    }
  }
  throw lastErr;
}

export interface Introspection {
  active: boolean;
  username?: string;
  userId?: number;
  scope?: string;
  clientId?: string;
  exp?: number;
}

export async function introspect(cfg: Config, token: string): Promise<Introspection> {
  const attempts = [`${cfg.apiBase}/v1/security.OAuthService/IntrospectToken`, `${cfg.webBase}/api/v1/oauth2/introspect`];
  let lastStatus: number | string = 500;
  let lastText = "";
  for (const url of attempts) {
    const { status, text, json } = await postJson(cfg, url, { token }, "oauth/introspect");
    if (status === 200 && json) return json as Introspection;
    lastStatus = status;
    lastText = text;
  }
  throw kaggleErrorFrom(lastStatus, lastText, "oauth/introspect");
}

export async function revokeToken(cfg: Config, token: string, reason = "kaggle-mcp logout"): Promise<boolean> {
  const { status } = await postJson(cfg, `${cfg.webBase}/api/v1/tokens/revoke`, { token, reason }, "oauth/revoke");
  if (status === 200) return true;
  const rpc = await postJson(cfg, `${cfg.apiBase}/v1/users.AccountService/ExpireApiToken`, { token, reason }, "oauth/revoke(rpc)");
  return rpc.status === 200;
}

// ------------------------------------------------------------------ login flow

const PENDING_FILE = "mcp-pending-login.json";

export interface PendingLogin {
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  state: string;
  authorizeUrl: string;
  port: number;
  scopes: string[];
  createdAt: string;
}

function pendingPath(): string {
  return path.join(kaggleDir(), PENDING_FILE);
}

export function savePending(p: PendingLogin): void {
  fs.mkdirSync(path.dirname(pendingPath()), { recursive: true });
  fs.writeFileSync(pendingPath(), JSON.stringify(p, null, 2), { mode: 0o600 });
}

export function loadPending(): PendingLogin | undefined {
  try {
    return JSON.parse(fs.readFileSync(pendingPath(), "utf8")) as PendingLogin;
  } catch {
    return undefined;
  }
}

export function clearPending(): void {
  try {
    fs.unlinkSync(pendingPath());
  } catch {
    /* ignore */
  }
}

export interface LoginStart {
  authorizeUrl: string;
  clientId: string;
  redirectUri: string;
  port: number;
  /** Resolves with the code when the loopback listener is used; undefined in manual mode. */
  code?: Promise<string>;
  pending: PendingLogin;
}

/**
 * Where Kaggle sends the user back to.
 *   loopback    – the official CLI behaviour when a browser can be opened
 *   kaggle-page – https://www.kaggle.com/account/api/oauth/token, Kaggle's own page that
 *                 *displays* the code for copy/paste; this is the path that works over SSH,
 *                 in a container, or when the loopback port is unreachable.
 */
export const KAGGLE_CODE_PAGE = "https://www.kaggle.com/account/api/oauth/token";

export function redirectFor(kind: "loopback" | "kaggle-page" | string, port: number): string {
  if (kind === "kaggle-page") return KAGGLE_CODE_PAGE;
  if (kind === "loopback") return `http://localhost:${port}/callback`;
  return kind; // explicit URI, validated against the registered client by Kaggle
}

function pickPort(requested?: number): number {
  if (requested && requested > 0) return requested;
  return 8000 + Math.floor(Math.random() * 1001);
}

function waitForCallback(port: number, state: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://localhost:${port}`);
      if (url.pathname !== "/callback" && url.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get("code");
      const got = url.searchParams.get("state");
      const finish = (ok: boolean, payload: string) => {
        clearTimeout(timer);
        server.close();
        server.closeAllConnections?.();
        ok ? resolve(payload) : reject(new KaggleError({ status: 400, message: "OAuth callback rejected: missing code or state mismatch (CSRF guard).", rpc: "oauth/callback" }));
      };
      if (!code || got !== state) {
        res.writeHead(400, { "Content-Type": "text/html" }).end("<h1>Kaggle sign-in failed</h1><p>Missing code or state mismatch.</p>");
        finish(false, "");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" }).end(
        "<html><body style='font-family:system-ui'><h1>✔ Kaggle sign-in complete</h1><p>Close this tab and return to your MCP client.</p></body></html>",
      );
      finish(true, code);
    });
    const timer = setTimeout(() => {
      server.close();
      server.closeAllConnections?.();
      reject(new KaggleError({ status: "TIMEOUT", message: `Timed out waiting for the OAuth callback on localhost:${port}.`, rpc: "oauth/callback" }));
    }, timeoutMs);
    server.on("error", (e) => {
      clearTimeout(timer);
      reject(new KaggleError({ status: "EADDRINUSE", message: `Cannot listen on localhost:${port} — ${e.message}. Override KAGGLE_MCP_CALLBACK_PORT or pass --manual.`, rpc: "oauth/callback" }));
    });
    server.listen(port, "127.0.0.1");
  });
}

/**
 * Step 1 of the authorization-code + PKCE login. The Kaggle page offers "Sign in with Google",
 * so this *is* the Google login path — the MCP never sees or stores Google credentials.
 */
export async function startLogin(cfg: Config, opts: {
  scopes?: string[]; clientName?: string; port?: number; manual?: boolean; timeoutMs?: number;
  /** "loopback" (default), "kaggle-page", or an explicit registered redirect URI. */
  redirect?: string;
} = {}): Promise<LoginStart> {
  const scopes = opts.scopes ?? cfg.scopes ?? DEFAULT_SCOPES;
  const discovery = await discoverOauth(cfg);
  const port = pickPort(opts.port ?? cfg.callbackPort);
  const redirectUri = redirectFor(opts.redirect ?? (opts.manual ? "kaggle-page" : "loopback"), port);

  let clientId = cfg.clientId;
  let registered: RegisteredClient | undefined;
  try {
    registered = await registerClient(cfg, { clientName: opts.clientName ?? clientId, redirectUris: [redirectUri], scopes });
    clientId = registered.client_id || clientId;
  } catch {
    /* an already-known client id (e.g. "kagglesdk") still works if registered out of band */
  }

  const pkce = createPkce();
  const state = createState();
  const authorizeUrl = buildAuthorizeUrl({
    authorizeEndpoint: registered?.authorization_url ?? discovery.authorization_endpoint,
    clientId, redirectUri, scopes, state, codeChallenge: pkce.codeChallenge,
  });
  const pending: PendingLogin = {
    clientId, redirectUri, codeVerifier: pkce.codeVerifier, state, authorizeUrl, port, scopes,
    createdAt: new Date().toISOString(),
  };
  savePending(pending);

  const isLoopback = /^http:\/\/(localhost|127\.0\.0\.1):\d+/i.test(redirectUri);
  return {
    authorizeUrl, clientId, redirectUri, port, pending,
    code: opts.manual || !isLoopback ? undefined : waitForCallback(port, state, opts.timeoutMs ?? 300_000),
  };
}

/** Step 2: exchange the pasted/caught code and persist the session. */
export async function finishLogin(cfg: Config, pending: PendingLogin, code: string): Promise<{
  credentials: StoredCredentials; introspection?: Introspection;
}> {
  const tokens = await exchangeCode(cfg, {
    code, codeVerifier: pending.codeVerifier, clientId: pending.clientId, redirectUri: pending.redirectUri,
  });
  const credentials: StoredCredentials = {
    refresh_token: tokens.refresh_token,
    access_token: tokens.access_token,
    access_token_expiration: expirationFromSeconds(tokens.expires_in || 10800),
    username: tokens.username ?? "",
    scopes: pending.scopes,
    client_id: pending.clientId,
    user_id: tokens.user_id,
    source: "oauth",
  };
  saveCredentials(cfg, credentials);
  mirrorAccessTokenFile(cfg, tokens.access_token);
  let introspection: Introspection | undefined;
  try {
    introspection = await introspect(cfg, tokens.access_token);
    if (introspection.username) {
      credentials.username = introspection.username;
      saveCredentials(cfg, credentials);
    }
  } catch {
    /* session is already usable */
  }
  clearPending();
  return { credentials, introspection };
}

/** Convenience wrapper used by the CLI: loopback listener + exchange. */
export async function login(cfg: Config, opts: {
  scopes?: string[]; openBrowser?: (url: string) => Promise<void> | void; log?: (m: string) => void; timeoutMs?: number;
} = {}): Promise<{ credentials: StoredCredentials; authorizeUrl: string; introspection?: Introspection }> {
  const log = opts.log ?? (() => {});
  const start = await startLogin(cfg, opts);
  log(start.authorizeUrl);
  if (opts.openBrowser) {
    try {
      await opts.openBrowser(start.authorizeUrl);
    } catch {
      /* URL is printed regardless */
    }
  }
  const code = await start.code!.catch((e) => {
    clearPending();
    throw e;
  });
  const { credentials, introspection } = await finishLogin(cfg, start.pending, code);
  return { credentials, authorizeUrl: start.authorizeUrl, introspection };
}
