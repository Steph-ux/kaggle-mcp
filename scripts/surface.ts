/** Prints the real tool surface (used by the README and by `kaggle-mcp tools --stats`). */
import { buildTools } from "../src/tools/registry.js";
import { CUSTOM_TOOLS } from "../src/tools/custom.js";
import { RPC_CATALOG } from "../src/api/generated/catalog.js";

const reserved = new Set(CUSTOM_TOOLS.map((t) => t.name));
const gen = buildTools({ reserved });
const dom = new Map<string, number>();
for (const t of gen) dom.set(t.domain, (dom.get(t.domain) ?? 0) + 1);
const customByDomain = new Map<string, number>();
for (const t of CUSTOM_TOOLS) customByDomain.set(t.domain ?? "core", (customByDomain.get(t.domain ?? "core") ?? 0) + 1);

console.log("RPC methods in catalog :", Object.keys(RPC_CATALOG).length);
console.log("generated tools        :", gen.length);
console.log("custom orchestration     :", CUSTOM_TOOLS.length);
console.log("total tools exposed      :", gen.length + CUSTOM_TOOLS.length);
console.log("domains:", [...dom.entries()].sort().map(([k, v]) => `${k}=${v}`).join(" "));
console.log("custom by domain:", [...customByDomain.entries()].sort().map(([k, v]) => `${k}=${v}`).join(" "));
console.log("\nwith KAGGLE_MCP_TOOLSETS=core:");
process.env.KAGGLE_MCP_TOOLSETS = "core";
const core = buildTools({ reserved });
console.log("  generated:", core.length, "(from", gen.length + ")");
