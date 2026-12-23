/*
 * Stand mobile shell — console-at-local-origin networking core (pure,
 * dependency-free). Slice ⑥ A-1 (壳内本地原点 + 界面包兜底, 台账 #5954).
 *
 * The console UI bundle no longer loads from the engine's LAN http origin by
 * whole-page jump (mobile/www/assets/shell.js legacy `location.href = base`).
 * It is bundled into the shell (www/console/, copied from build/web-dist by
 * scripts/copy-bundle.mjs) and served from the shell's own local origin
 * (https://localhost on Android, capacitor://localhost on iOS — both are
 * secure contexts and both read as "local" to the console's own
 * isLocalConsoleOrigin gate at web/js/ws.js:1557, so the engine-side
 * nearpath/loopback whole-page jump legs self-disable with zero engine
 * changes).
 *
 * Engine-facing calls are retargeted by two rewrite rules and carried over a
 * native channel (CapacitorHttp patches fetch/XHR; WebSocket rides the
 * ShellBridge native ws* methods — report 2026-12-23 §7.2 路线 A):
 *
 *   HTTP  — absolute-path URLs starting with "/api/" are prefixed with the
 *           engine base; everything else (local static assets, external
 *           hosts, data:/blob:) passes through untouched.
 *   WS    — same-origin-relative or shell-host-absolute ws(s) URLs are
 *           rebuilt onto the engine base (http->ws, https->wss); any other
 *           absolute host passes through.
 *
 * Same browser + Node dual-module contract as shell-core.js (consumed by the
 * generated console/assets/boot.js — inlined at copy time — and by
 * tests/console-net.test.mjs).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.StandShellNet = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

  function isLoopbackHost(hostname) {
    return LOOPBACK_HOSTS.indexOf(String(hostname || "").toLowerCase()) !== -1;
  }

  /* http(s)://engine-base -> ws(s)://engine-base (no trailing slash) */
  function httpToWs(engineBase) {
    return String(engineBase || "").replace(/\/+$/, "").replace(/^http/i, "ws");
  }

  /*
   * HTTP rewrite. raw stays untouched unless it is an absolute path under
   * /api/ (the entire engine REST face). The WS face (/ws) is left alone here
   * — it is carried by the WebSocket rewrite, not by fetch/XHR.
   */
  function rewriteHttpUrl(raw, engineBase) {
    var s = String(raw == null ? "" : raw);
    if (!s) return s;
    if (/^(https?:|capacitor:|data:|blob:|about:|file:)/i.test(s)) return s;
    if (s.indexOf("//") === 0) return s; // protocol-relative: host is explicit
    if (s.charAt(0) !== "/") return s;   // console-relative: served locally
    if (s === "/ws" || s.indexOf("/ws?") === 0 || s.indexOf("/ws/") === 0) return s;
    if (s.indexOf("/api/") === 0 && engineBase) return String(engineBase).replace(/\/+$/, "") + s;
    return s;
  }

  /*
   * WebSocket rewrite. The console builds its live socket as
   * `${proto}//${location.host}/ws?…` (web/js/ws.js:2027); on the shell local
   * origin that host is localhost ⇒ rebuild onto the engine. Relative "/ws…"
   * paths are treated the same. Absolute non-loopback hosts pass through.
   */
  function rewriteWsUrl(raw, engineBase) {
    var s = String(raw == null ? "" : raw).trim();
    if (!s) return s;
    var base = String(engineBase || "").replace(/\/+$/, "");
    if (!base) return s;
    var wsBase = httpToWs(base);
    if (s.charAt(0) === "/") return wsBase + s;
    var m = /^(ws|wss):\/\//i.exec(s);
    var protoRel = s.indexOf("//") === 0;
    if (!m && !protoRel) return s;
    try {
      var u = new URL(m ? s : "ws:" + s);
      if (isLoopbackHost(u.hostname) || !u.hostname) {
        return wsBase + u.pathname + u.search;
      }
    } catch (e) { /* 异形输入原样返回 */ }
    return s;
  }

  /*
   * Bundle identity compare (清单 schema=1: {version, webFingerprint, entry,
   * files}). Fingerprints are content hashes, not semver — equality is the
   * only honest verdict; anything unreadable is "unknown" (never guess).
   */
  function compareBundleVersion(localVersion, engineVersion) {
    var a = String(localVersion == null ? "" : localVersion).trim();
    var b = String(engineVersion == null ? "" : engineVersion).trim();
    if (!a || !b) return "unknown";
    return a === b ? "match" : "diff";
  }

  /*
   * Extract the engine's injected `window.__NF_LOGIN_HINT__={…};` literal from
   * the served console index.html (engine StaticRoutes injection, L2 frozen
   * contract) so the bundled console at the local origin gets the same
   * verdict/urls without engine changes. Returns the verbatim literal (JSON
   * object source text) or null. 缺键不行为 — callers must treat null as
   * "no hint".
   */
  function extractLoginHint(html) {
    var s = String(html == null ? "" : html);
    var m = /window\.__NF_LOGIN_HINT__\s*=\s*(\{[\s\S]*?\})\s*;<\//.exec(s);
    if (!m) return null;
    try {
      /* canonicalize through JSON to guarantee the re-injected literal is a
         plain object expression, never arbitrary script text */
      var parsed = JSON.parse(m[1].replace(/'/g, '"'));
      if (!parsed || typeof parsed !== "object") return null;
      return JSON.stringify(parsed);
    } catch (e) {
      return null;
    }
  }

  return {
    LOOPBACK_HOSTS: LOOPBACK_HOSTS,
    isLoopbackHost: isLoopbackHost,
    httpToWs: httpToWs,
    rewriteHttpUrl: rewriteHttpUrl,
    rewriteWsUrl: rewriteWsUrl,
    compareBundleVersion: compareBundleVersion,
    extractLoginHint: extractLoginHint
  };
});
