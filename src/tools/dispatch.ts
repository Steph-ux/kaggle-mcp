/**
 * Dispatch for the grouped surface: resolve (domain tool, action) to exactly the code path the
 * flat tools used, so grouping changes the shape of the call and nothing else.
 *
 * Validation per action kind:
 *   - RPC actions   → checked against the generated catalog (unknown field, wrong type, bogus
 *                     enum member, missing required) before anything leaves the process.
 *   - orchestration → parsed with the tool's own zod schema, so the rules stay in one place.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z, type ZodError } from "zod";
import fs from "node:fs";
import path from "node:path";
import { ENUM_VALUES, RPC_CATALOG, type RpcField } from "../api/generated/catalog.js";
import { downloadToFile, rpc } from "../api/client.js";
import type { Config } from "../config.js";
import { KaggleError } from "../errors.js";
import type { Session } from "../auth/session.js";
import { buildTools, domainsForToolsets, type BuiltTool } from "./registry.js";
import { CUSTOM_TOOLS, type CustomTool, type ToolContext } from "./custom.js";
import { buildDomainTools, checkActionParams, type ActionSpec, type DomainToolDef } from "./domains.js";

export const ADVANCED_TOOL = "kaggle_advanced";

export interface Dispatcher {
  domains: DomainToolDef[];
  flat: BuiltTool[];
  invoke: (toolName: string, args: Record<string, unknown>) => Promise<CallToolResult>;
}

/** Pull `action` + arguments, accepting both { action, params } and the flattened form agents write. */
export function readCall(args: Record<string, unknown>): { action: string; params: Record<string, unknown> } {
  const action = typeof args.action === "string" ? args.action.trim() : "";
  if (!action) {
    throw new KaggleError({
      status: 400,
      rpc: "dispatch",
      message: 'Missing required "action".',
      hint: 'Call shape: { "action": "<name>", "params": { … } }. The tool description lists every action.',
    });
  }
  const params: Record<string, unknown> =
    args.params && typeof args.params === "object" && !Array.isArray(args.params)
      ? { ...(args.params as Record<string, unknown>) }
      : {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "action" || k === "params") continue;
    if (!(k in params)) params[k] = v; // flattened arguments, only where they add something
  }
  return { action, params };
}

function callError(e: unknown, rpcName: string): CallToolResult {
  const err = e instanceof KaggleError ? e : new KaggleError({ status: "EXC", message: (e as Error).message, rpc: rpcName });
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: err.message, status: err.status, rpc: err.rpc ?? rpcName, permission: err.permission, hint: err.hint }, null, 2) }],
  };
}

