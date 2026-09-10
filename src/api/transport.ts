/**
 * HTTP transport built on node:https / node:http instead of global fetch.
 *
 * Two reasons, both measured against real Kaggle traffic:
 *  1. undici's connector has a hard 10s connect timeout that cannot be configured. On slow or
 *     lossy links (VPN, corporate Wi-Fi — TLS handshakes here have been observed at 10-22s)
 *     every Kaggle call dies with UND_ERR_CONNECT_TIMEOUT while the same request succeeds from
 *     other clients. Here the connect phase and the transfer phase get separate budgets.
 *  2. Kaggle downloads are raw bytes and can be many gigabytes. fetch().arrayBuffer() would
 *     hold the whole file in memory; this streams straight to disk.
 *
 * Transient transport failures (connect timeout, reset, hang-up) are retried with backoff:
 * Kaggle's edge does drop sockets under load.
 */
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { URL } from "node:url";

export interface TransportOptions {
  method: "GET" | "POST" | "PUT";
  url: string;
  headers?: Record<string, string>;
  body?: string | Buffer | NodeJS.ReadableStream;
  /** Budget for reaching the host and receiving response *headers*. */
  connectTimeoutMs?: number;
  /** Budget for the whole transfer (headers + body). */
  timeoutMs?: number;
  /** Max silence between bytes once the response has started. 0 disables. */
  idleTimeoutMs?: number;
  /**
   * Wall-clock budget for the whole logical operation, spanning every transport attempt.
   * Without it, "3 attempts × 30s connect" quietly becomes 90s+ and a tool call looks frozen.
   * Body transfer is governed by idleTimeoutMs instead, so a slow multi-gigabyte download that
   * keeps producing bytes is never killed.
   */
  deadlineMs?: number;
  maxRedirects?: number;
}

export interface TransportResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  /** Body stream. Consume it (readAll / pipeToFile) or destroy it. */
  stream: Readable;
  url: string;
  /** Max silence *between bytes*; 0 disables. Guards a stalled body after headers. */
  idleTimeoutMs?: number;
}

export class TransportError extends Error {
  constructor(readonly code: string, message: string, readonly url: string) {
    super(message);
    this.name = "TransportError";
  }
}

/** Failures worth retrying: the socket died, not the request being wrong. */
export const RETRYABLE_TRANSPORT_CODES = new Set([
  "CONNECT_TIMEOUT",
  "TRANSFER_TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNABORTED",
  "SOCKET_HANG_UP",
]);

export const DEFAULT_CONNECT_TIMEOUT_MS = Number(process.env.KAGGLE_MCP_CONNECT_TIMEOUT_MS ?? 30_000);
/** Silence tolerated between bytes once the response started (big downloads stream for minutes). */
export const DEFAULT_IDLE_MS = Number(process.env.KAGGLE_MCP_IDLE_TIMEOUT_MS ?? 60_000);
/** Operation budget across connect attempts; overridable per call and via env. */
export const DEFAULT_DEADLINE_MS = Number(process.env.KAGGLE_MCP_DEADLINE_MS ?? 120_000);

function requestOnce(opts: TransportOptions): Promise<TransportResponse> {
  return new Promise((resolve, reject) => {
    const target = new URL(opts.url);
    const isHttp = target.protocol === "http:";
    const lib = isHttp ? http : https;
    const connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const timeoutMs = opts.timeoutMs ?? Math.max(connectTimeoutMs, 120_000);
    let settled = false;
    let headersSeen = false;

    // agent:false only avoids *client-side* pooling; without this header the server still holds
    // the socket in keep-alive, which hangs graceful shutdowns (and hides stale-socket resets).
    const headers: Record<string, string> = { Connection: "close", ...(opts.headers ?? {}) };

    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port ? Number(target.port) : isHttp ? 80 : 443,
        path: `${target.pathname}${target.search}`,
        method: opts.method,
        headers,
        // No keep-alive pool: Kaggle's edge closes idle sockets, which shows up as spurious resets.
        agent: false,
        servername: target.hostname,
      },
      (res) => {
        headersSeen = true;
        clearTimeout(connectTimer);
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location && (opts.maxRedirects ?? 5) > 0) {
          res.resume();
          const nextUrl = new URL(location, opts.url);
          // 1. RFC 7231/9110: 301/302/303 change the follow-up to GET with no body. Kaggle's
          //    download RPCs answer 302 with a signed Google Cloud URL whose signature covers
          //    method + content-type, so replaying the POST body yields SignatureDoesNotMatch.
          // 2. Never carry credentials across origins: the Kaggle bearer must not leak to
          //    storage.googleapis.com.
          const becomesGet = status === 303 || ((status === 301 || status === 302) && opts.method !== "GET");
          const sameOrigin = nextUrl.origin === new URL(opts.url).origin;
          const forwarded: Record<string, string> = { ...headers };
          if (becomesGet || !sameOrigin) {
            delete forwarded["Content-Type"];
            delete forwarded["Content-Length"];
            delete forwarded["Transfer-Encoding"];
          }
          if (!sameOrigin) {
            delete forwarded["Authorization"];
            delete forwarded["Cookie"];
            delete forwarded["Proxy-Authorization"];
          }
          void requestOnce({
            ...opts,
            url: nextUrl.toString(),
            method: becomesGet ? "GET" : opts.method,
            body: becomesGet ? undefined : opts.body,
            headers: forwarded,
            maxRedirects: (opts.maxRedirects ?? 5) - 1,
          }).then(resolve, reject);
          return;
        }
        settled = true;
        clearTimeout(totalTimer);
        resolve({
          statusCode: status, headers: res.headers, stream: res as unknown as Readable, url: opts.url,
          idleTimeoutMs: opts.idleTimeoutMs ?? DEFAULT_IDLE_MS,
        });
      },
    );

    const connectTimer = setTimeout(() => {
      if (!headersSeen) abort(new TransportError("CONNECT_TIMEOUT", `No response headers from ${target.hostname} within ${connectTimeoutMs}ms`, opts.url));
    }, connectTimeoutMs);

    const totalTimer = setTimeout(() => {
      if (!settled) abort(new TransportError("TRANSFER_TIMEOUT", `Transfer exceeded ${timeoutMs}ms`, opts.url));
    }, timeoutMs);

    function abort(err: Error): void {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      clearTimeout(totalTimer);
      req.destroy(err);
      reject(err);
    }

    req.on("error", (e: NodeJS.ErrnoException) => {
      const raw = e.code ?? "TRANSPORT_ERROR";
      const code = headersSeen && raw === "ECONNRESET" ? "SOCKET_HANG_UP" : raw;
      abort(new TransportError(code, `${code}: ${e.message}`, opts.url));
    });

    if (opts.body === undefined) {
      req.end();
    } else if (typeof (opts.body as NodeJS.ReadableStream).pipe === "function") {
      // Streaming upload: Content-Length is supplied by the caller, so no chunked encoding.
      const src = opts.body as NodeJS.ReadableStream;
      src.on("error", (e: Error) => abort(e));
      src.pipe(req);
    } else {
      req.end(opts.body as string | Buffer);
    }
  });
}

