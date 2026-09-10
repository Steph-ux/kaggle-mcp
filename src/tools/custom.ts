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
import { RPC_CATALOG } from "../api/generated/catalog.js";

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
      const stored = loadCredentials(ctx.cfg);
      return ok({
        ...status,
        identity,
        renewable: !!stored?.refresh_token,
        credentialsFile: path.join(ctx.cfg.configDir, "credentials.json"),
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
      if (args.wait) {
        const res = await login(ctx.cfg, {
          scopes,
          timeoutMs: (args.timeoutSeconds ?? 300) * 1000,
          openBrowser: async (url) => {
            ctx.log(`Open this URL to sign in with Google:\n${url}`);
          },
          log: ctx.log,
        });
        return ok({ mode: "loopback", username: res.credentials.username, scopes, expiresAt: res.credentials.access_token_expiration, introspection: res.introspection });
      }
      const start = await startLogin(ctx.cfg, { scopes, port: args.port, clientName: args.clientName, manual: true });
      return ok({
        mode: "manual",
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
    inputSchema: { code: z.string().min(8).describe("The `code` from the redirect URL (32 hex chars).") },
    annotations: { title: "Complete Kaggle OAuth login", openWorldHint: true },
    handler: async (args, ctx) => {
      const pending = loadPending();
      if (!pending) {
        throw new KaggleError({ status: 400, rpc: "auth/login", message: "No pending login.", hint: "Call kaggle_auth_login first." });
      }
      const res = await finishLogin(ctx.cfg, pending, args.code as string);
      return ok({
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
      const stored = loadCredentials(ctx.cfg);
      let revoked = false;
      if (args.revoke !== false && stored?.refresh_token) revoked = await revokeToken(ctx.cfg, stored.refresh_token).catch(() => false);
      const removed = deleteCredentials(ctx.cfg);
      clearPending();
      return ok({ revoked, localCredentialsRemoved: removed });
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
      const pushed = await rpcJson(ctx.cfg, ctx.session, "kernels.KernelsApiService", "SaveKernel", {
        slug: `${owner}/${kernelSlug}`,
        newTitle: args.title ?? path.basename(abs, ext),
        text,
        kernelType,
        language,
        isPrivate: !!args.isPrivate,
        enableGpu: !!args.enableGpu,
        enableInternet: !!args.enableInternet,
        machineShape: args.machineShape,
        datasetDataSources: (args.datasetDataSources as string[] | undefined)?.map((d) => ({ datasetDataSources: d })) ?? [],
        competitionDataSources: (args.competitionDataSources as string[] | undefined)?.map((c) => ({ competitionName: c })) ?? [],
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
];
