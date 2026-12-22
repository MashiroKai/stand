# Stand 手机端壳（段 2M+ · iOS 优先 · 官网页面即壳面）

把 Stand 装进手机：纯客户端壳（设备类型 `mobile-client`），**壳的两张面就是官网 mystand.space 的两张页面本身（作者 2026-12-22 17:57 令，台账 #5872）**：登录面 = 官网登录页（/login），控制台面 = 官网「我的设备」页（/settings）。壳不再自造任何界面（#5862 自造 .nfc 登录卡随 17:19 令退役；「服务器选择」硬核连接面随 splash 化一并退役，原生桥 info/probe/checkUpdate 保留为跨端契约）。

**首屏 = 一张过场 splash，落地即自动前往官网 `/portal` 智能路由**（stand web `proxy.ts` portalGate，生产实测 302 生效）：未登录 → 302 `/login?next=%2Fportal`（官网登录页，登录后经官网 `nf_next` cookie 回 `/portal` 再 302 `/settings#devices`）；已登录 → 302 `/settings#devices`（官网「我的设备」页直达）；会话过期 → 下次冷启动自然回登录页。壳内零会话检测代码，登录回跳全部是官网服务端逻辑。设备行播放钮 → 官网 `/portal?device=` 铸一次性票 → 引擎控制台，控制台页面与其 API/WS 对引擎同源，**零跨源 fetch，无 CORS 问题**。作者令 2026-12-20 01:11：iOS 优先；Android 工程冻结（不删、暂不投入）。

## 目录

```
mobile/
  package.json / package-lock.json   # Capacitor 7（core/cli/android/ios，已锁定）；版本 0.4.0（官网页面即壳面版）
  capacitor.config.json              # appId space.mystand.mobile / appName Stand / webDir www
                                     # server.allowNavigation=["*"]：官网与控制台票域名都在壳内 WebView 导航（不弹 Safari）
  www/                               # 过场 splash（字标 + spinner），落地即 location.replace 到官网 /portal
    assets/shell-core.js             # 官网入口常量（ORIGIN/ENTRY/LOGIN/SETTINGS；node --test 覆盖）
    assets/shell.js                  # launcher glue：location.replace(OFFICIAL_ENTRY_URL)
  ios/                               # iOS 平台目录（Windows 上已生成；pod install 留给 Mac）
    build-on-mac.sh                  # ★ Mac 一键构建脚本（step 9 产物自检：壳桥编入 + ATS 放行）
  ios-plugin/ShellBridge/            # iOS 宿主桥本地 Pod（info/probe/checkUpdate；static_framework）
  android/                           # Android 平台目录（按 01:11 令冻结现状）
  scripts/                           # build-android.cmd（冻结，缺 SDK 未跑通）/ gen-icons.py
  evidence/                          # 取证
```

## 2026-12-22 上午「连不上」根因（定论，装机 v0.1.0）

1. **壳桥没生效（根因之首）**：装机 App 标题是「浏览器开发模式」= `ShellBridge` 原生桥运行时不存在（壳桥 podspec 原为动态 framework，桥接类没并进宿主主二进制，Capacitor 的插件注册看不见它）。于是 `probe()` 退化为 WKWebView 里 `capacitor://localhost` 起点的**跨源 fetch**。修复：`ShellBridge.podspec` 加 `s.static_framework = true`（0.2.0）；构建脚本 step 9 增加产物自检——主二进制里必须找得到 `ShellBridgePlugin`，否则构建直接失败并给修复提示，杜绝再装出「浏览器开发模式」的包。
2. **引擎 CORS 白名单不含壳 origin（代码 + 在役引擎实测双证）**：引擎（http4s/Ember）无全局 CORS 中间件；/api/health 的 CORS 头只在「socket 对端是环回 ∧ Origin ∈ {官网门户, 中继}」白名单时发，`capacitor://localhost` 不在名单。本机对在役 :6138 实测：capacitor origin 拿到 200 但**零 CORS 头**（WKWebView 拒读 ⇒ 统一报 `(Load failed)`）；同端口官网 origin 则正常拿到 CORS 头。登录路线全程同源/导航，不触发此问题。
3. **地址本身不可达**：`100.94.94.15` 是本机 Tailscale 地址（手机不登录 Tailscale 不可达）；`100.65.27.162` 虽落在 100.64/10 CGNAT 段，但它**不是 Tailscale**，是本机 WLAN 在校园网（ustc.edu.cn）的地址——手机须连同一校园 Wi-Fi 才可能通，且受校园网终端隔离限制；本机以太网口未插，没有家用局域网地址。登录路线不需要任何地址。
4. **ATS 不是问题**：装机包 Info.plist 已带 `NSAllowsArbitraryLoads=true`（0.2.0 起直接入库，不经脚本的手工 Xcode 构建也不丢）。

