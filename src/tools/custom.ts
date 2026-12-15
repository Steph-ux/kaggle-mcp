/**
 * Tools that need real orchestration: the OAuth2 lifecycle, multi-step uploads, capability
 * probing, and the generic RPC escape hatch.
 *
 * Everything here encodes measurements against api.kaggle.com (see docs/permissions.md):
 *   - access tokens expire after 3h -> the refresh token is the asset, hence auth_refresh
 *   - Kaggle answers 403 "Permission 'x' was denied" per *grant*, not per scope, so a
 *     settings-page API token behaves differently from an OAuth login. kaggle_capabilities
 *     shows which is which instead of letting an agent guess.
 *   - uploads are 3-step: StartBlobUpload -> PUT to the returned createUrl -> *WithTokens
 */
import fs from "node:fs";
import path from "node:path";
import { z, type ZodRawShape } from "zod";
import { rpc, rpcJson, downloadToFile, putBlob, type RpcResult } from "../api/client.js";
import type { Config } from "../config.js";
import { KaggleError } from "../errors.js";
import {
  discoverOauth, finishLogin, introspect, login, registerClient, revokeToken, savePending, startLogin, clearPending, loadPending,
} from "../auth/oauth.js";
import { deleteCredentials, loadCredentials, type StoredCredentials } from "../auth/store.js";
import type { Session } from "../auth/session.js";
import {
  extractXsrfFromCookieHeader,
  listProfiles,
  loadWebSession,
  readKaggleCookiesFromCdp,
  saveWebSession,
  type WebSession,
} from "../auth/profiles.js";
import {
  parseWebKernelSessionsResponse,
  WEB_RPC,
  webRpc,
  webRpcPath,
  webRpcWithSession,
} from "../api/web-client.js";
import { RPC_CATALOG } from "../api/generated/catalog.js";
import { readNotebookOutputLines } from "../browser/cdp.js";
import {
  downloadSignedUrlToFile,
  extractSessionIdFromText,
  fetchLiveLogsSnapshot,
  formatQuotaBlock,
  listAllKernelOutputs,
  loadTrackedSessions,
  matchesFilePattern,
  parseLogBlob,
  recordTrackedSession,
  resolveAccelerator,
  resolveKernelSessionId,
  splitKernelRef,
} from "./kernel-ops.js";

export interface ToolContext {
  cfg: Config;
  session: Session;
  log: (msg: string) => void;
}

export interface CustomTool {
  name: string;
  description: string;
  inputSchema: ZodRawShape;
  annotations: { title: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  handler: (args: Record<string, any>, ctx: ToolContext) => Promise<unknown>;
  /**
   * Service domain this belongs to, so KAGGLE_MCP_TOOLSETS filters hand-written tools the same
   * way it filters generated ones. `core` (auth, diagnostics, raw RPC) is always available.
   */
  domain?: "core" | "datasets" | "competitions" | "kernels" | "models" | "search";
}

const ok = (payload: unknown) => payload;

function isKgAT(token: string): boolean {
  return token.startsWith("KGAT_");
}

async function tokenOrThrow(ctx: ToolContext): Promise<string> {
  const headers = await ctx.session.authHeaders();
  const auth = headers.Authorization ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (token) return token;
  throw new KaggleError({
    status: 401,
    rpc: "auth",
    message: "No Kaggle access token in this session.",
    hint: "Run `kaggle-mcp auth login`, or set KAGGLE_API_TOKEN / ~/.kaggle/access_token.",
  });
}

// ------------------------------------------------------------------ upload helpers

export interface FileSpec {
  abs: string;
  rel: string;
  size: number;
  mtimeSeconds: number;
}

function contentTypeFor(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return (
    {
      ".csv": "text/csv",
      ".tsv": "text/tab-separated-values",
      ".json": "application/json",
      ".jsonl": "application/x-ndjson",
      ".parquet": "application/vnd.apache.parquet",
      ".gz": "application/gzip",
      ".zip": "application/zip",
      ".txt": "text/plain",
      ".md": "text/markdown",
      ".py": "text/x-python",
      ".r": "text/x-r-source",
      ".ipynb": "application/x-ipynb+json",
      ".bin": "application/octet-stream",
      ".h5": "application/x-hdf5",
      ".pkl": "application/octet-stream",
      ".npy": "application/octet-stream",
      ".mp4": "video/mp4",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".sql": "application/sql",
      ".xml": "application/xml",
      ".yaml": "application/yaml",
      ".yml": "application/yaml",
    }[ext] ?? "application/octet-stream"
  );
}

/** Collects files from an explicit list or a directory tree, preserving relative paths. */
export function collectFiles(args: { dir?: string; files?: string[] }): FileSpec[] {
  const out: FileSpec[] = [];
  const push = (abs: string, rel: string) => {
    const st = fs.statSync(abs);
    if (!st.isFile()) return;
    out.push({ abs, rel, size: st.size, mtimeSeconds: Math.floor(st.mtimeMs / 1000) });
  };
  if (args.files?.length) {
    for (const f of args.files) {
      const abs = path.resolve(f);
      if (!fs.existsSync(abs)) throw new KaggleError({ status: 400, message: `File not found: ${f}`, rpc: "upload" });
      push(abs, path.basename(abs));
    }
  }
  if (args.dir) {
    const root = path.resolve(args.dir);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new KaggleError({ status: 400, message: `Not a directory: ${args.dir}`, rpc: "upload" });
    }
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else push(abs, path.relative(root, abs).split(path.sep).join("/"));
      }
    };
    walk(root);
  }
  if (!out.length) throw new KaggleError({ status: 400, message: "No files to upload (pass `dir` or `files`).", rpc: "upload" });
  return out;
}

/**
 * Kaggle's blob upload: mint a slot, PUT the bytes to a pre-signed URL, keep the token.
 * Returns tokens in Kaggle's two accepted shapes (`blobFileTokens` is a repeated string;
 * some endpoints want "a,b" — both are provided).
 */
export async function uploadBlobs(
  ctx: ToolContext,
  kind: "DATASET" | "MODEL" | "INBOX" | "COMPETITION_SOLUTION",
  specs: FileSpec[],
  onProgress?: (done: number, total: number, rel: string) => void,
): Promise<string[]> {
  const tokens: string[] = [];
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const started = await rpcJson<{ createUrl?: string; token?: string }>(
      ctx.cfg, ctx.session, "blobs.BlobApiService", "StartBlobUpload",
      {
        type: kind,
        name: s.rel,
        contentType: contentTypeFor(s.abs),
        contentLength: s.size,
        lastModifiedEpochSeconds: s.mtimeSeconds,
      },
    );
    if (!started?.createUrl || !started?.token) {
      throw new KaggleError({
        status: 500,
        rpc: "blobs.BlobApiService/StartBlobUpload",
        message: `Kaggle did not return an upload slot: ${JSON.stringify(started)}`,
      });
    }
    await putBlob(started.createUrl, s.abs, contentTypeFor(s.abs), ctx.cfg.connectTimeoutMs);
    tokens.push(started.token);
    onProgress?.(i + 1, specs.length, s.rel);
  }
  return tokens;
}

// ------------------------------------------------------------------ capability probe

/**
 * Representative probes per permission family. `args` must be enough for the RPC to get
 * past argument validation, otherwise the 400 hides the auth result we care about.
 */
const PROBES: Array<{ label: string; permission: string; rpc: string; body: Record<string, unknown>; write?: boolean }> = [
  { label: "datasets: list/search", permission: "datasets.list", rpc: "datasets.DatasetApiService/ListDatasets", body: { pageSize: 1 } },
  { label: "datasets: read (get/files/status)", permission: "datasets.get", rpc: "datasets.DatasetApiService/GetDataset", body: { ownerSlug: "kaggle", datasetSlug: "titanic" } },
  { label: "datasets: create", permission: "datasets.create", rpc: "datasets.DatasetApiService/CreateDataset", body: { ownerSlug: "__probe__", slug: "__probe__", title: "x", licenseName: "CC0-4.0" }, write: true },
  { label: "competitions: list", permission: "competitions.list", rpc: "competitions.CompetitionApiService/ListCompetitions", body: { pageSize: 1 } },
  { label: "competitions: read", permission: "competitions.get", rpc: "competitions.CompetitionApiService/GetCompetition", body: { competitionName: "titanic" } },
  { label: "competitions: data files", permission: "competitions.getData", rpc: "competitions.CompetitionApiService/ListDataFiles", body: { competitionName: "titanic", pageSize: 1 } },
  { label: "competitions: leaderboard", permission: "competitions.leaderboard", rpc: "competitions.CompetitionApiService/GetLeaderboard", body: { competitionName: "titanic", pageSize: 1 } },
  { label: "competitions: submissions read", permission: "competitions.submissions", rpc: "competitions.CompetitionApiService/ListSubmissions", body: { competitionName: "titanic", pageSize: 1 } },
  { label: "kernels: list", permission: "kernels.list", rpc: "kernels.KernelsApiService/ListKernels", body: { pageSize: 1 } },
  { label: "kernels: read source", permission: "kernels.get", rpc: "kernels.KernelsApiService/GetKernel", body: { userName: "kaggle", kernelSlug: "welcome-to-your-first-notebook" } },
  { label: "kernels: quota", permission: "kernels.quota", rpc: "kernels.KernelsApiService/GetAcceleratorQuotaStatistics", body: {} },
  { label: "kernels: push", permission: "kernels.push", rpc: "kernels.KernelsApiService/SaveKernel", body: { slug: "__probe__/__probe__", text: "{}", language: "python", kernelType: "notebook", newTitle: "probe" }, write: true },
  { label: "models: list", permission: "models.list", rpc: "models.ModelApiService/ListModels", body: { pageSize: 1 } },
  { label: "models: read", permission: "models.get", rpc: "models.ModelApiService/GetModel", body: { ownerSlug: "metaresearch", modelSlug: "dinov2" } },
  { label: "discussions: forums", permission: "discussions.list", rpc: "discussions.DiscussionApiService/ListForums", body: {} },
  { label: "discussions: topics", permission: "discussions.topics", rpc: "discussions.DiscussionApiService/ListTopics", body: { pageSize: 1 } },
  { label: "search: entities", permission: "search.entities", rpc: "search.SearchApiService/ListEntities", body: { filters: { query: "titanic" }, pageSize: 1 } },
  { label: "blobs: upload slot", permission: "blobs.upload", rpc: "blobs.BlobApiService/StartBlobUpload", body: { type: "DATASET", name: "probe.bin", contentLength: 1, contentType: "application/octet-stream" }, write: true },
  { label: "iam: read policy", permission: "iam.get", rpc: "security.IamService/GetIamPolicy", body: { resourceId: "1" } },
  { label: "oauth: introspect", permission: "oauth.introspect", rpc: "security.OAuthService/IntrospectToken", body: { token: "__SELF__" } },
];

