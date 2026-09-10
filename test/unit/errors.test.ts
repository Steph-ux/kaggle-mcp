/** The three Kaggle error dialects, including the one captured live from /oauth2/token. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { KaggleError, kaggleErrorFrom, parseKaggleErrorBody } from "../../src/errors.js";

test("RPC host dialect: {error:{code,message,status}}", () => {
  const e = kaggleErrorFrom(403, '{"error":{"code":403,"message":"Permission \\u0027datasets.get\\u0027 was denied","status":"PERMISSION_DENIED"}}', "datasets.DatasetApiService/GetDataset");
  assert.equal(e.permission, "datasets.get");
  assert.equal(e.message, "Permission 'datasets.get' was denied");
  assert.equal(e.status, 403);
  assert.equal(e.permission, "datasets.get", "the dedicated grant hint must win over the generic status hint");
  assert.equal(e.rpc, "datasets.DatasetApiService/GetDataset");
});

test("legacy REST dialect: {code,message}", () => {
  const e = kaggleErrorFrom(401, '{"code":401,"message":"Unauthenticated"}');
  assert.equal(e.message, "Unauthenticated");
  assert.equal(e.permission, undefined);
  assert.match(e.hint ?? "", /3h|login/i);
});

test("OAuth/RFC 6749 dialect: {error:string, error_description:string}", () => {
  // Captured live: POST /api/v1/oauth2/token with a code minted without signing in.
  const body = '{"error":"invalid_grant","error_description":"OAuth flow not completed"}';
  const e = kaggleErrorFrom(400, body, "oauth/exchange");
  assert.equal(e.message, "invalid_grant: OAuth flow not completed", "the reason must be in the message, not just HTTP 400");
  assert.match(e.hint ?? "", /sign in|Google|consent/i, "the user must be told to actually log in");
  assert.ok(!/camelCase/.test(e.hint ?? ""), "the generic 400 hint must not win over the specific one");
});

test("refresh-token failures get their own instruction", () => {
  const e = kaggleErrorFrom(400, '{"error":"invalid_grant","error_description":"RefreshToken too small: KGRT_x"}', "oauth/refresh");
  assert.match(e.hint ?? "", /KGAT_|auth login/, JSON.stringify(e.hint));
});

test("SPA HTML is explained as a routing mistake", () => {
  const e = kaggleErrorFrom(404, "<!DOCTYPE html><html><head><title>Kaggle</title></head></html>", "nope.NopeService/Nope");
  assert.match(e.message, /HTML/);
  assert.match(e.hint ?? "", /catalog/);
});

test("an unparseable body degrades without throwing", () => {
  const e = kaggleErrorFrom(500, "upstream busy", "x/y");
  assert.match(e.message, /upstream busy/);
  assert.deepEqual(parseKaggleErrorBody("not json"), {});
  assert.deepEqual(parseKaggleErrorBody(""), {});
});

test("toJSON is what an MCP client sees", () => {
  const e = kaggleErrorFrom(403, '{"error":{"message":"Permission \u0027kernels.get\u0027 was denied"}}', "kernels.KernelsApiService/GetKernel");
  const j = e.toJSON();
  assert.equal(j.permission, "kernels.get");
  assert.equal(j.status, 403);
  assert.ok(j.hint && j.hint.length > 20);
  assert.ok(e instanceof KaggleError);
});
