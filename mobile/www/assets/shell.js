/* Stand mobile shell — launcher page glue (Slice ⑥ A-1: 壳内本地原点).
 *
 * Slice ⑥ A-1 (台账 #5954, report 2026-12-23 §7.2 路线 A): the console no
 * longer loads from the engine's LAN http origin by whole-page jump. The UI
 * bundle is installed into the shell (www/console/, by scripts/copy-bundle.mjs)
 * and served from this shell's own local origin; 「进入控制台」 now navigates
 * to console/index.html — a local page whose engine-facing calls ride the
 * native channel (CapacitorHttp fetch/XHR + ShellBridge ws*, patched by the
 * generated console/assets/boot.js).
 *
 * Bridge contract (宿主桥, per design 12-18 约束10c — semantic names, plain
 * JSON in/out, natively implementable):
 *   ShellBridge.info()                     -> {appVersion, build, platform, kind}
 *   ShellBridge.probe({url})               -> {ok, health|error}   (native GET /api/health, no CORS)
 *   ShellBridge.checkUpdate({server,version}) -> {status, json|error} (native POST /api/update/client-check,
 *                                            kind=mobile-client, platform=android|ios)
 *   ShellBridge.getJson({url})             -> {status, json|raw|error} (native GET, for /api/static-manifest)
 * In a plain browser (dev/screenshots) the calls fall back to fetch().
 *
 * Offline fallback (A-1 兜底层): on boot with a saved address the shell
 * auto-probes once — reachable ⇒ straight into the local console; unreachable
 * ⇒ the launcher itself is the offline face (never a white screen: the bundle
 * is local, the launcher always renders) with 重试 and a 仍要打开界面 leg that
 * opens the bundled console anyway (it renders its own offline state).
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
    },
    getJson: function (url) {
      var p = plugins().ShellBridge;
      if (p && p.getJson) return p.getJson({ url: url }).then(function (r) { return r.value || r; });
      return fetch(url).then(function (res) {
        return res.json().then(
          function (json) { return { status: res.status, json: json }; },
          function () { return { status: res.status, raw: "" }; }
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

  /* 壳内界面包读数（清单 schema=1）：版本 + 与引擎静态清单的比对。 */
  function bundleVersionLocal() {
    return fetch("console/assets/manifest.json").then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (m) { return String(m && m.version) || ""; })
      .catch(function () { return ""; });
  }

  function engineBundleVersion(base) {
    return bridge.getJson(base + "/api/static-manifest").then(function (r) {
      if (!r || r.status !== 200 || !r.json) return "";
      return String((r.json && r.json.version) || "");
    }).catch(function () { return ""; });
  }

  function describeBundlePair(localV, engineV) {
    var Net = window.StandShellNet;
    var verdict = Net ? Net.compareBundleVersion(localV, engineV) : "unknown";
    if (!localV) return "壳内界面包未内置（构建时未拷贝，运行 npm run build:bundle）";
    var line = "壳内界面包 " + localV;
    if (!engineV) return line + "（引擎界面包版本未知）";
    if (verdict === "match") return line + " · 与引擎一致";
    if (verdict === "diff") return line + " · 引擎为 " + engineV + "（不一致时以更新 App 取新界面包）";
    return line + "（引擎界面包版本未知）";
  }

  function refreshBundleLine(base) {
    var el = $("bundle-info");
    if (!el) return;
    bundleVersionLocal().then(function (localV) {
      if (!base) { el.textContent = describeBundlePair(localV, ""); return; }
      engineBundleVersion(base).then(function (engineV) {
        el.textContent = describeBundlePair(localV, engineV);
      });
    });
  }

  function enterConsole() {
    window.location.href = "console/index.html";
  }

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
    if (saved) {
      $("server").value = saved;
      // A-1 兜底层：有存址先自探一次——通则直进本地控制台，不通则落离线态。
      probe(true);
    } else {
      refreshBundleLine("");
    }
  }

  function probe(auto) {
    var base = Core.normalizeServerUrl($("server").value);
    if (!base) {
      setHealthState("refuse", "地址没填对", "填引擎所在机器的地址，例如 192.168.1.10:6138。");
      $("btn-open-local").classList.add("hidden");
      return;
    }
    $("server").value = base;
    try { localStorage.setItem(LS_KEY, base); } catch (e) {}
    $("btn-probe").disabled = true;
    $("btn-open-local").classList.add("hidden");
    setHealthState("busy", auto ? "正在连接…" : "正在检测…", base);

    bridge.probe(base).then(function (r) {
      $("btn-probe").disabled = false;
      if (!r || r.ok === false) {
        var d = Core.decideConnection(null, Core.EXPECTED_PRODUCT);
        // 离线/连接失败态（A-1 兜底层）：壳页永不白屏，给出可读原因 + 重试 +
        // 强制打开本地界面包的腿。
        setHealthState("refuse", auto ? "离线：连不上引擎" : d.title,
          (r && r.error) ? d.detail + "（" + r.error + "）" : d.detail + " 可改地址后重试，或先打开壳内界面。");
        var open = $("btn-open-local");
        open.classList.remove("hidden");
        open.onclick = enterConsole;
        refreshBundleLine(base);
        return;
      }
      var h = Core.parseHealth(r.health);
      var d = Core.decideConnection(h, Core.EXPECTED_PRODUCT);
      if (d.action !== "connect") {
        setHealthState("refuse", d.title, d.detail);
        var open2 = $("btn-open-local");
        open2.classList.remove("hidden");
        open2.onclick = enterConsole;
        refreshBundleLine(base);
        return;
      }
      setHealthState("ok", "引擎就绪", "正在进入壳内控制台…");
      renderRows([
        ["引擎名", h && h.deviceName],
        ["引擎版本", h && h.version],
        ["设备 ID", h && h.deviceId],
        ["状态", h && (h.status || h.phase)]
      ]);
      refreshBundleLine(base);
      // A-1 主路径：不再整页跳引擎 origin——本地界面包已在壳内，直接进。
      enterConsole();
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
    $("btn-probe").addEventListener("click", function () { probe(false); });
    $("btn-check").addEventListener("click", checkUpdate);
    $("server").addEventListener("keydown", function (ev) { if (ev.key === "Enter") probe(false); });
  });
})();
