/**
 * Unit tests for kernel session & orchestration helpers (kernel-ops.ts).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  extractSessionIdFromText,
  fetchLiveLogsSnapshot,
  formatQuotaBlock,
  matchesFilePattern,
  parseDurationSeconds,
  parseLogBlob,
  parseSseLine,
  resolveAccelerator,
  splitKernelRef,
} from "../../src/tools/kernel-ops.js";
import { loadConfig, type Config } from "../../src/config.js";
import { Session } from "../../src/auth/session.js";

test("splitKernelRef parses slug and fallback userName/kernelSlug", () => {
  assert.deepEqual(splitKernelRef({ slug: "alice/my-nb" }), { userName: "alice", kernelSlug: "my-nb", slug: "alice/my-nb" });
  assert.deepEqual(splitKernelRef({ kernelSlug: "my-nb" }, "bob"), { userName: "bob", kernelSlug: "my-nb", slug: "bob/my-nb" });
  assert.throws(() => splitKernelRef({ kernelSlug: "my-nb" }), /Kernel identifier required/);
});

test("formatQuotaBlock converts seconds strings into hours and remaining budget", () => {
  assert.equal(parseDurationSeconds("108000s"), 108000);
  assert.equal(parseDurationSeconds("3600.5s"), 3600.5);
  const q = formatQuotaBlock({
    timeUsed: "7200s",
    timeReserved: "1800s",
    totalTimeAllowed: "108000s",
    hasEverRun: true,
  });
  assert.ok(q);
  assert.equal(q.usedHours, 2);
  assert.equal(q.reservedHours, 0.5);
  assert.equal(q.totalAllowedHours, 30);
  assert.equal(q.remainingHours, 27.5);
  assert.equal(q.hasActiveReservation, true);
});

test("resolveAccelerator maps common aliases to Kaggle machineShape values", () => {
  assert.deepEqual(resolveAccelerator("t4"), { machineShape: "NvidiaTeslaT4", enableGpu: true, enableTpu: false });
  assert.deepEqual(resolveAccelerator("NvidiaTeslaT4x2"), { machineShape: "NvidiaTeslaT4x2", enableGpu: true, enableTpu: false });
  assert.deepEqual(resolveAccelerator("p100"), { machineShape: "NvidiaTeslaP100", enableGpu: true, enableTpu: false });
  assert.deepEqual(resolveAccelerator("cpu"), { machineShape: undefined, enableGpu: false, enableTpu: false });
  assert.deepEqual(resolveAccelerator("tpu"), { machineShape: "Tpu1VmV38", enableGpu: false, enableTpu: true });
});

test("matchesFilePattern supports globs, comma lists and basename matching", () => {
  assert.equal(matchesFilePattern("out/metrics.json", "*.json,*.log"), true);
  assert.equal(matchesFilePattern("out/model.safetensors", "*.json,*.log"), false);
  assert.equal(matchesFilePattern("out/model.safetensors", "*.safetensors"), true);
  assert.equal(matchesFilePattern("sub/dir/run.log", "sub/**/*.log"), true);
});

test("extractSessionIdFromText finds session IDs in output URLs, webtier errors, and GCS tokens", () => {
  assert.equal(extractSessionIdFromText("https://www.kaggleusercontent.com/kf/355564250/tok/a.log"), 355564250);
  assert.equal(extractSessionIdFromText("Failed to get session abc-355564250-webtier"), 355564250);
  assert.equal(extractSessionIdFromText('{"GcsPageToken":"355564250/output/x"}'), 355564250);
  assert.equal(extractSessionIdFromText("no session id here"), undefined);
});

test("parseLogBlob and parseSseLine decode Kaggle log events cleanly", () => {
  const blob = JSON.stringify([
    { stream_name: "stdout", time: 1.2, data: "step 1 loss=0.5\n" },
    { stream_name: "stderr", time: 2.3, data: "warn\n" },
  ]);
  const entries = parseLogBlob(blob);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].stream, "stdout");
  assert.equal(entries[0].data, "step 1 loss=0.5\n");

  assert.deepEqual(parseSseLine("data: END_OF_LOG"), { end: true });
  const sse = parseSseLine('data: {"stream_name":"stdout","time":4.5,"data":"hello"}');
  assert.equal(sse?.entry?.data, "hello");
  assert.equal(sse?.entry?.time, 4.5);
});

// Live SSE snapshot test against local mock server
let sseServer: http.Server;
let sseCfg: Config;

before(async () => {
  sseServer = http.createServer((req, res) => {
    if (req.url === "/v1/kernels/logs/stream/alice/running-nb") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"stream_name":"stdout","time":1.0,"data":"epoch 1\\n"}\n\n');
      res.write('data: {"stream_name":"stdout","time":2.0,"data":"epoch 2\\n"}\n\n');
      res.write("data: END_OF_LOG\n\n");
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: 404, message: "Failed to get session xyz-998877-webtier" }));
  });
  await new Promise<void>((r) => sseServer.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(sseServer.address() as AddressInfo).port}`;
  sseCfg = loadConfig({ apiBase: base, webBase: base, timeoutMs: 5000 });
});

after(() => {
  sseServer.close();
  sseServer.closeAllConnections?.();
});

test("fetchLiveLogsSnapshot reads SSE events and stops on END_OF_LOG", async () => {
  const session = new Session(sseCfg, undefined, "KGAT_test", undefined, "env");
  const r = await fetchLiveLogsSnapshot(sseCfg, session, {
    userName: "alice",
    kernelSlug: "running-nb",
    collectSeconds: 2,
  });
  assert.equal(r.ok, true);
  assert.equal(r.source, "sse_live");
  assert.equal(r.reachedEndOfLog, true);
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[1].data, "epoch 2\n");
});
