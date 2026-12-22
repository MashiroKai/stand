/* Stand mobile shell — launcher page glue (login-first, 段 2M+).
 *
 * 主路径（作者 2026-12-22 13:13 令：手机端不出现「填引擎地址」硬核连接界面）：
 * 登录（Stand 账号）→ 官网个人主页 → 设备列表选择控制台 → 进入控制台；服务器直连
 * 收进高级「服务器选择」。主路径只发生「页面导航」——WebView 从 capacitor://localhost
 * 跳官网、官网铸票跳引擎控制台；控制台页面与其 API/WS 对引擎同源，零跨源 fetch，
 * 天然无 CORS 问题。
 *
 * Bridge contract (宿主桥, per design 12-18 约束10c — semantic names, plain
 * JSON in/out, natively implementable):
 *   ShellBridge.info()                     -> {appVersion, build, platform, kind}
 *   ShellBridge.probe({url})               -> {ok, health|error}   (native GET /api/health, no CORS)
 *   ShellBridge.checkUpdate({server,version}) -> {status, json|error} (native POST /api/update/client-check,
 *                                            kind=mobile-client, platform=android|ios)
 *                                            （更新检查 UI 已随 13:13 令退役；桥方法保留为跨端契约）
 * In a plain browser (dev/screenshots) the calls fall back to fetch().
 */
(function () {
  "use strict";

  var Core = window.StandShellCore;
  var SHELL_VERSION = "0.3.0"; // keep in sync with mobile/package.json
  var LS_KEY = "stand.mobile.server";

  function plugins() {
    return (window.Capacitor && window.Capacitor.Plugins) || {};
  }

  var bridge = {
    info: function () {
      var p = plugins().ShellBridge;
      if (p && p.info) return p.info().then(function (r) { return r.value || r; });
      return Promise.resolve({ appVersion: SHELL_VERSION, build: "web", platform: "web-dev", kind: "mobile-client", native: false });
    },
    probe: function (url) {
      var p = plugins().ShellBridge;
      if (p && p.probe) return p.probe({ url: url }).then(function (r) { return r.value || r; });
      return fetch(url + "/api/health").then(function (res) { return res.json(); })
        .then(function (json) { return { ok: true, health: json }; })
        .catch(function (e) { return { ok: false, error: String((e && e.message) || e) }; });
    },
    checkUpdate: function (server, version, platform) {
      var p = plugins().ShellBridge;
      if (p && p.checkUpdate) return p.checkUpdate({ server: server, version: version, platform: platform }).then(function (r) { return r.value || r; });
      return fetch(server + "/api/update/client-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "mobile-client", version: version, platform: platform })
      }).then(function (res) {
        return res.json().then(
          function (json) { return { status: res.status, json: json }; },
          function () { return { status: res.status, json: null }; }
        );
      }).catch(function (e) { return { status: 0, error: String((e && e.message) || e) }; });
    }
  };

  function $(id) { return document.getElementById(id); }

  function setHealthState(state, title, detail) {
    var card = $("health");
    card.classList.remove("hidden", "ok", "refuse", "busy");
    card.classList.add(state);
    $("health-title").textContent = title;
    $("health-detail").textContent = detail || "";
  }

  function renderRows(pairs) {
    var dl = $("health-rows");
    dl.innerHTML = "";
    pairs.forEach(function (pr) {
      if (pr[1] == null || pr[1] === "") return;
      var dt = document.createElement("dt");
      var dd = document.createElement("dd");
      dt.textContent = pr[0];
      dd.textContent = pr[1];
      dl.appendChild(dt); dl.appendChild(dd);
    });
  }

  function init() {
    bridge.info().then(function (info) {
      var ver = (info && info.appVersion) || SHELL_VERSION;
      var plat = (info && info.platform) || "web-dev";
      var webDev = !info || info.native === false;
      $("shell-info").textContent = "手机客户端 · v" + ver + " · " + plat + (webDev ? " · 浏览器开发模式" : "");
      $("foot-version").textContent = "Stand mobile shell v" + ver + " · kind=mobile-client";
      if (webDev) {
        var note = $("bridge-note");
        if (note) note.classList.remove("hidden");
      }
    });
    var saved = "";
    try { saved = localStorage.getItem(LS_KEY) || ""; } catch (e) {}
    if (saved) $("server").value = saved;
  }

  function probe() {
    var base = Core.normalizeServerUrl($("server").value);
    if (!base) {
      setHealthState("refuse", "地址没填对", "填引擎所在机器的地址，例如 192.168.1.10:6138。");
      $("btn-connect").classList.add("hidden");
      return;
    }
    $("server").value = base;
    try { localStorage.setItem(LS_KEY, base); } catch (e) {}
    $("btn-probe").disabled = true;
    $("btn-connect").classList.add("hidden");
    setHealthState("busy", "正在检测…", base);

    bridge.probe(base).then(function (r) {
      $("btn-probe").disabled = false;
      if (!r || r.ok === false) {
        var d = Core.decideConnection(null, Core.EXPECTED_PRODUCT);
        setHealthState(d.action === "connect" ? "ok" : "refuse", d.title, (r && r.error) ? d.detail + "（" + r.error + "）" : d.detail);
        return;
      }
      var h = Core.parseHealth(r.health);
      var d = Core.decideConnection(h, Core.EXPECTED_PRODUCT);
      setHealthState(d.action === "connect" ? "ok" : "refuse", d.title, d.detail);
      renderRows([
        ["引擎名", h && h.deviceName],
        ["引擎版本", h && h.version],
        ["设备 ID", h && h.deviceId],
        ["状态", h && (h.status || h.phase)]
      ]);
      if (d.action === "connect") {
        var btn = $("btn-connect");
        btn.classList.remove("hidden");
        btn.onclick = function () { window.location.href = base + "/"; };
      }
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    init();
    $("btn-login").addEventListener("click", function () { window.location.href = Core.OFFICIAL_LOGIN_URL; });
    $("link-home").addEventListener("click", function (ev) {
      ev.preventDefault();
      window.location.href = Core.OFFICIAL_SETTINGS_URL;
    });
    $("btn-probe").addEventListener("click", probe);
    $("server").addEventListener("keydown", function (ev) { if (ev.key === "Enter") probe(); });
  });
})();
