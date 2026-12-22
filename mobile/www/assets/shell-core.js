/*
 * Stand mobile shell — connection decision core (pure, dependency-free).
 *
 * Mirrors the desktop shell's decision semantics (desktop/src-tauri/src/engine.rs
 * `decide()`) for the pure-client case: a mobile shell never spawns an engine,
 * it probes one address and either connects or refuses with a readable reason.
 * Same health shape, same product gate, same "never guess" posture.
 *
 * Browser + Node dual module (no build step; consumed by www/index.html and
 * by tests/shell-core.test.mjs).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.StandShellCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var EXPECTED_PRODUCT = "stand";

  /*
   * Official site entry points for the login-first main path (作者 2026-12-22
   * 13:13 令：手机端首屏走登录，不出现引擎地址界面；服务器直连收进高级「服务器
   * 选择」). mystand.space /login 登录后默认落 /settings（个人主页），设备列表
   * 「进入控制台」经 /portal?device= 铸一次性票回控制台。
   */
  var OFFICIAL_ORIGIN = "https://mystand.space";
  var OFFICIAL_LOGIN_URL = OFFICIAL_ORIGIN + "/login";
  var OFFICIAL_SETTINGS_URL = OFFICIAL_ORIGIN + "/settings";

  function parseHealth(json) {
    if (!json || typeof json !== "object") return null;
    function s(k) { return typeof json[k] === "string" ? json[k] : null; }
    return {
      status: s("status"),
      phase: s("phase"),
      product: s("product"),
      version: s("version"),
      deviceId: s("deviceId"),
      deviceName: s("deviceName")
    };
  }

  function isReady(h) {
    return h.status === "ok" || h.phase === "ready";
  }

  /*
   * Decision for probing a candidate engine address.
   * health: parsed health object, or null when unreachable / undecodable.
   * Returns {action, code, title, detail}; action is "connect" | "refuse".
   * (Desktop's third branch, Launch, does not exist here on purpose: a
   * mobile pure client never starts an engine.)
   */
  function decideConnection(health, expectedProduct) {
    var want = expectedProduct || EXPECTED_PRODUCT;
    if (!health) {
      return {
        action: "refuse", code: "unreachable", title: "连不上",
        detail: "地址不可达或不是本产品的引擎接口（GET /api/health 无响应）。"
      };
    }
    var product = health.product || "";
    if (product && product !== want) {
      return {
        action: "refuse", code: "other-product", title: "不是 Stand 引擎",
        detail: "该地址上是其它产品（" + product + "），已拒绝连接。"
      };
    }
    if (!isReady(health)) {
      return {
        action: "refuse", code: "not-ready", title: "引擎还没就绪",
        detail: "引擎在但未就绪（status=" + (health.status == null ? "?" : health.status) +
          ", phase=" + (health.phase == null ? "?" : health.phase) + "），稍后重试。"
      };
    }
    return { action: "connect", code: "ready", title: "引擎就绪", detail: "" };
  }

  /* Normalize a user-entered engine base into http(s)://host:port */
  function normalizeServerUrl(raw) {
    var s = String(raw == null ? "" : raw).trim();
    if (!s) return null;
    s = s.replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(s)) s = "http://" + s;
    var u;
    try { u = new URL(s); } catch (e) { return null; }
    if (!u.hostname) return null;
    u.hash = ""; u.search = ""; u.pathname = "/";
    return u.toString().replace(/\/$/, "");
  }

  /*
   * Interpret a POST /api/update/client-check reply for the UI (Stage-1 ②
   * contract: verdicts up-to-date | update-available | manifest-incomplete |
   * verify-failed; 403 = credential-required; 400 = invalid-request).
   */
  function describeClientCheck(json, httpStatus) {
    if (httpStatus === 403) {
      return { state: "need-auth", text: "需要先登录（403 credential-required）——在控制台登录后才能检查更新。" };
    }
    if (httpStatus === 400 && json && json.verdict === "invalid-request") {
      return { state: "invalid", text: "请求被拒（invalid-request）：" + (json.error || "") };
    }
    if (!json || typeof json !== "object") {
      return { state: "error", text: "更新检查无响应（HTTP " + (httpStatus == null ? "?" : httpStatus) + "）。" };
    }
    var v = json.verdict;
    if (v === "up-to-date") return { state: "ok", text: "已是最新版本。" };
    if (v === "update-available") {
      var t = json.target && json.target.version ? json.target.version : "（版本号缺失）";
      return { state: "ok", text: "有新版本：" + t };
    }
    if (v === "manifest-incomplete") {
      return { state: "warn", text: "发布清单不完整（" + ((json.missing || []).join(", ") || json.error || "") + "）。" };
    }
    if (v === "verify-failed") {
      return { state: "warn", text: "清单校验失败（" + ((json.invalid || []).join(", ") || json.error || "") + "）。" };
    }
    return { state: "error", text: "未知判定：" + String(v) };
  }

  return {
    EXPECTED_PRODUCT: EXPECTED_PRODUCT,
    OFFICIAL_ORIGIN: OFFICIAL_ORIGIN,
    OFFICIAL_LOGIN_URL: OFFICIAL_LOGIN_URL,
    OFFICIAL_SETTINGS_URL: OFFICIAL_SETTINGS_URL,
    parseHealth: parseHealth,
    isReady: isReady,
    decideConnection: decideConnection,
    normalizeServerUrl: normalizeServerUrl,
    describeClientCheck: describeClientCheck
  };
});
