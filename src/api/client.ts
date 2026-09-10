/**
 * Kaggle API client.
 *
 * Kaggle's real surface is RPC-shaped, not REST: `POST https://api.kaggle.com/v1/{Service}/{Method}`
 * with a camelCase JSON body — exactly what kagglesdk and the `kaggle` CLI send
 * (kagglesdk/kaggle_http_client.py::_get_request_url). `www.kaggle.com/api/v1/...` is a smaller
 * legacy subset, kept here because a few endpoints (profile, token revocation) only exist there.
 *
 * Responses are read as bytes first and decoded by content type, because several RPCs answer
 * with the file itself (DownloadDataFile → CSV, DownloadDataFiles → ZIP).
 */
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../config.js";
import { KaggleError, kaggleErrorFrom, kaggleInBandError } from "../errors.js";
import type { Session } from "../auth/session.js";
import { pipeToFile, readAll, request, TransportError, type TransportResponse } from "./transport.js";

const UA = "kaggle-mcp/1.0 (+https://github.com; kaggle-api compatible)";
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export interface RpcResult {
  status: number | string;
  contentType: string;
  json?: any;
  buffer?: Buffer;
  headers: Record<string, string>;
  /** Set when a binary response was streamed to disk instead of buffered. */
  savedTo?: string;
  bytes?: number;
}

export interface RpcOptions {
  timeoutMs?: number;
  /** Return the error as data instead of throwing (capability probing). */
  tolerateErrors?: boolean;
  /** HTTP-level retries for 429/5xx. */
  retries?: number;
  /** Stream a binary response to this file instead of buffering it. */
  streamTo?: string;
}

/** Drops unset values; keeps 0/false, which Kaggle treats as meaningful. */
export function cleanBody(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (obj: Record<string, unknown>, dest: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null) continue;
      if (typeof v === "string" && v === "") continue;
      if (Array.isArray(v)) {
        const items = v.filter((x) => x !== undefined && x !== null);
        if (!items.length) continue;
        dest[k] = items.map((x) =>
          x && typeof x === "object" && !Array.isArray(x) ? walkInto(x as Record<string, unknown>) : x,
        );
        continue;
      }
      if (typeof v === "object" && !Buffer.isBuffer(v)) {
        dest[k] = walkInto(v as Record<string, unknown>);
        continue;
      }
      dest[k] = v;
    }
  };
  const walkInto = (o: Record<string, unknown>) => {
    const nested: Record<string, unknown> = {};
    walk(o, nested);
    return nested;
  };
  walk(input, out);
  return out;
}

export function rpcUrl(cfg: Config, service: string, method: string): string {
  return `${cfg.apiBase}/v1/${service}/${method}`;
}

function headerMap(res: TransportResponse): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(res.headers)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
  return out;
}

/**
 * Only `application/json`-family types are parsed. Kaggle serves CSV, ZIP and octet-stream
 * straight from RPC responses, and a `text/csv` body must never reach JSON.parse.
 */
function isJson(contentType: string): boolean {
  return contentType.includes("json");
}

