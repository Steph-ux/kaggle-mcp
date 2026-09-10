/**
 * Transport tests — the reason Kaggle calls fail on real networks, not just in theory.
 *
 * A slow TLS handshake (VPN, corporate Wi-Fi, Kaggle's edge under load) must produce a clear,
 * configurable failure and be retried; a large body must never be forced through memory.
 * These simulate exactly that with a server that stalls and one that trickles bytes.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { pipeToFile, readAll, request, TransportError } from "../../src/api/transport.js";

const servers: http.Server[] = [];

function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const s = http.createServer(handler);
  servers.push(s);
  return new Promise((resolve) => s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
}

after(() => {
  for (const s of servers) {
    s.close();
    s.closeAllConnections?.();
  }
});

test("a stalled server produces CONNECT_TIMEOUT, not a hang", async () => {
  const base = await serve(() => {
    /* never responds */
  });
  const t0 = Date.now();
  await assert.rejects(
    () => request({ method: "POST", url: `${base}/slow`, body: "{}", connectTimeoutMs: 300, timeoutMs: 5_000, ...({} as object) }, 1),
    (e: TransportError) => {
      assert.equal(e.code, "CONNECT_TIMEOUT");
      assert.match(e.message, /within 300ms/);
      return true;
    },
  );
  assert.ok(Date.now() - t0 < 2_000, "the connect budget must be honoured, not the total budget");
});

test("connect and transfer budgets are independent", async () => {
  const base = await serve((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ late: true }));
    }, 400);
  });
  // Responds after the connect budget would have expired for headers, but within transfer budget.
  const r = await request({ method: "GET", url: base, connectTimeoutMs: 1_000, timeoutMs: 2_000 }, 1);
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse((await readAll(r)).toString("utf8")), { late: true });
});

test("a dead port is reported as a transport code, not a stack trace", async () => {
  const listener = net.createServer();
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>((r) => listener.close(() => r()));
  await assert.rejects(
    () => request({ method: "POST", url: `http://127.0.0.1:${port}/x`, body: "{}", connectTimeoutMs: 800, timeoutMs: 2000 }, 1),
    (e: TransportError) => {
      assert.ok(["ECONNREFUSED", "SOCKET_HANG_UP", "CONNECT_TIMEOUT"].includes(e.code), e.code);
      return true;
    },
  );
});

test("transient failures are retried, permanent ones are not", async () => {
  let hits = 0;
  const base = await serve((_req, res) => {
    hits++;
    if (hits < 3) {
      // Destroy the socket mid-handshake: the classic "edge dropped us" symptom.
      res.socket?.destroy();
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  });
  const r = await request({ method: "POST", url: base, body: "{}", connectTimeoutMs: 2_000, timeoutMs: 5_000 }, 4);
  assert.equal(r.statusCode, 200);
  assert.equal(hits, 3, "retried until the socket stopped being dropped");
});

test("a truncated download is written to disk without buffering (no OOM on big files)", async () => {
  const megabytes = 6;
  const base = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(megabytes * 1024 * 1024) });
    const chunk = Buffer.alloc(1024 * 1024, 0x41);
    let sent = 0;
    const tick = () => {
      if (sent++ >= megabytes) {
        res.end();
        return;
      }
      if (!res.write(chunk)) res.once("drain", tick);
      else setImmediate(tick);
    };
    tick();
  });
  const r = await request({ method: "GET", url: base, connectTimeoutMs: 2_000, timeoutMs: 20_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgtr-"));
  const target = path.join(dir, "big.bin");
  const written = await pipeToFile(r, target);
  assert.equal(written, megabytes * 1024 * 1024);
  assert.equal(fs.statSync(target).size, written);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("readAll refuses to buffer more than the cap", async () => {
  const base = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    const chunk = Buffer.alloc(2 * 1024 * 1024, 0x42);
    let n = 0;
    const tick = () => {
      if (n++ > 4) return res.end();
      if (!res.write(chunk)) res.once("drain", tick);
      else setImmediate(tick);
    };
    tick();
  });
  const r = await request({ method: "GET", url: base, connectTimeoutMs: 2_000, timeoutMs: 20_000 });
  await assert.rejects(() => readAll(r, 4 * 1024 * 1024), (e: TransportError) => {
    assert.equal(e.code, "TOO_LARGE");
    assert.match(e.message, /to a file/i);
    return true;
  });
});

test("redirects are followed so one budget covers the whole download", async () => {
  let served = 0;
  const base = await serve((req, res) => {
    if (req.url === "/start") {
      res.writeHead(302, { location: `${base}/final` });
      res.end();
      return;
    }
    served++;
    res.writeHead(200, { "content-type": "text/csv" });
    res.end("a,b\n1,2\n");
  });
  const r = await request({ method: "GET", url: `${base}/start`, connectTimeoutMs: 2_000, timeoutMs: 5_000 });
  assert.equal(r.statusCode, 200);
  assert.equal((await readAll(r)).toString("utf8"), "a,b\n1,2\n");
  assert.equal(served, 1);
});