function classify(status: number | string, bodyText: string): { verdict: string; permission?: string } {
  const m = bodyText.match(/Permission '([^']+)' was denied/i);
  if (m) return { verdict: "denied", permission: m[1] };
  if (status === 200) return { verdict: "granted" };
  if (status === 401) return { verdict: "unauthenticated" };
  if (status === 403) return { verdict: "denied" };
  if (status === 404) return { verdict: "not-found" };
  if (status === 400) return { verdict: "reached-api (auth passed, arguments rejected)" };
  return { verdict: `error:${status}` };
}

export const probeList = PROBES;

// ------------------------------------------------------------------ tool definitions

export const CUSTOM_TOOLS: CustomTool[] = [
  // ---- auth / session -------------------------------------------------------
  {
    name: "kaggle_auth_status",
    domain: "core",
    description:
      "Report the active credential: auth mode, Kaggle username, token expiry, where it came from, and whether it is a 3h KGAT_ token or a renewable OAuth session.",
    inputSchema: {},
    annotations: { title: "Kaggle auth status", readOnlyHint: true, openWorldHint: false },
    handler: async (_a, ctx) => {
      const status = ctx.session.status();
      let identity: unknown;
      try {
        const token = await tokenOrThrow(ctx);
        identity = await introspect(ctx.cfg, token);
      } catch (e) {
        identity = { error: (e as Error).message };
      }
      const stored = loadCredentials(ctx.session.activeConfig());
      return ok({
        ...status,
        identity,
        renewable: !!stored?.refresh_token,
        credentialsFile: path.join(ctx.session.activeConfig().configDir, "credentials.json"),
        note: status.kind === "bearer" && isKgAT(status.source) === false && !stored?.refresh_token
          ? "No refresh token: re-login with `kaggle-mcp auth login` to get a self-renewing session."
          : undefined,
      });
    },
  },
  {
    name: "kaggle_auth_login",
    domain: "core",
    description:
      "Start (or finish) Kaggle's OAuth2 authorization-code + PKCE flow — the user signs in with Google on Kaggle's consent page. The client is self-registered via RFC 7591. Default mode is non-blocking: it returns the consent URL; call kaggle_auth_login_complete with the code. Set wait:true to use the localhost callback listener.",
    inputSchema: {
      wait: z.boolean().optional().describe("Listen on localhost and block until the browser redirects back (default false)."),
      timeoutSeconds: z.number().int().min(10).max(600).optional().describe("Blocking-mode timeout, default 300."),
      scopes: z.array(z.string()).optional().describe(`Scopes to request; default ${JSON.stringify(["resources.admin:*"])} (the widest Kaggle offers).`),
      port: z.number().int().min(1).max(65535).optional().describe("Loopback callback port (default: random 8000-9000)."),
      clientName: z.string().optional().describe("OAuth client name to register; becomes the client_id (default kaggle-mcp)."),
    },
    annotations: { title: "Kaggle OAuth login", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const scopes = (args.scopes as string[] | undefined) ?? ctx.cfg.scopes;
      const targetCfg = ctx.session.activeConfig();
      if (args.wait) {
        const res = await login(targetCfg, {
          scopes,
          timeoutMs: (args.timeoutSeconds ?? 300) * 1000,
          openBrowser: async (url) => {
            ctx.log(`Open this URL to sign in with Google:\n${url}`);
          },
          log: ctx.log,
        });
        ctx.session.switchProfile(ctx.session.profile, false);
        return ok({ mode: "loopback", profile: ctx.session.profile, username: res.credentials.username, scopes, expiresAt: res.credentials.access_token_expiration, introspection: res.introspection });
      }
      const start = await startLogin(targetCfg, { scopes, port: args.port, clientName: args.clientName, manual: true });
      return ok({
        mode: "manual",
        profile: ctx.session.profile,
        authorizeUrl: start.authorizeUrl,
        clientId: start.clientId,
        redirectUri: start.redirectUri,
        next: "Sign in (Google works). Kaggle redirects to the redirectUri; copy the value of the `code` query parameter and call kaggle_auth_login_complete with it.",
        expiresInMinutes: 10,
      });
    },
  },
  {
    name: "kaggle_auth_login_complete",
    domain: "core",
    description: "Exchange the authorization code from kaggle_auth_login for tokens and store the renewable session (~/.kaggle/credentials.json).",
    inputSchema: {
      code: z.string().min(8).describe("The `code` from the redirect URL (32 hex chars)."),
      account: z.string().optional().describe("Optional profile name to store this OAuth session under (defaults to active profile)."),
    },
    annotations: { title: "Complete Kaggle OAuth login", openWorldHint: true },
    handler: async (args, ctx) => {
      const pending = loadPending();
      if (!pending) {
        throw new KaggleError({ status: 400, rpc: "auth/login", message: "No pending login.", hint: "Call kaggle_auth_login first." });
      }
      const profileName = (args.account as string | undefined)?.trim() || ctx.session.profile;
      if (profileName !== ctx.session.profile) ctx.session.switchProfile(profileName, true);
      const res = await finishLogin(ctx.session.activeConfig(), pending, args.code as string);
      ctx.session.switchProfile(profileName, true);
      return ok({
        profile: profileName,
        username: res.credentials.username,
        clientId: pending.clientId,
        scopes: res.credentials.scopes,
        expiresAt: res.credentials.access_token_expiration,
        canRefresh: true,
        identity: res.introspection,
      });
    },
  },
  {
    name: "kaggle_auth_refresh",
    domain: "core",
    description: "Force a token refresh from the stored refresh token (Kaggle access tokens last 3h). Fails clearly when the session came from a settings-page API token.",
    inputSchema: { duration: z.string().optional().describe("Requested lifetime, e.g. `3h`, `12h` (default 3h).") },
    annotations: { title: "Refresh Kaggle token", openWorldHint: true },
    handler: async (args, ctx) => {
      const before = ctx.session.status();
      if (!before.refreshTokenPresent) {
        throw new KaggleError({
          status: 400,
          rpc: "auth/refresh",
          message: "This credential has no refresh token.",
          hint: "A KGAT_ token from kaggle.com/settings/api expires after ~3h and cannot self-renew. Run kaggle_auth_login once to get a renewable session.",
        });
      }
      const st = await ctx.session.forceRefresh();
      return ok({ before, after: st });
    },
  },
  {
    name: "kaggle_auth_logout",
    domain: "core",
    description: "Revoke the stored refresh token server-side (best effort) and delete the local credential file.",
    inputSchema: { revoke: z.boolean().optional().describe("Also revoke the token on Kaggle (default true).") },
    annotations: { title: "Kaggle logout", destructiveHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const stored = loadCredentials(ctx.session.activeConfig());
      let revoked = false;
      if (args.revoke !== false && stored?.refresh_token) revoked = await revokeToken(ctx.cfg, stored.refresh_token).catch(() => false);
      const removed = deleteCredentials(ctx.session.activeConfig());
      clearPending();
      return ok({ revoked, localCredentialsRemoved: removed, profile: ctx.session.profile });
    },
  },
  {
    name: "kaggle_auth_accounts_list",
    domain: "core",
    description:
      "List all configured Kaggle account profiles (`default` + `~/.kaggle/profiles/*`), showing which one is active and whether OAuth, API token, legacy key, or browser web-session cookies are configured.",
    inputSchema: {},
    annotations: { title: "List Kaggle accounts", readOnlyHint: true, openWorldHint: false },
    handler: async (_a, ctx) => {
      const profiles = listProfiles(ctx.cfg);
      return ok({
        activeProfile: ctx.session.profile,
        activeUsername: ctx.session.username || null,
        count: profiles.length,
        profiles,
      });
    },
  },
  {
    name: "kaggle_auth_account_use",
    domain: "core",
    description:
      "Switch the active Kaggle account profile at runtime (without restarting the MCP server). Persists the active profile in `~/.kaggle/mcp-active-profile.json` unless `persist: false`.",
    inputSchema: {
      account: z.string().min(1).describe("Profile name (e.g. `default`, `mahuton`, `smamazazel`)."),
      persist: z.boolean().optional().describe("Remember this profile across server restarts (default true)."),
    },
    annotations: { title: "Switch active Kaggle account", idempotentHint: true, openWorldHint: false },
    handler: async (args, ctx) => {
      const status = ctx.session.switchProfile(String(args.account), args.persist !== false);
      return ok({
        switchedTo: ctx.session.profile,
        status,
        profiles: listProfiles(ctx.cfg),
      });
    },
  },
  {
    name: "kaggle_auth_web_session_import",
    domain: "core",
    description:
      "Import www.kaggle.com browser session cookies + XSRF-TOKEN into a profile (from a local Chrome DevTools port like 9225 or a raw Cookie header) and verify the account via GetCurrentUser. Enables interactive Draft/Edit session listing, concurrency limits, and web-level cancellation.",
    inputSchema: {
      account: z.string().optional().describe("Profile name to save under (defaults to the verified Kaggle username)."),
      cdpPort: z.number().int().min(1).max(65535).optional().describe("Local Chrome remote-debugging port to read cookies from (default 9225 when cookieHeader is omitted)."),
      cookieHeader: z.string().optional().describe("Raw `Cookie` header string from www.kaggle.com (alternative to cdpPort)."),
      xsrfToken: z.string().optional().describe("Explicit XSRF-TOKEN value (auto-extracted from cookieHeader if omitted)."),
      use: z.boolean().optional().describe("Switch active profile to this account immediately after import (default true)."),
    },
    annotations: { title: "Import Kaggle web session", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      let cookieHeader = typeof args.cookieHeader === "string" ? args.cookieHeader.trim() : "";
      let xsrfToken = typeof args.xsrfToken === "string" ? args.xsrfToken.trim() : "";
      let cookieNames: string[] | undefined;
      let importSource = "cookieHeader";

      if (!cookieHeader) {
        const port = Number(args.cdpPort ?? 9225);
        const cdp = await readKaggleCookiesFromCdp(port);
        cookieHeader = cdp.cookieHeader;
        xsrfToken = xsrfToken || cdp.xsrfToken;
        cookieNames = cdp.cookieNames;
        importSource = `cdp:127.0.0.1:${port}`;
      } else if (!xsrfToken) {
        xsrfToken = extractXsrfFromCookieHeader(cookieHeader);
      }

      const candidate: WebSession = {
        username: "",
        savedAt: new Date().toISOString(),
        xsrfToken,
        cookieHeader,
        cookieNames,
      };
      const me = await webRpcWithSession<any>(ctx.cfg, candidate, webRpcPath(WEB_RPC.getCurrentUser), {});
      const verifiedUser = String(me.json?.userName ?? "").trim();
      if (!verifiedUser) {
        throw new KaggleError({
          status: 401,
          rpc: "auth/web_session_import",
          message: "Cookies were read, but www.kaggle.com did not return an authenticated user (sign in to Kaggle first).",
        });
      }
      candidate.username = verifiedUser;
      const profileName = (args.account as string | undefined)?.trim() || verifiedUser;
      const savedPath = saveWebSession(ctx.cfg, profileName, candidate);
      const switched = args.use !== false ? ctx.session.switchProfile(profileName, true) : undefined;
      return ok({
        profile: profileName,
        username: verifiedUser,
        userId: me.json?.id ?? null,
        displayName: me.json?.displayName ?? null,
        importSource,
        savedPath,
        hasXsrfToken: Boolean(xsrfToken),
        switchedStatus: switched ?? null,
      });
    },
  },
  {
    name: "kaggle_whoami",
    domain: "core",
    description: "Identity behind the current token (introspection) plus the account's compute quota, which is the fastest proof that the credential is real and live.",
    inputSchema: {},
    annotations: { title: "Kaggle whoami", readOnlyHint: true, openWorldHint: true },
    handler: async (_a, ctx) => {
      const token = await tokenOrThrow(ctx);
      const identity = await introspect(ctx.cfg, token);
      const quota = await rpc(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {}, { tolerateErrors: true });
      return ok({ identity, tokenKind: token.startsWith("KGAT_") ? "KGAT_ API token" : "OAuth access token", session: ctx.session.status(), quota: quota.json ?? quota.status });
    },
  },
  {
    name: "kaggle_capabilities",
    domain: "core",
    description:
      "Probe which Kaggle permissions the current credential actually holds (datasets.get / kernels.get / competitions.* / uploads ...). Kaggle grants these per token, not per scope — run this before assuming a 403 is a bug.",
    inputSchema: {
      includeWrites: z.boolean().optional().describe("Include write-side probes (default true). They are non-mutating: each is stopped by argument validation before any change lands."),
    },
    annotations: { title: "Kaggle capability probe", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const token = await tokenOrThrow(ctx).catch(() => "");
      const rows: unknown[] = [];
      for (const p of PROBES) {
        if (p.write && args.includeWrites === false) continue;
        const body = { ...p.body };
        if ((body as any).token === "__SELF__") (body as any).token = token;
        const [svc, method] = p.rpc.split("/");
        const res = await rpc(ctx.cfg, ctx.session, svc, method, body, { tolerateErrors: true, retries: 0, timeoutMs: Math.min(ctx.cfg.timeoutMs, 45_000) });
        const text = typeof res.json === "string" ? res.json : JSON.stringify(res.json ?? "");
        const cls = classify(res.status, text);
        rows.push({ label: p.label, permission: cls.permission ?? p.permission, httpStatus: res.status, verdict: cls.verdict });
      }
      const granted = rows.filter((r: any) => r.verdict === "granted" || String(r.verdict).startsWith("reached-api")).map((r: any) => r.permission);
      const denied = rows.filter((r: any) => r.verdict === "denied").map((r: any) => r.permission);
      return ok({
        credential: ctx.session.status(),
        probes: rows,
        summary: { grantedOrReachable: granted, denied },
        advice: denied.length
          ? "Some grants are refused by this token. Kaggle distinguishes a settings-page KGAT_ token from a full OAuth2 consent: run kaggle_auth_login (Google sign-in) and re-probe. If it persists, that capability is not available to your account type — use the web UI for it."
          : "All probed grants responded positively.",
      });
    },
  },
  {
    name: "kaggle_discover",
    domain: "core",
    description: "Kaggle's OAuth discovery document + self-registered client metadata (endpoints, supported scopes, PKCE methods).",
    inputSchema: { register: z.boolean().optional().describe("Also (re-)register the OAuth client (default true).") },
    annotations: { title: "Kaggle OAuth discovery", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const discovery = await discoverOauth(ctx.cfg);
      let client;
      if (args.register !== false) {
        client = await registerClient(ctx.cfg, {
          redirectUris: [`http://localhost:${ctx.cfg.callbackPort || 33317}/callback`],
        }).catch((e) => ({ error: (e as Error).message }));
      }
      return ok({ discovery, client, config: { clientId: ctx.cfg.clientId, scopes: ctx.cfg.scopes, apiBase: ctx.cfg.apiBase, webBase: ctx.cfg.webBase } });
    },
  },

  // ---- generic RPC escape hatch --------------------------------------------
  {
    name: "kaggle_rpc",
    domain: "core",
    description:
      "Call any of Kaggle's 143 RPC methods by name (POST api.kaggle.com/v1/<Service>/<Method>) with an arbitrary JSON body. The escape hatch for endpoints without a dedicated tool; use kaggle_catalog to inspect field names.",
    inputSchema: {
      rpc: z.string().describe("e.g. `competitions.CompetitionApiService/GetCompetition`."),
      body: z.record(z.unknown()).optional().describe("camelCase request fields."),
      timeoutSeconds: z.number().int().min(1).max(3600).optional(),
      saveTo: z.string().optional().describe("If the RPC returns bytes, write them to this file path."),
    },
    annotations: { title: "Raw Kaggle RPC", openWorldHint: true },
    handler: async (args, ctx) => {
      const rpcKey = String(args.rpc);
      const known = RPC_CATALOG[rpcKey as keyof typeof RPC_CATALOG];
      if (!known) {
        const sample = Object.keys(RPC_CATALOG).slice(0, 12).join(", ");
        throw new KaggleError({
          status: 400,
          rpc: rpcKey,
          message: `Unknown RPC "${rpcKey}".`,
          hint: `Format is "<service>.<Service>ApiService/<Method>", e.g. ${sample}. See kaggle_catalog.`,
        });
      }
      const [service, method] = rpcKey.split("/");
      if (args.saveTo) {
        const r = await downloadToFile(ctx.cfg, ctx.session, service, method, (args.body as Record<string, unknown>) ?? {}, String(args.saveTo), { timeoutMs: (args.timeoutSeconds ?? 900) * 1000 });
        return ok({ saved: r });
      }
      const res = await rpc(ctx.cfg, ctx.session, service, method, (args.body as Record<string, unknown>) ?? {}, {
        timeoutMs: (args.timeoutSeconds ? args.timeoutSeconds * 1000 : ctx.cfg.timeoutMs),
      });
      if (res.buffer) {
        return ok({ rpc: rpcKey, binaryBytes: res.buffer.length, contentType: res.contentType, base64Preview: res.buffer.subarray(0, 512).toString("base64"), hint: "Pass saveTo to write the full payload to disk." });
      }
      return ok(res.json);
    },
  },

  // ---- multi-step uploads --------------------------------------------------
  {
    name: "kaggle_datasets_upload",
    domain: "datasets",
    description:
      "Create a dataset or publish a new version from local files: StartBlobUpload → PUT bytes → CreateDataset/CreateDatasetVersion, then polls the processing status. Handles folders (sub-directory structure preserved).",
    inputSchema: {
      ownerSlug: z.string().describe("Your user or organisation slug."),
      datasetSlug: z.string().describe("Dataset slug (created when it does not exist)."),
      dir: z.string().optional().describe("Folder to upload recursively."),
      files: z.array(z.string()).optional().describe("Explicit file paths instead of a folder."),
      title: z.string().optional().describe("Title for a new dataset."),
      subtitle: z.string().optional(),
      description: z.string().optional().describe("Markdown description (new dataset, or version notes body)."),
      licenseName: z.string().optional().describe("Licence id, e.g. CC0-4.0 (new dataset)."),
      isPrivate: z.boolean().optional(),
      mode: z.enum(["auto", "create", "version"]).optional().describe("auto = version if the dataset already exists, else create."),
      versionNotes: z.string().optional(),
      deleteOldVersions: z.boolean().optional(),
      wait: z.boolean().optional().describe("Poll GetDatasetStatus until READY/FAILED (default true)."),
    },
    annotations: { title: "Upload Kaggle dataset", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const specs = collectFiles({ dir: args.dir, files: args.files });
      const totalBytes = specs.reduce((n, s) => n + s.size, 0);
      if (totalBytes > 20 * 1024 ** 3) {
        throw new KaggleError({ status: 400, message: `Refusing to upload ${(totalBytes / 1024 ** 3).toFixed(1)} GiB in one tool call.`, rpc: "datasets/upload" });
      }
      const tokens = await uploadBlobs(ctx, "DATASET", specs, (d, t, rel) => ctx.log(`uploaded ${d}/${t} ${rel}`));

      // "auto" needs a read the token may not have; probe cheaply and fall back to explicit mode.
      let mode = (args.mode as string | undefined) ?? "auto";
      if (mode === "auto") {
        const st = await rpc(ctx.cfg, ctx.session, "datasets.DatasetApiService", "GetDatasetStatus",
          { ownerSlug: args.ownerSlug, datasetSlug: args.datasetSlug }, { tolerateErrors: true, retries: 0 });
        mode = st.status === 200 ? "version" : "create";
        if (st.status === 403) mode = args.mode ?? "version"; // grant unknown → assume it exists
      }

      let result: unknown;
      if (mode === "create") {
        if (!args.title || !args.licenseName) {
          throw new KaggleError({ status: 400, rpc: "datasets/create", message: "Creating a new dataset needs `title` and `licenseName`.", hint: "Existing dataset? Pass mode:\"version\"." });
        }
        result = await rpcJson(ctx.cfg, ctx.session, "datasets.DatasetApiService", "CreateDataset", {
          ownerSlug: args.ownerSlug,
          slug: args.datasetSlug,
          title: args.title,
          subtitle: args.subtitle,
          description: args.description,
          licenseName: args.licenseName,
          isPrivate: !!args.isPrivate,
          files: tokens.map((t) => ({ token: t })),
          directories: [],
          categoryIds: [],
        });
      } else {
        result = await rpcJson(ctx.cfg, ctx.session, "datasets.DatasetApiService", "CreateDatasetVersion", {
          ownerSlug: args.ownerSlug,
          datasetSlug: args.datasetSlug,
          body: {
            versionNotes: args.versionNotes,
            deleteOldVersions: !!args.deleteOldVersions,
            subtitle: args.subtitle,
            description: args.description,
            files: tokens.map((t) => ({ token: t })),
            directories: [],
            categoryIds: [],
          },
        });
      }

      let status: unknown;
      if (args.wait !== false) {
        const deadline = Date.now() + 120_000;
        for (;;) {
          const s = await rpc(ctx.cfg, ctx.session, "datasets.DatasetApiService", "GetDatasetStatus",
            { ownerSlug: args.ownerSlug, datasetSlug: args.datasetSlug }, { tolerateErrors: true, retries: 0 });
          status = s.json ?? { httpStatus: s.status };
          const stName = (status as any)?.status;
          if (s.status !== 200 || stName === "READY" || stName === "FAILED" || Date.now() > deadline) break;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
      return ok({ mode, files: specs.length, bytes: totalBytes, tokens: tokens.length, result, status, ref: `${args.ownerSlug}/${args.datasetSlug}` });
    },
  },
  {
    name: "kaggle_competitions_submit_file",
    domain: "competitions",
    description:
      "Submit a prediction file to a competition end-to-end: StartSubmissionUpload → PUT bytes → CreateSubmission, then reports the validation result. Kaggle rejects submissions after the deadline or past your daily quota — the error text is forwarded verbatim.",
    inputSchema: {
      competitionName: z.string(),
      filePath: z.string().describe("Local file (e.g. submission.csv)."),
      submissionDescription: z.string().optional(),
      sandbox: z.boolean().optional().describe("Run in sandbox mode when the competition offers it."),
      wait: z.boolean().optional().describe("Poll GetSubmission until the score is final (default true)."),
    },
    annotations: { title: "Submit competition prediction", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const abs = path.resolve(String(args.filePath));
      if (!fs.existsSync(abs)) throw new KaggleError({ status: 400, message: `No such file: ${args.filePath}`, rpc: "competitions/submit" });
      const st = fs.statSync(abs);
      const limits = await rpc(ctx.cfg, ctx.session, "competitions.CompetitionApiService", "GetSubmissionLimits",
        { competitionName: args.competitionName }, { tolerateErrors: true, retries: 0 });
      const start = await rpcJson<{ token?: string; createUrl?: string }>(
        ctx.cfg, ctx.session, "competitions.CompetitionApiService", "StartSubmissionUpload", {
          competitionName: args.competitionName,
          fileName: path.basename(abs),
          contentLength: st.size,
          lastModifiedEpochSeconds: Math.floor(st.mtimeMs / 1000),
        },
      );
      if (!start?.createUrl || !start?.token) throw new KaggleError({ status: 500, rpc: "StartSubmissionUpload", message: "Kaggle returned no upload slot." });
      await putBlob(start.createUrl, abs, contentTypeFor(abs), ctx.cfg.connectTimeoutMs);
      const created = await rpcJson(ctx.cfg, ctx.session, "competitions.CompetitionApiService", "CreateSubmission", {
        competitionName: args.competitionName,
        blobFileTokens: [start.token],
        submissionDescription: args.submissionDescription,
        sandbox: !!args.sandbox,
      });
      let final = created;
      const ref = (created as any)?.ref ?? (created as any)?.id;
      if (args.wait !== false && ref) {
        const deadline = Date.now() + 120_000;
        for (;;) {
          const s = await rpc(ctx.cfg, ctx.session, "competitions.CompetitionApiService", "GetSubmission", { ref }, { tolerateErrors: true, retries: 0 });
          if (s.status === 200 && s.json) final = s.json;
          const statusName = String((final as any)?.status ?? "");
          if (!statusName || /complete|failed|error|public|private/i.test(statusName) || Date.now() > deadline) break;
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
      return ok({ file: path.basename(abs), bytes: st.size, limits: limits.json ?? limits.status, submission: final });
    },
  },
  {
    name: "kaggle_models_upload",
    domain: "models",
    description:
      "Publish model instance files to Kaggle: upload each file as a MODEL blob, then CreateModel / CreateModelInstance / CreateModelInstanceVersion as needed.",
    inputSchema: {
      ownerSlug: z.string(),
      modelSlug: z.string(),
      instanceSlug: z.string(),
      framework: z.string().optional().describe("MODEL_FRAMEWORK_* enum member (default MODEL_FRAMEWORK_PY_TORCH)."),
      dir: z.string().optional(),
      files: z.array(z.string()).optional(),
      title: z.string().optional().describe("Title when the model must be created."),
      versionNotes: z.string().optional(),
      isPrivate: z.boolean().optional(),
    },
    annotations: { title: "Upload Kaggle model version", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const specs = collectFiles({ dir: args.dir, files: args.files });
      const tokens = await uploadBlobs(ctx, "MODEL", specs, (d, t, rel) => ctx.log(`uploaded ${d}/${t} ${rel}`));
      const framework = (args.framework as string) ?? "MODEL_FRAMEWORK_PY_TORCH";
      const steps: Record<string, unknown> = {};
      const model = await rpc(ctx.cfg, ctx.session, "models.ModelApiService", "GetModel",
        { ownerSlug: args.ownerSlug, modelSlug: args.modelSlug }, { tolerateErrors: true, retries: 0 });
      if (model.status !== 200) {
        steps.createModel = await rpcJson(ctx.cfg, ctx.session, "models.ModelApiService", "CreateModel", {
          ownerSlug: args.ownerSlug, slug: args.modelSlug, title: args.title ?? args.modelSlug, isPrivate: !!args.isPrivate,
        });
      }
      const inst = await rpc(ctx.cfg, ctx.session, "models.ModelApiService", "GetModelInstance",
        { ownerSlug: args.ownerSlug, modelSlug: args.modelSlug, framework, instanceSlug: args.instanceSlug }, { tolerateErrors: true, retries: 0 });
      if (inst.status !== 200) {
        steps.createInstance = await rpcJson(ctx.cfg, ctx.session, "models.ModelApiService", "CreateModelInstance", {
          ownerSlug: args.ownerSlug, modelSlug: args.modelSlug, body: { instance: { slug: args.instanceSlug, framework } },
        });
      }
      steps.createVersion = await rpcJson(ctx.cfg, ctx.session, "models.ModelApiService", "CreateModelInstanceVersion", {
        ownerSlug: args.ownerSlug, modelSlug: args.modelSlug, framework, instanceSlug: args.instanceSlug,
        body: { versionNotes: args.versionNotes, files: tokens.map((t) => ({ token: t })) },
      });
      return ok({ files: specs.length, bytes: specs.reduce((n, s) => n + s.size, 0), ref: `${args.ownerSlug}/${args.modelSlug}/${framework}/${args.instanceSlug}`, steps });
    },
  },
  {
    name: "kaggle_kernels_push_file",
    domain: "kernels",
    description:
      "Push a local notebook (.ipynb) or script (.py/.R) to Kaggle as a kernel version — the file equivalent of `kaggle kernels push`. Optionally waits for the remote run and returns its status.",
    inputSchema: {
      slug: z.string().describe("`owner/kernel-slug`; the slug part is created on first push."),
      filePath: z.string().describe("Local .ipynb / .py / .R file."),
      title: z.string().optional().describe("Notebook title (defaults to the file name)."),
      kernelType: z.enum(["notebook", "script"]).optional().describe("Inferred from the extension when omitted."),
      language: z.enum(["python", "r", "scala", "rmarkdown"]).optional(),
      isPrivate: z.boolean().optional(),
      enableGpu: z.boolean().optional(),
      enableInternet: z.boolean().optional(),
      machineShape: z.string().optional(),
      datasetDataSources: z.array(z.string()).optional().describe("`owner/slug` datasets attached to the notebook."),
      competitionDataSources: z.array(z.string()).optional(),
      run: z.boolean().optional().describe("Trigger a remote run after the push (default false)."),
      waitSeconds: z.number().int().min(0).max(3600).optional(),
    },
    annotations: { title: "Push notebook to Kaggle", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const abs = path.resolve(String(args.filePath));
      if (!fs.existsSync(abs)) throw new KaggleError({ status: 400, message: `No such file: ${args.filePath}`, rpc: "kernels/push" });
      const raw = fs.readFileSync(abs, "utf8");
      const ext = path.extname(abs).toLowerCase();
      const kernelType = (args.kernelType as string) ?? (ext === ".ipynb" ? "notebook" : "script");
      const language = (args.language as string) ?? (ext === ".r" ? "r" : "python");
      const [owner, ...rest] = String(args.slug).split("/");
      const kernelSlug = rest.join("-") || path.basename(abs, ext).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const text = kernelType === "notebook" ? JSON.stringify(JSON.parse(raw)) : raw;
      const accel = resolveAccelerator(args.machineShape as string | undefined);
      const pushed = await rpcJson(ctx.cfg, ctx.session, "kernels.KernelsApiService", "SaveKernel", {
        slug: `${owner}/${kernelSlug}`,
        newTitle: args.title ?? path.basename(abs, ext),
        text,
        kernelType,
        language,
        isPrivate: !!args.isPrivate,
        enableGpu: accel.enableGpu ?? !!args.enableGpu,
        enableTpu: accel.enableTpu ?? false,
        enableInternet: !!args.enableInternet,
        machineShape: accel.machineShape ?? args.machineShape,
        datasetDataSources: (args.datasetDataSources as string[] | undefined) ?? [],
        competitionDataSources: (args.competitionDataSources as string[] | undefined) ?? [],
      });
      let run;
      if (args.run) {
        const session = await rpcJson(ctx.cfg, ctx.session, "kernels.KernelsApiService", "CreateKernelSession", {
          slug: `${owner}/${kernelSlug}`, language, kernelType, machineShape: args.machineShape, enableInternet: !!args.enableInternet,
        });
        const deadline = Date.now() + Math.min((args.waitSeconds ?? 600) * 1000, 3_600_000);
        for (;;) {
          const s = await rpc(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetKernelSessionStatus",
            { userName: owner, kernelSlug }, { tolerateErrors: true, retries: 0 });
          run = { session, status: s.json ?? { httpStatus: s.status } };
          const state = JSON.stringify(s.json ?? "").toUpperCase();
          if (/COMPLETE|ERROR|CANCEL/.test(state) || Date.now() > deadline) break;
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
      return ok({ ref: `${owner}/${kernelSlug}`, kernelType, language, bytes: Buffer.byteLength(text), pushed, run });
    },
  },
  {
    name: "kaggle_kernels_pull_source",
    domain: "kernels",
    description:
      "Fetch a notebook's source and metadata to disk (`kaggle kernels pull`): writes .ipynb for notebooks, .py/.R for scripts, and lists the output files.",
    inputSchema: {
      userName: z.string(),
      kernelSlug: z.string(),
      versionLabel: z.string().optional(),
      outputDir: z.string().optional().describe("Where to write the file (default KAGGLE_MCP_DOWNLOAD_DIR)."),
      withOutputs: z.boolean().optional().describe("Also download each output file (default false)."),
    },
    annotations: { title: "Pull notebook source", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const meta = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetKernel", {
        userName: args.userName, kernelSlug: args.kernelSlug, versionLabel: args.versionLabel,
      });
      const dir = path.resolve((args.outputDir as string) ?? ctx.cfg.downloadDir);
      fs.mkdirSync(dir, { recursive: true });
      const isNotebook = String(meta?.kernelType ?? "").toUpperCase() === "NOTEBOOK" || String(meta?.text ?? "").trimStart().startsWith("{");
      const file = path.join(dir, `${args.userName}-${args.kernelSlug}${isNotebook ? ".ipynb" : String(meta?.language).toLowerCase() === "r" ? ".R" : ".py"}`);
      const body = typeof meta?.text === "string" ? (isNotebook ? JSON.stringify(JSON.parse(meta.text), null, 2) : meta.text) : JSON.stringify(meta, null, 2);
      fs.writeFileSync(file, body, "utf8");
      let outputs;
      if (args.withOutputs) {
        outputs = await rpc(ctx.cfg, ctx.session, "kernels.KernelsApiService", "ListKernelFiles",
          { userName: args.userName, kernelSlug: args.kernelSlug, pageSize: 100 }, { tolerateErrors: true });
      }
      return ok({ saved: file, bytes: Buffer.byteLength(body), kernelType: meta?.kernelType, language: meta?.language, title: meta?.title, author: meta?.author, files: meta?.files ?? outputs?.json?.files });
    },
  },
  {
    name: "kaggle_datasets_download",
    domain: "datasets",
    description:
      "Download a whole Kaggle dataset (zip) or one file, with correct handling of Kaggle's raw-bytes responses. Needs the datasets.get grant — check kaggle_capabilities if it fails.",
    inputSchema: {
      ownerSlug: z.string(),
      datasetSlug: z.string(),
      fileName: z.string().optional().describe("Single file inside the dataset; omit for the full archive."),
      versionNumber: z.number().int().optional(),
      outputDir: z.string().optional(),
      destination: z.string().optional(),
      raw: z.boolean().optional(),
    },
    annotations: { title: "Download Kaggle dataset", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const dir = path.resolve((args.outputDir as string) ?? ctx.cfg.downloadDir);
      fs.mkdirSync(dir, { recursive: true });
      const fallback = args.fileName ? String(args.fileName) : `${args.ownerSlug}-${args.datasetSlug}${args.fileName ? "" : ".zip"}`;
      const target = args.destination ? path.resolve(String(args.destination)) : path.join(dir, fallback);
      const method = args.fileName ? "DownloadDataset" : "DownloadDataset";
      const r = await downloadToFile(ctx.cfg, ctx.session, "datasets.DatasetApiService", method, {
        ownerSlug: args.ownerSlug, datasetSlug: args.datasetSlug, fileName: args.fileName,
        datasetVersionNumber: args.versionNumber, raw: !!args.raw,
      }, target, { timeoutMs: Math.max(ctx.cfg.timeoutMs, 900_000) });
      return ok({ saved: r.path, bytes: r.bytes, contentType: r.contentType, source: `${args.ownerSlug}/${args.datasetSlug}` });
    },
  },
  {
    name: "kaggle_search_entities",
    domain: "search",
    description:
      "Cross-object Kaggle search (datasets, notebooks, competitions, models, users, discussions) through the unified search API. Note `filters.query` is required by the server — omitting it yields HTTP 500.",
    inputSchema: {
      query: z.string(),
      types: z.array(z.string()).optional().describe("Document types to restrict to, e.g. [\"DATASET\",\"KERNEL\",\"COMPETITION\",\"MODEL\",\"USER\",\"DISCUSSION\"]."),
      pageSize: z.number().int().min(1).max(100).optional(),
      pageToken: z.string().optional(),
      orderBy: z.string().optional().describe("canonicalOrderBy member, e.g. LIST_SEARCH_CONTENT_ORDER_BY_HOTNESS."),
      filters: z.record(z.unknown()).optional().describe("Per-type filters passed through verbatim (competitionsFilters, datasetsFilters, usersFilters...)."),
    },
    annotations: { title: "Search Kaggle", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const filters: Record<string, unknown> = { query: args.query, ...(args.filters as Record<string, unknown> | undefined) };
      if (args.types) filters.types = args.types;
      return ok(await rpcJson(ctx.cfg, ctx.session, "search.SearchApiService", "ListEntities", {
        filters, pageSize: args.pageSize ?? 20, pageToken: args.pageToken, canonicalOrderBy: args.orderBy,
      }));
    },
  },
  {
    name: "kaggle_quota",
    domain: "kernels",
    description: "Account compute quota (GPU/TPU hours used vs allowed, reset date) — useful before starting notebook sessions or big downloads.",
    inputSchema: {},
    annotations: { title: "Kaggle quota", readOnlyHint: true, openWorldHint: true },
    handler: async (_a, ctx) => ok(await rpcJson(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {})),
  },
  {
    name: "kaggle_kernels_gpu_quota",
    domain: "kernels",
    description:
      "Read parsed GPU/TPU weekly quota (hours used, reserved by active runs/drafts, remaining, percent used, reset date) plus exact concurrency limits (gpuInteractive, gpuBatch, cpu, tpu) when a web session is configured.",
    inputSchema: {},
    annotations: { title: "Kaggle GPU/TPU quota summary", readOnlyHint: true, openWorldHint: true },
    handler: async (_a, ctx) => {
      const hasWeb = Boolean(loadWebSession(ctx.cfg, ctx.session.profile));
      const hasApiCred = ctx.session.status().kind !== "anonymous";
      let raw: any;
      let source: "api" | "web" = "api";
      if (hasApiCred) {
        raw = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {});
      } else if (hasWeb) {
        const wr = await webRpc<any>(ctx.cfg, ctx.session.profile, webRpcPath(WEB_RPC.getQuota), {});
        raw = wr.json;
        source = "web";
      } else {
        raw = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {});
      }

      let concurrencyLimits: Record<string, number> | null = null;
      let activeWebSessionCount: number | null = null;
      if (hasWeb) {
        const wsRes = await webRpc<any>(ctx.cfg, ctx.session.profile, webRpcPath(WEB_RPC.listKernelSessions), {}, { tolerateErrors: true });
        if (wsRes.status === 200) {
          const parsed = parseWebKernelSessionsResponse(wsRes.json);
          concurrencyLimits = parsed.quotaLimits;
          activeWebSessionCount = parsed.sessions.length;
        }
      }

      const gpu = formatQuotaBlock(raw?.gpuQuota);
      const tpu = formatQuotaBlock(raw?.tpuQuota);
      return ok({
        profile: ctx.session.profile,
        username: ctx.session.username || null,
        source,
        quotaRefreshTime: raw?.quotaRefreshTime ?? null,
        gpu,
        tpu,
        concurrencyLimits,
        activeWebSessionCount,
        note: concurrencyLimits
          ? undefined
          : "Import a browser web session (kaggle_auth { action: \"web_session_import\" }) to also read exact concurrencyLimits (gpuInteractive, gpuBatch, cpu, tpu).",
      });
    },
  },
  {
    name: "kaggle_kernels_cancel_run",
    domain: "kernels",
    description:
      "Cancel/stop a QUEUED or RUNNING kernel run (batch or interactive) by slug (`owner/kernel-slug`) or numeric kernelSessionId. Resolves the session id automatically via web sessions, local cache, or output probes.",
    inputSchema: {
      slug: z.string().optional().describe("`owner/kernel-slug` of the kernel to cancel."),
      userName: z.string().optional().describe("Kernel owner slug (alternative to `slug`)."),
      kernelSlug: z.string().optional().describe("Kernel slug (alternative to `slug`)."),
      kernelSessionId: z.number().int().positive().optional().describe("Explicit numeric kernel session id (skips lookup)."),
    },
    annotations: { title: "Cancel Kaggle kernel run", destructiveHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      let sessionId = args.kernelSessionId as number | undefined;
      let source = sessionId ? "explicit" : undefined;
      let ref: { userName: string; kernelSlug: string; slug: string } | undefined;
      let statusBefore: unknown;
      const hasWeb = Boolean(loadWebSession(ctx.cfg, ctx.session.profile));
      const hasApiCred = ctx.session.status().kind !== "anonymous";

      if (args.slug || args.kernelSlug) {
        ref = splitKernelRef(
          { slug: args.slug as string | undefined, userName: args.userName as string | undefined, kernelSlug: args.kernelSlug as string | undefined },
          ctx.session.username,
        );
        if (hasApiCred) {
          const st = await rpc(
            ctx.cfg,
            ctx.session,
            "kernels.KernelsApiService",
            "GetKernelSessionStatus",
            { userName: ref.userName, kernelSlug: ref.kernelSlug },
            { tolerateErrors: true, retries: 0 },
          );
          statusBefore = st.json ?? { httpStatus: st.status };
        }
        if (!sessionId && hasWeb) {
          const wsRes = await webRpc<any>(ctx.cfg, ctx.session.profile, webRpcPath(WEB_RPC.listKernelSessions), {}, { tolerateErrors: true });
          if (wsRes.status === 200) {
            const { sessions } = parseWebKernelSessionsResponse(wsRes.json);
            const match = sessions.find((s) => s.slug?.toLowerCase() === ref!.slug.toLowerCase());
            if (match?.kernelSessionId) {
              sessionId = match.kernelSessionId;
              source = "web_active_sessions";
            }
          }
        }
        if (!sessionId && hasApiCred) {
          const resolved = await resolveKernelSessionId(ctx.cfg, ctx.session, ref.userName, ref.kernelSlug);
          sessionId = resolved.kernelSessionId;
          source = resolved.source;
        }
      }

      if (!sessionId) {
        throw new KaggleError({
          status: 404,
          rpc: "kernels.KernelsApiService/CancelKernelSession",
          message: ref
            ? `Could not resolve numeric kernelSessionId for ${ref.slug}.`
            : "Provide `kernelSessionId` or `slug` (`owner/kernel-slug`).",
          hint:
            "Kaggle's CancelKernelSession RPC requires a numeric kernelSessionId. Import a web session or pass kernelSessionId explicitly.",
        });
      }

      let cancelRes: unknown;
      let cancelVia: "api" | "web" = "api";
      if (hasApiCred) {
        cancelRes = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "CancelKernelSession", {
          kernelSessionId: sessionId,
        });
      } else if (hasWeb) {
        cancelVia = "web";
        const wr = await webRpc<any>(ctx.cfg, ctx.session.profile, webRpcPath(WEB_RPC.cancelKernelSession), {
          kernelSessionId: sessionId,
        });
        cancelRes = wr.json;
      } else {
        cancelRes = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "CancelKernelSession", {
          kernelSessionId: sessionId,
        });
      }

      let statusAfter: unknown;
      if (ref && hasApiCred) {
        const st = await rpc(
          ctx.cfg,
          ctx.session,
          "kernels.KernelsApiService",
          "GetKernelSessionStatus",
          { userName: ref.userName, kernelSlug: ref.kernelSlug },
          { tolerateErrors: true, retries: 0 },
        );
        statusAfter = st.json ?? { httpStatus: st.status };
      }

      return ok({
        profile: ctx.session.profile,
        slug: ref?.slug ?? null,
        kernelSessionId: sessionId,
        sessionIdSource: source,
        cancelVia,
        statusBefore,
        cancelResponse: cancelRes,
        statusAfter,
      });
    },
  },
  {
    name: "kaggle_kernels_list_active_sessions",
    domain: "kernels",
    description:
      "List active QUEUED/RUNNING kernel sessions (interactive Draft/Edit + batch) and exact concurrency limits via Kaggle's web session when configured, combined with recent batch kernel probing.",
    inputSchema: {
      user: z.string().optional().describe("Kaggle username to scan (defaults to the active account)."),
      limit: z.number().int().min(1).max(50).optional().describe("How many recent batch kernels to probe via public API (default 20)."),
      includeRecent: z.boolean().optional().describe("Also include recently completed/errored kernels in the output (default false)."),
    },
    annotations: { title: "List active Kaggle sessions", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const user = ((args.user as string | undefined) || ctx.session.username || "").trim();
      const hasWeb = Boolean(loadWebSession(ctx.cfg, ctx.session.profile));
      const hasApiCred = ctx.session.status().kind !== "anonymous";
      if (!user && !hasWeb) {
        throw new KaggleError({
          status: 400,
          rpc: "kernels/list_active_sessions",
          message: "Cannot determine Kaggle username. Pass `user` explicitly or authenticate first.",
        });
      }
      const limit = Math.min(Math.max(Number(args.limit ?? 20), 1), 50);

      let webSessions: Array<Record<string, unknown>> = [];
      let concurrencyLimits: Record<string, number> | null = null;
      let webQuotaJson: any = null;
      if (hasWeb) {
        const [wsList, wsQuota] = await Promise.all([
          webRpc<any>(ctx.cfg, ctx.session.profile, webRpcPath(WEB_RPC.listKernelSessions), {}, { tolerateErrors: true }),
          webRpc<any>(ctx.cfg, ctx.session.profile, webRpcPath(WEB_RPC.getQuota), {}, { tolerateErrors: true }),
        ]);
        if (wsList.status === 200) {
          const parsed = parseWebKernelSessionsResponse(wsList.json);
          concurrencyLimits = parsed.quotaLimits;
          webSessions = parsed.sessions.map((s) => ({
            slug: s.slug ?? null,
            title: s.title ?? null,
            status: s.status ?? "ACTIVE",
            isActive: true,
            kernelSessionId: s.kernelSessionId ?? null,
            executionType: s.sessionType ?? "web_session",
            machineShape: s.accelerator ?? null,
            startTime: s.startTime ?? null,
            source: "web_list_kernel_sessions",
          }));
        }
        if (wsQuota.status === 200) webQuotaJson = wsQuota.json;
      }

      let apiQuotaJson: any = null;
      const probed: Array<Record<string, unknown>> = [];
      if (hasApiCred && user) {
        const [quotaRes, listRes] = await Promise.all([
          rpc(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {}, { tolerateErrors: true, retries: 0 }),
          rpc(ctx.cfg, ctx.session, "kernels.KernelsApiService", "ListKernels", {
            group: "PROFILE",
            user,
            sortBy: "DATE_RUN",
            pageSize: limit,
          }, { tolerateErrors: true, retries: 0 }),
        ]);
        if (quotaRes.status === 200) apiQuotaJson = quotaRes.json;

        const tracked = loadTrackedSessions(ctx.cfg);
        const trackedBySlug = new Map(tracked.map((t) => [t.slug.toLowerCase(), t]));
        const candidates = new Map<string, { ref: string; title?: string; lastRunTime?: string; tracked?: (typeof tracked)[number] }>();

        for (const k of Array.isArray(listRes.json?.kernels) ? listRes.json.kernels : []) {
          const ref = String(k?.ref ?? "");
          if (!ref) continue;
          candidates.set(ref.toLowerCase(), {
            ref,
            title: k?.title,
            lastRunTime: k?.lastRunTime,
            tracked: trackedBySlug.get(ref.toLowerCase()),
          });
        }
        for (const t of tracked) {
          if (!candidates.has(t.slug.toLowerCase()) && t.slug.toLowerCase().startsWith(`${user.toLowerCase()}/`)) {
            candidates.set(t.slug.toLowerCase(), { ref: t.slug, lastRunTime: t.startedAt, tracked: t });
          }
        }

        const items = [...candidates.values()].slice(0, limit);
        const concurrency = 5;
        for (let i = 0; i < items.length; i += concurrency) {
          const slice = items.slice(i, i + concurrency);
          const results = await Promise.all(
            slice.map(async (item) => {
              const [owner, ...rest] = item.ref.split("/");
              const kslug = rest.join("/");
              const st = await rpc(
                ctx.cfg,
                ctx.session,
                "kernels.KernelsApiService",
                "GetKernelSessionStatus",
                { userName: owner, kernelSlug: kslug },
                { tolerateErrors: true, retries: 0, timeoutMs: 15_000 },
              );
              const status = String(st.json?.status ?? `HTTP_${st.status}`).toUpperCase();
              const isActive = status === "QUEUED" || status === "RUNNING" || status === "CANCEL_REQUESTED";
              const elapsedMinutes = item.lastRunTime
                ? Math.max(0, Math.round((Date.now() - Date.parse(item.lastRunTime)) / 60_000))
                : null;
              return {
                slug: item.ref,
                title: item.title ?? null,
                status,
                isActive,
                failureMessage: st.json?.failureMessage || null,
                lastRunTime: item.lastRunTime ?? null,
                elapsedMinutes: isActive ? elapsedMinutes : null,
                kernelSessionId: item.tracked?.kernelSessionId ?? null,
                executionType: item.tracked?.executionType ?? "batch_or_unknown",
                machineShape: item.tracked?.machineShape ?? null,
                source: "api_status_probe",
              };
            }),
          );
          probed.push(...results);
        }
      }

      const activeBySlug = new Map<string, Record<string, unknown>>();
      for (const s of webSessions) {
        const key = String(s.slug ?? s.kernelSessionId ?? Math.random()).toLowerCase();
        activeBySlug.set(key, s);
      }
      for (const p of probed) {
        if (!p.isActive) continue;
        const key = String(p.slug ?? "").toLowerCase();
        if (!activeBySlug.has(key)) activeBySlug.set(key, p);
      }

      const active = [...activeBySlug.values()];
      const quotaSrc = webQuotaJson ?? apiQuotaJson;
      const gpuQuota = formatQuotaBlock(quotaSrc?.gpuQuota);
      const tpuQuota = formatQuotaBlock(quotaSrc?.tpuQuota);
      const hiddenInteractiveGpuSuspected = Boolean(!hasWeb && gpuQuota?.hasActiveReservation && active.length === 0);

      return ok({
        profile: ctx.session.profile,
        user: user || null,
        webSessionUsed: hasWeb,
        apiProbeUsed: hasApiCred,
        scannedKernels: probed.length,
        activeCount: active.length,
        activeSessions: active,
        concurrencyLimits,
        gpuQuotaSummary: gpuQuota
          ? { usedHours: gpuQuota.usedHours, reservedHours: gpuQuota.reservedHours, remainingHours: gpuQuota.remainingHours, hasActiveReservation: gpuQuota.hasActiveReservation }
          : null,
        tpuQuotaSummary: tpuQuota
          ? { usedHours: tpuQuota.usedHours, reservedHours: tpuQuota.reservedHours, remainingHours: tpuQuota.remainingHours, hasActiveReservation: tpuQuota.hasActiveReservation }
          : null,
        hiddenInteractiveGpuSuspected,
        note: hiddenInteractiveGpuSuspected
          ? "gpuQuota.reservedHours > 0 even though no recent batch kernel is RUNNING/QUEUED — import a web session to see interactive Draft/Edit sessions."
          : undefined,
        recentKernels: args.includeRecent ? probed : undefined,
      });
    },
  },
  {
    name: "kaggle_kernels_live_logs",
    domain: "kernels",
    description:
      "Read live execution logs while a kernel is RUNNING (via Kaggle's SSE logs stream with bounded snapshot), with automatic fallback to persisted logs once finished, plus status and failureMessage.",
    inputSchema: {
      slug: z.string().optional().describe("`owner/kernel-slug`."),
      userName: z.string().optional().describe("Owner slug (alternative to `slug`)."),
      kernelSlug: z.string().optional().describe("Kernel slug (alternative to `slug`)."),
      kernelSessionId: z.number().int().positive().optional().describe("Optional explicit numeric session id."),
      tailLines: z.number().int().min(1).max(2000).optional().describe("Number of trailing log lines to return (default 100)."),
      collectSeconds: z.number().int().min(1).max(60).optional().describe("Max seconds to collect from the live SSE stream (default 4)."),
      browserFallback: z.boolean().optional().describe("When the API has no logs yet, read the output of the open notebook tab instead (default true)."),
      cdpPort: z.number().int().min(1).max(65535).optional().describe("Chrome remote-debugging port used by the browser fallback (default 9225)."),
      versionLabel: z.string().optional(),
    },
    annotations: { title: "Live Kaggle kernel logs", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const tailLines = Math.min(Math.max(Number(args.tailLines ?? 100), 1), 2000);
      const ref =
        args.slug || args.kernelSlug
          ? splitKernelRef(
              { slug: args.slug as string | undefined, userName: args.userName as string | undefined, kernelSlug: args.kernelSlug as string | undefined },
              ctx.session.username,
            )
          : undefined;

      if (!ref && !args.kernelSessionId) {
        throw new KaggleError({
          status: 400,
          rpc: "kernels/live_logs",
          message: "Provide `slug` (`owner/kernel-slug`) or `kernelSessionId`.",
        });
      }

      const [statusRes, liveRes] = await Promise.all([
        ref
          ? rpc(
              ctx.cfg,
              ctx.session,
              "kernels.KernelsApiService",
              "GetKernelSessionStatus",
              { userName: ref.userName, kernelSlug: ref.kernelSlug, versionLabel: args.versionLabel },
              { tolerateErrors: true, retries: 0 },
            )
          : Promise.resolve(undefined),
        fetchLiveLogsSnapshot(ctx.cfg, ctx.session, {
          userName: ref?.userName,
          kernelSlug: ref?.kernelSlug,
          kernelSessionId: args.kernelSessionId as number | undefined,
          collectSeconds: args.collectSeconds as number | undefined,
        }).catch((e) => ({
          ok: false,
          source: "error" as const,
          entries: [],
          reachedEndOfLog: false,
          statusCode: 0,
          errorMessage: (e as Error).message,
        })),
      ]);

      let entries = liveRes.entries;
      let logSource: string = liveRes.source;
      let reachedEndOfLog = liveRes.reachedEndOfLog;
      let detectedSessionId = extractSessionIdFromText(liveRes.errorMessage ?? "");

      // Fallback to persisted output log when SSE stream is unavailable (e.g. completed session or 404 webtier)
      if ((!liveRes.ok || entries.length === 0) && ref) {
        const outRes = await rpc(
          ctx.cfg,
          ctx.session,
          "kernels.KernelsApiService",
          "ListKernelSessionOutput",
          { userName: ref.userName, kernelSlug: ref.kernelSlug, pageSize: 1, versionLabel: args.versionLabel },
          { tolerateErrors: true, retries: 0 },
        );
        if (outRes.status === 200 && typeof outRes.json?.log === "string" && outRes.json.log.trim()) {
          entries = parseLogBlob(outRes.json.log);
          logSource = "persisted_output_log";
          reachedEndOfLog = true;
        }
        if (!detectedSessionId && Array.isArray(outRes.json?.files)) {
          for (const f of outRes.json.files) {
            detectedSessionId = extractSessionIdFromText(String(f?.url ?? ""));
            if (detectedSessionId) break;
          }
        }
      }

      const lines = entries.flatMap((e) => {
        const prefix = e.time !== undefined ? `[${e.time.toFixed(1)}s ${e.stream}] ` : `[${e.stream}] `;
        return e.data
          .replace(/\r\n/g, "\n")
          .split("\n")
          .filter((l, idx, arr) => l.length > 0 || idx < arr.length - 1)
          .map((l) => `${prefix}${l}`);
      });

      // Last resort for interactive Draft/Edit sessions: the API exposes nothing while the
      // notebook runs in the browser, but the tab itself holds the live output stream.
      let browserLines: string[] | undefined;
      let browserNote: string | undefined;
      if (lines.length === 0 && args.browserFallback !== false) {
        const port = Number(args.cdpPort ?? 9225);
        const browser = await readNotebookOutputLines(port, ref?.slug).catch((e) => ({
          found: false, lines: [] as string[], totalLines: 0, iframes: [] as string[],
          source: "none" as const, note: (e as Error).message,
        }));
        if (browser.lines.length) {
          browserLines = browser.lines;
          logSource = "browser_dom";
          reachedEndOfLog = false;
        } else {
          browserNote = browser.note;
        }
      }

      const allLines = browserLines ?? lines;
      const tail = allLines.slice(-tailLines);

      return ok({
        slug: ref?.slug ?? null,
        kernelSessionId: (args.kernelSessionId as number | undefined) ?? detectedSessionId ?? null,
        status: statusRes?.json?.status ?? null,
        failureMessage: statusRes?.json?.failureMessage || null,
        logSource,
        reachedEndOfLog,
        totalLines: allLines.length,
        returnedLines: tail.length,
        streamError: !liveRes.ok && entries.length === 0 ? liveRes.errorMessage : undefined,
        browserFallbackNote: browserNote,
        tail: tail.join("\n"),
      });
    },
  },
  {
    name: "kaggle_kernels_browser_logs",
    domain: "kernels",
    description:
      "Read the live output of an interactive Draft/Edit session straight from the open Kaggle notebook tab (Chrome DevTools), which the public API never exposes. Also reports the Jupyter session token of the notebook proxy.",
    inputSchema: {
      slug: z.string().optional().describe("`owner/kernel-slug` of the notebook tab to read (defaults to the first Kaggle editor tab)."),
      tailLines: z.number().int().min(1).max(5000).optional().describe("Trailing lines to return (default 120)."),
      cdpPort: z.number().int().min(1).max(65535).optional().describe("Chrome remote-debugging port (default 9225)."),
      targetId: z.string().optional().describe("Explicit DevTools target id instead of matching by slug."),
    },
    annotations: { title: "Read interactive session output from the browser", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const port = Number(args.cdpPort ?? 9225);
      const tailLines = Math.min(Math.max(Number(args.tailLines ?? 120), 1), 5000);
      const browser = await readNotebookOutputLines(port, args.slug as string | undefined, args.targetId as string | undefined);
      const tail = browser.lines.slice(-tailLines);
      return ok({
        profile: ctx.session.profile,
        found: browser.found,
        tabUrl: browser.tabUrl ?? null,
        source: browser.source,
        totalLines: browser.totalLines,
        returnedLines: tail.length,
        iframes: browser.iframes.filter((u) => u.includes("jupyter-proxy")).map((u) => u.slice(0, 120)),
        hasJupyterSessionToken: Boolean(browser.jupyterSessionToken),
        note: browser.note,
        tail: tail.join("\n"),
      });
    },
  },
  {
    name: "kaggle_kernels_run",
    domain: "kernels",
    description:
      "Run or relaunch a Kaggle kernel with explicit accelerator selection (NvidiaTeslaT4, NvidiaTeslaT4x2, NvidiaTeslaP100, Tpu1VmV38, cpu) and optional forceCancelPrevious to avoid ConcurrencyViolation.",
    inputSchema: {
      slug: z.string().describe("`owner/kernel-slug` to run."),
      filePath: z.string().optional().describe("Optional local .ipynb / .py / .R file to push before running. Omit to relaunch the existing remote kernel."),
      accelerator: z.string().optional().describe("Accelerator / machineShape: NvidiaTeslaT4 (or t4), NvidiaTeslaT4x2 (or t4x2), NvidiaTeslaP100 (or p100), Tpu1VmV38 (or tpu), or cpu."),
      executionType: z.enum(["SAVE_AND_RUN_ALL", "INTER_ACTIVE", "QUICK_SAVE"]).optional().describe("Batch commit (SAVE_AND_RUN_ALL, default) or interactive session (INTER_ACTIVE)."),
      forceCancelPrevious: z.boolean().optional().describe("Cancel any currently QUEUED/RUNNING session on this kernel before launching (default false)."),
      title: z.string().optional(),
      isPrivate: z.boolean().optional(),
      enableInternet: z.boolean().optional(),
      datasetDataSources: z.array(z.string()).optional(),
      competitionDataSources: z.array(z.string()).optional(),
      kernelDataSources: z.array(z.string()).optional(),
      modelDataSources: z.array(z.string()).optional(),
      dockerImage: z.string().optional(),
      sessionTimeoutSeconds: z.number().int().positive().optional(),
      waitSeconds: z.number().int().min(0).max(3600).optional().describe("Optional seconds to poll status after launch (default 0 = return immediately)."),
    },
    annotations: { title: "Run or relaunch Kaggle kernel", idempotentHint: false, openWorldHint: true },
    handler: async (args, ctx) => {
      const ref = splitKernelRef({ slug: args.slug as string }, ctx.session.username);
      const executionType = (args.executionType as string | undefined) ?? "SAVE_AND_RUN_ALL";
      const accel = resolveAccelerator(args.accelerator as string | undefined);

      let cancelledPrevious: unknown = null;
      if (args.forceCancelPrevious) {
        const st = await rpc(
          ctx.cfg,
          ctx.session,
          "kernels.KernelsApiService",
          "GetKernelSessionStatus",
          { userName: ref.userName, kernelSlug: ref.kernelSlug },
          { tolerateErrors: true, retries: 0 },
        );
        const curStatus = String(st.json?.status ?? "").toUpperCase();
        if (curStatus === "QUEUED" || curStatus === "RUNNING") {
          const resolved = await resolveKernelSessionId(ctx.cfg, ctx.session, ref.userName, ref.kernelSlug);
          if (resolved.kernelSessionId) {
            const c = await rpc(
              ctx.cfg,
              ctx.session,
              "kernels.KernelsApiService",
              "CancelKernelSession",
              { kernelSessionId: resolved.kernelSessionId },
              { tolerateErrors: true, retries: 0 },
            );
            cancelledPrevious = { kernelSessionId: resolved.kernelSessionId, status: c.status, response: c.json };
            await new Promise((r) => setTimeout(r, 2000));
          } else {
            cancelledPrevious = { attempted: true, warning: "Kernel was active but numeric kernelSessionId could not be resolved automatically." };
          }
        }
      }

      let launchResponse: any;
      let usedMachineShape = accel.machineShape;

      if (executionType === "INTER_ACTIVE" && !args.filePath) {
        launchResponse = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "CreateKernelSession", {
          slug: ref.slug,
          language: "python",
          kernelType: "notebook",
          dockerImage: args.dockerImage,
          machineShape: accel.machineShape,
          enableInternet: args.enableInternet ?? true,
        });
      } else {
        let text: string;
        let kernelType: string;
        let language: string;
        let existingMeta: any = {};

        if (args.filePath) {
          const abs = path.resolve(String(args.filePath));
          if (!fs.existsSync(abs)) {
            throw new KaggleError({ status: 400, rpc: "kernels/run", message: `No such file: ${args.filePath}` });
          }
          const raw = fs.readFileSync(abs, "utf8");
          const ext = path.extname(abs).toLowerCase();
          kernelType = ext === ".ipynb" ? "notebook" : "script";
          language = ext === ".r" ? "r" : "python";
          text = kernelType === "notebook" ? JSON.stringify(JSON.parse(raw)) : raw;
        } else {
          const remote = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "GetKernel", {
            userName: ref.userName,
            kernelSlug: ref.kernelSlug,
          });
          existingMeta = remote?.metadata ?? {};
          text = remote?.blob?.source ?? "";
          if (!text) {
            throw new KaggleError({
              status: 400,
              rpc: "kernels/run",
              message: `Remote kernel ${ref.slug} returned no source code; pass filePath to push local source.`,
            });
          }
          kernelType = String(existingMeta.kernelType || remote?.blob?.kernelType || "notebook").toLowerCase();
          language = String(existingMeta.language || remote?.blob?.language || "python").toLowerCase();
        }

        usedMachineShape = accel.machineShape ?? existingMeta.machineShape;
        launchResponse = await rpcJson<any>(ctx.cfg, ctx.session, "kernels.KernelsApiService", "SaveKernel", {
          slug: ref.slug,
          newTitle: (args.title as string | undefined) ?? existingMeta.title ?? ref.kernelSlug,
          text,
          language,
          kernelType,
          isPrivate: args.isPrivate !== undefined ? Boolean(args.isPrivate) : (existingMeta.isPrivate ?? true),
          enableGpu: accel.enableGpu !== undefined ? accel.enableGpu : Boolean(existingMeta.enableGpu),
          enableTpu: accel.enableTpu !== undefined ? accel.enableTpu : Boolean(existingMeta.enableTpu),
          enableInternet: args.enableInternet !== undefined ? Boolean(args.enableInternet) : (existingMeta.enableInternet ?? true),
          datasetDataSources: (args.datasetDataSources as string[] | undefined) ?? existingMeta.datasetDataSources ?? [],
          competitionDataSources: (args.competitionDataSources as string[] | undefined) ?? existingMeta.competitionDataSources ?? [],
          kernelDataSources: (args.kernelDataSources as string[] | undefined) ?? existingMeta.kernelDataSources ?? [],
          modelDataSources: (args.modelDataSources as string[] | undefined) ?? existingMeta.modelDataSources ?? [],
          dockerImage: (args.dockerImage as string | undefined) ?? existingMeta.dockerImage,
          sessionTimeoutSeconds: args.sessionTimeoutSeconds,
          kernelExecutionType: executionType,
          machineShape: usedMachineShape,
        });
      }

      const detectedSessionId = extractSessionIdFromText(JSON.stringify(launchResponse ?? ""));
      recordTrackedSession(ctx.cfg, {
        slug: ref.slug,
        kernelSessionId: detectedSessionId,
        operationName: typeof launchResponse?.name === "string" ? launchResponse.name : undefined,
        executionType,
        machineShape: usedMachineShape,
        startedAt: new Date().toISOString(),
      });

      let status: unknown = null;
      const waitSeconds = Number(args.waitSeconds ?? 0);
      if (waitSeconds > 0) {
        const deadline = Date.now() + Math.min(waitSeconds, 3600) * 1000;
        for (;;) {
          const st = await rpc(
            ctx.cfg,
            ctx.session,
            "kernels.KernelsApiService",
            "GetKernelSessionStatus",
            { userName: ref.userName, kernelSlug: ref.kernelSlug },
            { tolerateErrors: true, retries: 0 },
          );
          status = st.json ?? { httpStatus: st.status };
          const s = String(st.json?.status ?? "").toUpperCase();
          if (/COMPLETE|ERROR|CANCEL/.test(s) || Date.now() >= deadline) break;
          await new Promise((r) => setTimeout(r, 5000));
        }
      }

      return ok({
        slug: ref.slug,
        executionType,
        machineShape: usedMachineShape ?? "CPU",
        cancelledPrevious,
        launchResponse,
        status,
      });
    },
  },
  {
    name: "kaggle_kernels_output_files",
    domain: "kernels",
    description:
      "List kernel output files with sizes and optional glob filtering (`pattern` / `excludePattern`) so you can inspect outputs before downloading anything large.",
    inputSchema: {
      slug: z.string().optional().describe("`owner/kernel-slug`."),
      userName: z.string().optional(),
      kernelSlug: z.string().optional(),
      pattern: z.string().optional().describe("Glob include filter, e.g. `*.json,*.log,*.csv`."),
      excludePattern: z.string().optional().describe("Glob exclude filter, e.g. `*.safetensors,*.bin`."),
      versionLabel: z.string().optional(),
      maxPages: z.number().int().min(1).max(50).optional().describe("Max pages of 100 files to retrieve (default 10)."),
    },
    annotations: { title: "List kernel output files", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const ref = splitKernelRef(
        { slug: args.slug as string | undefined, userName: args.userName as string | undefined, kernelSlug: args.kernelSlug as string | undefined },
        ctx.session.username,
      );
      const { files, truncated, hasLog } = await listAllKernelOutputs(ctx.cfg, ctx.session, ref.userName, ref.kernelSlug, {
        versionLabel: args.versionLabel as string | undefined,
        maxPages: args.maxPages as number | undefined,
      });
      const matched = files.filter(
        (f) =>
          matchesFilePattern(f.fileName, args.pattern as string | undefined) &&
          !(args.excludePattern && matchesFilePattern(f.fileName, args.excludePattern as string)),
      );
      const totalKnownBytes = matched.reduce((n, f) => n + (f.size ?? 0), 0);
      return ok({
        slug: ref.slug,
        totalFilesListed: files.length,
        matchedCount: matched.length,
        totalKnownBytes,
        truncated,
        hasLog,
        files: matched.map((f) => ({
          fileName: f.fileName,
          size: f.size ?? null,
          creationDate: f.creationDate ?? null,
          hasSignedUrl: Boolean(f.url),
        })),
      });
    },
  },
  {
    name: "kaggle_kernels_download_output",
    domain: "kernels",
    description:
      "Selectively download kernel output files matching a glob `pattern` (with `excludePattern` and `maxFileSizeMb` safety cap to avoid downloading multi-GB safetensors by mistake).",
    inputSchema: {
      slug: z.string().optional().describe("`owner/kernel-slug`."),
      userName: z.string().optional(),
      kernelSlug: z.string().optional(),
      pattern: z.string().optional().describe("Glob include pattern, e.g. `*.json,*.log,metrics/*.csv`."),
      excludePattern: z.string().optional().describe("Glob exclude pattern, e.g. `*.safetensors,*.pt,*.bin`."),
      dest: z.string().optional().describe("Destination directory (defaults to KAGGLE_MCP_DOWNLOAD_DIR/<kernelSlug>)."),
      maxFileSizeMb: z.number().positive().optional().describe("Skip files whose known size exceeds this limit in MB (default 500)."),
      dryRun: z.boolean().optional().describe("List matched/skipped files without downloading (default false)."),
      versionLabel: z.string().optional(),
      maxPages: z.number().int().min(1).max(50).optional(),
    },
    annotations: { title: "Selective download of kernel outputs", readOnlyHint: true, openWorldHint: true },
    handler: async (args, ctx) => {
      const ref = splitKernelRef(
        { slug: args.slug as string | undefined, userName: args.userName as string | undefined, kernelSlug: args.kernelSlug as string | undefined },
        ctx.session.username,
      );
      const destRoot = path.resolve((args.dest as string | undefined) ?? path.join(ctx.cfg.downloadDir, ref.kernelSlug));
      const maxBytes = Number(args.maxFileSizeMb ?? 500) * 1024 * 1024;

      const { files, truncated } = await listAllKernelOutputs(ctx.cfg, ctx.session, ref.userName, ref.kernelSlug, {
        versionLabel: args.versionLabel as string | undefined,
        maxPages: args.maxPages as number | undefined,
      });

      const matched = files.filter(
        (f) =>
          matchesFilePattern(f.fileName, args.pattern as string | undefined) &&
          !(args.excludePattern && matchesFilePattern(f.fileName, args.excludePattern as string)),
      );

      const downloaded: Array<{ fileName: string; path: string; bytes: number }> = [];
      const skipped: Array<{ fileName: string; reason: string; size?: number }> = [];

      for (const f of matched) {
        if (typeof f.size === "number" && f.size > maxBytes) {
          skipped.push({ fileName: f.fileName, size: f.size, reason: `exceeds maxFileSizeMb (${args.maxFileSizeMb ?? 500} MB)` });
          continue;
        }
        // Prevent path traversal in remote file names
        const rel = f.fileName.replace(/\\/g, "/").replace(/^\/+/, "");
        const target = path.resolve(destRoot, rel);
        if (!target.startsWith(destRoot + path.sep) && target !== destRoot) {
          skipped.push({ fileName: f.fileName, reason: "unsafe relative path" });
          continue;
        }
        if (args.dryRun) {
          downloaded.push({ fileName: f.fileName, path: target, bytes: f.size ?? 0 });
          continue;
        }
        if (f.url) {
          const r = await downloadSignedUrlToFile(ctx.cfg, f.url, target);
          downloaded.push({ fileName: f.fileName, path: r.path, bytes: r.bytes });
        } else {
          const r = await downloadToFile(
            ctx.cfg,
            ctx.session,
            "kernels.KernelsApiService",
            "DownloadKernelOutput",
            { ownerSlug: ref.userName, kernelSlug: ref.kernelSlug, filePath: f.fileName },
            target,
          );
          downloaded.push({ fileName: f.fileName, path: r.path, bytes: r.bytes });
        }
      }

      return ok({
        slug: ref.slug,
        dest: destRoot,
        dryRun: Boolean(args.dryRun),
        truncated,
        matchedCount: matched.length,
        downloadedCount: downloaded.length,
        skippedCount: skipped.length,
        totalBytesDownloaded: downloaded.reduce((n, d) => n + d.bytes, 0),
        downloaded,
        skipped,
      });
    },
  },
];