/** Sends an authorised request, translating transport failures into KaggleErrors. */
async function send(
  cfg: Config,
  session: Session,
  method: "GET" | "POST" | "PUT",
  url: string,
  body: string | Buffer | undefined,
  opts: { timeoutMs?: number; idleTimeoutMs?: number; extraHeaders?: Record<string, string>; auth?: boolean; attempts?: number } = {},
): Promise<TransportResponse> {
  const headers: Record<string, string> = {
    "User-Agent": UA,
    Accept: "application/json",
    ...(opts.auth === false ? {} : await session.authHeaders()),
    ...(opts.extraHeaders ?? {}),
  };
  if (body !== undefined && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  try {
    return await request(
      {
        method,
        url,
        headers,
        body,
        connectTimeoutMs: cfg.connectTimeoutMs,
        timeoutMs: opts.timeoutMs ?? cfg.timeoutMs,
        idleTimeoutMs: opts.idleTimeoutMs,
        // Connect attempts must not outlive the caller's patience; the body gets its own,
        // gap-based budget so a slow-but-alive download is never cut off.
        deadlineMs: opts.timeoutMs ?? cfg.timeoutMs,
      },
      opts.attempts,
    );
  } catch (e) {
    const te = e as TransportError;
    throw new KaggleError({
      status: te.code && te.code !== "UNKNOWN" ? te.code : "NETWORK",
      message: te.message ?? String(e),
      rpc: url,
      hint:
        te.code === "CONNECT_TIMEOUT" || te.code === "TRANSFER_TIMEOUT"
          ? `Kaggle did not answer within ${cfg.connectTimeoutMs}ms of connecting on this network. Raise KAGGLE_MCP_CONNECT_TIMEOUT_MS / KAGGLE_MCP_TIMEOUT_MS, or check the connection.`
          : undefined,
    });
  }
}

/** One call to a Kaggle RPC, with auth, refresh-on-401, retries and error normalisation. */
export async function rpc(
  cfg: Config,
  session: Session,
  service: string,
  method: string,
  body: Record<string, unknown> = {},
  opts: RpcOptions = {},
): Promise<RpcResult> {
  const url = rpcUrl(cfg, service, method);
  const rpcName = `${service}/${method}`;
  const payload = JSON.stringify(cleanBody(body));
  const maxRetries = opts.retries ?? 2;
  let refreshedOnce = false;

  for (let attempt = 0; ; attempt++) {
    const res = await send(cfg, session, "POST", url, payload, { timeoutMs: opts.timeoutMs });
    const contentType = String(res.headers["content-type"] ?? "");

    if (!res.headers["content-type"] || !isJson(contentType)) {
      if (res.statusCode >= 400) {
        const err = await asError(res, rpcName);
        if (opts.tolerateErrors) return errorPayload(err, res.statusCode, contentType);
        throw err;
      }
      if (opts.streamTo) {
        const bytes = await pipeToFile(res, opts.streamTo);
        return { status: res.statusCode, contentType, headers: headerMap(res), savedTo: opts.streamTo, bytes };
      }
      const buffer = await readAll(res);
      // Some Kaggle endpoints answer JSON with a text/plain content-type; sniff it so callers
      // still get an object, while genuine files (csv, zip) stay bytes.
      if (!contentType.includes("json") && /^(1f|5b)/.test(buffer.subarray(0, 1).toString("hex"))) {
        try {
          const parsed = JSON.parse(buffer.toString("utf8"));
          const inBand = kaggleInBandError(parsed);
          if (inBand) {
            inBand.rpc ??= rpcName;
            if (opts.tolerateErrors) return errorPayload(inBand, res.statusCode, contentType);
            throw inBand;
          }
          return { status: res.statusCode, contentType, json: parsed, headers: headerMap(res) };
        } catch (e) {
          if (e instanceof KaggleError) throw e;
          /* not JSON after all: fall through as bytes */
        }
      }
      return { status: res.statusCode, contentType, buffer, headers: headerMap(res) };
    }

    const text = (await readAll(res)).toString("utf8");
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }

    if (res.statusCode === 401 && !refreshedOnce && session.status().kind === "oauth") {
      refreshedOnce = true;
      try {
        await session.forceRefresh();
        continue;
      } catch {
        /* report the 401 below */
      }
    }

    if (res.statusCode >= 400) {
      if (RETRY_STATUS.has(res.statusCode) && attempt < maxRetries) {
        const retryAfter = Number(res.headers["retry-after"]) * 1000;
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 15_000) : 500 * (attempt + 1));
        continue;
      }
      const err = kaggleErrorFrom(res.statusCode, text, rpcName);
      if (opts.tolerateErrors) return errorPayload(err, res.statusCode, contentType);
      throw err;
    }

    const inBand = kaggleInBandError(json);
    if (inBand) {
      inBand.rpc ??= rpcName;
      if (opts.tolerateErrors) return errorPayload(inBand, res.statusCode, contentType);
      throw inBand;
    }
    return { status: res.statusCode, contentType, json, headers: headerMap(res) };
  }
}

async function asError(res: TransportResponse, rpcName: string): Promise<KaggleError> {
  const text = (await readAll(res)).toString("utf8");
  return kaggleErrorFrom(res.statusCode, text, rpcName);
}

