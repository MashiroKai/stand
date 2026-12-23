import { test } from "node:test";
import assert from "node:assert/strict";

import net from "../www/assets/shell-net-core.js";

const {
  isLoopbackHost,
  httpToWs,
  rewriteHttpUrl,
  rewriteWsUrl,
  compareBundleVersion,
  extractLoginHint
} = net;

const ENGINE = "http://192.168.1.10:6138";
const ENGINE_TLS = "https://engine.example.lan:6138";

// ---- isLoopbackHost (the console's own local-origin gate reads these) ----

test("isLoopbackHost recognizes shell local-origin hosts", () => {
  assert.ok(isLoopbackHost("localhost"));
  assert.ok(isLoopbackHost("LocalHost")); // case-insensitive
  assert.ok(isLoopbackHost("127.0.0.1"));
  assert.ok(isLoopbackHost("::1"));
  assert.ok(isLoopbackHost("[::1]"));
  assert.ok(!isLoopbackHost("192.168.1.10"));
  assert.ok(!isLoopbackHost("engine.example.lan"));
  assert.ok(!isLoopbackHost(""));
  assert.ok(!isLoopbackHost(null));
});

test("httpToWs flips scheme and strips trailing slash", () => {
  assert.equal(httpToWs("http://192.168.1.10:6138/"), "ws://192.168.1.10:6138");
  assert.equal(httpToWs("https://engine.example.lan"), "wss://engine.example.lan");
  assert.equal(httpToWs(""), "");
});

// ---- HTTP rewrite: only the /api/ face retargets, everything else passes ----

test("rewriteHttpUrl retargets absolute /api/ paths onto the engine", () => {
  assert.equal(rewriteHttpUrl("/api/health", ENGINE), ENGINE + "/api/health");
  assert.equal(rewriteHttpUrl("/api/portal/status", ENGINE), ENGINE + "/api/portal/status");
  assert.equal(rewriteHttpUrl("/api/auth/login-config", ENGINE_TLS), ENGINE_TLS + "/api/auth/login-config");
  assert.equal(rewriteHttpUrl("/api/health", "http://192.168.1.10:6138/"), ENGINE + "/api/health"); // trailing slash trimmed
});

test("rewriteHttpUrl leaves console-static and foreign URLs untouched", () => {
  // 壳内本地静态（console bundle assets, webmanifest, …）必须继续走本地原点
  assert.equal(rewriteHttpUrl("assets/app-abc123.js", ENGINE), "assets/app-abc123.js");
  assert.equal(rewriteHttpUrl("./assets/chunks/x.js", ENGINE), "./assets/chunks/x.js");
  assert.equal(rewriteHttpUrl("manifest.webmanifest", ENGINE), "manifest.webmanifest");
  assert.equal(rewriteHttpUrl("../index.html", ENGINE), "../index.html");
  // 引擎已给的绝对地址 / 外部域 / 特殊 scheme 原样
  assert.equal(rewriteHttpUrl(ENGINE + "/api/files/1", ENGINE), ENGINE + "/api/files/1");
  assert.equal(rewriteHttpUrl("https://cdn.example.com/x.png", ENGINE), "https://cdn.example.com/x.png");
  assert.equal(rewriteHttpUrl("//192.168.1.10:6138/api/x", ENGINE), "//192.168.1.10:6138/api/x");
  assert.equal(rewriteHttpUrl("data:text/plain,hi", ENGINE), "data:text/plain,hi");
  assert.equal(rewriteHttpUrl("blob:https://localhost/abc", ENGINE), "blob:https://localhost/abc");
});

test("rewriteHttpUrl leaves the /ws face for the WebSocket rewrite", () => {
  assert.equal(rewriteHttpUrl("/ws", ENGINE), "/ws");
  assert.equal(rewriteHttpUrl("/ws?clientId=x", ENGINE), "/ws?clientId=x");
});

test("rewriteHttpUrl tolerates junk input", () => {
  assert.equal(rewriteHttpUrl(null, ENGINE), "");
  assert.equal(rewriteHttpUrl(undefined, ENGINE), "");
  assert.equal(rewriteHttpUrl("", ENGINE), "");
  // no engine base => nothing to retarget
  assert.equal(rewriteHttpUrl("/api/health", ""), "/api/health");
  assert.equal(rewriteHttpUrl("/api/health", null), "/api/health");
});

