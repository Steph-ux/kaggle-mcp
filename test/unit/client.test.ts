/**
 * Wire-protocol tests against a local stand-in for api.kaggle.com.
 *
 * These pin the behaviour that took the most investigation to discover: Kaggle's real API is
 * `POST https://api.kaggle.com/v1/<Service>/<Method>` with a camelCase JSON body, raw bytes for
 * downloads, and error objects in two different shapes. Getting any of that wrong fails only at
 * runtime, inside someone's agent session — so it is asserted here instead.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { rpc, rpcJson, legacyCall, cleanBody, downloadToFile, putBlob } from "../../src/api/client.js";
import { kaggleErrorFrom, kaggleInBandError } from "../../src/errors.js";
import { loadConfig, type Config } from "../../src/config.js";
import { Session } from "../../src/auth/session.js";
import { expirationFromSeconds, saveCredentials } from "../../src/auth/store.js";

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const routes = new Map<string, (req: Recorded) => { status?: number; json?: unknown; bytes?: Buffer; contentType?: string; location?: string }>();
const seen: Recorded[] = [];
let server: http.Server;
let cfg: Config;
let base = "";

before(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const rec: Recorded = {
        method: req.method ?? "GET",
        url: req.url ?? "",
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      seen.push(rec);
      const handler = routes.get(rec.url);
      if (!handler) {
        res.writeHead(404, { "content-type": "text/html" }).end("<!DOCTYPE html><html>Kaggle SPA</html>");
        return;
      }
      const out = handler(rec);
      if (out.location) {
        res.writeHead(out.status ?? 302, { location: out.location });
        res.end();
        return;
      }
      if (out.bytes) {
        res.writeHead(out.status, { "content-type": out.contentType ?? "application/octet-stream" });
        res.end(out.bytes);
        return;
      }
      res.writeHead(out.status, { "content-type": "application/json" });
      res.end(JSON.stringify(out.json ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cfg = loadConfig({ apiBase: base, webBase: base, timeoutMs: 5000 });
});

after(() => {
  // close() alone waits for keep-alive sockets; closeIdle/All keeps the suite from hanging.
  server.close();
  server.closeAllConnections?.();
});

function bearerSession(token = "KGAT_test"): Session {
  return new Session(cfg, undefined, token, undefined, "env");
}

test("RPC calls use POST /v1/<Service>/<Method> with a camelCase JSON body", async () => {
  seen.length = 0;
  routes.set("/v1/datasets.DatasetApiService/ListDatasets", () => ({ status: 200, json: { datasets: [] } }));
  const out = await rpcJson(cfg, bearerSession(), "datasets.DatasetApiService", "ListDatasets", {
    group: "DATASET_SELECTION_GROUP_PUBLIC", sortBy: "DATASET_SORT_BY_VOTES", pageSize: 20,
  });
  assert.deepEqual(out, { datasets: [] });
  const req = seen[0];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/v1/datasets.DatasetApiService/ListDatasets");
  assert.deepEqual(JSON.parse(req.body), {
    group: "DATASET_SELECTION_GROUP_PUBLIC", sortBy: "DATASET_SORT_BY_VOTES", pageSize: 20,
  });
  assert.equal(req.headers["content-type"], "application/json");
  assert.equal(req.headers.authorization, "Bearer KGAT_test");
});

test("empty/undefined values are never sent (Kaggle rejects unset optional fields)", () => {
  const body = cleanBody({
    ownerSlug: "kaggle", datasetSlug: "", pageToken: undefined, pageSize: 0, isPrivate: false,
    files: [], directories: null, search: "  ", nested: { a: undefined, b: "x" },
  } as Record<string, unknown>);
  assert.deepEqual(body, { ownerSlug: "kaggle", pageSize: 0, isPrivate: false, search: "  ", nested: { b: "x" } });
});

test("a 403 permission denial is decoded into permission + actionable hint", async () => {
  routes.set("/v1/datasets.DatasetApiService/GetDataset", () => ({
    status: 403,
    json: { error: { code: 403, message: "Permission \u0027datasets.get\u0027 was denied", status: "PERMISSION_DENIED" } },
  }));
  await assert.rejects(
    () => rpcJson(cfg, bearerSession(), "datasets.DatasetApiService", "GetDataset", { ownerSlug: "kaggle", datasetSlug: "titanic" }),
    (e: Error & { permission?: string; hint?: string; status?: number }) => {
      assert.equal(e.permission, "datasets.get", "the grant name must survive into the error");
      assert.equal(e.status, 403);
      assert.match(e.hint ?? "", /datasets\.get|auth login/i);
      assert.match(e.message, /Permission 'datasets.get' was denied/);
      return true;
    },
  );
});

test("an unknown route (Kaggle SPA HTML) is reported as a wrong path, not a parse error", async () => {
  await assert.rejects(
    () => rpcJson(cfg, bearerSession(), "nope.NopeService", "Nope", {}),
    (e: Error & { hint?: string; status?: number }) => {
      assert.match(e.message, /HTML|not an API route/i);
      assert.equal(e.status, 404);
      assert.match(e.hint ?? "", /catalog|service\/method/i, "the hint must point at the RPC catalog");
      return true;
    },
  );
});

test("legacy REST errors ({code,message} shape) are decoded too", () => {
  const e = kaggleErrorFrom(401, '{"code":401,"message":"Unauthenticated"}', "legacy");
  assert.equal(e.message, "Unauthenticated");
  assert.match(e.hint ?? "", /expired|3h|login/i);
});

test("HTTP 200 with an in-band error body is still treated as failure", () => {
  const e = kaggleInBandError({ code: 400, message: "Invalid field 'paged'" });
  assert.ok(e);
  assert.equal(e!.message, "Invalid field 'paged'");
  assert.equal(kaggleInBandError({ datasets: [] }), undefined);
  assert.equal(kaggleInBandError([{ id: 1 }]), undefined);
});

test("binary RPC responses stay bytes and are not JSON-parsed", async () => {
  const csv = "PassengerId,Survived\n1,0\n2,1\n";
  routes.set("/v1/competitions.CompetitionApiService/DownloadDataFile", () => ({
    status: 200, bytes: Buffer.from(csv, "utf8"), contentType: "text/csv",
  }));
  const res = await rpc(cfg, bearerSession(), "competitions.CompetitionApiService", "DownloadDataFile", {
    competitionName: "titanic", fileName: "test.csv",
  });
  assert.equal(res.json, undefined);
  assert.ok(res.buffer);
  assert.equal(res.buffer.toString("utf8"), csv);
  assert.equal(res.contentType, "text/csv");
});

test("downloadToFile writes real bytes to disk and names the file", async () => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  routes.set("/v1/datasets.DatasetApiService/DownloadDataset", () => ({ status: 200, bytes: zip, contentType: "application/zip" }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgdl-"));
  const r = await downloadToFile(cfg, bearerSession(), "datasets.DatasetApiService", "DownloadDataset",
    { ownerSlug: "kaggle", datasetSlug: "titanic" }, dir);
  assert.ok(fs.existsSync(r.path));
  assert.equal(fs.statSync(r.path).size, zip.length);
  assert.match(r.path, /DownloadDataset\.zip$/, "a zip response must get a zip extension");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an explicit destination file path wins over the derived name", async () => {
  routes.set("/v1/competitions.CompetitionApiService/DownloadDataFiles", () => ({
    status: 200, bytes: Buffer.from("PK"), contentType: "application/zip",
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgdl2-"));
  const target = path.join(dir, "titanic.zip");
  const r = await downloadToFile(cfg, bearerSession(), "competitions.CompetitionApiService", "DownloadDataFiles",
    { competitionName: "titanic" }, target);
  assert.equal(r.path, target);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a 302 to a signed URL is followed and saved (how Kaggle really answers downloads)", async () => {
  const zip = Buffer.from("PK\x03\x04binary");
  routes.set("/v1/datasets.DatasetApiService/DownloadDataset", () => ({
    status: 302, location: `${base}/signed/countries.csv`,
  }));
  routes.set("/signed/countries.csv", () => ({ status: 200, bytes: zip, contentType: "application/octet-stream" }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgdl4-"));
  const r = await downloadToFile(cfg, bearerSession(), "datasets.DatasetApiService", "DownloadDataset",
    { ownerSlug: "kaggle", datasetSlug: "world-bank-country-indicators" }, dir);
  assert.equal(fs.readFileSync(r.path).subarray(0, 2).toString(), "PK");
  assert.equal(r.bytes, zip.length);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a signed-URL JSON response is followed and saved (the other Kaggle shape)", async () => {
  routes.set("/v1/models.ModelApiService/DownloadModelInstanceVersion", () => ({
    status: 200, json: { url: `${base}/signed/model.bin` },
  }));
  routes.set("/signed/model.bin", () => ({ status: 200, bytes: Buffer.from("weights"), contentType: "application/octet-stream" }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgdl3-"));
  const r = await downloadToFile(cfg, bearerSession(), "models.ModelApiService", "DownloadModelInstanceVersion",
    { ownerSlug: "me", modelSlug: "m", framework: "MODEL_FRAMEWORK_PY_TORCH", instanceSlug: "i" }, path.join(dir, "w.bin"));
  assert.equal(fs.readFileSync(r.path, "utf8"), "weights");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("putBlob uploads a file to a pre-signed createUrl", async () => {
  let got: Recorded | undefined;
  routes.set("/signed-put", (r) => {
    got = r;
    return { status: 200, json: {} };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgup-"));
  const file = path.join(dir, "data.csv");
  fs.writeFileSync(file, "a,b\n1,2\n");
  await putBlob(`${base}/signed-put`, file, "text/csv", 5000);
  assert.ok(got, "the PUT must reach Kaggle");
  assert.equal(got!.method, "PUT");
  assert.equal(got!.body, "a,b\n1,2\n");
  assert.equal(got!.headers["content-type"], "text/csv");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an expired OAuth session refreshes before the first request", async () => {
  seen.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgref-"));
  process.env.KAGGLE_CONFIG_DIR = dir;
  const local = loadConfig({ apiBase: base, webBase: base, timeoutMs: 5000, token: "" });
  saveCredentials(local, {
    refresh_token: "KGRT_ok", access_token: "KGAT_expired",
    access_token_expiration: new Date(Date.now() - 1000).toISOString(), username: "mahuton", scopes: [], source: "oauth",
  });
  routes.set("/v1/users.AccountService/GenerateAccessToken", () => ({
    status: 200, json: { token: "KGAT_fresh", expiresIn: 10800, userName: "mahuton", userId: 1 },
  }));
  routes.set("/v1/kernels.KernelsApiService/ListKernels", (r) => ({
    status: r.headers.authorization === "Bearer KGAT_fresh" ? 200 : 401,
    json: { kernels: [] },
  }));

  const session = Session.create(local);
  assert.equal(session.status().kind, "oauth");
  const out = await rpcJson(cfg && local, session, "kernels.KernelsApiService", "ListKernels", { pageSize: 1 });
  assert.deepEqual(out, { kernels: [] });
  assert.ok(seen.some((r) => r.url === "/v1/users.AccountService/GenerateAccessToken"), "refresh happened first");
  const list = seen.find((r) => r.url.endsWith("ListKernels"))!;
  assert.equal(list.headers.authorization, "Bearer KGAT_fresh");
  assert.equal(JSON.parse(list.body).pageSize, 1);

  // and the renewed token is persisted for the next process
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "credentials.json"), "utf8"));
  assert.equal(saved.access_token, "KGAT_fresh");
  assert.ok(Date.parse(saved.access_token_expiration) > Date.now());
  delete process.env.KAGGLE_CONFIG_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a 401 mid-session triggers exactly one refresh-and-retry", async () => {
  let hits = 0;
  routes.set("/v1/models.ModelApiService/GetModel", (r) => {
    hits++;
    const fresh = r.headers.authorization === "Bearer KGAT_second";
    return fresh ? { status: 200, json: { ok: true } } : { status: 401, json: { error: { code: 401, message: "Invalid token" } } };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kg401-"));
  process.env.KAGGLE_CONFIG_DIR = dir;
  const local = loadConfig({ apiBase: base, webBase: base, timeoutMs: 5000, token: "" });
  saveCredentials(local, {
    refresh_token: "KGRT", access_token: "KGAT_first",
    access_token_expiration: expirationFromSeconds(10_000), username: "u", scopes: [], source: "oauth",
  });
  routes.set("/v1/users.AccountService/GenerateAccessToken", () => ({
    status: 200, json: { token: "KGAT_second", expiresIn: 10800 },
  }));
  const session = Session.create(local);
  const out = await rpcJson(local, session, "models.ModelApiService", "GetModel", { ownerSlug: "a", modelSlug: "b" });
  assert.deepEqual(out, { ok: true });
  assert.equal(hits, 2, "one retry after refreshing");
  delete process.env.KAGGLE_CONFIG_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

test("legacy REST calls hit www /api/v1 with query params", async () => {
  seen.length = 0;
  routes.set("/api/v1/datasets/list?user=mahuton", () => ({ status: 200, json: [] }));
  const res = await legacyCall(cfg, bearerSession(), "GET", "/api/v1/datasets/list", { query: { user: "mahuton" } });
  assert.deepEqual(res.json, []);
  assert.match(seen[0].url, /^\/api\/v1\/datasets\/list\?user=mahuton$/);
  assert.equal(seen[0].headers.authorization, "Bearer KGAT_test");
});

test("rate limiting is retried, then surfaced", async () => {
  let n = 0;
  routes.set("/v1/search.SearchApiService/ListEntities", () => {
    n++;
    return n < 3 ? { status: 429, json: { error: { code: 429, message: "Too many requests" } } } : { status: 200, json: { documents: [] } };
  });
  const out = await rpcJson(cfg, bearerSession(), "search.SearchApiService", "ListEntities", { filters: { query: "x" } });
  assert.deepEqual(out, { documents: [] });
  assert.equal(n, 3, "two retries then success");
});

test("tolerateErrors returns the error as data (used by capability probes)", async () => {
  routes.set("/v1/datasets.DatasetApiService/DeleteDataset", () => ({
    status: 403, json: { error: { code: 403, message: "Permission \u0027datasets.delete\u0027 was denied" } },
  }));
  const res = await rpc(cfg, bearerSession(), "datasets.DatasetApiService", "DeleteDataset",
    { ownerSlug: "kaggle", datasetSlug: "x" }, { tolerateErrors: true, retries: 0 });
  assert.equal(res.status, 403);
  assert.equal(res.json.error.permission, "datasets.delete");
});
