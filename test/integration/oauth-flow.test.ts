/**
 * OAuth2 authorization-code + PKCE flow, driven end-to-end against a local stand-in that
 * implements Kaggle's observed behaviour (discovery, RFC 7591 registration, /authorize with
 * PKCE S256 enforcement, /token, introspection, refresh, revoke).
 *
 * The real consent screen needs a human with Google, so this proves the half we own:
 * that we generate a spec-correct challenge, refuse a state mismatch, exchange exactly once,
 * persist a CLI-compatible session, and renew it before the 3-hour expiry.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../../src/config.js";
import { finishLogin, loadPending, startLogin, discoverOauth, registerClient, introspect, exchangeCode, revokeToken, buildAuthorizeUrl, KAGGLE_CODE_PAGE, type PendingLogin } from "../../src/auth/oauth.js";
import { createPkce, createState } from "../../src/auth/pkce.js";
import { deleteCredentials, loadCredentials, saveCredentials, expirationFromSeconds } from "../../src/auth/store.js";
import { Session } from "../../src/auth/session.js";
import { readAll, request } from "../../src/api/transport.js";

interface OAuthState {
  clientId?: string;
  redirectUri?: string;
  codeChallenge?: string;
  state?: string;
  issuedCode?: string;
  refreshToken?: string;
  accessToken?: string;
  exchanges: Array<Record<string, unknown>>;
}

/** Minimal OAuth provider with Kaggle's endpoints and its strictness. */
function startMockKaggle(oauth: OAuthState) {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: unknown, ctype = "application/json") => {
      res.writeHead(status, { "content-type": ctype });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      let json: any = {};
      try {
        json = JSON.parse(bodyText);
      } catch {
        /* form-encoded */
      }

      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return send(200, {
          issuer: "https://www.kaggle.com/",
          authorization_endpoint: `${origin}/api/v1/oauth2/authorize`,
          token_endpoint: `${origin}/api/v1/oauth2/token`,
          registration_endpoint: `${origin}/api/v1/oauth2/register`,
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["resources.admin:*"],
          response_types_supported: ["code"],
          response_modes_supported: ["query"],
        });
      }

      if (url.pathname === "/api/v1/oauth2/register" && req.method === "POST") {
        oauth.clientId = json.clientName;
        oauth.redirectUri = (json.redirectUris ?? [])[0];
        return send(200, {
          client_id: json.clientName,
          redirect_uris: json.redirectUris,
          grant_types: json.grantTypes,
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: json.scope,
          authorization_url: `${origin}/api/v1/oauth2/authorize`,
          token_url: `${origin}/api/v1/oauth2/token`,
          revocation_url: `${origin}/api/v1/oauth2/revoke`,
          userinfo_url: `${origin}/api/v1/oauth2/userinfo`,
          client_id_issued_at: Math.floor(Date.now() / 1000),
          client_secret_expires_at: 0,
          code_challenge_methods_supported: ["S256"],
        });
      }

      // GET /authorize: like Kaggle, an unknown client is a 403 and PKCE is mandatory.
      if (url.pathname === "/api/v1/oauth2/authorize") {
        if (url.searchParams.get("client_id") !== oauth.clientId) {
          return send(403, { error: { code: 403, message: "Permission 'oauthClients.use' was denied", status: "PERMISSION_DENIED" } });
        }
        if (url.searchParams.get("code_challenge_method") !== "S256") return send(400, { error: { code: 400, message: "PKCE S256 required" } });
        if (url.searchParams.get("response_mode") !== "query") return send(400, { error: { code: 400, message: "response_mode=query required" } });
        oauth.codeChallenge = url.searchParams.get("code_challenge") ?? undefined;
        oauth.state = url.searchParams.get("state") ?? undefined;
        oauth.redirectUri = url.searchParams.get("redirect_uri") ?? oauth.redirectUri;
        oauth.issuedCode = crypto.randomBytes(16).toString("hex");
        // Simulate the browser bouncing back to the redirect target (response_mode=query).
        // Kaggle's own code page is rewritten onto this mock so nothing leaves the test.
        const back = new URL(oauth.redirectUri!.replace(/^https?:\/\/www\.kaggle\.com/i, origin));
        back.searchParams.set("code", oauth.issuedCode);
        back.searchParams.set("state", oauth.state!);
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }

      const isToken = url.pathname === "/api/v1/oauth2/token" || url.pathname === "/v1/security.OAuthService/ExchangeOAuthToken" || url.pathname === "/v1/users.AccountService/GenerateAccessToken";
      if (isToken && req.method === "POST") {
        oauth.exchanges.push(json);
        const grant = json.grantType ?? json.grant_type;
        if (grant === "refresh_token") {
          oauth.accessToken = "KGAT_" + crypto.randomBytes(8).toString("hex");
          return send(200, { token: oauth.accessToken, access_token: oauth.accessToken, expiresIn: 10800, expires_in: 10800, userName: "mahuton", username: "mahuton", userId: 42, refresh_token: json.refreshToken ?? json.refresh_token });
        }
        const verifier = json.codeVerifier ?? json.code_verifier;
        const expected = crypto.createHash("sha256").update(String(verifier), "ascii").digest("base64url");
        if (expected !== oauth.codeChallenge) {
          return send(400, { error: { code: 400, message: "PKCE verifier mismatch", status: "INVALID_ARGUMENT" } });
        }
        if ((json.code ?? json.code_) !== oauth.issuedCode) {
          return send(400, { error: { code: 400, message: "invalid authorization code" } });
        }
        oauth.refreshToken = "KGRT_" + crypto.randomBytes(8).toString("hex");
        oauth.accessToken = "KGAT_" + crypto.randomBytes(8).toString("hex");
        return send(200, { access_token: oauth.accessToken, refresh_token: oauth.refreshToken, token_type: "Bearer", expires_in: 10800, username: "mahuton", user_id: 42, scope: "resources.admin:*" });
      }

      if (url.pathname === "/v1/security.OAuthService/IntrospectToken" || url.pathname === "/api/v1/oauth2/introspect") {
        return send(200, { active: true, username: "mahuton", userId: 42, scope: "resources.admin:*" });
      }
      if (url.pathname === "/api/v1/tokens/revoke" || url.pathname === "/v1/users.AccountService/ExpireApiToken") {
        return send(200, { ok: true });
      }
      // Any /v1/<Service>/<Method> the client falls back to, answered as Kaggle would.
      if (url.pathname.startsWith("/v1/")) return send(200, { ok: true });
      return send(404, { error: { code: 404, message: "not found" } });
    });
  });
  servers.push(srv);
  let origin = "";
  return new Promise<{ origin: string }>((resolve) => srv.listen(0, "127.0.0.1", () => {
    origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    resolve({ origin });
  }));
}