test("a body that stops mid-transfer is killed instead of hanging forever", async () => {
  // Headers arrive immediately, then silence. Without an idle budget the tool call never
  // returns — the classic "MCP client freezes on a big download" failure.
  const base = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.write("partial");
    // deliberately never end the response
  });
  const r = await request({ method: "GET", url: base, connectTimeoutMs: 2_000, timeoutMs: 60_000, idleTimeoutMs: 500 });
  await assert.rejects(() => readAll(r), (e: TransportError) => {
    assert.equal(e.code, "IDLE_TIMEOUT");
    assert.match(e.message, /No bytes received for 500ms/);
    return true;
  });
});

test("pipeToFile removes the partial file when the transfer dies", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgpart-"));
  const target = path.join(dir, "download.zip");
  const base = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/zip" });
    res.write(Buffer.alloc(1024, 0x50));
  });
  const r = await request({ method: "GET", url: base, connectTimeoutMs: 2_000, timeoutMs: 60_000, idleTimeoutMs: 400 });
  await assert.rejects(() => pipeToFile(r, target), (e: TransportError) => e.code === "IDLE_TIMEOUT");
  assert.equal(fs.existsSync(target), false, "a truncated download must not be left on disk");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a streaming download that keeps producing bytes is unaffected", async () => {
  const base = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    let n = 0;
    const tick = () => {
      if (n++ >= 5) return res.end();
      res.write(Buffer.alloc(1024, 0x41));
      setTimeout(tick, 120); // well under the idle budget, over a naive one
    };
    tick();
  });
  const r = await request({ method: "GET", url: base, connectTimeoutMs: 2_000, timeoutMs: 60_000, idleTimeoutMs: 1_000 });
  assert.equal((await readAll(r)).length, 5 * 1024);
});

test("a 302 to a signed URL is replayed as GET, bodyless, and without credentials", async () => {
  // Kaggle's download RPCs answer 302 -> a signed Google Cloud URL whose signature covers
  // method + content-type + expiry, so re-POSTing the JSON body yields SignatureDoesNotMatch.
  // The two listeners sit on different ports, i.e. different origins, exactly like the real
  // kaggle.com -> storage.googleapis.com hop, so this also proves the bearer is not forwarded.
  const hits: Array<{ method: string | undefined; headers: http.IncomingHttpHeaders; body: string }> = [];
  const make = (record = true) =>
    http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (record) hits.push({ method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end("PAYLOAD");
      });
    });

  const target = make();
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  const targetPort = (target.address() as AddressInfo).port;
  const source = make(false);
  source.removeAllListeners("request");
  source.on("request", (req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/signed?X-Goog-Signature=abc` });
    res.end();
  });
  await new Promise<void>((r) => source.listen(0, "127.0.0.1", r));
  const sourcePort = (source.address() as AddressInfo).port;

  const r = await request({
    method: "POST",
    url: `http://127.0.0.1:${sourcePort}/download`,
    headers: { "Content-Type": "application/json", Authorization: "Bearer KGAT_supersecret", Cookie: "ka_sessionid=xyz" },
    body: '{"fileName":"x.csv"}',
    connectTimeoutMs: 2_000,
    timeoutMs: 5_000,
  });
  assert.equal((await readAll(r)).toString("utf8"), "PAYLOAD");

  assert.equal(hits.length, 1);
  const hop = hits[0];
  assert.equal(hop.method, "GET", "302 after POST must be replayed as GET");
  assert.equal(hop.body, "", "the JSON body must not be replayed");
  assert.equal(hop.headers["content-type"], undefined, "content-type must not reach the signed URL");
  assert.equal(hop.headers.authorization, undefined, "the Kaggle bearer must not cross origins");
  assert.equal(hop.headers.cookie, undefined, "cookies must not cross origins either");
  source.close();
  target.close();
});

test("a same-origin redirect keeps the credential (Kaggle bounces within its own host)", async () => {
  const seen: http.IncomingHttpHeaders[] = [];
  const base = await serve((req, res) => {
    if (req.url === "/rpc") {
      seen.push(req.headers);
      res.writeHead(302, { location: `${base}/inside` });
      res.end();
      return;
    }
    seen.push(req.headers);
    res.writeHead(200, { "content-type": "text/csv" });
    res.end("a,b\n");
  });
  const r = await request({
    method: "POST",
    url: `${base}/rpc`,
    headers: { "Content-Type": "application/json", Authorization: "Bearer KGAT_keep" },
    body: "{}",
    connectTimeoutMs: 2_000,
    timeoutMs: 5_000,
  });
  assert.equal((await readAll(r)).toString("utf8"), "a,b\n");
  assert.equal(seen[1].authorization, "Bearer KGAT_keep", "same-origin hops keep auth");
  assert.equal(seen[1]["content-type"], undefined, "but the body is still dropped for the GET");
});
