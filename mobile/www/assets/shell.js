/* Stand mobile shell — launcher page glue (Stage 2M scaffold).
 *
 * Bridge contract (宿主桥, per design 12-18 约束10c — semantic names, plain
 * JSON in/out, natively implementable):
 *   ShellBridge.info()                     -> {appVersion, build, platform, kind}
 *   ShellBridge.probe({url})               -> {ok, health|error}   (native GET /api/health, no CORS)
 *   ShellBridge.checkUpdate({server,version}) -> {status, json|error} (native POST /api/update/client-check,
 *                                            kind=mobile-client, platform=android|ios)
 * In a plain browser (dev/screenshots) the calls fall back to fetch().
 */
(function () {
  "use strict";

  var Core = window.StandShellCore;
  var SHELL_VERSION = "0.1.0"; // keep in sync with mobile/package.json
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

  var shellPlatform = "android";

  function init() {
    bridge.info().then(function (info) {
      shellPlatform = info && info.platform === "ios" ? "ios" : "android";
      var ver = (info && info.appVersion) || SHELL_VERSION;
      var plat = (info && info.platform) || "android";
      $("shell-info").textContent = "手机客户端 · v" + ver + " · " + plat + (info && info.native === false ? " · 浏览器开发模式" : "");
      $("foot-version").textContent = "Stand mobile shell v" + ver + " · kind=mobile-client";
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

  function checkUpdate() {
    var base = Core.normalizeServerUrl($("server").value);
    var out = $("check-result");
    if (!base) { out.textContent = "先填引擎地址再检查更新。"; out.className = "check-result err"; return; }
    out.textContent = "检查中…"; out.className = "check-result";
    bridge.checkUpdate(base, SHELL_VERSION, shellPlatform).then(function (r) {
      var d = Core.describeClientCheck(r && r.json, r && r.status);
      out.textContent = d.text;
      out.className = "check-result " + (d.state === "ok" ? "ok" : (d.state === "warn" || d.state === "need-auth" || d.state === "invalid" || d.state === "error") ? (d.state === "ok" ? "ok" : "err") : "");
      if (d.state === "warn") out.className = "check-result warn";
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    init();
    $("btn-probe").addEventListener("click", probe);
    $("btn-check").addEventListener("click", checkUpdate);
    $("server").addEventListener("keydown", function (ev) { if (ev.key === "Enter") probe(); });
  });
})();
