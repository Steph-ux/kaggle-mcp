# Permission model measured on Kaggle (2026-09)

Everything below was produced by live calls against `api.kaggle.com` and `www.kaggle.com`,
cross-checked against the official `kaggle` CLI 2.2.4 + `kagglesdk` 0.1.37. Reproduce with
`kaggle-mcp auth permissions` or `npm run test:live`.

## 1. The scope is maximal; the grants are not

```
POST /v1/security.OAuthService/IntrospectToken {"token":"KGAT_…"}
→ {"active":true,"username":"…","userId":…,"scope":"resources.admin:*"}
```

`resources.admin:*` is the widest scope Kaggle's discovery document advertises
(`scopes_supported: ["resources.admin:*"]`). Yet:

| RPC | Result with a settings-page `KGAT_` token |
|---|---|
| `datasets.DatasetApiService/ListDatasets` | 200 |
| `datasets.DatasetApiService/GetDataset` | **403 `datasets.get`** |
| `.../ListDatasetFiles`, `GetDatasetStatus`, `GetDatasetMetadata`, `GetDatasetFilesSummary`, `ListTreeDatasetFiles`, `DownloadDataset` | **403 `datasets.get`** |
| `datasets.DatasetApiService/DeleteDataset` | **403 `datasets.delete`** |
| `kernels.KernelsApiService/GetKernel` | **403** (`kernels.get`, or `users.get` for other users) |
| `kernels.KernelsApiService/ListKernels`, `GetAcceleratorQuotaStatistics` | 200 |
| `competitions.CompetitionApiService/*` incl. `ListDataFiles`, `GetLeaderboard`, `DownloadDataFile(s)`, `GetSubmissionLimits`, `StartSubmissionUpload` | 200 |
| `models.ModelApiService/ListModels`, `GetModel` | 200 |
| `discussions.DiscussionApiService/ListForums`, `ListTopics`, `GetTopic`, `ListComments` | 200 |
| `blobs.BlobApiService/StartBlobUpload` | 200 |
| `datasets.DatasetApiService/CreateDataset` | 200 **HTTP-level**, body says `"Please upload at least one file"` (auth passed, business rule hit) |
| `users.GroupApiService/ListSynchronizedGroupMemberships` | 403 `synchronizedGroups.get` |

Conclusion: **authorisation is per permission name, per token kind** — not per scope string.

## 2. It is not a client bug

With the same token, the official CLI fails identically:

```
$ kaggle datasets files kaggle/world-bank-country-indicators
403 Client Error: Forbidden for url:
  https://api.kaggle.com/v1/datasets.DatasetApiService/ListDatasetFiles
```

so any implementation — CLI, SDK, this MCP — meets the same wall. The `www.kaggle.com/api/v1`
legacy REST subset is more permissive for *some* endpoints (e.g. `competitions/list` returns 200 with a
bearer but 401 with a legacy key), which is why the server supports both hosts.

## 3. OAuth2 login: what it fixes, and what it does not

Kaggle's OAuth2 provider (discovery at `/.well-known/oauth-authorization-server`):

```
authorization_endpoint  /api/v1/oauth2/authorize
token_endpoint        /api/v1/oauth2/token
registration_endpoint  /api/v1/oauth2/register     ← RFC 7591, self-service, no approval needed
grant_types            authorization_code, refresh_token
code_challenge_methods S256
scopes                 resources.admin:*
```

- Registering `{"clientName":"kaggle-mcp","redirectUris":["http://localhost:PORT/callback"],
  "tokenEndpointAuthMethod":"none","scope":"resources.admin:*","codeChallengeMethod":["S256"]}`
  returns a usable `client_id`.
- An **unregistered** client id is refused at `/authorize`:
  `403 Permission 'oauthClients.use' was denied` — the check is real, so registration matters.
- `/authorize` for a registered client answers `302` with a `code`, but exchanging a code that no
  human authorised returns:

  ```
  400 {"error":"invalid_grant","error_description":"OAuth flow not completed"}
  ```

  i.e. **the consent step cannot be automated** — which is the point of OAuth. Sign in with Google
  in a browser, then the same exchange succeeds and yields `KGAT_…` **plus a `KGRT_…` refresh token**.

## 4. What `datasets.get` is NOT (falsified by experiment, 2026-09-10)

After a **real** OAuth2 login (Google consent, `clientId: "kaggle-mcp"`, refresh token stored,
session renewable) `datasets.get` is still denied. Two plausible explanations were tested and
both are wrong:

| Hypothesis | Test | Result |
|---|---|---|
| "the settings-page token kind lacks the grant; OAuth would unlock it" | full authorization-code + PKCE login, verified by `IntrospectToken.clientId` | **falsified** — still `403 datasets.get` |
| "per-dataset licence agreement not accepted" | `GetDataset` on 10 datasets spanning CC0, ODbL, CC BY-NC-SA, CC BY 4.0, Unknown, Other | **falsified** — uniformly 403, no licence variation |
| "broken client / wrong params" | official `kaggle` CLI 2.2.4 on the same account | fails identically → not client-side |

What *is* granted on that account, live: `datasets.list`, `datasets.create`, `blobs.upload`,
all of `competitions.*` (incl. data files + downloads + leaderboard + submission limits),
`models.list/get`, `kernels.list/quota/push`, `discussions.*`, `search.entities`, `iam.get`.
Denied: `datasets.get`, `datasets.delete`, `kernels.get`, `users.get`, `synchronizedGroups.get`.

**Remaining hypothesis, worth testing next**: Kaggle's own OAuth docs distinguish a
*public client* (PKCE, which is what `kaggle-mcp` is) from an **organization client**
(`org:<name>`, authenticated with HTTP Basic using the owner's API key, no PKCE). If read grants
are tied to that distinction, a **Legacy API key** (`kaggle.com/settings/api` → "Create Legacy API
Key" → `kaggle.json`) would carry them — and this server already supports that credential
(`KAGGLE_USERNAME`/`KAGGLE_KEY` or `~/.kaggle/kaggle.json`, checked last). Until that is measured,
`datasets.get` should be described as **account/token-policy, not implementation**.

Reproduce with `kaggle-mcp auth permissions`, or against a legacy key:
`KAGGLE_USERNAME=<h> KAGGLE_KEY=<k> kaggle-mcp auth permissions`.


## 5. Lifetime

Préfixes réels mesurés (utiles pour diagnostiquer) : le token d'accès délivré par
`/oauth2/token` est un blob `CfDJ8…` **et non `KGAT_…`** ; `KGAT_…` est le format de la page
`settings/api` ; le refresh token est `KGRT_…`. Ne te fie donc pas au préfixe `KGAT_` pour
savoir si tu as une session OAuth — regarde `clientId` dans `auth whoami`.

| | settings-page `KGAT_` | OAuth session |
|---|---|---|
| access token | ~3 h | ~3 h |
| refresh | **impossible** (no refresh token exists) | `users.AccountService/GenerateAccessToken {refreshToken, apiVersion:"API_VERSION_V1", expirationDuration:"3h"}` → `{token, expiresIn}`; also accepted: `POST /api/v1/oauth2/token grant_type=refresh_token` |
| where stored | `~/.kaggle/access_token` or env | `~/.kaggle/credentials.json` (same file + shape the official SDK uses, so `kaggle` CLI and this server share one login) |

A bogus refresh token is refused with `401 Invalid refresh token`; a truncated one with
`400 RefreshToken too small: KGRT_x` — both decoded by this server into instructions.

## 6. Download and upload shapes (they bite)

- **Downloads**: `DownloadDataFile` returns the raw file; `DownloadDataFiles` returns a ZIP; several
  RPCs answer **302 to a signed Google Cloud URL**. The signature covers method + content-type, so the
  redirect **must be replayed as a bodyless GET**, and the Kaggle bearer **must not** be forwarded to
  another origin. Replaying the POST yields `SignatureDoesNotMatch` ("Access denied").
- **Uploads** are three steps: `blobs.BlobApiService/StartBlobUpload {type:"DATASET"|"MODEL"|"INBOX"|"COMPETITION_SOLUTION", name, contentType, contentLength, lastModifiedEpochSeconds}`
  → `{token, createUrl}` → `PUT` bytes to `createUrl` → reference the token in
  `CreateDataset` / `CreateDatasetVersion(body.files[])` / `CreateModelInstanceVersion` /
  `CreateSubmission(blobFileTokens[])`.
- **Competition submissions** use `StartSubmissionUpload` (same token/createUrl shape), and
  `GetSubmissionLimits` reports `numAllowedNow` (e.g. 10/day) — check it before burning a submission.
- Enums travel as their **member name** (`DATASET_SELECTION_GROUP_PUBLIC`); the server also accepts
  `public` / `Public` / `sort_by_votes` shorthands and normalises them.
- `search.SearchApiService/ListEntities` needs the query **inside** `filters` — a top-level
  `query` produces an HTTP 500.