export function createDispatcher(cfg: Config, session: Session, ctx: ToolContext, toolsets?: string): Dispatcher {
  const customByName = new Map(CUSTOM_TOOLS.map((c) => [c.name, c]));
  const flat = buildTools({ reserved: new Set(CUSTOM_TOOLS.map((c) => c.name)) });
  const allowedDomains = new Set(domainsForToolsets(toolsets ?? process.env.KAGGLE_MCP_TOOLSETS ?? "all"));
  const domains = buildDomainTools(flat, allowedDomains);
  const actionIndex = new Map<string, Map<string, ActionSpec>>(
    domains.map((d) => [d.name, new Map(d.actions.map((a) => [a.action, a]))]),
  );

  async function runRpc(spec: ActionSpec, params: Record<string, unknown>, toolName: string): Promise<CallToolResult> {
    const tool = flat.find((t) => t.rpc === spec.rpc);
    if (!tool) throw new KaggleError({ status: 500, rpc: spec.rpc, message: "No implementation registered for this action." });
    const [service, method] = tool.rpc.split("/");
    const checked = checkActionParams(
      { ...spec, fields: tool.fields, required: tool.required },
      params,
      `${toolName}/${spec.action}`,
    );
    // Local plumbing must never reach Kaggle: it would be an unknown field.
    const { downloadDir, destination, timeoutSeconds, maxBytes, ...body } = checked;
    const timeoutMs = timeoutSeconds ? Number(timeoutSeconds) * 1000 : undefined;
    void maxBytes;

    if (tool.binary || destination || downloadDir) {
      let target: string;
      if (destination) {
        target = path.resolve(String(destination));
        fs.mkdirSync(path.dirname(target), { recursive: true });
      } else {
        target = path.resolve(String(downloadDir ?? cfg.downloadDir));
        fs.mkdirSync(target, { recursive: true });
      }
      const saved = await downloadToFile(cfg, session, service, method, body, target, { timeoutMs });
      return jsonResult({ saved: saved.path, bytes: saved.bytes, contentType: saved.contentType, rpc: tool.rpc });
    }

    const res = await rpc(cfg, session, service, method, body, { timeoutMs });
    if (res.buffer) {
      return jsonResult({
        note: `${res.buffer.length} bytes of ${res.contentType} — a file, not JSON. Re-run with params.downloadDir or params.destination.`,
        preview: res.buffer.subarray(0, 2000).toString("utf8"),
      });
    }
    return jsonResult(res.json);
  }

  async function runCustom(spec: ActionSpec, params: Record<string, unknown>, toolName: string): Promise<CallToolResult> {
    const c = customByName.get(spec.custom!);
    if (!c) throw new KaggleError({ status: 500, rpc: toolName, message: `Missing handler ${spec.custom}` });
    const parsed = z.object(spec.inputShape ?? {}).safeParse(params);
    if (!parsed.success) {
      const issues = (parsed.error as ZodError).issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`);
      throw new KaggleError({
        status: 400,
        rpc: `${toolName}/${spec.action}`,
        message: issues.join("; "),
        hint: `${toolName} action "${spec.action}" accepts: ${c.inputSchema ? Object.keys(c.inputSchema).join(", ") : "no parameters"}.`,
      });
    }
    return jsonResult(await c.handler(parsed.data as Record<string, unknown>, ctx));
  }

  async function advanced(args: Record<string, unknown>): Promise<CallToolResult> {
    const { action, params } = readCall(args);
    if (action === "rpc") {
      const key = String(params.rpc ?? "");
      const def = RPC_CATALOG[key as keyof typeof RPC_CATALOG];
      if (!def) {
        throw new KaggleError({
          status: 400, rpc: key || "advanced/rpc",
          message: `Unknown RPC "${key}".`,
          hint: 'Use list_rpc (filter by keyword) or describe "<Service>/<Method>" for the exact names.',
        });
      }
      const [service, method] = key.split("/");
      const body = (params.body as Record<string, unknown>) ?? {};
      if (params.saveTo) {
        const saved = await downloadToFile(cfg, session, service, method, body, path.resolve(String(params.saveTo)));
        return jsonResult({ saved: saved.path, bytes: saved.bytes, rpc: key });
      }
      const res = await rpc(cfg, session, service, method, body, {
        timeoutMs: params.timeoutSeconds ? Number(params.timeoutSeconds) * 1000 : undefined,
      });
      return jsonResult(res.buffer
        ? { rpc: key, binaryBytes: res.buffer.length, contentType: res.contentType, hint: "pass saveTo to write it to disk" }
        : res.json);
    }

    if (action === "describe") {
      const t = String(params.tool ?? params.rpc ?? "");
      const domain = domains.find((d) => d.name === t);
      if (domain) {
        return jsonResult({
          tool: domain.name, blurb: domain.description.split("\n")[0],
          actions: domain.actions.map((a) => ({
            action: a.action, rpc: a.rpc ?? null, orchestration: a.custom ?? null,
            description: a.description, required: a.required, destructive: a.destructive,
            params: a.fields.map((f) => ({
              name: f.name, type: f.type, optional: f.optional,
              values: f.type.startsWith("enum:") ? ENUM_VALUES[f.type.slice(5)] ?? null : undefined,
            })),
          })),
        });
      }
      const def = RPC_CATALOG[t as keyof typeof RPC_CATALOG];
      if (def) {
        return jsonResult({
          rpc: t,
          params: def.fields.map((f) => ({
            name: f.name, type: f.type, optional: f.optional,
            values: f.type.startsWith("enum:") ? ENUM_VALUES[f.type.slice(5)] ?? null : undefined,
          })),
        });
      }
      throw new KaggleError({ status: 404, rpc: "advanced/describe", message: `Unknown tool or RPC "${t}".`, hint: "list_rpc enumerates every Kaggle method." });
    }

    if (action === "list_rpc") {
      const needle = params.filter ? String(params.filter).toLowerCase() : "";
      const rows = Object.entries(RPC_CATALOG)
        .map(([k, v]) => ({ rpc: k, params: v.fields.map((f) => `${f.name}:${f.type}`) }))
        .filter((r) => !needle || (r.rpc + " " + r.params.join(" ")).toLowerCase().includes(needle));
      const limit = Number(params.limit ?? 200);
      return jsonResult({ total: Object.keys(RPC_CATALOG).length, returned: Math.min(rows.length, limit), matched: rows.length, rpcs: rows.slice(0, limit) });
    }

    if (action === "list_enums") {
      const name = params.enum ? String(params.enum) : undefined;
      if (name) return jsonResult({ enum: name, values: ENUM_VALUES[name] ?? null, known: Object.keys(ENUM_VALUES).length });
      return jsonResult({ count: Object.keys(ENUM_VALUES).length, names: Object.keys(ENUM_VALUES).slice(0, Number(params.limit ?? 200)) });
    }

    throw new KaggleError({ status: 400, rpc: ADVANCED_TOOL, message: `Unknown action "${action}".`, hint: "Available: rpc, describe, list_rpc, list_enums" });
  }

  const invoke = async (toolName: string, args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      if (toolName === ADVANCED_TOOL) return await advanced(args);
      const { action, params } = readCall(args);
      const spec = actionIndex.get(toolName)?.get(action);
      if (!spec) {
        const available = [...(actionIndex.get(toolName)?.keys() ?? [])];
        throw new KaggleError({
          status: 400, rpc: `${toolName}/${action}`,
          message: available.length ? `Unknown action "${action}" for ${toolName}.` : `${toolName} is not a registered tool.`,
          hint: `Available actions (${available.length}): ${available.join(", ")}`,
        });
      }
      return spec.custom ? await runCustom(spec, params, toolName) : await runRpc(spec, params, toolName);
    } catch (e) {
      return callError(e, toolName);
    }
  };

  return { domains, flat, invoke };
}

export function jsonResult(payload: unknown): CallToolResult {
  let text: string;
  try {
    text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  } catch {
    text = String(payload);
  }
  const cap = Number(process.env.KAGGLE_MCP_MAX_TEXT_BYTES ?? 400_000);
  if (Buffer.byteLength(text, "utf8") > cap) {
    const half = Math.floor(cap / 2);
    text = text.slice(0, half) + `\n\n… TRUNCATED (${Buffer.byteLength(text)} bytes > ${cap}). Lower pageSize, or write the payload to a file. …\n` + text.slice(-half);
  }
  return { content: [{ type: "text", text }] };
}
