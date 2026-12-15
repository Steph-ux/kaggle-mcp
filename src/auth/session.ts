/**
 * Resolves which credential to use and keeps it alive.
 *
 * Kaggle access tokens (KGAT_) live ~3 hours, so every request goes through
 * `authHeaders()`, which transparently refreshes using the stored refresh token
 * (30 minutes of slack, mirroring kagglesdk's own threshold).
 *
 * Priority (same order the official CLI uses, so a machine with several
 * credential types behaves predictably):
 *   1. KAGGLE_API_TOKEN env / explicit token        -> Bearer
 *   2. ~/.kaggle/credentials.json (OAuth session)   -> Bearer + auto refresh
 *   3. ~/.kaggle/access_token                       -> Bearer
 *   4. KAGGLE_USERNAME+KAGGLE_KEY / kaggle.json     -> HTTP Basic (legacy API key)
 *   5. nothing                                      -> anonymous (a few public reads)
 */
import { DEFAULT_SCOPES, type Config } from "../config.js";
import { KaggleError } from "../errors.js";
import { refreshAccessToken } from "./oauth.js";
import {
  loadCredentials, readAccessTokenFile, readLegacyKey, saveCredentials,
  mirrorAccessTokenFile, expirationFromSeconds, type StoredCredentials,
} from "./store.js";
import {
  configForProfile, getActiveProfileName, loadWebSession, setActiveProfileName,
} from "./profiles.js";

export type AuthKind = "oauth" | "bearer" | "basic" | "anonymous";

export interface SessionStatus {
  kind: AuthKind;
  username: string;
  profile?: string;
  hasWebSession?: boolean;
  scopes: string[];
  clientId?: string;
  accessTokenPresent: boolean;
  refreshTokenPresent: boolean;
  expiresAt?: string;
  expired: boolean;
  source: string;
  /** Set when renewal failed but a last-known token is still being presented. */
  renewalError?: string;
}

const REFRESH_SLACK_MS = 30 * 60 * 1000;

export class Session {
  private refreshInFlight?: Promise<void>;
  /** Why the last renewal failed, so a stale-but-presented token is explainable. */
  private renewalError?: string;
  /** Where `tokenOverride` came from, so `auth status` never misattributes the credential. */
  private tokenSource: "env" | "file" | "argument" = "env";
  private activeProfile: string;

  constructor(
    readonly cfg: Config,
    private creds?: StoredCredentials,
    private tokenOverride?: string,
    private legacyOverride?: { username: string; key: string },
    source?: Session["tokenSource"],
    profileName = "default",
  ) {
    if (source) this.tokenSource = source;
    this.activeProfile = profileName;
  }

  static create(cfg: Config, profileName?: string): Session {
    const active = profileName ?? getActiveProfileName(cfg);
    const pCfg = configForProfile(cfg, active);
    if (cfg.token && active === "default") {
      return new Session(cfg, undefined, cfg.token, { username: cfg.username, key: cfg.key }, "env", active);
    }
    const creds = loadCredentials(pCfg);
    if (creds?.refresh_token) return new Session(cfg, creds, undefined, undefined, undefined, active);
    const file = readAccessTokenFile(pCfg);
    if (file) return new Session(cfg, undefined, file, undefined, "file", active);
    const envKey = active === "default" && cfg.username && cfg.key ? { username: cfg.username, key: cfg.key } : undefined;
    const legacy = envKey ?? readLegacyKey(pCfg);
    if (legacy) return new Session(cfg, undefined, undefined, legacy, undefined, active);
    return new Session(cfg, undefined, undefined, undefined, undefined, active);
  }

  get profile(): string {
    return this.activeProfile;
  }

  /** Active profile's Config (with configDir pointing to the profile folder). */
  activeConfig(): Config {
    return configForProfile(this.cfg, this.activeProfile);
  }

  /** Reloads credentials from disk for the given profile (or current profile). */
  switchProfile(name: string, persist = true): SessionStatus {
    const target = persist ? setActiveProfileName(this.cfg, name) : name;
    const next = Session.create(this.cfg, target);
    this.activeProfile = next.activeProfile;
    this.creds = next.creds;
    this.tokenOverride = next.tokenOverride;
    this.legacyOverride = next.legacyOverride;
    this.tokenSource = next.tokenSource;
    this.renewalError = undefined;
    this.refreshInFlight = undefined;
    return this.status();
  }

  get username(): string {
    const webUser = loadWebSession(this.cfg, this.activeProfile)?.username;
    return this.creds?.username || this.legacyOverride?.username || webUser || "";
  }

  private needsRefresh(): boolean {
    if (!this.creds) return false;
    if (!this.creds.access_token) return true;
    const exp = Date.parse(this.creds.access_token_expiration || "");
    return !Number.isFinite(exp) || exp - Date.now() < REFRESH_SLACK_MS;
  }

