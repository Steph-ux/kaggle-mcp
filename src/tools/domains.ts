/**
 * Grouped tool surface: 10 domain tools instead of 150 flat ones.
 *
 * Motivation is agent context: 150 generated schemas are ~50 KB of prompt for a task that
 * usually needs five of them. Grouping keeps *capability* identical — every one of Kaggle's
 * 143 RPC methods and every multi-step flow is still reachable — by moving the schema from
 * JSON Schema into a server-side validator built from the same generated catalog.
 *
 * That also fixes a real weakness of the flat mode: unknown fields were forwarded to Kaggle
 * silently. Here an unknown parameter, a wrong field type or a bogus enum member is rejected
 * locally with the accepted values listed, which the agent can act on immediately.
 *
 * Call shape:
 *   { action: "list", params: { pageSize: 20 } }
 * Flattened arguments are accepted too ({ action: "list", pageSize: 20 }) because agents
 * reliably do that and a confusing rejection would be a worse outcome than being forgiving.
 */
import { z, type ZodRawShape } from "zod";
import { ENUM_VALUES, RPC_CATALOG, type RpcField } from "../api/generated/catalog.js";
import { TOOL_META } from "./meta.js";
import { KaggleError } from "../errors.js";
import { normaliseEnumValue } from "./registry.js";
import { buildTools, type BuiltTool } from "./registry.js";
import { CUSTOM_TOOLS, type CustomTool } from "./custom.js";

export interface ActionSpec {
  action: string;
  /** RPC key (`service/Method`) for generated actions. */
  rpc?: string;
  /** Handler name in CUSTOM_TOOLS for orchestration actions. */
  custom?: string;
  description: string;
  /** Field metadata, used for `describe` and for RPC parameter validation. */
  fields: RpcField[];
  required: string[];
  binary: boolean;
  destructive: boolean;
  readOnly: boolean;
  /** Real zod schema for orchestration actions (validated with it, not re-derived). */
  inputShape?: ZodRawShape;
}