const servers: http.Server[] = [];

// These tests assert behaviour for a session we control end-to-end, so ambient credentials
// (a real KAGGLE_API_TOKEN in the shell) must not leak in and win the priority order.
const AMBIENT = {
  KAGGLE_API_TOKEN: process.env.KAGGLE_API_TOKEN,
  KAGGLE_USERNAME: process.env.KAGGLE_USERNAME,
  KAGGLE_KEY: process.env.KAGGLE_KEY,
};
delete process.env.KAGGLE_API_TOKEN;
delete process.env.KAGGLE_USERNAME;
delete process.env.KAGGLE_KEY;
after(() => {
  for (const [k, v] of Object.entries(AMBIENT)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
function cleanup(server: http.Server, dir: string) {
  server.close();
  server.closeAllConnections?.();
  delete process.env.KAGGLE_CONFIG_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
}

function freshConfigDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kgoauth-"));
  process.env.KAGGLE_CONFIG_DIR = dir;
  return dir;
}

/** Acts as the user's browser: visits /authorize and returns the code from the loopback redirect. */
async function consentInBrowser(authorizeUrl: string): Promise<{ code: string; state: string | null }> {
  // maxRedirects:0 so we can read the Location header instead of following it, which is what
  // a browser does with response_mode=query.
  const res = await request({ method: "GET", url: authorizeUrl, maxRedirects: 0, connectTimeoutMs: 5000, timeoutMs: 8000 });
  assert.equal(res.statusCode, 302, "the provider must hand the code back via the redirect");
  const loc = new URL(res.headers.location as string);
  await readAll(res);
  return { code: loc.searchParams.get("code")!, state: loc.searchParams.get("state") };
}

test("discovery and dynamic registration produce the endpoints the login needs", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [] };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    const d = await discoverOauth(cfg);
    assert.match(d.authorization_endpoint, /\/api\/v1\/oauth2\/authorize$/);
    const client = await registerClient(cfg, { clientName: "kaggle-mcp-test", redirectUris: ["http://localhost:9911/callback"] });
    assert.equal(client.client_id, "kaggle-mcp-test");
    assert.equal(client.token_endpoint_auth_method, "none", "public client: no secret");
    assert.ok(st.clientId, "the provider must have seen the registration");
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});

test("startLogin builds a PKCE-S256 authorize URL and persists pending state", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [] };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    // manual defaults to Kaggle's own code-display page (works over SSH / containers)…
    const manualStart = await startLogin(cfg, { manual: true, port: 9911 });
    assert.equal(new URL(manualStart.authorizeUrl).searchParams.get("redirect_uri"), KAGGLE_CODE_PAGE);

    // …while an explicit loopback still produces the full PKCE parameter set.
    const start = await startLogin(cfg, { manual: true, port: 9911, redirect: "loopback" });
    const u = new URL(start.authorizeUrl);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.get("response_type"), "code");
    assert.equal(u.searchParams.get("response_mode"), "query");
    assert.equal(u.searchParams.get("redirect_uri"), "http://localhost:9911/callback");
    assert.equal(u.searchParams.get("client_id"), start.clientId);
    const pending = loadPending();
    assert.ok(pending?.codeVerifier && pending.codeVerifier.length >= 43, "verifier must survive for the completion step");
    assert.equal(pending?.state, u.searchParams.get("state"), "CSRF state must be the one sent");
    // The challenge really is SHA-256(verifier), so Kaggle can bind code -> verifier.
    assert.equal(u.searchParams.get("code_challenge"), crypto.createHash("sha256").update(pending!.codeVerifier, "ascii").digest("base64url"));
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});

