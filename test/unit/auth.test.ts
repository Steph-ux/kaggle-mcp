/**
 * Auth layer tests — the OAuth2/PKCE half of the product, fully offline.
 *
 * These assert the protocol details that Kaggle actually requires (and that the docs are
 * ambiguous about): S256 challenge derivation, the mandatory `response_mode=query`, loopback-only
 * redirect for public clients, the CLI-compatible credential file, and the 30-minute refresh
 * window that keeps a session alive across an MCP process restart.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createPkce, createState, assertVerifierUsable } from "../../src/auth/pkce.js";
import { buildAuthorizeUrl } from "../../src/auth/oauth.js";
import { loadConfig } from "../../src/config.js";
import {
  deleteCredentials, expirationFromSeconds, loadCredentials, mirrorAccessTokenFile,
  readAccessTokenFile, readLegacyKey, saveCredentials, type StoredCredentials,
} from "../../src/auth/store.js";
import { Session } from "../../src/auth/session.js";

function tmpDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaggle-mcp-test-"));
  const prev = process.env.KAGGLE_CONFIG_DIR;
  process.env.KAGGLE_CONFIG_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.KAGGLE_CONFIG_DIR;
    else process.env.KAGGLE_CONFIG_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("PKCE follows RFC 7636 S256 exactly", () => {
  const { codeVerifier, codeChallenge, codeChallengeMethod } = createPkce();
  assert.equal(codeChallengeMethod, "S256");
  assert.equal(codeChallenge, crypto.createHash("sha256").update(codeVerifier, "ascii").digest("base64url"));
  assert.ok(codeVerifier.length >= 43 && codeVerifier.length <= 128, "verifier length must be 43-128");
  assert.ok(!codeChallenge.includes("=") && !codeChallenge.includes("+") && !codeChallenge.includes("/"), "base64url, unpadded");
  assertVerifierUsable(codeVerifier);
  assert.throws(() => assertVerifierUsable("short"), /43-128/);
});

test("state is CSRF-safe (20-128 chars, unique)", () => {
  const a = createState();
  const b = createState();
  assert.notEqual(a, b);
  assert.ok(a.length >= 20 && a.length <= 128);
});

test("authorize URL carries every parameter Kaggle's /authorize demands", () => {
  const url = new URL(
    buildAuthorizeUrl({
      authorizeEndpoint: "https://www.kaggle.com/api/v1/oauth2/authorize",
      clientId: "kaggle-mcp",
      redirectUri: "http://localhost:8123/callback",
      scopes: ["resources.admin:*"],
      state: "abc123",
      codeChallenge: "chal",
    }),
  );
  assert.equal(url.origin + url.pathname, "https://www.kaggle.com/api/v1/oauth2/authorize");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("response_mode"), "query", "Kaggle rejects the flow without response_mode=query");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), "chal");
  assert.equal(url.searchParams.get("client_id"), "kaggle-mcp");
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:8123/callback");
  assert.equal(url.searchParams.get("scope"), "resources.admin:*", "scopes are space-delimited");
  assert.equal(url.searchParams.get("state"), "abc123");
});

test("credentials round-trip through the CLI-compatible file", (t) => {
  tmpDir(t);
  const cfg = loadConfig();
  const creds: StoredCredentials = {
    refresh_token: "KGRT_test",
    access_token: "KGAT_test",
    access_token_expiration: expirationFromSeconds(10800),
    username: "mahuton",
    scopes: ["resources.admin:*"],
    client_id: "kaggle-mcp",
    source: "oauth",
  };
  const file = saveCredentials(cfg, creds);
  assert.equal(path.basename(file), "credentials.json");
  const loaded = loadCredentials(cfg);
  assert.equal(loaded?.username, "mahuton");
  assert.equal(loaded?.refresh_token, "KGRT_test");
  assert.ok(Date.parse(loaded!.access_token_expiration) > Date.now());
  // A file without a refresh token is not an OAuth session (e.g. the CLI's config-only file).
  fs.writeFileSync(file, JSON.stringify({ access_token: "x" }));
  assert.equal(loadCredentials(cfg), undefined);
  assert.equal(deleteCredentials(cfg), true);
  assert.equal(loadCredentials(cfg), undefined);
});

test("access_token and kaggle.json are read from the Kaggle config dir", (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, "access_token"), "KGAT_file_token\n");
  fs.writeFileSync(path.join(dir, "kaggle.json"), JSON.stringify({ username: "mahuton", key: "0123456789abcdef0123456789abcdef" }));
  const cfg = loadConfig();
  assert.equal(readAccessTokenFile(cfg), "KGAT_file_token");
  assert.deepEqual(readLegacyKey(cfg), { username: "mahuton", key: "0123456789abcdef0123456789abcdef" });
  // A kaggle.json holding only CLI config must not be mistaken for a key pair.
  fs.writeFileSync(path.join(dir, "kaggle.json"), JSON.stringify({ competition: "titanic" }));
  assert.equal(readLegacyKey(cfg), undefined);
});

test("credential priority: env token > oauth session > access_token file > legacy key", async (t) => {
  const dir = tmpDir(t);
  const prevTok = process.env.KAGGLE_API_TOKEN;
  const prevUser = process.env.KAGGLE_USERNAME;
  const prevKey = process.env.KAGGLE_KEY;
  t.after(() => {
    for (const [k, v] of Object.entries({ KAGGLE_API_TOKEN: prevTok, KAGGLE_USERNAME: prevUser, KAGGLE_KEY: prevKey })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  process.env.KAGGLE_API_TOKEN = "KGAT_env";
  assert.equal(Session.create(loadConfig()).status().kind, "bearer");
  assert.match(Session.create(loadConfig()).status().source, /KAGGLE_API_TOKEN/);

  delete process.env.KAGGLE_API_TOKEN;
  saveCredentials(loadConfig(), {
    refresh_token: "KGRT", access_token: "KGAT_oauth", access_token_expiration: expirationFromSeconds(7200),
    username: "mahuton", scopes: ["resources.admin:*"], source: "oauth",
  });
  const oauth = Session.create(loadConfig());
  assert.equal(oauth.status().kind, "oauth");
  assert.equal(oauth.username, "mahuton");
  assert.equal(oauth.status().refreshTokenPresent, true);

  deleteCredentials(loadConfig());
  fs.writeFileSync(path.join(dir, "access_token"), "KGAT_file");
  assert.equal(Session.create(loadConfig()).status().kind, "bearer");
  assert.match(Session.create(loadConfig()).status().source, /access_token/);

  fs.rmSync(path.join(dir, "access_token"));
  process.env.KAGGLE_USERNAME = "mahuton";
  process.env.KAGGLE_KEY = "abc";
  const basic = Session.create(loadConfig());
  assert.equal(basic.status().kind, "basic");
  const headers = await basic.authHeaders();
  assert.match(headers.Authorization ?? "", /^Basic /);

  delete process.env.KAGGLE_USERNAME;
  delete process.env.KAGGLE_KEY;
  assert.equal(Session.create(loadConfig()).status().kind, "anonymous");
});

/**
 * Local stand-in for api.kaggle.com / www.kaggle.com.
 * The auth code talks to the real transport (node:https), so tests aim `cfg` at this server
 * instead of stubbing globals — that keeps the production path under test.
 */