  /** True once per call: concurrent tool calls share one refresh. */
  private async ensureFresh(): Promise<void> {
    if (!this.creds || !this.needsRefresh()) return;
    this.refreshInFlight ??= (async () => {
      try {
        const t = await refreshAccessToken(this.cfg, this.creds!.refresh_token);
        this.creds = {
          ...this.creds!,
          access_token: t.access_token,
          refresh_token: t.refresh_token || this.creds!.refresh_token,
          access_token_expiration: expirationFromSeconds(t.expires_in || 10800),
          username: t.username || this.creds!.username,
          user_id: t.user_id ?? this.creds!.user_id,
        };
        this.renewalError = undefined;
        const pCfg = this.activeConfig();
        saveCredentials(pCfg, this.creds);
        mirrorAccessTokenFile(pCfg, this.creds.access_token);
      } catch (e) {
        // Keep an (possibly still valid) token rather than hard-failing on a refresh blip,
        // unless we have nothing to send at all. The reason is recorded and surfaced by
        // status(): a silently-stale token is undiagnosable from inside an agent session.
        this.renewalError = (e as Error).message;
        if (!this.creds?.access_token) throw e;
      } finally {
        this.refreshInFlight = undefined;
      }
    })();
    await this.refreshInFlight;
  }

  async authHeaders(): Promise<Record<string, string>> {
    if (this.creds && !this.tokenOverride) await this.ensureFresh();
    const token = this.tokenOverride ?? this.creds?.access_token;
    if (token) return { Authorization: `Bearer ${token}` };
    if (this.legacyOverride?.key) {
      const basic = Buffer.from(`${this.legacyOverride.username}:${this.legacyOverride.key}`).toString("base64");
      return { Authorization: `Basic ${basic}` };
    }
    return {};
  }

  /** Forces a refresh now (used by `auth refresh` and by the 401 retry path). */
  async forceRefresh(): Promise<SessionStatus> {
    if (!this.creds?.refresh_token) {
      throw new KaggleError({
        status: 400,
        rpc: "auth/refresh",
        message: "No refresh token stored: this credential cannot self-renew.",
        hint: "Only an OAuth login (`kaggle-mcp auth login`) yields a refresh token. A KGAT_ token from kaggle.com/settings/api expires after ~3h — run `kaggle-mcp auth login`, or set a fresh KAGGLE_API_TOKEN.",
      });
    }
    const t = await refreshAccessToken(this.cfg, this.creds.refresh_token);
    this.creds = {
      ...this.creds,
      access_token: t.access_token,
      refresh_token: t.refresh_token || this.creds.refresh_token,
      access_token_expiration: expirationFromSeconds(t.expires_in || 10800),
      username: t.username || this.creds.username,
    };
    const pCfg = this.activeConfig();
    saveCredentials(pCfg, this.creds);
    mirrorAccessTokenFile(pCfg, this.creds.access_token);
    return this.status();
  }

  status(): SessionStatus {
    const creds = this.creds;
    const exp = creds?.access_token_expiration;
    const expired = exp ? Date.parse(exp) < Date.now() : false;
    const web = loadWebSession(this.cfg, this.activeProfile);
    const common = { profile: this.activeProfile, hasWebSession: Boolean(web) };
    if (this.tokenOverride) {
      const origin = this.tokenSource === "file" ? "~/.kaggle/access_token" : "env KAGGLE_API_TOKEN";
      return {
        ...common,
        kind: "bearer", username: creds?.username || web?.username || "", scopes: creds?.scopes ?? [], accessTokenPresent: true,
        refreshTokenPresent: false, expired: false,
        source: this.tokenOverride.startsWith("KGAT_") ? `${origin} (API token)` : origin,
      };
    }
    if (creds?.refresh_token) {
      return {
        ...common,
        kind: "oauth", username: creds.username, scopes: creds.scopes ?? DEFAULT_SCOPES,
        clientId: creds.client_id, accessTokenPresent: !!creds.access_token, refreshTokenPresent: true,
        expiresAt: exp, expired, renewalError: this.renewalError,
        source: this.activeProfile === "default" ? "~/.kaggle/credentials.json (OAuth2 login)" : `~/.kaggle/profiles/${this.activeProfile}/credentials.json (OAuth2 login)`,
      };
    }
    if (this.legacyOverride?.key) {
      return {
        ...common,
        kind: "basic", username: this.legacyOverride.username, scopes: [], accessTokenPresent: false,
        refreshTokenPresent: false, expired: false, source: "legacy API key (kaggle.json / env)",
      };
    }
    return {
      ...common,
      kind: "anonymous", username: web?.username ?? "", scopes: [], accessTokenPresent: false, refreshTokenPresent: false,
      expired: false, source: web ? `web-session (${this.activeProfile})` : "none",
    };
  }
}
