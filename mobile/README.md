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
  ios-plugin/ShellBridge/            # iOS 宿主桥本地 Pod（info/probe/checkUpdate + mic* 原生直录）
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

脚本每一步失败都会打印**用户目录级**的补救命令（不自动装全局软件）；缺 CocoaPods 给 `gem install cocoapods --user-install`，缺签名身份给 Xcode 登录 Apple ID 的人工步骤。首次前置（一次性，人工）：

1. Xcode → Settings… → Accounts → 登录 Apple ID（免费个人团队，签名 7 天有效，到期重跑脚本重签，按 12-18 设计稿裁定④）。
2. iPhone 连 Mac 并信任；iOS 16+ 打开 设置 → 隐私与安全性 → 开发者模式。
3. 首次启动 App：设置 → 通用 → VPN与设备管理 → 信任开发者。

## 首次启动要填什么（作者）

- **引擎地址**：壳首页填引擎所在机器的局域网地址（如 `192.168.1.10:6138`）。端口规则与桌面端同源：显式指定 > `NEBFLOW_GATEWAY_PORT` > 默认 6138。
- **检测**：壳原生探测 `GET /api/health`（绕开 CORS）。`stand` 引擎且就绪 → 绿色「进入控制台」；其它产品/未就绪/不可达 → 红字拒绝原因，不猜不硬连（桌面 `engine.rs` 同语义，手机端没有 Launch 分支——纯客户端不拉起引擎）。
- **登录**：进控制台后在页面里登录（壳不存凭据、不管配对）；壳的「检查更新」对接 `POST /api/update/client-check`（`kind=mobile-client`，未登录时如实显示 403 credential-required）。

## 壳内原生直录（App 内录音 + 聊天语音球；2026-12-23）

App 把控制台页加载在 `http://<局域网IP>:6138` —— **非安全上下文**里 WKWebView/Chromium 不暴露 `navigator.mediaDevices`（getUserMedia 仅限安全上下文），页面的 Web 采集（getUserMedia/AudioWorklet/MediaRecorder）全灭（录音页显示「浏览器不支持」、聊天语音球云端转写腿报错）。因此 ShellBridge 两端各补一组**原生麦克风采集**方法，页面侧在 `recordingCapture.js`（`openBridgeMicSession`，运行时特征探测，无桥/旧版 App 不生效、照旧走 Web 路径）。消费方两处、同一套契约（不另设第二接口）：

- 录音面板：`startPcmCapture`（新核心，1s 块）与手机列表页旧链路 `startCapture/stopCapture`（拼 16k WAV 上传）。
- 聊天语音球（voiceEngine 云转写腿）：`cloudStartBridge` 直连 `openBridgeMicSession`（`chunkSamples: 4000` = 250ms 细粒度段切）→ 解码 Float32（`pcm16BytesToFloat32`）→ 复用整条切片/WS 转写管线；音量照旧由 `onMicChunk` 自算 RMS → `dispatchMicVolume` 供 orb（云腿单一电源原则不变，micOrb 零改动——其 VoiceTap 无 mediaDevices 时本就静默降级）。仅云转写腿（`sttConfigured`）可修；**Web Speech 腿（浏览器原生 SpeechRecognition）在 WKWebView 里不可用且无法桥接**——App 内语音球需配置云端 STT 引擎，纯 Web Speech 仍报「浏览器不支持」。
- 契约：`micStart({sampleRate, channels, chunkSamples})` / `micPause` / `micResume` / `micCancel` → `{ok:true}`；`micStop()` → `{ok:true, samples, durationS, chunks, lastChunk?}`（最后半块随结果回吐，顺序确定）；事件 `micChunk {seq, samples, durationMs, b64}`（16k 单声道 PCM16 小端裸字节 base64，块长由 chunkSamples 定）、`micLevel {level}`（原始 RMS ~10Hz，JS 侧平滑）、`micError {error}`（中断等致命错误）。
- iOS：`AVAudioEngine` + `AVAudioConverter`（硬件率→16k），`AVAudioSession` `.playAndRecord`/`.voiceChat`（回声消除），权限走系统弹窗 —— **依赖 Info.plist 的 `NSMicrophoneUsageDescription`（已加）**；模拟器/真机构建用 `ios/build-on-mac.sh`（此前流水线临时补的 ATS/本地网络键与本键互不影响）。
- Android：`AudioRecord`（16k 单声道 PCM16）+ `AcousticEchoCanceler/NoiseSuppressor`（可用即开），权限走 Capacitor `@Permission(microphone)` 运行时弹窗 —— **依赖 AndroidManifest 的 `RECORD_AUDIO`（已加）**。Android 工程仍按 01:11 令冻结（本次仅补齐同一契约，未做构建投入）。
- 单测：`tests/recording-capture-bridge.test.mjs`（node --test：探测/降级/块解码/往返变换/暂停/停止回吐/WAV 拼装/错误码映射/chunkSamples 透传）+ `tests/voice-bridge.spec.mjs`（playwright：桥块→切片→WS transcribe 16k WAV→落输入框→stop micCancel、权限拒绝、旧壳降级桥零调用）。

## Android（冻结）

`android/` 已生成（Capacitor 7 模板 + ShellBridgePlugin.java + 占位图标 + cleartext 放行）。缺 Android SDK 未出包；`scripts/build-android.cmd` 是一键脚本（本机 Gradle 发行版下载 SSL 失败也已在证据里）。按作者 2026-12-20 01:11 令不再投入，需要时从 `npm ci` 重新起步。
