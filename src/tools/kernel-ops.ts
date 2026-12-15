/**
 * High-level kernel & session orchestration helpers for kaggle-mcp.
 *
 * Solves the 5 operational gaps of the Kaggle CLI:
 *   1. Cancel a QUEUED/RUNNING kernel run by slug or kernelSessionId
 *   2. List active/queued sessions on the account (batch + interactive reservation detection)
 *   3. Parsed GPU/TPU quota (hours used, reserved, remaining, reset date)
 *   4. Live execution logs while RUNNING (SSE stream with bounded snapshot + persisted fallback + failureMessage)
 *   5. Clean kernel run/relaunch with accelerator selection, forceCancelPrevious, and selective output list/download
 */
import fs from "node:fs";
import path from "node:path";
import type { Config } from "../config.js";
import { KaggleError } from "../errors.js";
import type { Session } from "../auth/session.js";
import { rpc, rpcJson } from "../api/client.js";
import { pipeToFile, readAll, request } from "../api/transport.js";

export interface TrackedSession {
  slug: string;
  kernelSessionId?: number;
  operationName?: string;
  executionType?: string;
  machineShape?: string;
  startedAt: string;
}

export interface LogEntry {
  stream: string;
  time?: number;
  data: string;
}

// ------------------------------------------------------------------ parsing helpers

export function splitKernelRef(args: { slug?: string; userName?: string; kernelSlug?: string }, defaultUser?: string): { userName: string; kernelSlug: string; slug: string } {
  if (args.slug && args.slug.includes("/")) {
    const [u, ...rest] = args.slug.trim().split("/");
    const k = rest.join("/").trim();
    if (u && k) return { userName: u, kernelSlug: k, slug: `${u}/${k}` };
  }
  const u = (args.userName || defaultUser || "").trim();
  const k = (args.kernelSlug || (args.slug && !args.slug.includes("/") ? args.slug : "") || "").trim();
  if (!u || !k) {
    throw new KaggleError({
      status: 400,
      rpc: "kernels",
      message: "Kernel identifier required: pass `slug` as `owner/kernel-slug` or both `userName` and `kernelSlug`.",
    });
  }
  return { userName: u, kernelSlug: k, slug: `${u}/${k}` };
}

export function parseDurationSeconds(raw?: string | number | null): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const m = raw.trim().match(/^([0-9]+(?:\.[0-9]+)?)s$/i);
  if (m) return Number(m[1]);
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export function formatQuotaBlock(raw?: Record<string, any>) {
  if (!raw || typeof raw !== "object") return null;
  const usedSec = parseDurationSeconds(raw.timeUsed);
  const reservedSec = parseDurationSeconds(raw.timeReserved);
  const totalSec = parseDurationSeconds(raw.totalTimeAllowed);
  const remainingSec = Math.max(0, totalSec - usedSec - reservedSec);
  const round2 = (v: number) => Math.round(v * 100) / 100;
  return {
    usedHours: round2(usedSec / 3600),
    reservedHours: round2(reservedSec / 3600),
    totalAllowedHours: round2(totalSec / 3600),
    remainingHours: round2(remainingSec / 3600),
    percentUsed: totalSec > 0 ? round2(((usedSec + reservedSec) / totalSec) * 100) : 0,
    hasActiveReservation: reservedSec > 0,
    hasEverRun: Boolean(raw.hasEverRun),
    raw,
  };
}