function errorPayload(err: KaggleError, status: number, contentType: string): RpcResult {
  return { status: err.status as number | string, contentType, json: { error: err.toJSON() }, headers: {} };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** RPC that must answer with JSON, unwrapped. */
export async function rpcJson<T = any>(
  cfg: Config,
  session: Session,
  service: string,
  method: string,
  body: Record<string, unknown> = {},
  opts: RpcOptions = {},
): Promise<T> {
  const r = await rpc(cfg, session, service, method, body, opts);
  return r.json as T;
}

/**
 * Legacy REST subset on www.kaggle.com. Still the only place some endpoints exist,
 * and its error shape differs from the RPC host.
 */
export async function legacyCall(
  cfg: Config,
  session: Session,
  method: "GET" | "POST",
  pathname: string,
  args: { query?: Record<string, unknown>; body?: Record<string, unknown>; timeoutMs?: number } = {},
): Promise<RpcResult> {
  const u = new URL(cfg.webBase + pathname);
  for (const [k, v] of Object.entries(args.query ?? {})) {
    if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  }
  const res = await send(cfg, session, method, u.toString(), args.body ? JSON.stringify(cleanBody(args.body)) : undefined, {
    timeoutMs: args.timeoutMs,
  });
  const text = (await readAll(res)).toString("utf8");
  const contentType = String(res.headers["content-type"] ?? "");
  if (res.statusCode >= 400) throw kaggleErrorFrom(res.statusCode, text, `legacy ${method} ${pathname}`);
  let json: unknown = text;
  if (contentType.includes("json")) {
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    const inBand = kaggleInBandError(json);
    if (inBand) throw inBand;
  }
  return { status: res.statusCode, contentType, json, headers: headerMap(res) };
}

/**
 * Uploads a file to a pre-signed createUrl (raw PUT; the URL itself carries the grant).
 * deadlineMs bounds handshaking/retries; the transfer may legitimately take an hour, so it is
 * guarded by an idle budget instead of a total one.
 */
export async function putBlob(url: string, filePath: string, contentType = "application/octet-stream", connectTimeoutMs = 30_000, idleTimeoutMs = 120_000): Promise<void> {
  const stat = fs.statSync(filePath);
  const res = await request({
    method: "PUT",
    url,
    headers: { "Content-Type": contentType, "Content-Length": String(stat.size), "User-Agent": UA },
    body: fs.createReadStream(filePath),
    connectTimeoutMs,
    deadlineMs: connectTimeoutMs * 2,
    idleTimeoutMs,
  }).catch((e) => {
    throw new KaggleError({ status: "NETWORK", message: (e as Error).message, rpc: "upload/putBlob" });
  });  if (res.statusCode >= 400) {
    const text = (await readAll(res)).toString("utf8").slice(0, 600);
    throw kaggleErrorFrom(res.statusCode, text, "upload/putBlob");
  }
  res.stream.resume();
}

export interface DownloadResult {
  path: string;
  bytes: number;
  contentType: string;
}

function nameFromDisposition(disposition?: string): string | undefined {
  const m = disposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return m ? decodeURIComponent(m[1]) : undefined;
}

/**
 * Saves an RPC's file response to disk. Kaggle answers these three ways, all seen live:
 * raw bytes, a JSON `{"url": …}` signed redirect, or a 3xx with Location.
 */
export async function downloadToFile(
  cfg: Config,
  session: Session,
  service: string,
  method: string,
  body: Record<string, unknown>,
  dest: string,
  opts: { timeoutMs?: number; idleTimeoutMs?: number; nameHint?: string } = {},
): Promise<DownloadResult> {
  const payload = JSON.stringify(cleanBody(body));
  // A short *operation* budget (connect + headers) plus a per-gap idle budget is what lets a
  // 10 GB download stream for an hour without ever hanging silently on a dead handshake.
  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;
  const res = await send(cfg, session, "POST", rpcUrl(cfg, service, method), payload, { timeoutMs, idleTimeoutMs: opts.idleTimeoutMs });
  const contentType = String(res.headers["content-type"] ?? "");

  if (res.statusCode >= 400) throw await asError(res, `${service}/${method}`);

  // A destination is a directory only if it looks like one or already is one; an explicit
  // file path must be used verbatim even when it does not exist yet.
  const looksLikeDir = dest.endsWith(path.sep) || dest.endsWith("/") || dest.endsWith("\\");
  const isDir = looksLikeDir || (fs.existsSync(dest) && fs.statSync(dest).isDirectory());
  const target = (() => {
    if (!isDir) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      return dest;
    }
    fs.mkdirSync(dest, { recursive: true });
    const name =
      nameFromDisposition(res.headers["content-disposition"]) ||
      opts.nameHint ||
      String(body.fileName ?? "") ||
      `${method}${contentType.includes("zip") ? ".zip" : contentType.includes("json") ? ".json" : ".bin"}`;
    return path.join(dest, name);
  })();

  if (contentType.includes("json")) {
    const text = (await readAll(res)).toString("utf8");
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const inBand = kaggleInBandError(parsed);
    if (inBand) {
      inBand.rpc ??= `${service}/${method}`;
      throw inBand;
    }
    const signed = parsed?.url ?? parsed?.downloadUrl;
    if (typeof signed !== "string") {
      // Not a file at all: an ordinary JSON answer (e.g. a status object). Write it out.
      fs.writeFileSync(target, text, "utf8");
      return { path: target, bytes: Buffer.byteLength(text), contentType };
    }
    const file = await send(cfg, session, "GET", signed, undefined, { timeoutMs, auth: false });
    if (file.statusCode >= 400) throw kaggleErrorFrom(file.statusCode, (await readAll(file)).toString("utf8").slice(0, 400), "download/signed-url");
    const bytes = await pipeToFile(file, target);
    return { path: target, bytes, contentType: String(file.headers["content-type"] ?? "application/octet-stream") };
  }

  const bytes = await pipeToFile(res, target);
  return { path: target, bytes, contentType };
}

/** Best-effort file name for a download, from the Kaggle URL or the response headers. */
export function guessFileName(url: string, fallback = "kaggle-download"): string {
  try {
    const u = new URL(url);
    const fromQuery = u.searchParams.get("filename");
    if (fromQuery) return path.basename(fromQuery);
    const base = path.basename(u.pathname);
    return base && /\.[a-z0-9]{1,8}$/i.test(base) ? base : fallback;
  } catch {
    return fallback;
  }
}
