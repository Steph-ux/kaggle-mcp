/**
 * Builds MCP tool definitions from the generated Kaggle RPC catalog.
 *
 * One catalog entry -> one tool:
 *   - name: curated short name when meta provides one, else `kaggle_<domain>_<method_snake>`
 *   - inputSchema: zod object derived from the *real* request fields (camelCase, enum-typed)
 *   - annotations: readOnly / destructive / idempotent hints so clients can gate confirmations
 *
 * Nothing here is hand-maintained except the judgement in meta.ts: if Kaggle adds a field,
 * `npm run codegen` picks it up and the tool follows.
 */
import { z, type ZodRawShape, type ZodTypeAny } from "zod";
import { ENUM_VALUES, RPC_CATALOG, type FieldType, type RpcField, type RpcMethod } from "../api/generated/catalog.js";
import { autoToolName, DESTRUCTIVE_PREFIXES, READ_PREFIXES, TOOL_META, type ToolMeta } from "./meta.js";

export interface BuiltTool {
  name: string;
  description: string;
  rpc: string;
  service: string;
  method: string;
  domain: string;
  shape: ZodRawShape;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  meta: ToolMeta;
  binary: boolean;
  required: string[];
  fields: RpcField[];
}

/** Field-level documentation: what agents get in the tool schema. */
const GROUPS: Record<string, string[]> = {
  /** Everything Kaggle exposes through the SDK: the default, because "full MCP" is the point. */
  all: Object.keys(RPC_CATALOG).map((rpc) => rpc.split(".")[0].toLowerCase()).filter((v, i, a) => a.indexOf(v) === i),
  core: ["datasets", "competitions", "kernels", "models", "discussions", "search", "blobs", "security", "users"],
  auth: ["security", "users"],
  agentarena: ["agents", "benchmarks"],
};

/** KAGGLE_MCP_TOOLSETS=core (or `all`, or a bare domain like `competitions`). */
export function domainsForToolsets(toolsets: string): string[] {
  const set = new Set<string>();
  for (const raw of (toolsets || "all").split(/[,\s]+/).filter(Boolean)) {
    const g = GROUPS[raw.toLowerCase()];
    if (g) g.forEach((d) => set.add(d));
    else set.add(raw.toLowerCase());
  }
  return [...set];
}