const ACCELERATOR_ALIASES: Record<string, { machineShape?: string; enableGpu: boolean; enableTpu: boolean }> = {
  cpu: { machineShape: undefined, enableGpu: false, enableTpu: false },
  none: { machineShape: undefined, enableGpu: false, enableTpu: false },
  t4: { machineShape: "NvidiaTeslaT4", enableGpu: true, enableTpu: false },
  nvidiat4: { machineShape: "NvidiaTeslaT4", enableGpu: true, enableTpu: false },
  nvidiateslat4: { machineShape: "NvidiaTeslaT4", enableGpu: true, enableTpu: false },
  t4x2: { machineShape: "NvidiaTeslaT4x2", enableGpu: true, enableTpu: false },
  "2xt4": { machineShape: "NvidiaTeslaT4x2", enableGpu: true, enableTpu: false },
  nvidiateslat4x2: { machineShape: "NvidiaTeslaT4x2", enableGpu: true, enableTpu: false },
  p100: { machineShape: "NvidiaTeslaP100", enableGpu: true, enableTpu: false },
  nvidiap100: { machineShape: "NvidiaTeslaP100", enableGpu: true, enableTpu: false },
  nvidiateslap100: { machineShape: "NvidiaTeslaP100", enableGpu: true, enableTpu: false },
  tpu: { machineShape: "Tpu1VmV38", enableGpu: false, enableTpu: true },
  tpuv3: { machineShape: "Tpu1VmV38", enableGpu: false, enableTpu: true },
  tpu1vmv38: { machineShape: "Tpu1VmV38", enableGpu: false, enableTpu: true },
};

export function resolveAccelerator(input?: string): { machineShape?: string; enableGpu?: boolean; enableTpu?: boolean } {
  if (!input || !input.trim()) return {};
  const key = input.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (key in ACCELERATOR_ALIASES) return ACCELERATOR_ALIASES[key];
  const upper = input.trim().toUpperCase();
  const isTpu = upper.includes("TPU");
  const isGpu = upper.includes("NVIDIA") || upper.includes("GPU") || upper.includes("T4") || upper.includes("P100") || upper.includes("L4") || upper.includes("A100");
  return { machineShape: input.trim(), enableGpu: isGpu, enableTpu: isTpu };
}

/** Converts a glob pattern (supports *, **, ?, and comma-separated alternatives) into a RegExp. */
export function globToRegExp(pattern: string): RegExp {
  const parts = pattern
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      let out = "";
      for (let i = 0; i < p.length; i++) {
        const ch = p[i];
        if (ch === "*" && p[i + 1] === "*") {
          out += ".*";
          i++;
        } else if (ch === "*") {
          out += "[^/]*";
        } else if (ch === "?") {
          out += "[^/]";
        } else if ("/.+^${}()|[]\\".includes(ch)) {
          out += "\\" + ch;
        } else {
          out += ch;
        }
      }
      return out;
    });
  if (!parts.length) return /^.*$/;
  return new RegExp(`^(?:${parts.join("|")})$`, "i");
}

export function matchesFilePattern(fileName: string, pattern?: string): boolean {
  if (!pattern || !pattern.trim()) return true;
  const norm = fileName.replace(/\\/g, "/");
  const base = path.posix.basename(norm);
  const re = globToRegExp(pattern);
  // Match against full relative path or basename when pattern has no '/'
  if (pattern.includes("/")) return re.test(norm);
  return re.test(norm) || re.test(base);
}

// ------------------------------------------------------------------ local session tracker

function sessionStorePath(cfg: Config): string {
  return path.join(cfg.configDir, "mcp-sessions.json");
}

