/*
 * Stand mobile shell — launcher glue.
 *
 * 台账 #5872（作者 2026-12-22 17:57 令）：登录面/控制台面直接用官网 mystand.space
 * 的页面（登录页 + 「我的设备」控制台页），壳不再自造任何界面。本地页只是过场
 * splash：落地即 replace 到官网 /portal 智能路由（shell-core.OFFICIAL_ENTRY_URL）。
 * 用 location.replace 而非 location.href：返回键不应回到 splash——回退应当退出壳。
 */
(function () {
  "use strict";

  var Core = window.StandShellCore;

  // 脚本在 body 末尾加载，DOM 已就绪，直接起跳（splash 只在官网首响前刷一瞬）。
  window.location.replace(Core.OFFICIAL_ENTRY_URL);
})();