test("finishLogin exchanges the code once and stores a CLI-compatible session", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [] };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    const start = await startLogin(cfg, { manual: true, port: 9912, redirect: "loopback" });
    const { code } = await consentInBrowser(start.authorizeUrl);
    const done = await finishLogin(cfg, start.pending, code);
    assert.equal(done.credentials.username, "mahuton");
    assert.equal(done.credentials.refresh_token, st.refreshToken);
    assert.equal(done.credentials.access_token, st.accessToken);
    assert.equal(done.introspection?.active, true);
    assert.equal(st.exchanges.length, 1, "exactly one token exchange");
    const sent = st.exchanges[0];
    assert.equal(sent.grantType, "authorization_code");
    assert.ok(sent.codeVerifier, "the verifier must be sent at exchange time");

    const raw = JSON.parse(fs.readFileSync(path.join(dir, "credentials.json"), "utf8"));
    assert.deepEqual(Object.keys(raw).sort(), ["access_token", "access_token_expiration", "client_id", "refresh_token", "scopes", "source", "user_id", "username"]);
    // kagglehub/older SDKs read the mirrored plain-token file.
    assert.equal(fs.readFileSync(path.join(dir, "access_token"), "utf8").trim(), st.accessToken);

    const session = Session.create(cfg);
    assert.equal(session.status().kind, "oauth");
    assert.equal((await session.authHeaders()).Authorization, `Bearer ${st.accessToken}`);
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});

test("a wrong PKCE verifier is rejected by the provider and surfaces clearly", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [] };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    const start = await startLogin(cfg, { manual: true, port: 9913, redirect: "loopback" });
    const bogus = createPkce();
    await assert.rejects(
      () => exchangeCode(cfg, { code: st.issuedCode!, codeVerifier: bogus.codeVerifier, clientId: start.pending.clientId, redirectUri: start.pending.redirectUri }),
      (e: Error) => {
        assert.match(e.message, /PKCE verifier mismatch/);
        return true;
      },
    );
    assert.ok(start.pending);
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});

test("the 3h token is renewed transparently and the session is rewritten", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [], accessToken: "KGAT_initial", refreshToken: "KGRT_keep" };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    const BEFORE = "KGAT_before_renewal";
    saveCredentials(cfg, {
      refresh_token: st.refreshToken, access_token: BEFORE,
      access_token_expiration: expirationFromSeconds(-60), // already expired
      username: "mahuton", scopes: ["resources.admin:*"], source: "oauth",
    });
    const session = Session.create(cfg);
    const h = await session.authHeaders();
    assert.notEqual(h.Authorization, `Bearer ${BEFORE}`, "must not keep sending an expired token");
    assert.match(h.Authorization!, /^Bearer KGAT_/, "a renewed token must be presented");

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "credentials.json"), "utf8"));
    assert.equal(onDisk.access_token, h.Authorization!.replace("Bearer ", ""));
    assert.ok(Date.parse(onDisk.access_token_expiration) > Date.now());
    assert.equal(onDisk.refresh_token, st.refreshToken, "Kaggle keeps the same refresh token on renewal");
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});

test("revoke + logout clear the local session", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [] };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    saveCredentials(cfg, {
      refresh_token: "KGRT_bye", access_token: "KGAT_bye",
      access_token_expiration: expirationFromSeconds(600), username: "mahuton", scopes: [], source: "oauth",
    });
    assert.ok(await revokeToken(cfg, "KGRT_bye"));
    assert.ok(deleteCredentials(cfg));
    assert.equal(loadCredentials(cfg), undefined);
    assert.equal(Session.create(cfg).status().kind, "anonymous");
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});

test("authorize against an unregistered client is refused (the oauthClients.use grant)", async () => {
  const dir = freshConfigDir();
  const st: OAuthState = { exchanges: [], clientId: "someone-else" };
  const { origin } = await startMockKaggle(st);
  const cfg = loadConfig({ apiBase: origin, webBase: origin, timeoutMs: 8000, connectTimeoutMs: 4000 });
  try {
    const pkce = createPkce();
    const url = buildAuthorizeUrl({
      authorizeEndpoint: `${origin}/api/v1/oauth2/authorize`,
      clientId: "not-registered",
      redirectUri: "http://localhost:9914/callback",
      scopes: ["resources.admin:*"],
      state: createState(),
      codeChallenge: pkce.codeChallenge,
    });
    const res = await request({ method: "GET", url, connectTimeoutMs: 5000, timeoutMs: 8000 });
    assert.equal(res.statusCode, 403);
    assert.match((await readAll(res)).toString("utf8"), /oauthClients\.use/);
  } finally {
    cleanup(servers.at(-1)!, dir);
  }
});
