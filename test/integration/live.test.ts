/**
 * Live integration test against the real Kaggle API.
 *
 * Skipped automatically when no credential is present (`KAGGLE_API_TOKEN`, ~/.kaggle/…):
 *   npx tsx --test test/integration/live.test.ts
 *
 * Design rule: assertions encode *invariants* (auth reaches the API, 403s carry a permission
 * name, downloads are bytes), never account-specific luck. A credential that lacks
 * `datasets.get` — which is the normal case for a settings-page KGAT_ token — must pass this
 * suite, because that is Kaggle's grant model, not a bug in this server.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, kaggleDir } from "../../src/config.js";
import { Session } from "../../src/auth/session.js";
import { rpc } from "../../src/api/client.js";
import { readAll, request } from "../../src/api/transport.js";
import { introspect } from "../../src/auth/oauth.js";
import { KaggleError } from "../../src/errors.js";

const cfg0 = loadConfig();
const hasCred =
  !!process.env.KAGGLE_LIVE_TEST ||
  !!cfg0.token ||
  fs.existsSync(path.join(kaggleDir(), "credentials.json")) ||
  fs.existsSync(path.join(kaggleDir(), "access_token")) ||
  fs.existsSync(path.join(kaggleDir(), "kaggle.json"));

const cfg = loadConfig({
  downloadDir: fs.mkdtempSync(path.join(os.tmpdir(), "kaggle-mcp-live-")),
  timeoutMs: Number(process.env.KAGGLE_MCP_TIMEOUT_MS ?? 180_000),
});
const session = Session.create(cfg);

before(() => {
  if (!hasCred) {
    console.log("SKIP live tests: no Kaggle credential (set KAGGLE_API_TOKEN or run `kaggle-mcp auth login`)");
    process.exitCode = 0;
  }
});

function skipIfNoCred(): boolean {
  return !hasCred;
}

async function call(service: string, method: string, body: Record<string, unknown> = {}) {
  return rpc(cfg, session, service, method, body, { tolerateErrors: true, retries: 0, timeoutMs: 60_000 });
}

test("live: credential is accepted and identity resolves", async () => {
  if (skipIfNoCred()) return;
  const headers = await session.authHeaders();
  const token = (headers.Authorization ?? "").replace(/^Bearer\s+/i, "");
  assert.ok(headers.Authorization, "some Authorization header must be produced");
  if (!token) return; // legacy basic auth: no introspectable access token
  const who = await introspect(cfg, token);
  assert.equal(who.active, true, `token rejected: ${JSON.stringify(who)}`);
  assert.ok(who.username?.length, "introspection must name the user");
  console.log(`  ✔ signed in as ${who.username} (scope ${who.scope})`);
});

test("live: public list RPCs return data (proves the RPC transport, not REST)", async () => {
  if (skipIfNoCred()) return;
  const cases: Array<[string, string, Record<string, unknown>, string]> = [
    ["datasets.DatasetApiService", "ListDatasets", { group: "DATASET_SELECTION_GROUP_PUBLIC", sortBy: "DATASET_SORT_BY_HOTTEST", pageSize: 3 }, "datasets"],
    ["competitions.CompetitionApiService", "ListCompetitions", { pageSize: 3 }, "competitions"],
    ["kernels.KernelsApiService", "ListKernels", { group: "KERNELS_LIST_VIEW_TYPE_EVERYONE", pageSize: 3 }, "kernels"],
    ["models.ModelApiService", "ListModels", { pageSize: 3 }, "models"],
    ["discussions.DiscussionApiService", "ListForums", {}, "forums"],
  ];
  for (const [service, method, body, key] of cases) {
    const r = await call(service, method, body);
    assert.equal(r.status, 200, `${method} failed: ${JSON.stringify(r.json)}`);
    assert.ok(Array.isArray(r.json?.[key]) && r.json[key].length > 0, `${method} returned no ${key}`);
  }
});

test("live: enum names are honoured on the wire (shorthand would be a silent 400)", async () => {
  if (skipIfNoCred()) return;
  const good = await call("datasets.DatasetApiService", "ListDatasets", {
    group: "DATASET_SELECTION_GROUP_PUBLIC", sortBy: "DATASET_SORT_BY_VOTES", pageSize: 1,
  });
  assert.equal(good.status, 200);
  const bad = await call("datasets.DatasetApiService", "ListDatasets", { group: "not_a_real_group", pageSize: 1 });
  assert.notEqual(bad.status, 200, "Kaggle must reject a bogus enum member");
});

test("live: competition data downloads as real bytes", async () => {
  if (skipIfNoCred()) return;
  const r = await call("competitions.CompetitionApiService", "DownloadDataFile", {
    competitionName: "titanic", fileName: "gender_submission.csv",
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.buffer, "expected bytes");
  const text = r.buffer!.toString("utf8");
  assert.match(text, /PassengerId/, `unexpected payload: ${text.slice(0, 80)}`);
  assert.ok(r.buffer!.length > 1000);
});

test("live: leaderboard + submission limits are readable", async () => {
  if (skipIfNoCred()) return;
  const lb = await call("competitions.CompetitionApiService", "GetLeaderboard", { competitionName: "titanic", pageSize: 5 });
  assert.equal(lb.status, 200);
  assert.ok(lb.json?.submissions?.length > 0, "titanic must have a leaderboard");
  const limits = await call("competitions.CompetitionApiService", "GetSubmissionLimits", { competitionName: "titanic" });
  assert.equal(limits.status, 200);
  assert.ok(typeof limits.json?.numAllowedNow === "number");
});

test("live: compute quota is account-specific (proves the token identity is real)", async () => {
  if (skipIfNoCred()) return;
  const q = await call("kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {});
  assert.equal(q.status, 200);
  assert.ok(q.json?.gpuQuota, `expected gpuQuota, got ${JSON.stringify(q.json)?.slice(0, 160)}`);
  assert.match(String(q.json.quotaRefreshTime), /^\d{4}-\d{2}-\d{2}/);
});

test("live: search returns cross-object documents", async () => {
  if (skipIfNoCred()) return;
  const r = await call("search.SearchApiService", "ListEntities", { filters: { query: "titanic" }, pageSize: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json?.documents?.length > 0);
});

test("live: when a grant is refused the error names the permission (agent-actionable)", async () => {
  if (skipIfNoCred()) return;
  const r = await call("datasets.DatasetApiService", "ListDatasetFiles", {
    ownerSlug: "kaggle", datasetSlug: "titanic", pageSize: 5,
  });
  if (r.status === 200) {
    console.log("  ✔ this credential can read dataset contents (datasets.get granted)");
    assert.ok(Array.isArray(r.json?.datasetFiles ?? r.json?.files ?? []));
    return;
  }
  assert.equal(r.status, 403, `expected 200 or 403, got ${r.status}: ${JSON.stringify(r.json)}`);
  const err = (r.json as { error?: { permission?: string; hint?: string; error?: string } }).error ?? {};
  assert.equal(err.permission, "datasets.get", `Kaggle's grant name must be surfaced, got: ${JSON.stringify(err)}`);
  assert.match(err.hint ?? "", /auth login|OAuth/i, "the hint must tell the user how to get the grant");
  console.log(`  ✔ datasets.get is denied for this credential, and the error says so: ${err.error}`);
});

test("live: an unsupported RPC is reported as a routing problem, not a crash", async () => {
  if (skipIfNoCred()) return;
  const r = await call("nope.NopeService", "Nope", {});
  assert.equal(r.status, 404);
});

test("live: OAuth discovery advertises the endpoints the server relies on", async () => {
  // Uses the shared transport on purpose: undici's fixed 10s connect timeout cannot survive
  // a slow TLS handshake, which is exactly what breaks Kaggle calls on VPNs.
  const res = await request({
    method: "GET",
    url: `${cfg.webBase}/.well-known/oauth-authorization-server`,
    headers: { Accept: "application/json", "User-Agent": "kaggle-mcp-test" },
    connectTimeoutMs: 30_000,
    timeoutMs: 60_000,
  });
  assert.equal(res.statusCode, 200);
  const j = JSON.parse((await readAll(res)).toString("utf8")) as Record<string, unknown>;
  assert.equal(j.authorization_endpoint, "https://www.kaggle.com/api/v1/oauth2/authorize");
  assert.equal(j.token_endpoint, "https://www.kaggle.com/api/v1/oauth2/token");
  assert.ok(j.registration_endpoint, "dynamic client registration must be advertised for OAuth login to work");
  assert.deepEqual(j.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(j.scopes_supported, ["resources.admin:*"]);
});
