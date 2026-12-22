/*
 * Stand mobile shell — official entry points (pure constants).
 *
 * 台账 #5872（作者 2026-12-22 17:57 令「手机端 我要的是这个登录界面和这个控制台」）：
 * 壳的两张面 = 官网两张页面本身，不再自造。壳首屏 splash 落地即前往
 * OFFICIAL_ENTRY_URL（官网 /portal，stand web proxy.ts portalGate 服务端智能路由）：
 *   未登录 → 302 /login?next=%2Fportal（登录面 = mystand.space 登录页；登录回跳由
 *            官网 nf_next cookie 接力 → /portal → 302 /settings#devices）；
 *   已登录 → 302 /settings#devices（控制台面 = mystand.space「我的设备」页）；
 *   会话过期 → 下次冷启动自然回到登录页。
 * 设备行播放钮 → 官网 /portal?device= 铸一次性票 → 引擎控制台（与官网同一条链路）。
 *
 * Browser + Node dual module (no build step; consumed by www/index.html and
 * by tests/shell-core.test.mjs).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.StandShellCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var OFFICIAL_ORIGIN = "https://mystand.space";
  var OFFICIAL_ENTRY_URL = OFFICIAL_ORIGIN + "/portal";
  var OFFICIAL_LOGIN_URL = OFFICIAL_ORIGIN + "/login";
  var OFFICIAL_SETTINGS_URL = OFFICIAL_ORIGIN + "/settings";

  return {
    OFFICIAL_ORIGIN: OFFICIAL_ORIGIN,
    OFFICIAL_ENTRY_URL: OFFICIAL_ENTRY_URL,
    OFFICIAL_LOGIN_URL: OFFICIAL_LOGIN_URL,
    OFFICIAL_SETTINGS_URL: OFFICIAL_SETTINGS_URL
  };
});
