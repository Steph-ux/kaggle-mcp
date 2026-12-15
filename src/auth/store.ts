/**
 * Credential store.
 *
 * On-disk shape is byte-compatible with the official SDK (`kagglesdk.kaggle_creds`), so a
 * `kaggle-mcp auth login` also signs in the `kaggle` CLI, and a `kaggle auth login` is
 * usable by this server with zero extra setup.
 *
 *   ~/.kaggle/credentials.json   OAuth session (refresh + access token + expiry)
 *   ~/.kaggle/access_token       plain API token copied from kaggle.com/settings/api
 *   ~/.kaggle/kaggle.json        legacy {username, key} pair -> HTTP Basic
 */
import fs from "node:fs";
import path from "node:path";
import { credentialsFile, type Config, kaggleDir } from "../config.js";

export type CredentialSource = "oauth" | "api-token-file" | "legacy-key" | "env";

export interface StoredCredentials {
  refresh_token: string;
  access_token: string;
  /** ISO-8601 UTC, e.g. 2026-09-09T18:04:11.512Z */
  access_token_expiration: string;
  username: string;
  scopes: string[];
  client_id?: string;
  user_id?: number;
  source?: CredentialSource;
}

export interface LegacyKey {
  username: string;
  key: string;
}

function readJson(file: string): unknown | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function loadCredentials(cfg: Config): StoredCredentials | undefined {
  const file = credentialsFile(cfg);
  const raw = readJson(file);
  if (!raw || typeof raw !== "object") return undefined;
  const d = raw as Record<string, unknown>;
  if (typeof d.refresh_token !== "string" || !d.refresh_token) return undefined;
  return {
    refresh_token: d.refresh_token,
    access_token: typeof d.access_token === "string" ? d.access_token : "",
    access_token_expiration: typeof d.access_token_expiration === "string" ? d.access_token_expiration : "",
    username: typeof d.username === "string" ? d.username : "",
    scopes: Array.isArray(d.scopes) ? (d.scopes as string[]) : [],
    client_id: typeof d.client_id === "string" ? d.client_id : undefined,
    user_id: typeof d.user_id === "number" ? d.user_id : undefined,
    source: "oauth",
  };
}

export function saveCredentials(cfg: Config, creds: StoredCredentials): string {
  const file = credentialsFile(cfg);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(creds, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows: ACL-based, chmod is a no-op there. */
  }
  return file;
}

export function deleteCredentials(cfg: Config): boolean {
  try {
    fs.unlinkSync(credentialsFile(cfg));
    return true;
  } catch {
    return false;
  }
}

/** ~/.kaggle/access_token — the file the CLI/SDK reads for a copied API token. */
export function readAccessTokenFile(cfg: Config): string | undefined {
  try {
    const t = fs.readFileSync(path.join(cfg.configDir || kaggleDir(), "access_token"), "utf8").trim();
    return t || undefined;
  } catch {
    return undefined;
  }
}

/** ~/.kaggle/kaggle.json legacy pair. Config values may live in the same file, so read defensively. */
export function readLegacyKey(cfg: Config): LegacyKey | undefined {
  const raw = readJson(path.join(cfg.configDir || kaggleDir(), "kaggle.json"));
  if (!raw || typeof raw !== "object") return undefined;
  const d = raw as Record<string, unknown>;
  if (typeof d.username === "string" && typeof d.key === "string" && d.key) {
    return { username: d.username, key: d.key };
  }
  return undefined;
}

export function expirationFromSeconds(expiresIn: number, now = new Date()): string {
  return new Date(now.getTime() + expiresIn * 1000).toISOString();
}

/**
 * Mirror the session to ~/.kaggle/access_token as well, so tools that only understand the
 * plain token (kagglehub, older SDKs) see a live token too.
 */
export function mirrorAccessTokenFile(cfg: Config, accessToken: string): void {
  if (!accessToken) return;
  try {
    const dir = cfg.configDir || kaggleDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "access_token"), accessToken, { mode: 0o600 });
  } catch {
    /* non-fatal */
  }
}
