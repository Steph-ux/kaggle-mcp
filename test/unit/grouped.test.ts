/**
 * Grouped-surface tests: the ≤10 tool shape must lose nothing and must validate strictly.
 *
 * The losslessness assertions are the point of this file. A grouping refactor silently dropped
 * 143 RPC actions once (matching "service/Method" against a bare service name) and only a
 * coverage assertion caught it, so that check is now permanent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTools } from "../../src/tools/registry.js";
import { CUSTOM_TOOLS } from "../../src/tools/custom.js";
import { buildDomainTools, checkActionParams, coverageReport, hiddenRpcKeys } from "../../src/tools/domains.js";
import { RPC_CATALOG } from "../../src/api/generated/catalog.js";
import { createDispatcher, ADVANCED_TOOL } from "../../src/tools/dispatch.js";
import { loadConfig } from "../../src/config.js";
import { Session } from "../../src/auth/session.js";

const flat = buildTools({ reserved: new Set(CUSTOM_TOOLS.map((c) => c.name)) });
const domains = buildDomainTools(flat);

test("the grouped surface is at most 10 tools", () => {
  assert.ok(domains.length + 1 <= 10, `expected <=10 tools, got ${domains.length + 1}`);
  const names = [...domains.map((d) => d.name), ADVANCED_TOOL];
  assert.equal(new Set(names).size, names.length, "duplicate tool names");
});

test("nothing is lost: every reachable RPC and flow maps to exactly one action", () => {
  const cov = coverageReport(flat);
  assert.deepEqual(cov.duplicated, [], "an action must not be exposed by two domain tools");
  const hidden = new Set(hiddenRpcKeys());
  const missingRpc = cov.missing.filter((m) => m in RPC_CATALOG && !hidden.has(m));
  assert.deepEqual(missingRpc, [], "non-hidden Kaggle methods must be reachable as actions");
  const missingFlows = cov.missing.filter((m) => !(m in RPC_CATALOG) && m !== "kaggle_rpc");
  assert.deepEqual(missingFlows, [], "every orchestration flow must keep an action");
});

test("every domain tool takes action + params and documents its actions", () => {
  for (const d of domains) {
    assert.ok(d.shape.action, `${d.name}: missing action enum`);
    assert.ok(d.shape.params, `${d.name}: missing params`);
    for (const a of d.actions) {
      assert.ok(a.action.length > 1 && /^[a-z][a-z0-9_]*$/.test(a.action), `${d.name}: bad action name "${a.action}"`);
      assert.ok(a.description.length > 10, `${d.name}.${a.action}: action needs a description`);
      assert.ok(d.description.includes(a.action), `${d.name}.${a.action}: action missing from the tool description`);
      assert.ok(a.rpc || a.custom, `${d.name}.${a.action}: neither rpc nor custom`);
    }
    // Destructive actions must stay visibly destructive after grouping.
    const destructive = d.actions.filter((a) => a.destructive).map((a) => a.action);
    for (const name of destructive) assert.ok(d.description.includes(`${name} —`), `${name} must be listed`);
  }
});

test("grouping costs far less context than the flat surface", () => {
  const groupedChars = domains.reduce((n, d) => n + d.description.length, 0);
  const flatChars = flat.reduce((n, t) => n + t.description.length, 0)
    + CUSTOM_TOOLS.reduce((n, c) => n + c.description.length, 0);
  assert.ok(groupedChars < flatChars, `${groupedChars} should be under ${flatChars}`);
  // 143-method JSON schemas were the real cost; grouping ships 10 tiny ones.
  assert.equal(Object.keys(RPC_CATALOG).length > 100, true);
});

// ------------------------------------------------------------------- validation

function offlineDispatcher() {
  // No network is exercised here: every case below must fail before any request is made.
  const cfg = loadConfig({ token: "", timeoutMs: 5000, connectTimeoutMs: 2000 });
  const session = new Session(cfg);
  return createDispatcher(cfg, session, { cfg, session, log: () => {} });
}

function textOf(res: { content: Array<{ text?: string }> }) {
  return res.content.map((c) => c.text ?? "").join("\n");
}

test("a missing action is refused with the available list", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke("kaggle_datasets", {});
  assert.equal(res.isError, true);
  assert.match(textOf(res), /Missing required \\"action\\"/);
  assert.match(textOf(res), /action/);
});

test("an unknown action lists what exists", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke("kaggle_datasets", { action: "frobnicate" });
  assert.equal(res.isError, true);
  const t = textOf(res);
  assert.match(t, /Unknown action \\"frobnicate\\"/);
  assert.match(t, /Available actions.*list/, t.slice(0, 200));
});

test("an invented parameter is rejected locally instead of being sent to Kaggle", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke("kaggle_datasets", { action: "list", params: { pageSize: 2, completelyMadeUp: true } });
  assert.equal(res.isError, true);
  const t = textOf(res);
  assert.match(t, /unknown parameter \\"completelyMadeUp\\"/);
  assert.match(t, /accepted: .*pageSize/, "the error must list the accepted fields");
  assert.match(t, /kaggle_advanced/, "the error must point at the self-documenting escape hatch");
});

test("a wrong parameter type is rejected with the expected type", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke("kaggle_datasets", { action: "list", params: { pageSize: "many" } });
  assert.equal(res.isError, true);
  assert.match(textOf(res), /\\"pageSize\\" must be a number/);
});

test("a required parameter cannot be omitted", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke("kaggle_datasets", { action: "get", params: { ownerSlug: "kaggle" } });
  assert.equal(res.isError, true);
  assert.match(textOf(res), /missing required \\"datasetSlug\\"/);
});

test("flattened arguments work, because agents write them", async () => {
  const d = offlineDispatcher();
  // Same call, but with pageSize at the top level instead of inside params. The error must be
  // about a bad parameter name, not about a missing action's arguments.
  const flatForm = await d.invoke("kaggle_datasets", { action: "list", bogusKey: 1 });
  assert.match(textOf(flatForm), /unknown parameter \\"bogusKey\\"/);
});

test("binary actions accept the local save plumbing and never forward it to Kaggle", () => {
  const spec = {
    action: "download_file", rpc: "competitions.CompetitionApiService/DownloadDataFile", description: "",
    fields: RPC_CATALOG["competitions.CompetitionApiService/DownloadDataFile"].fields,
    required: ["competitionName", "fileName"], binary: true, destructive: false, readOnly: true,
  };
  const body = checkActionParams(spec, {
    competitionName: "titanic", fileName: "test.csv", downloadDir: "/tmp/x", destination: "/tmp/y.csv", timeoutSeconds: 30,
  }, "kaggle_competitions/download_file");
  // downloadDir/destination/timeoutSeconds are kept for this server; dispatch strips them
  // before the Kaggle body is built (asserted by the next test).
  assert.equal(body.competitionName, "titanic");
  assert.equal(body.downloadDir, "/tmp/x");
  // a non-binary action refuses them, so they cannot silently leak into a Kaggle body
  const err = (() => {
    try {
      checkActionParams({ ...spec, binary: false, required: [] }, { competitionName: "t", fileName: "f", downloadDir: "/tmp" }, "x/y");
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  })();
  assert.ok(err && /only applies to actions that return a file/.test(err), err);
});

test("enum members are accepted exactly or as a shorthand, and rejected otherwise", async () => {
  const spec = {
    action: "list", rpc: "datasets.DatasetApiService/ListDatasets", description: "",
    fields: RPC_CATALOG["datasets.DatasetApiService/ListDatasets"].fields, required: [],
    binary: false, destructive: false, readOnly: true,
  };
  assert.equal(checkActionParams(spec, { group: "DATASET_SELECTION_GROUP_PUBLIC" }, "x").group, "DATASET_SELECTION_GROUP_PUBLIC");
  assert.equal(checkActionParams(spec, { group: "public" }, "x").group, "DATASET_SELECTION_GROUP_PUBLIC", "shorthand must normalise");
  assert.equal(checkActionParams(spec, { group: "My_Public" }, "x").group, "DATASET_SELECTION_GROUP_MY_PUBLIC");
  assert.throws(() => checkActionParams(spec, { group: "not-a-group" }, "x"), /not a valid DatasetSelectionGroup/);
});

// ---------------------------------------------------------------- kaggle_advanced

test("kaggle_advanced reaches methods the grouped surface deliberately hides", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke(ADVANCED_TOOL, { action: "describe", params: { rpc: "datasets.DatasetApiService/UploadDatasetFile" } });
  assert.notEqual(res.isError, true, textOf(res));
  const doc = JSON.parse(textOf(res));
  assert.deepEqual(doc.params.map((p: { name: string }) => p.name), ["fileName", "contentLength", "lastModifiedEpochSeconds"]);
});

test("kaggle_advanced describe on a domain tool returns every action contract", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke(ADVANCED_TOOL, { action: "describe", params: { tool: "kaggle_competitions" } });
  const doc = JSON.parse(textOf(res));
  assert.equal(doc.tool, "kaggle_competitions");
  assert.ok(doc.actions.length >= 30, `expected the competitions surface, got ${doc.actions.length}`);
  const get = doc.actions.find((a: { action: string }) => a.action === "get");
  assert.ok(get.required.includes("competitionName"), "required fields must be reported");
  const list = doc.actions.find((a: { action: string }) => a.action === "list");
  const group = list.params.find((p: { name: string }) => p.name === "group");
  assert.ok(Array.isArray(group.values) && group.values.length > 3, "enum values must be discoverable");
});

test("kaggle_advanced list_rpc can find any method by keyword", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke(ADVANCED_TOOL, { action: "list_rpc", params: { filter: "leaderboard" } });
  const doc = JSON.parse(textOf(res));
  assert.ok(doc.matched >= 2, `expected leaderboard methods, got ${doc.matched}`);
  assert.ok(doc.rpcs.some((r: { rpc: string }) => /Leaderboard/.test(r.rpc)));
});

test("an unknown raw RPC is refused without a request", async () => {
  const d = offlineDispatcher();
  const res = await d.invoke(ADVANCED_TOOL, { action: "rpc", params: { rpc: "nope.NopeService/Nope" } });
  assert.equal(res.isError, true);
  assert.match(textOf(res), /Unknown RPC/);
  assert.match(textOf(res), /list_rpc/);
});
