/**
 * Multi-account profile store & browser web-session management.
 *
 * Layout under cfg.configDir (~/.kaggle):
 *   credentials.json              default OAuth session (CLI-compatible)
 *   mcp-active-profile.json       { "active": "<name>" }
 *   profiles/<name>/
 *     credentials.json            optional OAuth session for this account
 *     access_token                optional KGAT_ token
 *     kaggle.json                 optional legacy key
 *     web-session.json            optional www.kaggle.com cookies + XSRF-TOKEN for /api/i/ RPCs
 */
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../config.js";
import { KaggleError } from "../errors.js";
import { listCdpTargets, withCdpTarget } from "../browser/cdp.js";

export interface WebSession {
  username: string;
  savedAt: string;
  xsrfToken: string;
  cookieHeader: string;
  cookieNames?: string[];
}

export interface ProfileSummary {
  name: string;
  active: boolean;
  dir: string;
  username?: string;
  hasOAuth: boolean;
  hasAccessToken: boolean;
  hasLegacyKey: boolean;
  hasWebSession: boolean;
  webSessionSavedAt?: string;
}

function sanitizeProfileName(name: string): string {
  const clean = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean || clean === "." || clean === "..") {
    throw new KaggleError({ status: 400, rpc: "auth/profiles", message: `Invalid profile name: "${name}".` });
  }
  return clean;
}

export function profilesRoot(cfg: Config): string {
  return path.join(cfg.configDir, "profiles");
}

export function activeProfileFile(cfg: Config): string {
  return path.join(cfg.configDir, "mcp-active-profile.json");
}

export function getActiveProfileName(cfg: Config): string {
  try {
    const p = activeProfileFile(cfg);
    if (!fs.existsSync(p)) return "default";
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as { active?: string };
    return typeof parsed?.active === "string" && parsed.active.trim() ? parsed.active.trim() : "default";
  } catch {
    return "default";
  }
}

export function setActiveProfileName(cfg: Config, name: string): string {
  const clean = name === "default" ? "default" : sanitizeProfileName(name);
  fs.mkdirSync(cfg.configDir, { recursive: true });
  fs.writeFileSync(activeProfileFile(cfg), JSON.stringify({ active: clean, updatedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  return clean;
}

export function profileDir(cfg: Config, name?: string): string {
  const target = (name ?? getActiveProfileName(cfg)).trim();
  if (!target || target === "default") return cfg.configDir;
  return path.join(profilesRoot(cfg), sanitizeProfileName(target));
}

export function configForProfile(cfg: Config, name?: string): Config {
  const target = (name ?? getActiveProfileName(cfg)).trim();
  if (!target || target === "default") return cfg;
  return { ...cfg, configDir: profileDir(cfg, target) };
}

export function webSessionPath(cfg: Config, name?: string): string {
  return path.join(profileDir(cfg, name), "web-session.json");
}

export function loadWebSession(cfg: Config, name?: string): WebSession | undefined {
  try {
    const p = webSessionPath(cfg, name);
    if (!fs.existsSync(p)) return undefined;
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<WebSession>;
    if (!raw || typeof raw.cookieHeader !== "string" || !raw.cookieHeader) return undefined;
    return {
      username: typeof raw.username === "string" ? raw.username : "",
      savedAt: typeof raw.savedAt === "string" ? raw.savedAt : "",
      xsrfToken: typeof raw.xsrfToken === "string" ? raw.xsrfToken : "",
      cookieHeader: raw.cookieHeader,
      cookieNames: Array.isArray(raw.cookieNames) ? raw.cookieNames.map(String) : undefined,
    };
  } catch {
    return undefined;
  }
}

export function saveWebSession(cfg: Config, name: string, sess: WebSession): string {
  const dir = profileDir(cfg, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "web-session.json");
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(sess, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows ACL */
  }
  return file;
}

function inspectDir(dir: string, name: string, active: boolean): ProfileSummary {
  const readJson = (f: string): any => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    } catch {
      return undefined;
    }
  };
  const creds = readJson("credentials.json");
  const legacy = readJson("kaggle.json");
  const web = readJson("web-session.json");
  const hasAccessToken = fs.existsSync(path.join(dir, "access_token"));
  const username = creds?.username || web?.username || legacy?.username || undefined;
  return {
    name,
    active,
    dir,
    username,
    hasOAuth: Boolean(creds?.refresh_token),
    hasAccessToken,
    hasLegacyKey: Boolean(legacy?.username && legacy?.key),
    hasWebSession: Boolean(web?.cookieHeader),
    webSessionSavedAt: typeof web?.savedAt === "string" ? web.savedAt : undefined,
  };
}

export function listProfiles(cfg: Config): ProfileSummary[] {
  const active = getActiveProfileName(cfg);
  const out: ProfileSummary[] = [inspectDir(cfg.configDir, "default", active === "default")];
  const root = profilesRoot(cfg);
  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      out.push(inspectDir(path.join(root, entry.name), entry.name, active === entry.name));
    }
  }
  return out;
}

/** Extracts XSRF-TOKEN from a raw Cookie header if not supplied explicitly. */
export function extractXsrfFromCookieHeader(cookieHeader: string): string {
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === "XSRF-TOKEN") return part.slice(idx + 1).trim();
  }
  return "";
}

/**
 * Connects to a local Chrome DevTools debugging port (e.g. 9225) and extracts www.kaggle.com
 * cookies + XSRF-TOKEN via CDP `Network.getCookies`.
 */
export async function readKaggleCookiesFromCdp(cdpPort = 9225): Promise<{ cookieHeader: string; xsrfToken: string; cookieNames: string[] }> {
  const targets = await listCdpTargets(cdpPort);
  const page =
    targets.find((t) => t.type === "page" && typeof t.url === "string" && t.url.includes("kaggle.com") && t.webSocketDebuggerUrl) ??
    targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!page?.webSocketDebuggerUrl) {
    throw new KaggleError({
      status: 404,
      rpc: "auth/web_session_import",
      message: `No debuggable Chrome tab found on 127.0.0.1:${cdpPort}.`,
      hint: `Start Chrome with --remote-debugging-port=${cdpPort} and sign in to https://www.kaggle.com first.`,
    });
  }

  const result = await withCdpTarget(page.webSocketDebuggerUrl, (send) =>
    send("Network.getCookies", { urls: ["https://www.kaggle.com", "https://kaggle.com"] }),
  );
  const cookies: Array<{ name: string; value: string }> = Array.isArray(result?.cookies) ? result.cookies : [];
  if (!cookies.length) {
    throw new KaggleError({
      status: 400,
      rpc: "auth/web_session_import",
      message: "No Kaggle cookies found in Chrome. Sign in to https://www.kaggle.com first.",
    });
  }
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const xsrfToken = String(cookies.find((c) => c.name === "XSRF-TOKEN")?.value ?? "");
  return { cookieHeader, xsrfToken, cookieNames: cookies.map((c) => String(c.name)) };
}
