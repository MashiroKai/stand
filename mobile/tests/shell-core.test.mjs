import { test } from "node:test";
import assert from "node:assert/strict";

import shellCore from "../www/assets/shell-core.js";

const {
  parseHealth,
  isReady,
  decideConnection,
  normalizeServerUrl,
  describeClientCheck,
  OFFICIAL_ORIGIN,
  OFFICIAL_LOGIN_URL,
  OFFICIAL_SETTINGS_URL
} = shellCore;

// ---- health parsing / readiness (mirror desktop engine.rs health tests) ----

test("parseHealth reads the engine health shape", () => {
  const h = parseHealth({
    deviceName: "DESKTOP-SPE3UDA",
    deviceId: "5c5118fd",
    phase: "ready",
    product: "stand",
    status: "ok",
    version: "2026.12.15-beta.1"
  });
  assert.equal(h.product, "stand");
  assert.equal(h.version, "2026.12.15-beta.1");
  assert.equal(h.deviceName, "DESKTOP-SPE3UDA");
  assert.ok(isReady(h));
});

test("parseHealth tolerates junk", () => {
  assert.equal(parseHealth(null), null);
  assert.equal(parseHealth("nope"), null);
  const h = parseHealth({});
  assert.equal(h.product, null);
  assert.ok(!isReady(h));
});

// ---- decideConnection: pure-client subset of the desktop Launch/Attach/Refuse ----

test("unreachable refuses (mobile never launches an engine)", () => {
  const d = decideConnection(null, "stand");
  assert.equal(d.action, "refuse");
  assert.equal(d.code, "unreachable");
});

test("other product refuses with readable reason", () => {
  const d = decideConnection(parseHealth({ product: "nebflow", status: "ok", phase: "ready" }), "stand");
  assert.equal(d.action, "refuse");
  assert.equal(d.code, "other-product");
  assert.match(d.detail, /nebflow/);
});

test("warming engine refuses (not ready)", () => {
  const d = decideConnection(parseHealth({ product: "stand", status: "starting", phase: "warming" }), "stand");
  assert.equal(d.action, "refuse");
  assert.equal(d.code, "not-ready");
});

test("ready stand engine connects", () => {
  const d = decideConnection(parseHealth({ product: "stand", status: "ok", phase: "ready", version: "2026.12.15-beta.1" }), "stand");
  assert.equal(d.action, "connect");
  assert.equal(d.code, "ready");
});

test("ready stand engine connects via phase-only readiness", () => {
  const d = decideConnection(parseHealth({ product: "stand", phase: "ready" }), "stand");
  assert.equal(d.action, "connect");
});

// ---- server url normalization ----

test("normalizeServerUrl adds scheme and trims path", () => {
  assert.equal(normalizeServerUrl("192.168.1.10:6138"), "http://192.168.1.10:6138");
  assert.equal(normalizeServerUrl("http://192.168.1.10:6138/"), "http://192.168.1.10:6138");
  assert.equal(normalizeServerUrl("  https://engine.lan:6183/console?ticket=x#y "), "https://engine.lan:6183");
  assert.equal(normalizeServerUrl(""), null);
  assert.equal(normalizeServerUrl("not a url ??:"), null);
});

// ---- client-check (stage-1 ② contract) UI mapping ----

test("403 maps to need-auth", () => {
  const d = describeClientCheck(null, 403);
  assert.equal(d.state, "need-auth");
  assert.match(d.text, /credential-required/);
});

test("four verdicts map to readable text", () => {
  assert.equal(describeClientCheck({ verdict: "up-to-date" }, 200).state, "ok");
  const upd = describeClientCheck({ verdict: "update-available", target: { version: "2027.1.0" } }, 200);
  assert.equal(upd.state, "ok");
  assert.match(upd.text, /2027\.1\.0/);
  const inc = describeClientCheck({ verdict: "manifest-incomplete", missing: ["artifacts.mobile.android"] }, 200);
  assert.equal(inc.state, "warn");
  assert.match(inc.text, /artifacts\.mobile\.android/);
  const bad = describeClientCheck({ verdict: "verify-failed", invalid: ["artifact.sha256"] }, 200);
  assert.equal(bad.state, "warn");
  assert.match(bad.text, /artifact\.sha256/);
});

test("invalid-request maps to invalid", () => {
  const d = describeClientCheck({ ok: false, verdict: "invalid-request", error: "kind required" }, 400);
  assert.equal(d.state, "invalid");
  assert.match(d.text, /kind required/);
});

test("no response maps to error", () => {
  assert.equal(describeClientCheck(null, 0).state, "error");
});

// ---- login-first main path (作者 2026-12-22 13:13 令：首屏登录，服务器直连收进高级项) ----

test("official entry points are https on the official origin", () => {
  assert.equal(OFFICIAL_ORIGIN, "https://mystand.space");
  assert.equal(OFFICIAL_LOGIN_URL, "https://mystand.space/login");
  assert.equal(OFFICIAL_SETTINGS_URL, "https://mystand.space/settings");
});
