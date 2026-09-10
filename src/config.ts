/**
 * Config resolution for kaggle-mcp.
 *
 * Precedence: explicit tool argument > environment > ~/.kaggle files > defaults.
 * Env var names intentionally mirror the official Kaggle CLI/SDK so one machine can
 * serve both (`KAGGLE_API_TOKEN`, `KAGGLE_USERNAME`, `KAGGLE_KEY`, `KAGGLE_CONFIG_DIR`).
 */
import os from "node:os";
import path from "node:path";

/** Kaggle's real API surface: RPC-style POST endpoints (what kagglesdk + the CLI use). */
export const DEFAULT_API_BASE = "https://api.kaggle.com";
/** Web host: OAuth authorize/token/register/introspect + the legacy `/api/v1` REST subset. */
export const DEFAULT_WEB_BASE = "https://www.kaggle.com";

export const DEFAULT_SCOPES = ["resources.admin:*"];

/** Public clients must use a loopback redirect URI (Kaggle rejects non-loopback for them). */
export const DEFAULT_CLIENT_ID = "kaggle-mcp";

export interface Config {
  apiBase: string;
  webBase: string;
  configDir: string;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  callbackPort: number;
  downloadDir: string;
  /** Legacy API key pair (kaggle.json) — HTTP Basic auth path. */
  username: string;
  key: string;
  /** KGAT_* access token (env or file). */
  token: string;
  /** Budget to establish the TLS connection and receive response headers. */
  connectTimeoutMs: number;
  /** Budget for the whole transfer, including large downloads. */
  timeoutMs: number;
  verbose: boolean;
}

function int(v: string | undefined, d: number): number {
  const n = v ? Number.parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : d;
}

export function kaggleDir(): string {
  return process.env.KAGGLE_CONFIG_DIR
    ? path.resolve(process.env.KAGGLE_CONFIG_DIR)
    : path.join(os.homedir(), ".kaggle");
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  const dir = kaggleDir();
  const cfg: Config = {
    apiBase: (env.KAGGLE_API_BASE ?? DEFAULT_API_BASE).replace(/\/+$/, ""),
    webBase: (env.KAGGLE_WEB_BASE ?? DEFAULT_WEB_BASE).replace(/\/+$/, ""),
    configDir: dir,
    clientId: env.KAGGLE_MCP_CLIENT_ID ?? DEFAULT_CLIENT_ID,
    clientSecret: env.KAGGLE_MCP_CLIENT_SECRET ?? "",
    scopes: (env.KAGGLE_MCP_SCOPES ?? DEFAULT_SCOPES.join(" ")).split(/\s+/).filter(Boolean),
    callbackPort: int(env.KAGGLE_MCP_CALLBACK_PORT, 0),
    downloadDir: path.resolve(env.KAGGLE_MCP_DOWNLOAD_DIR ?? path.join(process.cwd(), "kaggle-downloads")),
    username: env.KAGGLE_USERNAME ?? "",
    key: env.KAGGLE_KEY ?? "",
    token: env.KAGGLE_API_TOKEN ?? "",
    timeoutMs: int(env.KAGGLE_MCP_TIMEOUT_MS, 120_000),
    connectTimeoutMs: int(env.KAGGLE_MCP_CONNECT_TIMEOUT_MS, 30_000),
    verbose: /^(1|true|yes)$/i.test(env.KAGGLE_MCP_VERBOSE ?? ""),
    ...overrides,
  };
  return cfg;
}

/** Where the OAuth/refresh session lives. Same file + shape as the official SDK, so the
 *  `kaggle` CLI and this server share one login. */
export function credentialsFile(cfg: Config): string {
  return process.env.KAGGLE_MCP_CREDENTIALS_FILE ?? path.join(cfg.configDir, "credentials.json");
}
