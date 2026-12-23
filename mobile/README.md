# Stand 手机端壳（切片⑥ A-1 · 壳内本地原点）

把 Stand 引擎控制台装进手机：纯客户端壳（设备类型 `mobile-client`）。**A-1（台账 #5954，报告 2026-12-23 §7.2 路线 A）**起，壳自带界面包（`www/console/`，由 `scripts/copy-bundle.mjs` 从仓库 `build/web-dist` 拷入）并从**壳内本地原点**（Android `https://localhost` / iOS `capacitor://localhost`，都是安全上下文）加载控制台——不再整页跳引擎局域网地址；引擎面的 API/WS 调用经**原生通道**（CapacitorHttp 免 CORS 直连 + ShellBridge `ws*` 原生 WebSocket 桥）重写到引擎基址。断网/引擎不可达时壳页照常渲染（本地界面包兜底，不赌 SW），给出离线态与重试。界面包带清单 schema=1（`console/assets/manifest.json`：version/webFingerprint/entry/files 逐文件 sha256）——打包期全量校验（copy-bundle.mjs）+ 启动期入口文件复校（boot.js，错则兜底错误面）。12-19 稿取消的是**桌面**壳回环源（引擎同机场景）；手机端界面包落地本地原点不推翻该裁定，手机纯客户端口径不变。

## 目录

```
mobile/
  package.json / package-lock.json   # Capacitor 7（core/cli/android/ios，已锁定）
  capacitor.config.json              # appId space.mystand.mobile / webDir www / CapacitorHttp enabled（A-1 原生通道）
  www/                               # 壳启动页：引擎地址、health 检测、离线态、界面包版本读数、检查更新
    assets/shell-core.js             # 连接判定核心（与桌面 engine.rs 同语义；node --test 覆盖）
    assets/shell-net-core.js         # A-1 重写规则核心（/api/ 面与 /ws 的引擎重定向；node --test 覆盖）
    console/                         # 壳内界面包（生成物，gitignore；scripts/copy-bundle.mjs 拷入+校验）
  ios/                               # iOS 平台目录（Windows 上已生成；pod install 留给 Mac）
    build-on-mac.sh                  # ★ Mac 一键构建脚本（6/8 步先跑 copy-bundle.mjs）
  ios-plugin/ShellBridge/            # iOS 宿主桥本地 Pod（info/probe/checkUpdate/getJson + mic* + ws*）
  android/                           # Android 平台目录（按 01:11 令冻结现状；ShellBridgePlugin.java 同契约）
  scripts/                           # build-android.cmd（4/6 步跑 copy-bundle.mjs）/ copy-bundle.mjs / gen-icons.py
  tests/                             # shell-core / console-net / recording-capture-bridge（node --test）
  evidence/                          # 取证
```

## A-1 壳内本地原点（切片⑥，2026-12-23）

- **构建**：`npm run build:bundle`（= `node scripts/copy-bundle.mjs`）→ 跑仓库 `scripts/build-web.mjs`（与引擎 jar 同一 dist 形态）→ 拷入 `www/console/` → 生成 `console/assets/boot.js`（内嵌清单 sha256 + 内联 shell-net-core + 引擎基址重写补丁）→ 打包期全量 sha256 校验。Android/iOS 构建脚本都会先跑这一步；`cap sync` 把它带进 App。
- **运行**：boot.js 读存址（`localStorage stand.mobile.server`）→ 注入 `__NF_ENGINE_BASE__` 与 `__NF_CLIENT_VERSION__`（= 打包时仓库 VERSION，握手兼容窗按它判，超窗时引擎回 clientCompat、控制台给升级提示）→ 补丁 fetch/XHR（`/api/` 绝对路径重写到引擎；其余不动）与 WebSocket（`wss://localhost/ws…` 重写为引擎 ws，走 ShellBridge `wsOpen/wsSend/wsClose` + `wsEvent`；无桥时退直连重写）→ 入口文件 sha256 复校（错则兜底面 + window.stop）→ 透传引擎伺服面注入的 `__NF_LOGIN_HINT__`（原样，缺键不行为）。
- **引擎零改动**：本地原点 hostname=localhost 命中控制台自带的 `isLocalConsoleOrigin` 闸（web/js/ws.js:1557）⇒ 近路/环回整页跳腿自禁；CORS 不需要（原生层不过 CORS）；`/api/static-manifest` 既有即用（壳启动页读它和壳内界面包版本比对展示）。
- **兜底**：有存址启动即自探一次——通则直进本地控制台，不通则离线态（原因 + 重试 + 「仍要打开界面」强开本地包）。登录走控制台自身登录腿（官网 portal 铸票回座；壳不自造登录卡，#5872 令维持）。

## Mac 上一条命令出包（iOS）

```bash
cd mobile
export IPHONE_UDID=00008101-XXXXXXXXXXXXXXXX   # Xcode → Devices 里查
./ios/build-on-mac.sh
```

Xcode 27.3 最低支持 **iOS 15.0** 部署目标（仓内已对齐：App 工程与 `Podfile` platform 均为 15.0，`post_install` 钩子把所有 Pods target 钉到 15.0，`pod install` 不会回退；`.gitattributes` 已锁 `*.sh` 检出为 LF，Windows 检出不再把脚本带成 CRLF）。签名团队自动解析优先读证书 subject 的 **OU**（那才是签发团队 ID，本例 `2Z93P9J26F`；证书 CN 尾部括号串不是团队 ID），探测拿错时显式指定：`TEAM=2Z93P9J26F ./ios/build-on-mac.sh`。免费个人团队的描述文件 **7 天过期**（本例 2026-12-29 到期），到期装机重跑本脚本重签即可。

脚本每一步失败都会打印**用户目录级**的补救命令（不自动装全局软件）；缺 CocoaPods 给 `gem install cocoapods --user-install`，缺签名身份给 Xcode 登录 Apple ID 的人工步骤。首次前置（一次性，人工）：

1. Xcode → Settings… → Accounts → 登录 Apple ID（免费个人团队，签名 7 天有效，到期重跑脚本重签，按 12-18 设计稿裁定④）。
2. iPhone 连 Mac 并信任；iOS 16+ 打开 设置 → 隐私与安全性 → 开发者模式。
3. 首次启动 App：设置 → 通用 → VPN与设备管理 → 信任开发者。

## 首次启动要填什么（作者）

- **引擎地址**：壳首页填引擎所在机器的局域网地址（如 `192.168.1.10:6138`）。端口规则与桌面端同源：显式指定 > `NEBFLOW_GATEWAY_PORT` > 默认 6138。有存址时下次启动自动连接。
- **检测**：壳原生探测 `GET /api/health`（绕开 CORS）。`stand` 引擎且就绪 → **自动进入壳内本地控制台**（不再整页跳引擎地址）；其它产品/未就绪/不可达 → 红字拒绝原因 + 重试 + 「仍要打开界面（壳内界面包）」，不猜不硬连（桌面 `engine.rs` 同语义，手机端没有 Launch 分支——纯客户端不拉起引擎）。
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