/** Request with transport-level retries, jittered backoff, and one wall-clock deadline. */
export async function request(opts: TransportOptions, attempts = Number(process.env.KAGGLE_MCP_TRANSPORT_ATTEMPTS ?? 3)): Promise<TransportResponse> {
  // The deadline covers connect + headers + retries. Once headers are in, the body is bounded
  // by idleTimeoutMs, so big/slow downloads are not truncated by this clock.
  // deadlineMs is an *operation* budget spanning connect + retries; it must not be conflated
  // with connectTimeoutMs, which bounds a single handshake attempt.
  const deadlineMs = opts.deadlineMs ?? opts.timeoutMs ?? DEFAULT_DEADLINE_MS;
  const started = Date.now();
  let last: unknown;
  for (let i = 0; i < Math.max(1, attempts); i++) {
    const left = deadlineMs - (Date.now() - started);
    if (left <= 0) {
      throw new TransportError(
        "DEADLINE",
        `Gave up on ${new URL(opts.url).host} after ${deadlineMs}ms (${i} attempt(s)): ${last instanceof Error ? last.message : "no response"}`,
        opts.url,
      );
    }
    try {
      const res = await requestOnce({ ...opts, connectTimeoutMs: Math.min(opts.connectTimeoutMs ?? deadlineMs, left) });
      // Hand the caller a response whose body budget is independent of the connect deadline.
      return { ...res, idleTimeoutMs: res.idleTimeoutMs ?? opts.idleTimeoutMs ?? DEFAULT_IDLE_MS };
    } catch (e) {
      last = e;
      const code = e instanceof TransportError ? e.code : "UNKNOWN";
      if (!RETRYABLE_TRANSPORT_CODES.has(code) || i === attempts - 1) break;
      const backoff = Math.min(800 * 2 ** i, 4000) + Math.floor(Math.random() * 250);
      if (deadlineMs - (Date.now() - started) - backoff <= 0) break;
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  throw last instanceof Error ? last : new TransportError("UNKNOWN", String(last), opts.url);
}

/** Kills a stalled body: headers arrived, but the bytes stopped. Without this a tool call
 *  can hang forever on a half-open Kaggle/CDN connection. */
function withIdleTimeout<T extends Readable>(stream: T, idleMs: number, url: string): T {
  if (!idleMs || idleMs <= 0) return stream;
  let timer: NodeJS.Timeout | undefined;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      stream.destroy(new TransportError("IDLE_TIMEOUT", `No bytes received for ${idleMs}ms from ${new URL(url).host}`, url));
    }, idleMs);
    timer.unref?.();
  };
  arm();
  stream.on("data", arm);
  // A consumer that abandons the stream (e.g. a probe reading only headers) would otherwise
  // turn the idle kill into an unhandled 'error' event and crash the process. Only add the
  // no-op when nothing else is listening, so real consumers still see the error.
  if (stream.listenerCount("error") === 0) stream.on("error", () => {});
  stream.on("end", () => timer && clearTimeout(timer));
  stream.on("close", () => timer && clearTimeout(timer));
  return stream;
}

/** Buffer a response (capped) — for JSON and small files. */
export async function readAll(res: TransportResponse, limitBytes = Number(process.env.KAGGLE_MCP_MAX_MEMORY_BYTES ?? 256 * 1024 * 1024)): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const stream = withIdleTimeout(res.stream, res.idleTimeoutMs ?? DEFAULT_IDLE_MS, res.url);
  for await (const piece of stream) {
    const buf = piece as Buffer;
    total += buf.length;
    if (total > limitBytes) {
      res.stream.destroy();
      throw new TransportError("TOO_LARGE", `Response exceeds the ${limitBytes} byte in-memory cap; download it to a file instead.`, res.url);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/** Stream a response straight to disk. Returns bytes written. */
export async function pipeToFile(res: TransportResponse, destination: string): Promise<number> {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const out = fs.createWriteStream(destination);
  try {
    await pipeline(withIdleTimeout(res.stream, res.idleTimeoutMs ?? DEFAULT_IDLE_MS, res.url), out);
  } catch (e) {
    // Never leave a half-written file behind: a truncated download is worse than a failed one.
    out.destroy();
    fs.rmSync(destination, { force: true });
    throw e;
  }
  return fs.statSync(destination).size;
}