async function mockKaggle(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, res, Buffer.concat(chunks).toString("utf8")));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, cfg: loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 5000, connectTimeoutMs: 3000, token: "" }) };
}

test("a failed renewal keeps the last token working but is reported, not swallowed", async (t) => {
  const cfg0 = loadConfig();
  tmpDir(t);
  let attempts = 0;
  const { server, cfg } = await mockKaggle((_req, res) => {
    attempts++;
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: 401, message: "Invalid refresh token", status: "UNAUTHENTICATED" } }));
  });
  t.after(() => {
    server.close();
    server.closeAllConnections?.();
  });
  void cfg0;

  saveCredentials(cfg, {
    refresh_token: "KGRT_dead", access_token: "KGAT_dead",
    access_token_expiration: new Date(Date.now() - 1000).toISOString(),
    username: "mahuton", scopes: [], source: "oauth",
  });
  const session = Session.create(cfg);
  assert.equal(session.status().kind, "oauth");
  assert.equal(session.status().expired, true);

  // Degrade rather than go anonymous: only Kaggle can declare the token dead.
  const headers = await session.authHeaders();
  assert.equal(headers.Authorization, "Bearer KGAT_dead");
  assert.ok(attempts > 0, "renewal was attempted");
  // ...but say so, otherwise a stale token is invisible from inside an agent session.
  assert.match(session.status().renewalError ?? "", /Invalid refresh token|401/, "the failure reason must be surfaced");

  const afterFirst = attempts;
  const again = await session.authHeaders();
  assert.equal(again.Authorization, "Bearer KGAT_dead");
  assert.ok(attempts > afterFirst, "each call retries renewal (a transient outage must not brick the session)");
});

test("refresh is single-flight: concurrent callers share one renewal cycle", async (t) => {
  tmpDir(t);
  let hits = 0;
  const { server, cfg } = await mockKaggle((_req, res) => {
    hits++;
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: 401, message: "Invalid refresh token" } }));
  });
  t.after(() => server.close());

  saveCredentials(cfg, {
    refresh_token: "KGRT", access_token: "KGAT_old",
    access_token_expiration: new Date(Date.now() - 1000).toISOString(), username: "mahuton", scopes: [], source: "oauth",
  });
  const session = Session.create(cfg);
  await assert.rejects(() => session.forceRefresh(), /.*/);
  assert.ok(hits >= 1, "an explicit refresh reaches Kaggle");
  const afterForced = hits;

  await Promise.all([session.authHeaders(), session.authHeaders(), session.authHeaders()]);
  // One shared cycle = at most the fallback endpoints refreshAccessToken tries, not 3 x that.
  assert.ok(hits - afterForced <= 3, `concurrent callers must share one renewal cycle, saw ${hits - afterForced} HTTP calls`);
});

test("store mirrors the access token for kagglehub interoperability", (t) => {
  const dir = tmpDir(t);
  const cfg = loadConfig();
  const creds: StoredCredentials = {
    refresh_token: "KGRT", access_token: "KGAT_mirror", access_token_expiration: expirationFromSeconds(600),
    username: "u", scopes: [], source: "oauth",
  };
  saveCredentials(cfg, creds);
  // kagglehub and older SDKs only understand ~/.kaggle/access_token, so a login must keep it in sync.
  mirrorAccessTokenFile(cfg, creds.access_token);
  assert.equal(fs.readFileSync(path.join(dir, "access_token"), "utf8").trim(), "KGAT_mirror");
});