/** Field-level documentation: what agents get in the tool schema. */
const FIELD_DOCS: Record<string, string> = {
  ownerSlug: "Owner user or organisation slug (e.g. `kaggle`).",
  datasetSlug: "Dataset slug, the last URL segment of kaggle.com/datasets/<owner>/<slug>.",
  competitionName: "Competition slug, the last URL segment of kaggle.com/competitions/<slug>.",
  competitionRef: "Competition reference: `titanic` or the full URL.",
  userName: "Notebook owner slug (user or organisation).",
  kernelSlug: "Notebook slug, the last URL segment of kaggle.com/code/<owner>/<slug>.",
  versionNumber: "Numeric version of the resource; omit for the latest.",
  versionLabel: "Version label such as `latest` or `1`.",
  pageToken: "Opaque token from a previous response's nextPageToken.",
  pageSize: "Results per page (Kaggle caps most list endpoints around 100).",
  page: "1-based page number (legacy endpoints).",
  skip: "Number of results to skip.",
  search: "Free-text search query.",
  query: "Free-text search query.",
  isPrivate: "true keeps the resource private to owner/collaborators.",
  blobFileTokens: "Blob token(s) from a preceding upload step (StartBlobUpload / StartSubmissionUpload).",
  text: "Notebook source: JSON notebook payload, or script text.",
  language: "Notebook language: python, r, scala, rmarkdown.",
  kernelType: "`script` or `notebook`.",
  contentLength: "Exact file size in bytes.",
  lastModifiedEpochSeconds: "File modification time, seconds since the epoch.",
  slug: "`owner/slug` of the resource, e.g. `me/my-dataset`.",
  title: "Display title.",
  subtitle: "One-line summary shown in listings.",
  description: "Markdown body.",
  licenseName: "Kaggle licence id, e.g. CC0-4.0, CC-BY-4.0, ODL.",
  files: "Files to attach: [{ token }] where token comes from an upload step.",
  directories: "Directory tree metadata for uploads with subfolders.",
  categoryIds: "Category/keyword ids for the resource.",
  framework: "Model framework enum, e.g. MODEL_FRAMEWORK_PY_TORCH.",
  instanceSlug: "Model instance slug.",
  modelSlug: "Model slug.",
  fileName: "File name inside the dataset/competition.",
  raw: "Return raw (non-normalised) file bytes.",
  sortBy: "Sort order enum for that endpoint.",
  group: "Result-set selector enum for that endpoint.",
  path: "Path of a single file inside the resource.",
  token: "Opaque upload/blob token.",
  createUrl: "Pre-signed URL to PUT the file body to.",
  contentType: "MIME type of the uploaded file.",
  updateMask: "Comma-separated list of fields being changed.",
  settings: "Metadata/settings object; only the fields you send are modified.",
  body: "Nested request body object.",
  resourceId: "Numeric Kaggle resource id (dataset, model, ...).",
  policy: "IAM policy: { bindings: [{ role, members: ['user:<name>'] }] }.",
  submissionDescription: "Free-text note attached to the submission.",
  fileSourceType: "How a remote source is fetched.",
  versionNotes: "Change notes for the new version.",
  deleteOldVersions: "Remove previous versions when publishing this one.",
  timeoutSeconds: "Server-side wait budget.",
  waitForLogsUrlSeconds: "How long the logs stream waits for the session to start.",
  kernelSessionId: "Notebook session id from CreateKernelSession / GetKernelSessionStatus.",
  submissionId: "Numeric submission id.",
  enableInternet: "Allow the notebook to reach the internet.",
  enableGpu: "Run with GPU.",
  enableTpu: "Run with TPU.",
  machineShape: "Hardware shape, e.g. NVIDIAT4, CPU_EXPERIMENTAL_X1, TPUV3.",
  dockerImagePinningType: "VERSION | TAG — how the docker image is pinned.",
  datasetDataSources: "Datasets attached to the notebook: [{ datasetDataSources: 'owner/slug' }] (Kaggle's own naming).",
  competitionDataSources: "Competitions attached to the notebook: [{ competitionName }].",
  kernelDataSources: "Other notebooks attached (forks/inputs).",
  modelDataSources: "Model instances attached as inputs.",
  episodeId: "Episode id for simulational competitions.",
  agentIndex: "Which agent of the episode to read logs for.",
  topicId: "Discussion topic id.",
  forumSlug: "Forum slug, e.g. `general`, `product-feedback`.",
  owner: "Owner slug filter.",
  user: "User slug filter.",
  parentKernel: "Limit to forks of this notebook (`owner/slug`).",
  dataset: "Limit to notebooks using this dataset (`owner/slug`).",
  competition: "Limit to notebooks for this competition slug.",
  outputType: "Notebook output type filter.",
  overridePublic: "Show the private leaderboard when you are entitled to it.",
  onlyPublicLeaderboard: "Restrict to public leaderboard rows.",
};

function enumNameOf(type: FieldType): string | undefined {
  return typeof type === "string" && type.startsWith("enum:") ? type.slice(5) : undefined;
}

function enumValuesOf(type: FieldType): string[] | undefined {
  const n = enumNameOf(type);
  if (!n) return undefined;
  const vals = ENUM_VALUES[n];
  return Array.isArray(vals) && vals.length ? vals : undefined;
}

/** Accept `PUBLIC`, `public`, `public_and_users_private` for `KERNELS_LIST_VIEW_TYPE_...`. */
export function normaliseEnumValue(allowed: string[]) {
  const set = new Set(allowed);
  return (v: unknown) => {
    if (typeof v !== "string") return v;
    if (set.has(v)) return v;
    const upper = v.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!upper) return v;
    if (set.has(upper)) return upper;
    const suffixed = allowed.find((a) => a === upper || a.endsWith("_" + upper));
    return suffixed ?? v;
  };
}