## Mac 上一条命令出包（iOS）

```bash
cd mobile
export IPHONE_UDID=00008101-XXXXXXXXXXXXXXXX   # Xcode → Devices 里查
./ios/build-on-mac.sh
```

Xcode 26.4+ 需要 **iOS 15.0** 部署目标（仓内已对齐：App 工程、Podfile、壳桥 podspec 均为 15.0，`Podfile` 的 `post_install` 会把所有 Pods target 钉到 15.0，`pod install` 不会回退）。签名团队自动探测误判（钥匙串证书与 Xcode 登录团队不一致）时，显式指定团队 ID：`TEAM=2Z93P9J26F ./ios/build-on-mac.sh`。

脚本每一步失败都会打印**用户目录级**的补救命令（不自动装全局软件）；缺 CocoaPods 给 `gem install cocoapods --user-install`，缺签名身份给 Xcode 登录 Apple ID 的人工步骤。新增 **step 9 产物自检**：壳桥 `ShellBridgePlugin` 必须编进主二进制 + ATS 放行必须在产物 Info.plist，两闸任一失败即报错并给修复提示。首次前置（一次性，人工）：

1. Xcode → Settings… → Accounts → 登录 Apple ID（免费个人团队，签名 7 天有效，到期重跑脚本重签，按 12-18 设计稿裁定④）。
2. iPhone 连 Mac 并信任；iOS 16+ 打开 设置 → 隐私与安全性 → 开发者模式。
3. 首次启动 App：设置 → 通用 → VPN与设备管理 → 信任开发者。

## 首次启动（作者）

- 打开 App → 过场 splash 一闪 → 自动进 **mystand.space /portal**：未登录落在**官网登录页**（与作者 17:57 截图同一页），登录后自动落**官网「我的设备」页**；已登录过则冷启动直达「我的设备」页。
- 设备列表点**深色圆播放钮** → 官网 `/portal?device=` 自动铸一次性票进入控制台（与官网完全同一条链路）。
- 登录态存 WebView 常规 cookie（官网 httpOnly 会话 cookie，WKWebView 默认共享存储，壳零 cookie 自定义代码），杀 App 重开不丢；会话过期自动回登录页。
- 链路现状（2026-12-22 晚实测）：登录页 / 「我的设备」页在手机上已真实走通（作者 17:57–17:58 两张截图即 iPhone 实拍）。**控制台铸票一跳仍暴露在中继 504 `portal_cycle_timeout` 风险下**——病灶是引擎上行 inbox 满载（stand 仓 `PortalTunnelBridge.WsQueueSlots=64`），根治批 #5848 已在 stand 仓 `fix/neblink-uplink-congestion-20261222` 就绪、用户侧 504 漂亮错误面（有界自动重试）已在 link-server 仓 `feat/portal-504-face-5838-20261222` 就绪，两支均待列车合入后随部署生效。
- 说明：壳的「检查更新」按钮已随 13:13 令退役；splash 化后浏览器侧判定核心（parseHealth/decideConnection 等）一并从 shell-core 删除（git 历史可考），原生桥三方法保留为跨端契约。

## Android（冻结）

`android/` 已生成（Capacitor 7 模板 + ShellBridgePlugin.java + 占位图标 + cleartext 放行）。缺 Android SDK 未出包；`scripts/build-android.cmd` 是一键脚本（本机 Gradle 发行版下载 SSL 失败也已在证据里）。按作者 2026-12-20 01:11 令不再投入，需要时从 `npm ci` 重新起步。壳桥 Android 侧同契约（info/probe/checkUpdate）。