export interface DomainToolDef {
  name: string;
  title: string;
  description: string;
  shape: ZodRawShape;
  actions: ActionSpec[];
  annotations: { title: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
}

/** Which service prefix belongs to which domain tool, and what it is called. */
const DOMAINS: Array<{ tool: string; title: string; blurb: string; services: string[]; customPrefixes?: string[] }> = [
  {
    tool: "kaggle_datasets", title: "Kaggle Datasets",
    blurb: "Search, inspect, download, create, version and delete Kaggle datasets.",
    services: ["datasets.DatasetApiService"], customPrefixes: ["kaggle_datasets_"],
  },
  {
    tool: "kaggle_competitions", title: "Kaggle Competitions",
    blurb: "Competitions: info, data files, downloads, leaderboard, submissions (incl. submitting a prediction file), pages, hosts, topics, hackathons.",
    services: ["competitions.CompetitionApiService", "competitions.HackathonApiService", "competitions.HackathonService"],
    customPrefixes: ["kaggle_competitions_"],
  },
  {
    tool: "kaggle_kernels", title: "Kaggle Notebooks",
    blurb: "Notebooks: search, read source, push code, run sessions, fetch outputs, GPU/TPU quota.",
    services: ["kernels.KernelsApiService"], customPrefixes: ["kaggle_kernels_"],
  },
  {
    tool: "kaggle_models", title: "Kaggle Models",
    blurb: "Models and instances: search, read, list versions and files, download, create, update, delete, upload weights, proxy tokens, metrics.",
    services: ["models.ModelApiService", "models.ModelProxyApiService", "models.ModelService"],
    customPrefixes: ["kaggle_models_"],
  },
  {
    tool: "kaggle_discussions", title: "Kaggle Discussions",
    blurb: "Forums, topics and comments, incl. topic lists attached to a dataset / notebook / model / benchmark.",
    services: ["discussions.DiscussionApiService", "discussions.WriteUpsApiService"], customPrefixes: [],
  },
  {
    tool: "kaggle_search", title: "Kaggle Search",
    blurb: "Cross-object search (datasets, notebooks, competitions, models, users, discussions).",
    services: ["search.SearchApiService"], customPrefixes: ["kaggle_search_"],
  },
  {
    tool: "kaggle_auth", title: "Kaggle Auth & Diagnosis",
    blurb: "OAuth2 (PKCE + Google) login, token refresh, logout/revoke, identity, and the live permission matrix.",
    services: ["security.OAuthService"], customPrefixes: ["kaggle_auth_"],
    // plus kaggle_whoami / kaggle_capabilities / kaggle_discover / kaggle_quota handled below
  },
  {
    tool: "kaggle_platform", title: "Kaggle Account & Platform",
    blurb: "Account-level plumbing: groups and memberships, IAM sharing policies, blob upload slots, long-running operations.",
    services: ["users.AccountService", "users.GroupApiService", "security.IamService", "blobs.BlobApiService", "common.OperationsService", "admin.InboxFileService", "education.EducationApiService"],
    customPrefixes: [],
  },
  {
    tool: "kaggle_agentarena", title: "Kaggle Agents & Benchmarks",
    blurb: "Agent Arena: agents, harnesses, benchmark tasks, runs, leaderboards, model-version configs.",
    services: ["agents.AgentsApiService", "agents.AgentExamService", "benchmarks.BenchmarksApiService", "benchmarks.BenchmarkTasksApiService"],
    customPrefixes: [],
  },
];

/** Custom tools that are not a `<domain>_*` name but still belong to a domain tool. */
const CUSTOM_HOME: Record<string, string> = {
  kaggle_whoami: "kaggle_auth",
  kaggle_capabilities: "kaggle_auth",
  kaggle_discover: "kaggle_auth",
  kaggle_quota: "kaggle_kernels",
  kaggle_datasets_download: "kaggle_datasets",
  kaggle_datasets_upload: "kaggle_datasets",
  kaggle_competitions_submit_file: "kaggle_competitions",
  kaggle_models_upload: "kaggle_models",
  kaggle_kernels_push_file: "kaggle_kernels",
  kaggle_kernels_pull_source: "kaggle_kernels",
  kaggle_search_entities: "kaggle_search",
};

function snake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

/**
 * Friendly action name for a generated tool: the curated short name minus its domain prefix,
 * so `kaggle_datasets_list_tree_dataset_files` becomes `list_tree_dataset_files`.
 */
function actionNameFor(t: BuiltTool, domainTool: string): string {
  const prefix = `kaggle_${domainTool.replace("kaggle_", "")}_`;
  if (t.name.startsWith(prefix)) return t.name.slice(prefix.length);
  const alias = t.rpc.split(".")[0];
  const p2 = `kaggle_${alias}_`;
  if (t.name.startsWith(p2)) return t.name.slice(p2.length);
  return snake(t.method);
}

function firstSentence(d: string): string {
  const i = d.indexOf(". ");
  return (i > 0 && i < 160 ? d.slice(0, i + 1) : d).replace(/\s+/g, " ").trim();
}

/** Validate + normalise `params` for one RPC action. Returns the body to send, or throws with the accepted values. */
export function checkActionParams(spec: ActionSpec, params: Record<string, unknown>, rpc: string): Record<string, unknown> {
  const errors: string[] = [];
  const out: Record<string, unknown> = {};
  const byName = new Map(spec.fields.map((f) => [f.name, f]));

  for (const req of spec.required) {
    const v = params[req];
    if (v === undefined || v === null || v === "") errors.push(`missing required "${req}"`);
  }

  const ALWAYS_LOCAL = new Set(["action", "params", "timeoutSeconds", "maxBytes"]);
  const FILE_KEYS = new Set(["downloadDir", "destination"]);
  for (const [k, v] of Object.entries(params)) {
    if (ALWAYS_LOCAL.has(k)) {
      out[k] = v; // plumbing for this server (how long to wait), never sent to Kaggle
      continue;
    }
    if (FILE_KEYS.has(k)) {
      if (!spec.binary) {
        errors.push(`"${k}" only applies to actions that return a file (this one returns JSON)`);
        continue;
      }
      out[k] = v;
      continue;
    }
    const f = byName.get(k);
    if (!f) {
      const accepted = [...spec.fields.map((x) => x.name), ...(spec.binary ? ["downloadDir", "destination"] : []), "timeoutSeconds"];
      errors.push(`unknown parameter "${k}" (accepted: ${accepted.join(", ") || "none"})`);
      continue;
    }
    if (v === undefined || v === null) continue;
    const t = f.type;
    if (t === "string") {
      if (typeof v !== "string") errors.push(`"${k}" must be a string`);
      else out[k] = v;
    } else if (t === "number") {
      if (typeof v !== "number" || !Number.isFinite(v)) errors.push(`"${k}" must be a number`);
      else out[k] = v;
    } else if (t === "boolean") {
      if (typeof v !== "boolean") errors.push(`"${k}" must be true or false`);
      else out[k] = v;
    } else if (t.startsWith("array<")) {
      if (!Array.isArray(v)) errors.push(`"${k}" must be an array`);
      else out[k] = v;
    } else if (t.startsWith("enum:")) {
      const allowed = ENUM_VALUES[t.slice(5)];
      if (typeof v !== "string") errors.push(`"${k}" must be one of: ${(allowed ?? []).join(" | ")}`);
      else if (!allowed) out[k] = v;
      else {
        const n = normaliseEnumValue(allowed)(v);
        if (!allowed.includes(n as string)) {
          errors.push(`"${k}": "${v}" is not a valid ${t.slice(5)}. Allowed: ${allowed.join(" | ")}`);
        } else out[k] = n;
      }
    } else {
      // object / json: forwarded as-is; Kaggle validates the shape.
      out[k] = v;
    }
  }

  if (errors.length) {
    const paramDoc = spec.fields.length
      ? spec.fields.map((x) => `${x.name}:${x.type}${spec.required.includes(x.name) ? " (required)" : ""}`).join(", ")
      : "none — this action takes no parameters";
    throw new KaggleError({
      status: 400,
      rpc,
      message: errors.join("; "),
      hint: `Parameters for "${rpc}": ${paramDoc}. Full contract (incl. every enum value): kaggle_advanced { "action": "describe", "params": { "rpc": "${spec.rpc ?? spec.custom ?? rpc}" } }.`,
    });
  }
  return out;
}

/** Build the ≤10 grouped tools from the same metadata the flat mode uses. */
export function buildDomainTools(flat: BuiltTool[], allowedDomains?: Set<string>): DomainToolDef[] {
  const customByName = new Map(CUSTOM_TOOLS.map((c) => [c.name, c]));
  void customByName;
  const domains: DomainToolDef[] = [];

  for (const d of DOMAINS) {
    // Keep the toolset filter consistent across modes: in `full` it drops tools, so here it
    // must drop the whole domain tool rather than leave it behind with 2 stray actions.
    // Auth is exempt — without login/permissions the server is unusable in any scope.
    if (allowedDomains && allowedDomains.size && d.tool !== "kaggle_auth") {
      const segments = new Set(d.services.map((s) => s.split(".")[0].toLowerCase()));
      if (![...segments].some((s) => allowedDomains.has(s))) continue;
    }
    const actions: ActionSpec[] = [];
    const used = new Set<string>();
    const add = (a: ActionSpec) => {
      let name = a.action;
      let i = 2;
      while (used.has(name)) name = `${a.action}_${i++}`; // never lose an action to a name clash
      a.action = name;
      used.add(name);
      actions.push(a);
    };

    for (const t of flat) {
      if (!d.services.includes(t.service)) continue;
      add({
        action: actionNameFor(t, d.tool),
        rpc: t.rpc,
        description: firstSentence(t.description),
        fields: t.fields,
        required: t.required,
        binary: t.binary,
        destructive: !!t.annotations.destructiveHint,
        readOnly: !!t.annotations.readOnlyHint,
      });
    }

    // Orchestration (multi-step) actions, named without the redundant domain prefix.
    const prefixes = [...(d.customPrefixes ?? []), ...(d.tool === "kaggle_auth" ? ["kaggle_auth_"] : [])];
    for (const c of CUSTOM_TOOLS) {
      const home = CUSTOM_HOME[c.name];
      const owned = home === d.tool || prefixes.some((p) => c.name.startsWith(p) && home === undefined);
      if (!owned) continue;
      const prefix = `kaggle_${d.tool.replace("kaggle_", "")}_`;
      const action = c.name.startsWith(prefix) ? c.name.slice(prefix.length) : c.name.replace(/^kaggle_/, "");
      add({
        action,
        custom: c.name,
        description: firstSentence(c.description),
        fields: Object.entries(c.inputSchema).map(([name, s]) => ({
          name,
          type: zodToCatalogType(s as z.ZodTypeAny),
          optional: (s as z.ZodTypeAny).isOptional(),
        })),
        required: Object.entries(c.inputSchema).filter(([, s]) => !(s as z.ZodTypeAny).isOptional()).map(([n]) => n),
        binary: false,
        destructive: !!c.annotations.destructiveHint,
        readOnly: !!c.annotations.readOnlyHint,
        inputShape: c.inputSchema,
      });
    }

    if (!actions.length) continue;
    actions.sort((a, b) => a.action.localeCompare(b.action));

    const lines = actions.map((a) => `  ${a.action} — ${a.description}${a.destructive ? " [DESTRUCTIVE]" : ""}`);
    const description = [
      `${d.blurb}`,
      ``,
      `Choose "action", put that action's fields in "params" (flattened args also work).`,
      `Actions (${actions.length}):`,
      ...lines,
      `Any Kaggle method missing here is reachable through kaggle_advanced (raw rpc / describe).`,
    ].join("\n");

    domains.push({
      name: d.tool,
      title: d.title,
      description,
      shape: {
        action: z.enum(actions.map((a) => a.action) as [string, ...string[]]).describe(`Required operation. ${actions.length} actions; see the tool description.`),
        params: z.record(z.unknown()).optional().describe("Arguments for this action, per its parameter list in the description."),
      },
      actions,
      annotations: {
        title: d.title,
        readOnlyHint: actions.every((a) => a.readOnly),
        destructiveHint: actions.some((a) => a.destructive),
        idempotentHint: actions.every((a) => a.readOnly),
        openWorldHint: true,
      },
    });
  }

  return domains;
}

function zodToCatalogType(s: z.ZodTypeAny): RpcField["type"] {
  const unwrapped = ((x: z.ZodTypeAny): z.ZodTypeAny => {
    let cur = x;
    for (;;) {
      const def = (cur as unknown as { _def?: { innerType?: z.ZodTypeAny; type?: string } })._def;
      if (def?.innerType) { cur = def.innerType; continue; }
      if (def?.type === "optional" || def?.type === "nullable") { cur = (cur as unknown as { unwrap?: () => z.ZodTypeAny }).unwrap?.() ?? cur; continue; }
      break;
    }
    return cur;
  })(s);
  const typeName = (unwrapped as unknown as { _def?: { typeName?: string } })._def?.typeName ?? "";
  switch (typeName) {
    case "ZodNumber": return "number";
    case "ZodBoolean": return "boolean";
    case "ZodArray": return "array<string>";
    case "ZodObject": case "ZodUnion": case "ZodRecord": return "object";
    default: return "string";
  }
}

/** Every RPC method and every custom tool must land in exactly one domain (losslessness check). */
export function coverageReport(flat: BuiltTool[]): { covered: string[]; missing: string[]; duplicated: string[] } {
  const domains = buildDomainTools(flat);
  const seen = new Map<string, Set<string>>();
  for (const d of domains) for (const a of d.actions) {
    const key = a.rpc ?? a.custom!;
    const set = seen.get(key) ?? new Set<string>();
    set.add(d.name);
    seen.set(key, set);
  }
  // kaggle_rpc became kaggle_advanced (which reaches every method, hidden ones included).
  if (seen.has("kaggle_advanced") === false) seen.set("kaggle_rpc", new Set(["kaggle_advanced"]));
  const all = [...Object.keys(RPC_CATALOG), ...CUSTOM_TOOLS.map((c) => c.name)];
  const missing = all.filter((k) => !seen.has(k));
  const duplicated = [...seen.entries()].filter(([, tools]) => tools.size > 1).map(([k, tools]) => `${k}: ${[...tools].join(" + ")}`);
  return { covered: [...seen.keys()], missing, duplicated };
}

/** RPCs deliberately not exposed as actions (deprecated/internal). Still reachable via kaggle_advanced. */
export function hiddenRpcKeys(): string[] {
  return Object.keys(RPC_CATALOG).filter((k) => TOOL_META[k]?.hide);
}