export function loadTrackedSessions(cfg: Config): TrackedSession[] {
  try {
    const p = sessionStorePath(cfg);
    if (!fs.existsSync(p)) return [];
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordTrackedSession(cfg: Config, entry: TrackedSession): void {
  try {
    const p = sessionStorePath(cfg);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const existing = loadTrackedSessions(cfg).filter((s) => s.slug !== entry.slug || (entry.kernelSessionId && s.kernelSessionId !== entry.kernelSessionId));
    existing.unshift(entry);
    fs.writeFileSync(p, JSON.stringify(existing.slice(0, 50), null, 2), "utf8");
  } catch {
    /* best-effort local cache */
  }
}

export function extractSessionIdFromText(text: string): number | undefined {
  if (!text) return undefined;
  const kf = text.match(/\/kf\/(\d+)\//);
  if (kf) return Number(kf[1]);
  const webtier = text.match(/-(\d+)-webtier/);
  if (webtier) return Number(webtier[1]);
  const gcs = text.match(/"GcsPageToken"\s*:\s*"(\d+)\//);
  if (gcs) return Number(gcs[1]);
  return undefined;
}

/** Best-effort resolution of numeric kernelSessionId from local cache, output URLs, or logs endpoint. */
export async function resolveKernelSessionId(
  cfg: Config,
  session: Session,
  userName: string,
  kernelSlug: string,
): Promise<{ kernelSessionId?: number; source?: string }> {
  const slug = `${userName}/${kernelSlug}`;
  const tracked = loadTrackedSessions(cfg).find((s) => s.slug.toLowerCase() === slug.toLowerCase() && typeof s.kernelSessionId === "number" && s.kernelSessionId > 0);
  if (tracked?.kernelSessionId) {
    return { kernelSessionId: tracked.kernelSessionId, source: "local_session_cache" };
  }

  // Probe ListKernelSessionOutput: signed URLs carry /kf/<sessionId>/ and nextPageToken encodes <sessionId>/output/...
  const out = await rpc(
    cfg,
    session,
    "kernels.KernelsApiService",
    "ListKernelSessionOutput",
    { userName, kernelSlug, pageSize: 1 },
    { tolerateErrors: true, retries: 0, timeoutMs: 20_000 },
  );
  if (out.status === 200 && out.json) {
    const files = Array.isArray(out.json.files) ? out.json.files : [];
    for (const f of files) {
      const id = extractSessionIdFromText(String(f?.url ?? ""));
      if (id) return { kernelSessionId: id, source: "output_file_url" };
    }
    if (typeof out.json.nextPageToken === "string" && out.json.nextPageToken) {
      try {
        const decoded = Buffer.from(out.json.nextPageToken, "base64").toString("utf8");
        const id = extractSessionIdFromText(decoded);
        if (id) return { kernelSessionId: id, source: "output_page_token" };
      } catch {
        /* ignore */
      }
    }
  }

  // Probe logs stream 404/error body which often includes <hash>-<sessionId>-webtier
  const logProbe = await rpc(
    cfg,
    session,
    "kernels.KernelsApiService",
    "GetKernelSessionLogsStream",
    { userName, kernelSlug, waitForLogsUrlSeconds: 1 },
    { tolerateErrors: true, retries: 0, timeoutMs: 10_000 },
  );
  const probeText = JSON.stringify(logProbe.json ?? "");
  const fromProbe = extractSessionIdFromText(probeText);
  if (fromProbe) return { kernelSessionId: fromProbe, source: "logs_stream_probe" };

  return {};
}

// ------------------------------------------------------------------ log parsing & live SSE

export function parseLogBlob(raw: string): LogEntry[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const out: LogEntry[] = [];
    for (const item of list) {
      if (item && typeof item === "object" && "data" in item) {
        out.push({
          stream: String((item as any).stream_name ?? (item as any).stream ?? "stdout"),
          time: typeof (item as any).time === "number" ? (item as any).time : undefined,
          data: String((item as any).data ?? ""),
        });
      } else if (typeof item === "string") {
        out.push({ stream: "stdout", data: item });
      }
    }
    if (out.length) return out;
  } catch {
    /* fall through to plain line parsing */
  }
  return raw
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((line) => ({ stream: "stdout", data: line }));
}

export function parseSseLine(rawLine: string): { end?: boolean; entry?: LogEntry } | null {
  const line = rawLine.trim();
  if (!line || !line.startsWith("data:")) return null;
  const payload = line.slice(5).trimStart();
  if (!payload) return null;
  if (payload === "END_OF_LOG") return { end: true };
  try {
    const obj = JSON.parse(payload);
    if (obj && typeof obj === "object") {
      return {
        entry: {
          stream: String(obj.stream_name ?? obj.stream ?? "stdout"),
          time: typeof obj.time === "number" ? obj.time : undefined,
          data: String(obj.data ?? ""),
        },
      };
    }
  } catch {
    /* non-JSON SSE data */
  }
  return { entry: { stream: "stdout", data: payload } };
}

export interface LiveLogsResult {
  ok: boolean;
  source: "sse_live" | "persisted_stream_blob" | "error";
  entries: LogEntry[];
  reachedEndOfLog: boolean;
  statusCode: number;
  errorMessage?: string;
}

/**
 * Connects to Kaggle's live SSE log stream endpoint (`GET /v1/kernels/logs/stream/{owner}/{slug}`
 * or `/v1/kernels/sessions/{id}/logs/stream`) and collects a bounded snapshot without hanging.
 */
export async function fetchLiveLogsSnapshot(
  cfg: Config,
  session: Session,
  opts: {
    userName?: string;
    kernelSlug?: string;
    kernelSessionId?: number;
    collectSeconds?: number;
    idleMs?: number;
  },
): Promise<LiveLogsResult> {
  const collectMs = Math.max(500, Math.min((opts.collectSeconds ?? 4) * 1000, 60_000));
  const idleAfterDataMs = Math.max(300, Math.min(opts.idleMs ?? 1500, collectMs));
  const url = opts.kernelSessionId
    ? `${cfg.apiBase}/v1/kernels/sessions/${opts.kernelSessionId}/logs/stream`
    : `${cfg.apiBase}/v1/kernels/logs/stream/${encodeURIComponent(opts.userName ?? "")}/${encodeURIComponent(opts.kernelSlug ?? "")}`;

  const headers: Record<string, string> = {
    "User-Agent": "kaggle-mcp/1.0 (+https://github.com; kaggle-api compatible)",
    Accept: "text/event-stream, */*",
    ...(await session.authHeaders()),
  };

  const res = await request(
    {
      method: "GET",
      url,
      headers,
      connectTimeoutMs: Math.min(cfg.connectTimeoutMs, 15_000),
      timeoutMs: Math.max(collectMs + 10_000, 20_000),
      idleTimeoutMs: Math.max(collectMs + 5_000, 15_000),
    },
    1,
  );

  const ct = String(res.headers["content-type"] ?? "").toLowerCase();
  if (res.statusCode >= 400) {
    const text = (await readAll(res, 256 * 1024)).toString("utf8");
    return { ok: false, source: "error", entries: [], reachedEndOfLog: false, statusCode: res.statusCode, errorMessage: text };
  }

  if (!ct.startsWith("text/event-stream")) {
    const text = (await readAll(res)).toString("utf8");
    return {
      ok: true,
      source: "persisted_stream_blob",
      entries: parseLogBlob(text),
      reachedEndOfLog: true,
      statusCode: res.statusCode,
    };
  }

  // Bounded SSE reader: collect available events until END_OF_LOG, stream close, idle gap after data, or collectMs cap.
  return await new Promise<LiveLogsResult>((resolve) => {
    const entries: LogEntry[] = [];
    let buf = "";
    let settled = false;
    let reachedEnd = false;
    let idleTimer: NodeJS.Timeout | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(capTimer);
      if (idleTimer) clearTimeout(idleTimer);
      res.stream.destroy();
      resolve({ ok: true, source: "sse_live", entries, reachedEndOfLog: reachedEnd, statusCode: res.statusCode });
    };

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, idleAfterDataMs);
      idleTimer.unref?.();
    };

    const capTimer = setTimeout(finish, collectMs);
    capTimer.unref?.();

    res.stream.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const parsed = parseSseLine(line);
        if (!parsed) continue;
        if (parsed.end) {
          reachedEnd = true;
          finish();
          return;
        }
        if (parsed.entry) {
          entries.push(parsed.entry);
          resetIdle();
        }
      }
    });
    res.stream.on("end", () => {
      if (buf.trim()) {
        const parsed = parseSseLine(buf);
        if (parsed?.end) reachedEnd = true;
        else if (parsed?.entry) entries.push(parsed.entry);
      }
      finish();
    });
    res.stream.on("error", () => finish());
  });
}

