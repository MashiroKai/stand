# Stand 手机端壳（段 2M · iOS 优先）

把 Stand 引擎控制台装进手机：纯客户端壳（设备类型 `mobile-client`），用系统 WebView 加载**本机或局域网引擎自己伺服的控制台页面**（引擎是唯一界面与数据来源，壳不复制界面、不另起本地源）。作者 2026-12-20 01:11 令：**iOS 优先**（作者用 iPhone 要先用上）；Android 工程保持现状冻结（不删、暂不投入）。

## 目录

```
mobile/
  package.json / package-lock.json   # Capacitor 7（core/cli/android/ios，已锁定）
  capacitor.config.json              # appId space.mystand.mobile（占位，需作者确认）/ appName Stand / webDir www
  www/                               # 壳启动页：引擎地址、health 检测、版本信息位、检查更新
    assets/shell-core.js             # 连接判定核心（与桌面 engine.rs 同语义；node --test 覆盖）
  ios/                               # iOS 平台目录（Windows 上已生成；pod install 留给 Mac）
    build-on-mac.sh                  # ★ Mac 一键构建脚本（见下）
  ios-plugin/ShellBridge/            # iOS 宿主桥本地 Pod（info/probe/checkUpdate）
  android/                           # Android 平台目录（按 01:11 令冻结现状）
  scripts/                           # build-android.cmd（冻结，缺 SDK 未跑通）/ gen-icons.py
  evidence/                          # 取证
```

## Mac 上一条命令出包（iOS）

```bash
cd mobile
export IPHONE_UDID=00008101-XXXXXXXXXXXXXXXX   # Xcode → Devices 里查
./ios/build-on-mac.sh
```

Xcode 26.4+ 需要 **iOS 15.0** 部署目标（仓内已对齐：App 工程与 Podfile platform 均为 15.0，`Podfile` 的 `post_install` 钩子会把所有 Pods target 钉到 15.0，`pod install` 不会回退）。签名团队自动探测误判（钥匙串证书与 Xcode 登录团队不一致）时，显式指定团队 ID：`TEAM=2Z93P9J26F ./ios/build-on-mac.sh`。

脚本每一步失败都会打印**用户目录级**的补救命令（不自动装全局软件）；缺 CocoaPods 给 `gem install cocoapods --user-install`，缺签名身份给 Xcode 登录 Apple ID 的人工步骤。首次前置（一次性，人工）：

1. Xcode → Settings… → Accounts → 登录 Apple ID（免费个人团队，签名 7 天有效，到期重跑脚本重签，按 12-18 设计稿裁定④）。
2. iPhone 连 Mac 并信任；iOS 16+ 打开 设置 → 隐私与安全性 → 开发者模式。
3. 首次启动 App：设置 → 通用 → VPN与设备管理 → 信任开发者。

## 首次启动要填什么（作者）

- **引擎地址**：壳首页填引擎所在机器的局域网地址（如 `192.168.1.10:6138`）。端口规则与桌面端同源：显式指定 > `NEBFLOW_GATEWAY_PORT` > 默认 6138。
- **检测**：壳原生探测 `GET /api/health`（绕开 CORS）。`stand` 引擎且就绪 → 绿色「进入控制台」；其它产品/未就绪/不可达 → 红字拒绝原因，不猜不硬连（桌面 `engine.rs` 同语义，手机端没有 Launch 分支——纯客户端不拉起引擎）。
- **登录**：进控制台后在页面里登录（壳不存凭据、不管配对）；壳的「检查更新」对接 `POST /api/update/client-check`（`kind=mobile-client`，未登录时如实显示 403 credential-required）。

## Android（冻结）

`android/` 已生成（Capacitor 7 模板 + ShellBridgePlugin.java + 占位图标 + cleartext 放行）。缺 Android SDK 未出包；`scripts/build-android.cmd` 是一键脚本（本机 Gradle 发行版下载 SSL 失败也已在证据里）。按作者 2026-12-20 01:11 令不再投入，需要时从 `npm ci` 重新起步。