export function fieldToZod(field: RpcField): ZodTypeAny {
  const { name, type } = field;
  const values = enumValuesOf(type);
  const docs: string[] = [];
  if (FIELD_DOCS[name]) docs.push(FIELD_DOCS[name]);

  let schema: ZodTypeAny;
  const bare = type.startsWith("array<") ? (type.slice(6, -1) as FieldType) : undefined;
  if (bare) {
    const inner = fieldToZod({ ...field, type: bare });
    schema = z.array(inner);
    docs.push("Repeat the field for each item.");
  } else if (values) {
    const tuple = values as unknown as [string, ...string[]];
    // Strict enum on purpose: it surfaces the accepted member names to the agent instead of
    // letting a typo become an opaque Kaggle 400. normaliseEnumValue() absorbs the formats
    // people actually type (`votes`, `PUBLIC`, `sort_by_votes`) before validation.
    schema = z.preprocess(normaliseEnumValue(values), z.enum(tuple));
    if (docs.length === 0 || !docs[0].includes("e.g.")) {
      docs.push(`Allowed: ${values.slice(0, 10).join(" | ")}${values.length > 10 ? ` | …(${values.length} total)` : ""}`);
    }
  } else if (type === "number") {
    schema = z.number();
  } else if (type === "boolean") {
    schema = z.boolean();
  } else if (type === "object") {
    schema = z.union([z.record(z.unknown()), z.array(z.unknown())]);
    docs.push("Nested object, exactly as the Kaggle RPC defines it.");
  } else if (type === "json") {
    schema = z.unknown();
  } else if (enumNameOf(type)) {
    // enum type unknown to the catalog: still accept a string, warn in the doc
    schema = z.string();
    docs.push(`Expected a ${enumNameOf(type)} member name.`);
  } else {
    schema = z.string();
  }
  if (!values && /enum/i.test(docs.join(" ")) === false && /filter|sort|group|status|type/i.test(name) && type === "string") {
    docs.push("Send the exact enum member name Kaggle uses (SCREAMING_SNAKE).");
  }
  return docs.length ? schema.describe(docs.join(" ")) : schema;
}

function titleCase(method: string): string {
  return method.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

export function buildTools(opts: { hidePrefixes?: string[]; reserved?: Set<string>; toolsets?: string } = {}): BuiltTool[] {
  const wanted = new Set(domainsForToolsets(opts.toolsets ?? process.env.KAGGLE_MCP_TOOLSETS ?? "all"));
  const tools: BuiltTool[] = [];
  const seen = new Set<string>();
  for (const [rpc, def] of Object.entries(RPC_CATALOG) as Array<[string, RpcMethod]>) {
    const meta: ToolMeta = TOOL_META[rpc] ?? {};
    if (meta.hide) continue;
    if (opts.hidePrefixes?.some((p) => rpc.startsWith(p))) continue;
    const domainOfDef = def.service.split(".")[0].toLowerCase();
    if (!wanted.has(domainOfDef) && !wanted.has("all")) continue;

    // A hand-written orchestration tool (e.g. the multi-step download/upload helpers) takes
    // precedence over the thin generated wrapper; the raw RPC stays reachable as <name>_rpc.
    let name = meta.name ?? autoToolName(rpc, def);
    if (opts.reserved?.has(name)) name = `${name}_rpc`;
    if (seen.has(name)) throw new Error(`Duplicate tool name "${name}" for ${rpc}`);
    seen.add(name);

    const required = new Set(meta.required ?? []);
    const shape: ZodRawShape = {};
    for (const f of def.fields) {
      const base = fieldToZod(f);
      shape[f.name] = required.has(f.name) ? base : base.optional();
    }
    // Local plumbing, not a Kaggle field: where a binary tool writes its file.
    if (meta.binary) {
      shape.downloadDir = z
        .string()
        .optional()
        .describe("Directory the file is written to (default: KAGGLE_MCP_DOWNLOAD_DIR or ./kaggle-downloads).");
      shape.destination = z
        .string()
        .optional()
        .describe("Exact output file path; wins over the server-derived name.");
    }

    const prefix = def.method.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ")[0];
    const readOnly = meta.readOnly ?? READ_PREFIXES.some((p) => def.method.startsWith(p));
    const destructive = meta.destructive ?? DESTRUCTIVE_PREFIXES.some((p) => def.method.startsWith(p));

    const auto = `Kaggle RPC ${def.service}/${def.method}. ${
      def.fields.length ? "Body fields: " + def.fields.map((f) => f.name).join(", ") + "." : "Takes no parameters."
    }`;
    const description = meta.description ? meta.description + ". " + auto : auto;

    tools.push({
      name,
      description: description.trim(),
      rpc,
      service: def.service,
      method: def.method,
      domain: def.service.split(".")[0],
      shape,
      annotations: {
        title: titleCase(def.method),
        readOnlyHint: readOnly,
        destructiveHint: destructive,
        idempotentHint: meta.idempotent ?? readOnly,
        openWorldHint: true,
      },
      meta,
      binary: !!meta.binary,
      required: [...required],
      fields: def.fields,
    });
  }
  return tools.sort((a, b) => a.name.localeCompare(b.name));
}

/** Body construction: only fields the RPC actually declares are sent. */
export function projectBody(tool: BuiltTool, args: Record<string, unknown>): Record<string, unknown> {
  const declared = new Set(tool.fields.map((f) => f.name));
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v === undefined || v === null) continue;
    if (!declared.has(k)) continue;
    body[k] = v;
  }
  return body;
}