test("rewriteHttpUrl keeps unknown absolute root paths local", () => {
  // 未登记的根路径不动：宁可本地 404，也不把壳内静态面误送去引擎
  assert.equal(rewriteHttpUrl("/favicon.ico", ENGINE), "/favicon.ico");
  assert.equal(rewriteHttpUrl("/console-ticket?x=1", ENGINE), "/console-ticket?x=1");
});

// ---- WS rewrite: shell-host sockets rebuilt onto the engine ----

test("rewriteWsUrl rebuilds shell-host ws URLs onto the engine", () => {
  // ws.js:2027 形态：`${proto}//${location.host}/ws?…`（https 页 ⇒ wss）
  assert.equal(
    rewriteWsUrl("wss://localhost/ws?clientId=abc&device=dev1", ENGINE),
    "ws://192.168.1.10:6138/ws?clientId=abc&device=dev1"
  );
  assert.equal(
    rewriteWsUrl("ws://127.0.0.1:5173/ws", ENGINE),
    "ws://192.168.1.10:6138/ws"
  );
  assert.equal(
    rewriteWsUrl("wss://localhost/ws?clientId=abc", ENGINE_TLS),
    "wss://engine.example.lan:6138/ws?clientId=abc"
  );
});

test("rewriteWsUrl rebuilds relative /ws paths onto the engine", () => {
  assert.equal(rewriteWsUrl("/ws?clientId=abc", ENGINE), "ws://192.168.1.10:6138/ws?clientId=abc");
  assert.equal(rewriteWsUrl("/ws", ENGINE), "ws://192.168.1.10:6138/ws");
});

test("rewriteWsUrl passes foreign-host sockets through", () => {
  assert.equal(rewriteWsUrl("ws://192.168.1.42:9999/stream", ENGINE), "ws://192.168.1.42:9999/stream");
  assert.equal(rewriteWsUrl("wss://relay.example.org/ws", ENGINE), "wss://relay.example.org/ws");
});

test("rewriteWsUrl tolerates junk input and missing base", () => {
  assert.equal(rewriteWsUrl(null, ENGINE), "");
  assert.equal(rewriteWsUrl("", ENGINE), "");
  assert.equal(rewriteWsUrl("/ws", ""), "/ws");
  assert.equal(rewriteWsUrl("garbage", ENGINE), "garbage");
});

// ---- bundle identity compare (清单 schema=1 fingerprints, equality only) ----

test("compareBundleVersion: match / diff / unknown", () => {
  assert.equal(compareBundleVersion("71a456e2d388", "71a456e2d388"), "match");
  assert.equal(compareBundleVersion("71a456e2d388", "deadbeefcafe"), "diff");
  assert.equal(compareBundleVersion("71a456e2d388", ""), "unknown");
  assert.equal(compareBundleVersion("", "deadbeefcafe"), "unknown");
  assert.equal(compareBundleVersion(null, "deadbeefcafe"), "unknown");
  assert.equal(compareBundleVersion("dev", "dev"), "match");
});

// ---- loginHint extraction (engine serve-time injection, verbatim passthrough) ----

test("extractLoginHint pulls the injected literal out of served index.html", () => {
  const html = `<html><head><script>window.__NF_CLIENT_VERSION__="2026.12.23";</script>` +
    `<script>window.__NF_LOGIN_HINT__={"v":1,"mode":"direct","loopback":false,"access":"lan","urls":{"login":"http://site/login?next=%2Fportal"}};</script>` +
    `</head><body></body></html>`;
  assert.deepEqual(
    JSON.parse(extractLoginHint(html)),
    { v: 1, mode: "direct", loopback: false, access: "lan", urls: { login: "http://site/login?next=%2Fportal" } }
  );
});

test("extractLoginHint returns null when absent or malformed", () => {
  assert.equal(extractLoginHint("<html><script>window.__NF_CLIENT_VERSION__=\"1\";</script></html>"), null);
  assert.equal(extractLoginHint(""), null);
  assert.equal(extractLoginHint(null), null);
  assert.equal(extractLoginHint("window.__NF_LOGIN_HINT__=not-json;</script>"), null);
  assert.equal(extractLoginHint("window.__NF_LOGIN_HINT__=[1,2];</script>"), null); // non-object ⇒ null
});
