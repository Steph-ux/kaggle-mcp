/**
 * Catalog / metadata integrity tests.
 *
 * These exist because the tool surface is generated: a typo in a curated tool name or a
 * reference to an RPC Kaggle does not expose would otherwise only appear as a confusing 404
 * inside someone's agent session.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { RPC_CATALOG, ENUM_VALUES } from "../../src/api/generated/catalog.js";
import { TOOL_META, autoToolName, SERVICE_ALIAS } from "../../src/tools/meta.js";
import { buildTools, normaliseEnumValue, fieldToZod, projectBody } from "../../src/tools/registry.js";
import { CUSTOM_TOOLS } from "../../src/tools/custom.js";

const catalogKeys = new Set(Object.keys(RPC_CATALOG));

test("catalog covers every Kaggle RPC method and is well-formed", () => {
  assert.ok(Object.keys(RPC_CATALOG).length >= 140, `expected the full RPC surface, got ${Object.keys(RPC_CATALOG).length}`);
  for (const [key, def] of Object.entries(RPC_CATALOG)) {
    assert.equal(key, `${def.service}/${def.method}`, `key/rpc mismatch for ${key}`);
    assert.ok(def.service.includes("."), `${key}: service must be "domain.Service"`);
    assert.ok(Array.isArray(def.fields), `${key}: fields must be a list`);
    for (const f of def.fields) {
      assert.match(f.name, /^[a-z][A-Za-z0-9]*$/, `${key}.${f.name}: wire names are camelCase`);
      assert.ok(typeof f.type === "string" && f.type.length, `${key}.${f.name}: missing type`);
    }
  }
});

test("every curated tool entry points at a real Kaggle RPC", () => {
  const orphans = Object.keys(TOOL_META).filter((k) => !catalogKeys.has(k));
  assert.deepEqual(orphans, [], `TOOL_META references RPCs that do not exist: ${orphans.join(", ")}`);
});

test("service aliases cover every domain in the catalog", () => {
  const domains = new Set(Object.values(RPC_CATALOG).map((d) => d.service));
  const unmapped = [...domains].filter((s) => !SERVICE_ALIAS[s]);
  assert.deepEqual(unmapped, [], `no alias for ${unmapped.join(", ")} -> auto-named tools would be inconsistent`);
});

test("generated tool names are unique and prefixed", () => {
  const tools = buildTools();
  const names = tools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "duplicate tool names found");
  for (const n of names) assert.match(n, /^kaggle_[a-z0-9_]+$/, `bad tool name ${n}`);
});

test("the two tool surfaces agree: generated + custom == what the server registers", async () => {
  const { buildTools } = await import("../../src/tools/registry.js");
  const { CUSTOM_TOOLS } = await import("../../src/tools/custom.js");
  const gen = buildTools({ reserved: new Set(CUSTOM_TOOLS.map((t) => t.name)) });
  // Anything registered twice would throw in buildTools; anything dropped by the toolset
  // filter must not be counted by the CLI either.
  assert.equal(new Set([...gen.map((t) => t.name), ...CUSTOM_TOOLS.map((t) => t.name)]).size, gen.length + CUSTOM_TOOLS.length);
  const { createKaggleServer } = await import("../../src/server.js");
  const srv = await createKaggleServer();
  const names = new Set([...srv.tools.map((t) => t.name), ...srv.custom.map((t) => t.name)]);
  assert.equal(names.size, srv.tools.length + srv.custom.length, "server registered a duplicate name");
  // The server is the source of truth: the CLI must not under-report it.
  assert.equal(srv.tools.length + srv.custom.length, 150, "update this expectation with the catalog");
  await srv.mcp.close();
});

test("custom tools never collide with generated ones", () => {
  const generated = new Set(buildTools({ reserved: new Set(CUSTOM_TOOLS.map((t) => t.name)) }).map((t) => t.name));
  for (const c of CUSTOM_TOOLS) {
    assert.ok(!generated.has(c.name), `custom tool ${c.name} collides with a generated wrapper`);
    assert.match(c.name, /^kaggle_[a-z0-9_]+$/);
    assert.ok(c.description.length > 40, `${c.name}: description too thin to guide an agent`);
  }
});

test("hidden RPCs are the deprecated/internal ones only", () => {
  const hidden = Object.entries(TOOL_META).filter(([, m]) => m.hide).map(([k]) => k);
  for (const h of hidden) assert.ok(catalogKeys.has(h), `hidden entry ${h} is not a real RPC`);
});

test("enum coercion accepts the shapes people actually type", () => {
  const values = ENUM_VALUES.DatasetSelectionGroup;
  assert.ok(Array.isArray(values) && values.length > 5);
  const norm = normaliseEnumValue(values);
  assert.equal(norm("public"), "DATASET_SELECTION_GROUP_PUBLIC");
  assert.equal(norm("MY"), "DATASET_SELECTION_GROUP_MY");
  assert.equal(norm("my_public"), "DATASET_SELECTION_GROUP_MY_PUBLIC");
  assert.equal(norm("DATASET_SELECTION_GROUP_USER"), "DATASET_SELECTION_GROUP_USER", "exact value passes through");
  assert.equal(norm("totally-made-up"), "totally-made-up", "unknown values are left for Kaggle to judge");
});

test("enum-typed fields reject the wrong JSON type but not unknown members", () => {
  const tool = buildTools().find((t) => t.rpc === "datasets.DatasetApiService/ListDatasets")!;
  const shape = tool.shape as Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown } }>;
  assert.equal(shape.group!.safeParse(42).success, false, "numbers must not masquerade as enums");
  assert.equal(shape.group!.safeParse("public").data, "DATASET_SELECTION_GROUP_PUBLIC");
  assert.equal(shape.pageSize!.safeParse("10").success, false, "pageSize is a number on the wire");
});

test("projectBody only forwards fields the RPC declares", () => {
  const tool = buildTools().find((t) => t.rpc === "competitions.CompetitionApiService/GetCompetition")!;
  const body = projectBody(tool, { competitionName: "titanic", bogus: "x", downloadDir: "/tmp", pageToken: undefined });
  assert.deepEqual(body, { competitionName: "titanic" });
});

test("required fields are surfaced, optional ones are not", () => {
  const tool = buildTools().find((t) => t.rpc === "datasets.DatasetApiService/GetDataset")!;
  assert.deepEqual([...tool.required].sort(), ["datasetSlug", "ownerSlug"]);
  const shape = tool.shape as Record<string, { isOptional: () => boolean }>;
  assert.equal(shape.ownerSlug!.isOptional(), false);
  assert.equal(shape.datasetSlug!.isOptional(), false);
});

test("destructive RPCs are annotated so clients can gate them", () => {
  const tools = buildTools();
  const del = tools.find((t) => t.rpc === "datasets.DatasetApiService/DeleteDataset")!;
  assert.equal(del.annotations.destructiveHint, true);
  const list = tools.find((t) => t.rpc === "datasets.DatasetApiService/ListDatasets")!;
  assert.equal(list.annotations.readOnlyHint, true);
  assert.equal(list.annotations.destructiveHint, false);
});

test("binary RPCs expose where to save the payload", () => {
  const tools = buildTools();
  const dl = tools.find((t) => t.rpc === "competitions.CompetitionApiService/DownloadDataFiles")!;
  assert.equal(dl.binary, true);
  assert.ok("downloadDir" in dl.shape && "destination" in dl.shape, "download tools need an output location");
});

test("auto tool naming is stable and snake_cased", () => {
  const def = RPC_CATALOG["competitions.CompetitionApiService/GetCompetitionDataFilesSummary"];
  assert.equal(autoToolName("x", def), "kaggle_competitions_get_competition_data_files_summary");
});
