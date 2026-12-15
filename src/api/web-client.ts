/**
 * Internal www.kaggle.com web RPC client (`/api/i/<Service>/<Method>`).
 *
 * Authenticated with browser session cookies + X-XSRF-TOKEN stored in the active profile's
 * `web-session.json`. Gives access to capabilities Kaggle's public API does not expose:
 *   - ListKernelSessions (live interactive Draft/Edit + batch sessions + exact quotaLimits)
 *   - GetAcceleratorQuotaStatistics (weekly GPU/TPU usage & reservations)
 *   - CancelKernelSession (stop any session, including interactive drafts)
 *   - GetCurrentUser (verify live web session identity)
 */
import type { Config } from "../config.js";
import { KaggleError, kaggleErrorFrom } from "../errors.js";
import { loadWebSession, type WebSession } from "../auth/profiles.js";
import { readAll, request } from "./transport.js";

const WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Internal /api/i/ RPC paths (distinct from the public api.kaggle.com/v1/ catalog). */
export const WEB_RPC = {
  getCurrentUser: ["users", "UsersService", "GetCurrentUser"] as const,
  listKernelSessions: ["kernels", "KernelsService", "ListKernelSessions"] as const,
  getQuota: ["kernels", "KernelsService", "GetAcceleratorQuotaStatistics"] as const,
  cancelKernelSession: ["kernels", "KernelsService", "CancelKernelSession"] as const,
};

export function webRpcPath(spec: readonly [string, string, string]): string {
  return `${spec[0]}.${spec[1]}/${spec[2]}`;
}

export interface WebRpcResult<T = any> {
  status: number;
  json: T;
}

export async function webRpcWithSession<T = any>(
  cfg: Config,
  webSession: WebSession,
  rpcPath: string,
  body: Record<string, unknown> = {},
  opts: { timeoutMs?: number; tolerateErrors?: boolean } = {},
): Promise<WebRpcResult<T>> {
  const url = `${cfg.webBase}/api/i/${rpcPath.replace(/^\/+/, "")}`;
  const res = await request(
    {
      method: "POST",
      url,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: webSession.cookieHeader,
        "X-XSRF-TOKEN": webSession.xsrfToken,
        Origin: cfg.webBase,
        Referer: `${cfg.webBase}/`,
        "User-Agent": WEB_UA,
      },
      body: JSON.stringify(body),
      connectTimeoutMs: cfg.connectTimeoutMs,
      timeoutMs: opts.timeoutMs ?? Math.min(cfg.timeoutMs, 30_000),
    },
    1,
  );
  const text = (await readAll(res)).toString("utf8");
  let parsed: any;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = undefined;
  }
  if (res.statusCode >= 400) {
    if (opts.tolerateErrors) return { status: res.statusCode, json: (parsed ?? { raw: text.slice(0, 400) }) as T };
    throw kaggleErrorFrom(res.statusCode, text, `web:/api/i/${rpcPath}`);
  }
  return { status: res.statusCode, json: (parsed ?? {}) as T };
}

export async function webRpc<T = any>(
  cfg: Config,
  profileName: string | undefined,
  rpcPath: string,
  body: Record<string, unknown> = {},
  opts: { timeoutMs?: number; tolerateErrors?: boolean } = {},
): Promise<WebRpcResult<T>> {
  const ws = loadWebSession(cfg, profileName);
  if (!ws) {
    throw new KaggleError({
      status: 401,
      rpc: `web:/api/i/${rpcPath}`,
      message: `No web session configured for profile "${profileName ?? "active"}".`,
      hint: "Run kaggle_auth { action: \"web_session_import\", params: { account: \"<name>\", cdpPort: 9225 } } or pass cookieHeader.",
    });
  }
  return webRpcWithSession<T>(cfg, ws, rpcPath, body, opts);
}

export interface NormalizedWebSession {
  kernelSessionId?: number;
  slug?: string;
  title?: string;
  status?: string;
  accelerator?: string;
  sessionType?: string;
  startTime?: string;
  raw: Record<string, unknown>;
}

/** Normalizes Kaggle's ListKernelSessions response (sessions + quotaLimits). */
export function parseWebKernelSessionsResponse(raw: any): {
  sessions: NormalizedWebSession[];
  quotaLimits: Record<string, number> | null;
} {
  const quotaLimits =
    raw?.quotaLimits && typeof raw.quotaLimits === "object"
      ? (raw.quotaLimits as Record<string, number>)
      : null;
  const list: any[] =
    (Array.isArray(raw?.sessions) && raw.sessions) ||
    (Array.isArray(raw?.kernelSessions) && raw.kernelSessions) ||
    (Array.isArray(raw?.activeSessions) && raw.activeSessions) ||
    [];
  const sessions: NormalizedWebSession[] = list.map((s) => {
    const id = Number(s?.id ?? s?.kernelSessionId ?? s?.sessionId ?? 0) || undefined;
    const owner = s?.ownerUserName ?? s?.authorUserName ?? s?.userName ?? "";
    const kslug = s?.kernelSlug ?? s?.scriptUrlSlug ?? s?.urlSlug ?? "";
    const slug = s?.slug || (owner && kslug ? `${owner}/${kslug}` : kslug || undefined);
    return {
      kernelSessionId: id,
      slug,
      title: s?.title ?? s?.kernelTitle ?? undefined,
      status: s?.status ?? s?.state ?? s?.workerStatus ?? undefined,
      accelerator: s?.machineShape ?? s?.acceleratorType ?? s?.accelerator ?? undefined,
      sessionType: s?.isInteractive ? "interactive" : s?.executionType ?? s?.type ?? undefined,
      startTime: s?.startTime ?? s?.createTime ?? s?.dateCreated ?? undefined,
      raw: s,
    };
  });
  return { sessions, quotaLimits };
}