// ------------------------------------------------------------------ selective output listing & download

export interface KernelOutputFileEntry {
  fileName: string;
  url?: string;
  size?: number;
  creationDate?: string;
}

export async function listAllKernelOutputs(
  cfg: Config,
  session: Session,
  userName: string,
  kernelSlug: string,
  opts: { versionLabel?: string; maxPages?: number } = {},
): Promise<{ files: KernelOutputFileEntry[]; truncated: boolean; hasLog: boolean }> {
  const maxPages = Math.max(1, Math.min(opts.maxPages ?? 10, 50));
  const files: KernelOutputFileEntry[] = [];
  let pageToken: string | undefined;
  let truncated = false;
  let hasLog = false;

  // Fetch signed URLs via ListKernelSessionOutput and sizes via ListKernelFiles in parallel on page 1
  const sizeMap = new Map<string, { size?: number; creationDate?: string }>();
  const metaRes = await rpc(
    cfg,
    session,
    "kernels.KernelsApiService",
    "ListKernelFiles",
    { userName, kernelSlug, pageSize: 100, versionLabel: opts.versionLabel },
    { tolerateErrors: true, retries: 0 },
  );
  if (metaRes.status === 200 && Array.isArray(metaRes.json?.files)) {
    for (const f of metaRes.json.files) {
      if (f?.name) sizeMap.set(String(f.name), { size: typeof f.size === "number" ? f.size : undefined, creationDate: f.creationDate });
    }
  }

  for (let page = 0; page < maxPages; page++) {
    const res = await rpcJson<any>(cfg, session, "kernels.KernelsApiService", "ListKernelSessionOutput", {
      userName,
      kernelSlug,
      pageSize: 100,
      pageToken,
      versionLabel: opts.versionLabel,
    });
    if (res?.log) hasLog = true;
    const batch = Array.isArray(res?.files) ? res.files : [];
    for (const f of batch) {
      const fileName = String(f?.fileName ?? f?.name ?? "");
      if (!fileName) continue;
      const base = path.posix.basename(fileName.replace(/\\/g, "/"));
      const info = sizeMap.get(fileName) ?? sizeMap.get(base);
      files.push({
        fileName,
        url: typeof f?.url === "string" ? f.url : undefined,
        size: info?.size,
        creationDate: info?.creationDate,
      });
    }
    if (!res?.nextPageToken) break;
    pageToken = String(res.nextPageToken);
    if (page === maxPages - 1) truncated = true;
  }

  return { files, truncated, hasLog };
}

/** Downloads a signed GCS/kaggleusercontent URL directly to disk without forwarding Kaggle credentials. */
export async function downloadSignedUrlToFile(cfg: Config, signedUrl: string, destPath: string, timeoutMs?: number): Promise<{ path: string; bytes: number; contentType: string }> {
  const res = await request({
    method: "GET",
    url: signedUrl,
    headers: { "User-Agent": "kaggle-mcp/1.0 (+https://github.com; kaggle-api compatible)" },
    connectTimeoutMs: cfg.connectTimeoutMs,
    timeoutMs: timeoutMs ?? Math.max(cfg.timeoutMs, 600_000),
  });
  if (res.statusCode >= 400) {
    const text = (await readAll(res, 64 * 1024)).toString("utf8");
    throw new KaggleError({ status: res.statusCode, rpc: "kernels/download_output", message: text.slice(0, 400) || `HTTP ${res.statusCode}` });
  }
  const bytes = await pipeToFile(res, destPath);
  return { path: destPath, bytes, contentType: String(res.headers["content-type"] ?? "application/octet-stream") };
}
