/**
 * Unit tests for multi-account profile management & internal web-client helpers.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../../src/config.js";
import {
  extractXsrfFromCookieHeader,
  getActiveProfileName,
  listProfiles,
  loadWebSession,
  saveWebSession,
  setActiveProfileName,
} from "../../src/auth/profiles.js";
import { Session } from "../../src/auth/session.js";
import { parseWebKernelSessionsResponse } from "../../src/api/web-client.js";

function tmpConfig(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaggle-mcp-profiles-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return loadConfig({ configDir: dir, token: "", username: "", key: "" });
}

test("profiles store web sessions and switch active profile cleanly", (t) => {
  const cfg = tmpConfig(t);
  assert.equal(getActiveProfileName(cfg), "default");

  saveWebSession(cfg, "smamazazel", {
    username: "smamazazel",
    savedAt: "2026-12-15T01:00:00Z",
    xsrfToken: "tok123",
    cookieHeader: "ka_sessionid=abc; XSRF-TOKEN=tok123",
  });

  const loaded = loadWebSession(cfg, "smamazazel");
  assert.equal(loaded?.username, "smamazazel");
  assert.equal(loaded?.xsrfToken, "tok123");

  const session = Session.create(cfg);
  assert.equal(session.profile, "default");

  const switched = session.switchProfile("smamazazel", true);
  assert.equal(switched.profile, "smamazazel");
  assert.equal(switched.username, "smamazazel");
  assert.equal(switched.hasWebSession, true);
  assert.equal(getActiveProfileName(cfg), "smamazazel");

  const list = listProfiles(cfg);
  assert.equal(list.length, 2);
  assert.equal(list.find((p) => p.name === "smamazazel")?.active, true);
  assert.equal(list.find((p) => p.name === "default")?.active, false);

  setActiveProfileName(cfg, "default");
  assert.equal(getActiveProfileName(cfg), "default");
});

test("extractXsrfFromCookieHeader parses XSRF-TOKEN from raw cookie strings", () => {
  assert.equal(extractXsrfFromCookieHeader("a=1; XSRF-TOKEN=xyz-999; b=2"), "xyz-999");
  assert.equal(extractXsrfFromCookieHeader("a=1; b=2"), "");
});

test("parseWebKernelSessionsResponse normalizes quotaLimits and active sessions", () => {
  const empty = parseWebKernelSessionsResponse({
    quotaLimits: { gpuInteractive: 1, gpuBatch: 2, cpuInteractive: 5, cpuBatch: 5 },
  });
  assert.equal(empty.sessions.length, 0);
  assert.equal(empty.quotaLimits?.gpuInteractive, 1);
  assert.equal(empty.quotaLimits?.gpuBatch, 2);

  const withSession = parseWebKernelSessionsResponse({
    quotaLimits: { gpuInteractive: 1, gpuBatch: 2 },
    sessions: [
      {
        id: 123456,
        ownerUserName: "smamazazel",
        kernelSlug: "darkmoon-w5",
        status: "RUNNING",
        machineShape: "NvidiaTeslaT4",
        isInteractive: true,
      },
    ],
  });
  assert.equal(withSession.sessions.length, 1);
  assert.equal(withSession.sessions[0].kernelSessionId, 123456);
  assert.equal(withSession.sessions[0].slug, "smamazazel/darkmoon-w5");
  assert.equal(withSession.sessions[0].sessionType, "interactive");
});
