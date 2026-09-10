/**
 * Kaggle error normalisation.
 *
 * Kaggle answers failures in three different shapes depending on which edge handled them:
 *   - RPC (api.kaggle.com):        {"error":{"code":403,"message":"Permission 'datasets.get' was denied","status":"PERMISSION_DENIED"}}
 *   - legacy REST (www/api/v1):    {"code":401,"message":"Unauthenticated"}
 *   - unmatched route:             HTTP 404 + the Kaggle SPA HTML (looks like "not found" but means wrong path)
 * All are mapped to one KaggleError with an actionable hint, so callers never see a raw stack.
 */

export interface KaggleErrorInit {
  status: number | string;
  message: string;
  rpc?: string;
  permission?: string;
  body?: string;
  hint?: string;
}

/** Hints derived from measured Kaggle behaviour (see docs/permission-matrix.md). */
const PERMISSION_HINTS: Record<string, string> = {
  "datasets.get":
    "This credential is not granted dataset read (get/list files/status/download/metadata). Kaggle scopes that grant per token: try `kaggle-mcp auth login` for a full OAuth2 consent, or a Legacy API key (kaggle.json username+key). `kaggle_datasets_list` and `kaggle_permissions` still work.",
  "datasets.delete":
    "Deleting datasets is not granted to this token. Use `kaggle-mcp auth login` (full OAuth consent) or delete it in the web UI.",
  "kernels.get":
    "Notebook source read is not granted to this token. Use `kaggle_kernels_list` (works) or re-login with `kaggle-mcp auth login`.",
  "competitions.getPrivate":
    "Private competition settings are host-only. If you are the host, check the credential's user; otherwise this is expected.",
  "models.get":
    "Model read needs a credential granted for models. Try `kaggle-models-list`-style public listing or re-login.",
  "oauthClients.use":
    "The OAuth client id is unknown to Kaggle. Register one first: POST /api/v1/oauth2/register (done automatically by `kaggle-mcp auth login`), or pass an existing --client-id.",
};

const STATUS_HINTS: Record<string, string> = {
  "401":
    "Credential rejected or expired. Kaggle access tokens (KGAT_) live ~3h; run `kaggle-mcp auth refresh` (needs a refresh token) or `kaggle-mcp auth login`.",
  "400":
    "Kaggle rejected the request body. Field names are camelCase and must exist on that RPC — read the kaggle://catalog/rpc resource for the exact fields, or use kaggle_rpc.",
  "404":
    "Route not found: a wrong service/method name on the RPC host (unknown paths return Kaggle's SPA HTML), or an object that is private/absent on the legacy REST host. Confirm names against the kaggle://catalog/rpc resource.",
  "429": "Rate limited by Kaggle. Back off and retry; downloads of large files should use `kaggle_*_download` with a generous timeout.",
  "500": "Kaggle internal error. Often an incomplete request body (e.g. search filters). Retry with more fields set.",
};

export class KaggleError extends Error {
  readonly status: number | string;
  rpc?: string;
  readonly permission?: string;
  readonly body?: string;
  readonly hint?: string;

  constructor(init: KaggleErrorInit) {
    super(init.message);
    this.name = "KaggleError";
    this.status = init.status;
    this.rpc = init.rpc;
    this.permission = init.permission;
    this.body = init.body;
    this.hint = init.hint
      ?? (init.permission ? PERMISSION_HINTS[init.permission] : undefined)
      ?? OAUTH_MESSAGE_HINTS.find(([re]) => re.test(init.message))?.[1]
      ?? STATUS_HINTS[String(init.status)];
  }

  toJSON() {
    return {
      error: this.message,
      status: this.status,
      rpc: this.rpc,
      permission: this.permission,
      hint: this.hint,
    };
  }
}

const PERMISSION_RE = /Permission '([^']+)' was denied/i;

/**
 * Kaggle speaks three error dialects depending on which edge answered. All must decode to
 * {message, permission} or callers see "HTTP 400" with no explanation:
 *   {"error":{"code":403,"message":"Permission 'datasets.get' was denied","status":"..."}}  RPC host
 *   {"error":"invalid_grant","error_description":"OAuth flow not completed"}                OAuth/RFC 6749
 *   {"code":401,"message":"Unauthenticated"}                                                legacy REST
 */
export function parseKaggleErrorBody(trimmed: string): { message?: string; oauthError?: string; permission?: string } {
  try {
    const j = JSON.parse(trimmed) as Record<string, unknown>;
    const err = j.error;
    if (typeof err === "string") {
      // RFC 6749: error is a code, error_description carries the reason.
      const desc = typeof j.error_description === "string" ? j.error_description : undefined;
      return { message: desc ? `${err}: ${desc}` : err, oauthError: err };
    }
    const inner = (err && typeof err === "object" ? err : j) as Record<string, unknown>;
    const message = typeof inner.message === "string" ? inner.message : typeof inner.detail === "string" ? inner.detail : undefined;
    const m = message?.match(PERMISSION_RE);
    return { message, permission: m?.[1] };
  } catch {
    return {};
  }
}

/** Kaggle's measured OAuth error vocabulary -> the instruction that actually resolves it. */
const OAUTH_MESSAGE_HINTS: Array<[RegExp, string]> = [
  [/OAuth flow not completed/i,
    "No human finished the consent step. Open the printed URL, sign in with Google, and copy the code Kaggle shows; then run `kaggle-mcp auth login --code <CODE>`. A code obtained without signing in is refused by design."],
  [/RefreshToken too small|Invalid refresh token/i,
    "The refresh token is missing or was revoked. Run `kaggle-mcp auth login` again; a KGAT_ token from kaggle.com/settings/api can never be refreshed."],
  [/invalid_grant/i,
    "The authorization code was already used, expired, or the redirect_uri/verifier did not match the one that started the flow. Restart with `kaggle-mcp auth login`."],
];

/** Parse a Kaggle failure body (any of the three dialects, or SPA HTML) into a KaggleError. */
export function kaggleErrorFrom(status: number | string, raw: string, rpc?: string): KaggleError {
  let message = `HTTP ${status}`;
  let permission: string | undefined;
  const trimmed = (raw ?? "").trim();

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = parseKaggleErrorBody(trimmed);
    if (parsed.message) message = parsed.message;
    permission = parsed.permission;
    if (!parsed.message) message = `${message} ${trimmed.slice(0, 160)}`.trim();
  } else if (/<html|<!DOCTYPE/i.test(trimmed)) {
    message = `HTTP ${status} — Kaggle returned HTML, so this is not an API route (check the RPC service/method name).`;
  } else if (trimmed) {
    message = trimmed.slice(0, 300);
  }

  return new KaggleError({ status, message, rpc, permission, body: trimmed.slice(0, 2000) });
}

/** Detect Kaggle's in-band error style: HTTP 200 + {"code":4xx,"message":...} (legacy REST). */
export function kaggleInBandError(json: unknown): KaggleError | undefined {
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const j = json as Record<string, unknown>;
    const code = typeof j.code === "number" ? j.code : undefined;
    if (code !== undefined && code >= 400 && typeof j.message === "string") {
      return kaggleErrorFrom(code, JSON.stringify(j));
    }
    const err = j.error as Record<string, unknown> | undefined;
    if (err && typeof err === "object" && typeof err.message === "string") {
      return kaggleErrorFrom(typeof err.code === "number" ? err.code : 400, JSON.stringify(j));
    }
  }
  return undefined;
}
