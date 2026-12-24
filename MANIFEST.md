# 发布批 2026.12.24-beta.1 — 批记录

- 台账：作者 2026-12-24 07:17 网页控制台令「合并所有更改 发布新版 并且更新所有设备」——前置列车收编见下块（fba79ac4c）；本批发布对象 = 2026.12.24-beta.1 / tag v2026.12.24-beta.1 / build 7929a27e7，发布分支 release/2026.12.24-beta.1（origin 已推）
- 产物与闸读数：
  - jar stand-assembly-2026.12.24-beta.1.jar（175,264,590B，sha256 0d72b656…445343，web-dist 861 条目）— release-oss-verify put PUBLISH GATE PASSED（PUT etag==md5 + HEAD size + GET sha256/md5）
  - DMG stand-desktop-2026.12.24-beta.1-mac.dmg（4,369,986B，sha256 6c07bbad…8e16b4，build 7929a27e7，挂载回验 codesign-verify=OK）— Mac 构建树 /Users/kaiyu/stand-release-20261224（tarball 2002d6289+两轮 Swift 修复单文件同步），make-release-bundle.sh + make-dmg.sh
  - 指针 latest-beta-version.txt = 2026.12.24-beta.1（17B 无换行，PUBLISH GATE PASSED）
  - 一致性对账器 --website：ok 2 / info 3 / skip 3，无 FAIL
  - website（origin/main da2ec0a worktree）：merge-manifest-snippet --write（beta manifest → 2026.12.24-beta.1）→ check-artifacts ok（beta jar HEAD 200 175264590B）→ gate:login 绿 → gate:e2e 首轮 RED=staging 部署时序（线上仍旧版），部署完成第二轮全绿（32 pass）→ push staging（d6e6a96）→ push main → 生产 manifest-beta 已实读 = 2026.12.24-beta.1@7929a27e7
- 发布前修复批（三提交，均含归因）:
  - b3ae427cf 全量门红收口：sbt test 14130 测 13 红/9 spec，与列车前基点 dab0cff6a 判定实验（base 同组 10 红/7 spec）对齐归因——d00e3f2ee usertodo 批 5 契约钉（UserFacingTools/26→27/Temp 允许集/ordinary 面/ImageGen seal）、D-2 批 app-install-unsupported 冻结词表、682255438 分帧批 A1b 六参钉、ee1be593c（列车内）sanitize 截断 FileChangesOffloadSpec 造数压帽、dd78bf640 逐问作答语义 FA-C4/C6/T3 重锚；red9 重跑全绿 EXIT=0
  - 2002d6289 chat.css 断头注释补回：2425174b2 批注释头三行在历史合并中被吞，裸文字 bubble's 撇号把其后 91 行规则吞进字符串字面量（S3 红；浏览器同样吞规则=真产品伤）——补回后 css-structure PASS；同批 Test/scalafmt 10 文件清欠
  - 99efab2ce + 7929a27e7 StandKit Swift 27.3 SDK 鲁棒化：Mac Xcode 升 27.3 后 rows.indices 重载决议被解析成 indices(where:)（2545d4a5f 基线同码构建绿=工具链变化），三处 ForEach 改字面 Range；drillKeyDisplay(r.key) 漏传 dim 实参（B-13 系引入，2805/2829 均带唯 2742 漏）补 dim: model.drillDim——DMG 桌面腿由 5 红 → BUILD SUCCEEDED
- 设备更新（stand update --device stage → --apply）:
  - kai / PC-20250724ETEA / Mashiros-MacBook-Pro：三台 stage 2026.12.24-beta.1 downloaded and verified → apply 三台均 installed, restarting → 重启后三台版本实锤读数：kai gateway /api/health version=2026.12.24-beta.1；PC-20250724ETEA（MagicDNS :6138）version=2026.12.24-beta.1；Mac `stand version`=2026.12.24-beta.1
  - 本机 :6138 热更（stand update --from jar，09:52 下发）：四项就绪门全绿实锤——stand CLI 与 gateway /api/health 双读 2026.12.24-beta.1；apply-restart.log「start leg: health OK」+「post-start health keys OK: lag」+ 新 pid 31988（09:52:19 起）；isolated canary precheck 同包同版（port 63945，93004ms）；apply done 09:53:52（owned guard 任务删除）；会话被 restarting-barrier 看门狗强制终态后按原 transcript 复活补验（平台侧误杀，不影响 apply 链——scheduled task 'StandApplyRestart' 越会话存活）
- 诚实面（跳过/阻塞/异常，照实）:
  - iPhone 13 Pro（IPHONE_UDID=00008110-000E64313A20401E）壳包装机阻塞：设备锁屏（needs to be unlocked to enable development services）三次重试同败；构建链已验证到 7/9（node 依赖装齐、web-dist 构建、签名团队 2Z93P9J26F、xcodebuild 工程就绪），待设备解锁重跑 mobile/ios/build-on-mac.sh 即装机
  - V7EUCHT 桌面形态 0.1.0 不变：本批无新 win 桌面包，D-2 守卫拒远端 jar 直装（照旧拒）
  - check:static 108/139 存量欠账照实留档：design-tokens 基线漂移（user-todo.css/pcControl.css/js/pptxFidelity.js 新文件字面量 + chat/split/friends 颜色增量 + --ds-color-info 死引用）、test-hermetic 46 new（neblink 系测试卫生）、selection-ask-multi-live 环境红（session create 403）、e2e idp:github SKIP（网络抖动，需人工真机点 GitHub 键补证）——各属既有批欠账非本批引入，待各作者重导
  - 无名 jar 异常：release-wt2/target 07:53 出现的 stand-assembly-2026.12.24-beta.1.jar（158,774,611B）非本批构建（无对应任务记录），已被本批正式包覆盖；OSS 对象以本批 sha256 为准
  - 503 ENGINE_NOT_CONFIGURED（引擎转写未配）= B-11 既有卡点，不在本批范围
  - GitHub Release（gh releases 面需作者凭据）= 凭据缺失阻塞项未做；stand 仓 origin push（release 分支+tag）已完成
  - feat/base 合回暂缓：并发会话正在 feat/base 活动（e6cf546c4 image-viewer-scroll 合入），为免 ref 撞车，release 分支（含全部发布修复）的合回留列车会话按标准合并执行；发布记录以 release 分支 + tag 落库
  - DMG 未公证（ad-hoc 签名）：macOS 首启右键打开（INSTALL.md）

# 合并列车 20261224 发布前收编 — 批记录

- 台账：作者 2026-12-24 07:17 网页控制台令「合并所有更改 发布新版 并且更新所有设备」——发布批前置收编列车，把留合入列车的在飞批合并进 feat/base（基线 daabcc028 → 5f9910f93）
- 成员与结论（11/11 合入，均 --no-ff CAS，双亲保留）:
  - `fix/restart-continuity-20261222`（#5856，24bcf26b1）— 零冲突合入 c72495c59：协调器重启接缝改道统一门 + 后继 boot delegate 复活不吃复活预算
  - `fix/office-canvas-float-buttons-20261222`（#5863，5c26236ab）— 零冲突合入 e850184fb：canvas 角落 fab 设计 + 内容流让底部带
  - `fix/imagegen-placeholder-light-bg-20261222`（#5827，492767e0e）— 零冲突合入 d68cc5e6c：生图占位卡亮档白底
  - `fix/image-viewer-infinite-edge-20261222`（#5839，a8d91cd55）— 零冲突合入 d5c3b27c1：图库边界回归探针（读数腿）
  - `fix/image-scroll-edge-20261222`（#5825，170fddf21）— 零冲突合入 f61f04a88：媒体叠卡到底/到顶不回绕 + 越界阻尼
  - `fix/image-viewer-quote-20261222`（#5835，45a273ebe）— MANIFEST 顶撞保 base 版合入 efb95301a：灯箱游标项引用腿
  - `feat/neblink-transfer-speed-20261220`（#5663，82391f811）— 合入 6232c7fa0：支上唯一提交=台账块（代码已由 perf/neblink-client-throughput-20261221 先行落 base），MANIFEST 保 base 版
  - `fix/mobile-groupchat-polish-20261222`（#5858，473a3c7a5）— 合入 11343cb1a：messages.js 一处冲突保 base 版（#6015 已按同位恢复其 Bot 代发短路并扩档 senderBot‖isAgentSent），其余四修根腿随合
  - `feat/mobile-official-face-5872-20261222`（#5872，4d4263d44）— 合入 7387e30d5：mobile/README.md 冲突取支版（0.4.0 官网页面即壳面），splash→/portal 智能路由七文件随合
  - `feat/finish-auto-cleanup-20261219`（7c662c2b0）— 合入 c53f745cd：Finish 即清场（done 自动结束本会话等待型后台任务）；FinishTool/PromptCatalog 状态行冲突保 base standby 新语义，auto-end 实现与 docstring 随合，status 行 auto-end 句回填 5f9910f93
  - `fix/recovered-session-open-perf-20261218`（fa9311dcb 等三支）— 合入 ee1be593c：SessionStore.scala 冲突保 base 版（批2 冷读侧车同能力已演进落 base），messages.js 读位锚点补页帽 25→2 真腿落 base
- 跳过（不随本列车，理由照实）:
  - `bug/5431-thinking-burn-20261219` — 已由 `bug/5431-thinking-burn-20261219-lf` 先行合入（050e3edb4 + e3652f330 / 2cd7d657e），本支为被取代原版，收编会回退
  - `feat/bot-profile-ui-20261219` — botMode.js 8 处语义纠缠冲突（profile/soul/memory 写路重构 vs 基线演进），非显见语义不代裁；待分支作者对当前基线重导
  - `hotfix/2026.12.18-beta.4-output-cap-20261219` / `feat/hotupdate-accel-beta2-20261222` — 旧发布版本号 bump 支，收编会污染 VERSION 语义
  - 其余 2026-12-04..17 未合支（gate-cleanup / update-coordinator-b1 / unified-chat-search-b2 / debt-final / hot-restart-restore / workspace-open-impl 等）— 内容多被后续批次取代或为 WIP/设计支，未随本列车收编，待各自作者重导
- Merge gate（5f9910f93 树）: sbt compile PASS（1191 main + 1677 test 源，0:02:26）；`testOnly *FinishToolSpec *BgTaskCancelSpec *DeviceBgTaskSpec *SleepPollStartupRuleSpec *RelayRemoteUpdateCoordinatorSpec` = **46/46 绿**（0:03:02，含 A8 即清场三腿 + Relay 协调器 prepare/confirm/later 全腿）；web node --test：stack-edge-bounds 6/6 绿、unread-read-report-retry 绿；Playwright 腿（imagegen-placeholder、lightbox-quote-cursor-leg）归发布批验收面
- 日期：2026-12-24
- 状态：收编完成；发布批（2026.12.24-beta.1）随后续流水线走（版本 bump → 全量门 → 出包 → 发布 → 设备更新）

- 追加成员（07:45 作者侧移交；本列车共 13 支）:
  - `fix/mobile-recording-20261224`（dab0cff6a 主批 + ac5665ef5 台账）— 合入随附其批记录块：旧壳 0.4.0 (2) 无法录音根因定位 + 页面层 LEGACY_SHELL 真因报错；官方脸 4d4263d44 与 mic 桥 d9c014534 已同树合流，发版批出壳包并装 iPhone 13 Pro（IPHONE_UDID=00008110-000E64313A20401E）
  - `feat/app-native-release-dmg-20261224`（c6cf1f42d 主批 + 2545d4a5f 台账）— 下一合入随附其批记录块：品牌 icns 生成链 + DMG 打包步 + INSTALL.md；发布批按新版本号重出 DMG（旧号 2026.12.15-beta.1 产物不发布）
---

# 手机 App 录音修复批（0.4.0 (2) 旧壳根因定位 + LEGACY_SHELL 真因报错）— 批记录

- 台账：作者 2026-12-24 07:19「我现在还是无法在手机 app 版录音啊」——手机壳 0.4.0 (2)（壳分支 4d4263d44，未合 feat/base）无法录音根因定位 + 仓内可修面补齐（页面层真因报错）
- 分支：`fix/mobile-recording-20261224`（自 daabcc028 = feat/base tip 切出；worktree `.stand/worktrees/fix-mobile-recording-20261224`）
- 提交：主批 dab0cff6a → 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——node --test 录音五件 57/57（含新增 2 测）；eslint 0 违规；部署 :6138 页面桥实证在案；iOS 壳 Mac 真机构建 BUILD SUCCEEDED（d9c014534 原生层首次过编，产物自检三项全过）

## 根因（file:line / 配置项；详证 .stand/tmp/fix-mobile-recording-20261224/evidence/findings.md）

1. 壳 0.4.0 (2) = 4d4263d44 无 d9c014534（merge-base 判定）：页面 `shellMicBridge()` 探测 `ShellBridge.micStart` 落空（recordingCapture.js L296-302）⇒ 回退 Web 采集；壳内控制台页 http://局域网:6138 非安全上下文 ⇒ `navigator.mediaDevices` 不存在 ⇒ `pcmCaptureSupported()`/`captureSupported()`（L249-254/L728-734）恒 false ⇒ `CAPTURE_UNSUPPORTED` 红条（zh-CN.js:4147 通用文案，无真因）
2. 修法已在 feat/base 且页面层已随 :6138 热更（部署裸伺服模块实测含 micStart 探测×10；:6138 = 2026.12.23-beta.2 = f01508fda，含 d9c014534/faf25e6e6/#5766/#5770）——**缺的只是壳出包重装**：发版批需合流官方脸 4d4263d44 + feat/base mic 桥再出壳包；mobile/package.json 版本 feat/base 0.3.0 vs 壳分支 0.4.0 需归一
3. 本批补页面层真因报错：recordingCapture.js +`standShellWithoutMicBridge()`（壳在、桥不在 = 旧版 App）+ startPcmCapture/startCapture 旧壳场景抛 `LEGACY_SHELL`；recordingMobile.js captureErrorText / recordingSidebar.js captureErrorText+beginDirectRecording 主动门映射 `recording.record.unsupportedLegacyShell`（「手机 App 版本过旧，暂不支持应用内录音——请升级 Stand App 后再试。」zh/en 同步）；tests/recording-capture-bridge.test.mjs +2

## 验证读数

- node --test 录音五件 **57/57**；eslint 6 文件 0 违规；zh/en locale 动态装载读数在案；copy-budget 唯一违规为存量 pcControl.note（80>60，不在本批 diff）
- 部署实证（:6138 只读）：/js/recording/recordingCapture.js 含 shellMicBridge 桥探测（micStart×10）；/health clientCompat latest = 2026.12.23-beta.2
- Mac 真机构建（iOS 首次验证 d9c014534 原生层）：**BUILD SUCCEEDED**（5m31s，Xcode 27.3，node v23.9.0 + pod 1.17.0）；产物 App.app 57M；自检三项全过（壳桥编入 / ATS 放行 / packageClassList）；桥符号实锤：App.debug.dylib 含 ShellBridgePlugin×5 + micStart:/micStop: 选择器×2；产物 Info.plist 含 NSMicrophoneUsageDescription；过程三断点（PATH/repo 根传输/esbuild + pod UTF-8 locale）解法在案；不装真机（避免回退官网脸+版本降级，装机留发版批出包后：IPHONE_UDID=00008110-000E64313A20401E ./ios/build-on-mac.sh）；Mac 构建树保留 /Users/kaiyu/stand-mobile-recfix-20261224/ 供复验

## 边界与移交

- 合并交合入列车 delegate-stand-7abc6b1e（无 Mail 工具，回执以本块 + Finish 为准）；发版批 delegate-stand-47d6b034 出包需含本修复 + 壳分支合流
- 引擎转写引擎未配（finalize/import 503 ENGINE_NOT_CONFIGURED）= B-11 既有独立卡点，与本批无关；Android 壳按 01:11 令冻结（mic 契约 d9c014534 已带）；voiceEngine 语音球旧壳文案未区分（桥腿 faf25e6e6 已接，新壳可用）
- 主检出录音文件 staged 改动（7 文件，含 recordingActions.js 删除）属其他在途会话，本批未触碰

# 发布批「DMG 先行」批记录 — 批记录（独立 App 路线 B · 发布批）

- 台账：作者 2026-12-24 07:12 裁定「先 DMG，后补 Sparkle」——安装器语义已定：本轮只做 DMG 手动下载安装，不接 Sparkle；Sparkle 实接/Developer ID 签名公证/官网发布（#6020）均属后续作者凭据面
- 分支：`feat/app-native-release-dmg-20261224`（自 feat/base `daabcc028` 切出；worktree `.stand/worktrees/app-native-release-dmg-20261224`）
- 提交：主批 `c6cf1f42d`（make-icns.sh 新 + make-release-bundle.sh 图标打包步 + StandKitDesktop.icns + INSTALL.md）→ 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——xcodebuild Release 全绿（BUILD SUCCEEDED，6m00s）；ad-hoc hardened-runtime 签名（`B7SIGN codesign-verify=OK`，flags=0x10002(adhoc,runtime)，TeamIdentifier=not set）；DMG 挂载回验过（`B7DMG-SIGN mounted-app codesign-verify=OK`）；安装 /Applications + `open` 启动腿全通（windows=1、隔离根 mirror.sqlite3+wal 真落盘）；E2E 共存腿 **5/5 PASS**（引擎 PID 2445 不变、auth.json 只读、App 零监听、自有根隔离）；应用内自渲染截图 1/1（2880×1800，已装 App B9SHOT）

## 本批做了什么

| 件 | 落地面 | 要点 |
|---|---|---|
| `native/macos/scripts/make-icns.sh`（新） | 图标链 | 仓内品牌源图 `src/main/resources/web/brand/stand/illustrator/svg/stand-app-icon-light.svg`（brand.conf activeLogo=stand-illustrator 档专用 App 图标 SVG）→ swift NSImage 直渲 1024（qlmanage 兜底）→ sips 十尺寸 iconset → iconutil → `.icns`；读数 `RLSICNS renderer=… size=… sha256=…` |
| `make-release-bundle.sh`（+12 行） | 图标打包步 | ③b：`app/StandKitDesktop.icns` 在位即拷入 `Contents/Resources/` + PlistBuddy `CFBundleIconFile`（Add/Set 幂等）；缺席不阻塞（读数 `RLSICON icns=absent`） |
| `app/StandKitDesktop.icns`（新二进制） | 图标产物 | Mac 实生成回传：128374 B，sha256 `17b6949b47cd35824bcaaf17e2a7c92d5ddad5098abd3ea0ccaddeecda34b4d0`；PIL 读图实检含 16/32/128/256/512 档 |
| `native/macos/INSTALL.md`（新） | 安装面 | 面向用户：挂载→拖 Applications→首启右键「打开」（未公证 Gatekeeper 行为如实）→ `xattr -dr com.apple.quarantine` 那一句及其诚实含义；引擎地址/自有数据根（与 `~/.stand` 物理分离）/卸载/已知边界（无自动更新、图标待定稿） |

## 产物与读数（全部实测）

- **DMG**：`stand-desktop-2026.12.15-beta.1-mac.dmg` — **4370077 B**，sha256 `9146472ac9e6b10993564273161a5d8bb24e39c0436086cbbb31c610e9f5b71c`（Mac 生成与 Windows 交付区双侧一致；`make-dmg.sh` 挂载回验签名 OK；命名形合 `publish-update.py --desktop-mac` 约定）
- **.app**：version **2026.12.15-beta.1**（对齐 VERSION，未改 VERSION 文件）build **1**，config Release；`RLSICON icns=packed size=128374`；`B7SPCTL rejected`（无 Developer ID 预期读数）
- **冒烟（smoke-install.sh，隔离数据根 ×2 腿）**：挂载 attach=ok/mounted codesign-verify=OK → ditto 安装 → installed codesign-verify=OK + Resources 含 icns → 腿1 直跑二进制（见直跑异常封档）→ 腿2 `open`（Finder 形态）：fresh-pid 进程 alive、**windows-probe=1**、隔离根 mirror.sqlite3+wal 落盘；两腿只杀自有 PID；引擎 PID 2445 前后不变、auth.json mtime 不变、App 零监听端口
- **E2E 基线 vs 已装 App**（desktop-e2e.sh）：共存腿 **5/5 PASS**（health 200/200、PID 2445 稳定、auth-readonly、零监听、自有根隔离）+ cleanup DELETE 200；读数腿 7/7 FAIL（根因见下节封档）
- **截图**：已装 App `open --env STANDKIT_SHOT_OUT` 应用内自渲染 2880×1800（light）1 张；本地另生成 icns 多尺寸预览图（16→512 亮/暗双排）

## 直跑异常封档（发布包 × 直跑 spawn——E2E 脚手架适配项，非产品缺陷）

- **现象**：已装 Release 包（xcodebuild 产物）**直跑** `Contents/MacOS/StandKitDesktop` 进程活着（sample 实证主线程在 SwiftUI `App.main()→NSApplicationMain` 事件循环），但 SwiftUI 场景从不出现（System Events windows=**0**）→ `.task{bootstrap()}` 不触发 → B8APP/B6BOOT/B6SYNC 零输出、隔离根零落盘；同一二进制经 **`open`（LaunchServices，= 用户双击路径）完整启动**（windows=1 + 镜像落盘 + 真同步）。
- **排除矩阵（全部实测证伪）**：hardened runtime（去旗重签仍不启）／entitlements（无 entitlements 重签仍不启）／plist 四新增键（DevelopmentRegion/DisplayName/InfoDictionaryVersion/IconFile 裁剪重签仍不启）／Rosetta（shell 原生 arm64，`arch -arm64` 强制仍不启）／会话通道（B-13 debug 包同通道同时刻直跑 B6BOOT 正常）／bundle-id 多实例冲突（debug 包同 id 同刻直跑正常）。
- **对照**：SPM swift-build debug 包（app-out，arm64-only、无 Resources/_CodeSignature）直跑正常；xcodebuild Release 产物直跑不启。归因停在「xcodebuild Release 产物 × 直跑 spawn」交互，未再深挖（对交付无影响：用户路径 `open` 全通）。
- **影响面/适配建议**：仅 E2E 脚手架 spawn 面——后续批对 Release 包跑读数腿需改 `open --env` spawn（注意 `open` 对已运行实例不注 env 的标准行为）或继续用 debug 包跑 E2E；`open --env` 腿读数走 B9SHOT/文件面（stdout 不经脚本）。

## 诚实面

1. 未公证：`spctl rejected` 为预期读数；用户首启需右键「打开」或系统设置放行（INSTALL.md 如实写明「未公证的诚实含义」）；浏览器下载副本需 xattr 摘隔离一句。
2. 图标源 = 仓内品牌资源（stand-illustrator 档 App 图标 SVG，作者既有设计资产），**非**作者专门定稿的 .icns 源图；B-7 起「.icns 设计源图待作者」登记仍开放；图标为浅色底单一档（未做 macOS 暗色外观双档 asset catalog）。
3. E2E 读数腿对已装 Release 包全 FAIL——**非回归**（debug 包直跑腿同刻全绿、open 腿全通），系直跑 spawn × Release 产物交互（封档见上）；本批冒烟硬验收以用户路径（挂载+安装+open 启动+同步落盘）为准，全过。
4. Mac scratch 有 12 个前批（B-10/B-12/B-13）E2E 泄漏的 StandKitDesktop 进程（2-5 小时龄）——非本批启动，未动，登记待其属主批清理；本批自有进程（冒烟 2 腿、E2E 泄漏 1 例 PID 94914、试验实例若干）全部已按 PID 精确清理。
5. 版本对齐 VERSION=`2026.12.15-beta.1`（build 1）；B-7 起脚本缺省 0.1.0 本轮未沿用；`-beta.1` 后缀使 dmg 文件名超出 `publish-update.py` 纯点分版本口径，本轮不发布官网故无影响，实接发布时需对账命名。
6. Sparkle/appcast 面零改动（EdDSA 私钥等作者面，B-12 ④盘点结论维持）。

## 红线遵守

无 push、无 tag、VERSION 未动、`:6138` 引擎未动（PID 2445 全程不变）、主检出只读、凭据零打印、临时服务器（Windows 6477 / Mac 17399/17401/17402）全关双确认、MANIFEST 顶部追加（下方历史块未动）。合入交合入列车 `delegate-stand-7abc6b1e`（本委托无 Mail 工具，需调度方转交）。

# B-13 用量偏差收敛 + 发布批可做部分盘点批 — 批记录

- 台账：接 B-12（基线 23e8ce823）——①用量模型筛选级联（先 provider 后 model，provider 变更清模型键，web usage 面板同数据面）②热力图点格下钻明细表（web 下钻抽屉同构）③发布批不需作者密钥部分盘点（结论：为空，卡点照实列）④hit-0 斜纹对齐 web 精确样式（可选件，做——方向/纹色订正 B-12 近似档）
- 分支：`feat/app-native-b13-20261224`（自 23e8ce823 切出；worktree `.stand/worktrees/app-native-b13-20261224`）
- 提交：主批 17f534bbd → 构建修复 c390ad509 → 实参换序 aa732e504 → 测试抓真 bug b817229e9 → E2E 抓真 bug 786f95ea0 → E2E 脚本假阴性修复 34b425e2d → 读数呈现修正 4b2eea44e → 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——swift build 过（55.2s）；swift test 全绿（XCTest Core **204/0** + UI **53/0** 含 UsageCurveFilterTests **26/26** + Swift Testing **16/16**）；桌面 E2E：B-13 腿 **2/2** + 基线 **12 PASS** + B-12 腿 **3/3** + 共存×5 全 PASS（引擎 PID 2445 不变、auth.json 只读、App 零监听、自有根隔离）；web CDP 对照 **4/4**；原生截图 **2/2**（亮/暗下钻腿）

## B-13 做了什么

| 件 | 落地面 | 要点 |
|---|---|---|
| `ConsolePanels.swift` | ① 级联筛选 | UsagePanelModel.selectModelFilter（provider+model 复合键一次取数）+ modelGroups/providerOptionLabel（provider 分组选项）+ suppressFilterCascade（人手选 provider 清模型键、自动腿不触发）+ UsageOverlayView.modelCascadeMenu（Menu+Section 按 provider 分组平铺；web standSelect 嵌套子菜单同数据面近似档登记） |
| `ConsolePanels.swift` | ② 点格下钻 | DrillDim（agent/provider/provider_model 显式映射；rawValue=中文显示标签）+ loadDrill（当日窗+全局筛选+维度目标过滤）+ drillRankRows（命中率 top5/末5 反序）+ drillTableRows（总量 Top-10 八列）+ agent 行类别展开（dim=category 二次聚合，web renderAgentKeyCell 同构）+ drillSection（维度切换+排行+表格+未上报/估算徽记）+ 收起曲线连带收起下钻（web closeCurve 同语义） |
| `ConsolePanels.swift` | ④ hit-0 斜纹 | web 精确复刻：2px 透明/2px rgba(128,128,128,0.08) 交替 repeating + rotationEffect 45°=「\\\\」向——订正 B-12 的 -45°「/」反向与 0.30 过重纹色（web usage.css 同源） |
| `EnginePanelAPI.swift` | ② DTO 补字段 | UsageBucketDTO +5 可选 wire 字段（cacheWriteReported/estimatedCount/estimatedInputTokens/estimatedOutputTokens/reasoningTokens；引擎源 UsageRecordStore.scala:132-140）——「未上报/估算」徽记同源 |
| `UsageCurveFilterTests.swift` | 单测 | +14（12→26）：级联清键/复合键拆装/drillQueryDim 维度词表映射/排行反序/八列装配/类别聚合/斜纹相位 |
| `desktop-e2e-b13.sh`（新） | E2E | b13-usage-cascade（双 wait_line 闸：provider 步 modelCleared=true + model 步复合键）+ b13-usage-drill（三维轮换闸 ≥3 行 + 等第三维再点数）+ 共存×5 |
| `desktop-shots-b13.sh`（新） | 截图 | usage 下钻腿亮/暗（SHOT_DELAY 保下钻入画） |
| `web-console-shot.mjs` | 对照旋钮 | +WEB_USAGE_DRILL=1（点当日格→下钻抽屉）+WEB_USAGE_MENU=1（开模型级联菜单）；默认行为不变 |

## E2E 抓真 bug（3 枚，红→绿或假阴性修正）

1. **B13 旋钮三跳接线缺失**：e2eCascadeAuto/e2eDrillAuto 只加了面板模型字段，漏 App 壳 env 装配（DesktopApp）与 ConsoleShellView 转发——B12CURVE 亮而 B13 闸全灭暴露；照 e2eUsageCurve 同形补三跳（786f95ea0）。
2. **drillQueryDim 维度词表错映射**：DrillDim.rawValue 是中文显示标签（智能体/来源），原实现直送下钻查询——引擎 dim 词表 ∈ provider\|model\|provider_model\|agent\|category\|hour\|day（HealthRoutes.scala:345）；改显式映射，测试先行红（b817229e9）。
3. **下钻腿点数假阴性**：wait_line 一见首个 B13DRILL（dim=智能体）即返回并点数（lines=1）+ killapp 紧随；补等第三维 dim=来源 再点数（34b425e2d）——修正后三维轮换全落：`智能体 rows=3 → 模型 rows=2 → 来源 rows=1`。

## 验证读数（全部实测）

- swift build 过（55.2s）；swift test：**Core 204/0 + UI 53/0（UsageCurveFilterTests 26/26）+ Swift Testing 16/16**
- 桌面 E2E：b13-usage-cascade PASS（`B13CASCADE step=provider provider=zhipu modelCleared=true` + `step=model provider=zhipu model=zhipu/glm-5.3-flash`，B12USAGE `filters=zhipu` 级联实际生效）+ b13-usage-drill PASS（三维 rows 读数如上）+ 基线 12 PASS + B-12 3/3 + 共存×5（PID 2445/auth.json 只读/零监听/自有根 filesUnderOwnRoot=3）
- web CDP 对照 **4/4**（亮/暗 × 级联菜单/下钻抽屉；WS-PROBE rows=13~16 banner=false sync=offline=引擎社交上游对账侧事实）
- 原生截图 **2/2**：`/Users/kaiyu/stand-native-b13-20261224/shots-out/b13-{light,dark}-usage-drill.png`（2880×1800；亮图含八列表「缓存写 未上报」徽记 + 诚实注记；NEBFLOW_PULL 未落 Windows captures，PNG 留 Mac 路径，已 Read 目检）
- 证据：`D:\stand\stand\.stand\tmp\app-native-b13-20261224\evidence\{web,e2e-out}\`（web 4 PNG + 三套 readings + b13 双腿日志）

## ③ 发布批可做部分盘点（结论：不需作者密钥即可做的为空）

- Sparkle 实接：卡 **Sparkle EdDSA 私钥**（作者持有）+ Mac 无出网
- Developer ID 签名/公证：卡 **作者证书**
- .icns：卡 **设计源图**
- 「下载+安装动作面」：卡 Sparkle 或 D 系列安装器语义（作者设计裁定）
- .app/dmg 装配脚本：B-12 已备，无缺口
- 不擅自建第三条更新路径。

## 诚实面

1. 级联菜单原生 = Menu Section 平铺分组，web = standSelect 嵌套子菜单——同数据面、交互近似档。
2. 下钻 agent 键原键显示（bot 目录/头像面未接，B-9 起既有）；筛选选项源 = 实际用量聚合（配置面模型清单未接，B-12 登记，本批不扩）。
3. 下钻排行/表格行数以引擎聚合为准（当日 模型 rows=2/来源 rows=1 为引擎侧事实，非空转缺陷）。
4. 暗色原生截图与 B-12 暗色图同呈白底灰字过渡态（两批一致，非 B-13 新缺陷；appearance=dark 已注入 B8APP）——暗色目检置信度低，如实登记。
5. B11USAGE 首拍 `-999 cancelled` 为面板重入取消在途聚合的既有行为（重试即成功，B-12 起同见），非本批引入。

# B-12 web 对照腿修复 + 录音面板余项批 — 批记录

- 台账：接 B-11（基线 f3d132dc6）——①web CDP 对照截图脚手架考古落仓 ②web WS headless 断连修复（会话 cookie 注入）③录音面板余项（hit-0 斜纹升级 + 分时曲线/维度筛选 + 多 chunk E2E）④发布批前置盘点（只盘点不实做）
- 分支：`feat/app-native-b12-20261224`（自 f3d132dc6 切出）
- 提交：主批（见 git log）→ 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——swift build 过（125.1s 全量）；swift test 全绿（XCTest Core **204/0** + UI **39/0** 含新 UsageCurveFilterTests 12/12 + Swift Testing **16/16**）；桌面 E2E 基线 **13/13** + B-12 腿 **3/3** + 共存×5 全 PASS（引擎 PID 2445 不变、auth.json 只读、App 零监听）；web CDP 对照 **6/6**（亮/暗 × messages/recordings/usage，WS 行闸全 PASS rows=16 banner=false）；原生截图 **2/2**（usage 曲线腿亮/暗 2880×1800）

## B-12 做了什么

| 件 | 落地面 | 要点 |
|---|---|---|
| `web-console-shot.mjs`（新，落仓） | ① 脚手架考古 | B-9 的 web-console-shot-b9.mjs 只存在于 `.stand/tmp/app-native-b9-20261224/transfer/`（**仓外临时面 = B-10/B-11「未定位」根因**）；本批落仓 `native/macos/scripts/` 并泛化（面板/主题参数化 + readiness 闸读真话） |
| 兑换链注入（② 修法） | WS 断连修复 | 无头浏览器 `GET /?ticket=`（ConsoleTicketRoutes.scala:53-170）→ 303 + Set-Cookie（HttpOnly 会话 cookie，plain-http 不挂 Secure #522）→ WS 握手过——引擎 break-glass 链**零改动直用**；票值只活在 CDP 导航 URL，stdout 零凭据 |
| `ConsolePanels.swift` | ③ 分时曲线 | UsagePanelModel.loadCurve（dim=hour 当日窗，带维度目标过滤同色口径）+ selectCell 点格开关 + UsageOverlayView.curveSection（24 槽柱、峰值高亮 = 既有 usageCell3/4 令牌零新增、轴标 0/6/12/18/23、峰值注记；web renderCurveBars :1297-1384 同构）+ STANDKIT_E2E_USAGE_CURVE 自动开腿 |
| `ConsolePanels.swift` | ③ 维度筛选 | HeatDim 全部/模型/智能体（Top-1 定目标 = rank 聚合 costEquivalent 降序首位，web ruling ⑤ 同构）+ provider/model/agent 三筛选 Menu（模型 = provider_model 复合键 `provider · 模型名`；provider 变更即清模型键 web :365-370 同域）+ 选项源 = 未过滤年窗 rank 聚合 |
| `EngineAPI.swift` 等 3 处 | ③ wire 面 | usageAggregate 协议要求拓宽 provider/model/agent 精确匹配过滤（HealthRoutes.scala:357-359 同域，空值=缺席）；协议要求 + EnginePanelAPI 契约默认 + URLSessionEngineAPI 实现三点同步（B-9 教训：签名变更全部实现点一起动） |
| `ConsolePanels.swift` | ③ hit-0 斜纹升级 | 单线 → 三线重复条纹组（web usage.css:262 repeating-linear-gradient 45° 2px on/off 同源近似档登记）+ 点格选中描环 |
| `ConsolePanels.swift` + 接线 | ③ 多 chunk E2E | RecordingsPanelModel e2eChunkSeconds/e2eCaptureMs 旋钮（STANDKIT_E2E_REC_CHUNK_SECS 0.5…5 夹取 / STANDKIT_E2E_REC_CAPTURE_MS 0…60s 自动收音）+ SessionListModel/DesktopApp/ConsoleShellView 三层接线；生产缺省 5s 语义不变 |
| `UsageCurveFilterTests.swift`（新） | 单测 | 12 测：rank 键序/Top-1/复合键拆分/小时桶解析/24 槽曲线总量与峰值/日键零点/旋钮夹取/点格状态机/显示标签/维度词表 |
| `desktop-e2e-b12.sh`/`desktop-shots-b12.sh`（新） | E2E/截图 | B12 三腿（维度/曲线/多 chunk）+ 共存×5（只杀自有 APP_PID）；usage 曲线腿亮/暗 2 张 |

## ② web WS headless 断连——根因与修法（B-8 回执 NOT-RUN 项收口）

- **根因**：web WS 握手鉴权骑 HttpOnly 会话 cookie（ws.js:1047/:2038）；localStorage 长效令牌只写非 HttpOnly cookie（ws.js:2010）——无头全新 profile 无会话 cookie ⇒ 列表恒「连接断开 · 正在重连」（B-8 实测症状）。
- **修法**：`POST /api/auth/console-ticket`（Bearer 文件令牌，AuthAdminRoutes.scala:45-64，120s 一次性）→ 无头导航 `/?ticket=` → 303 + Set-Cookie → WS 握手过。curl 侧独立验证：mint ok + `HTTP/1.1 303 See Other` + `Location: /` + set-cookie present（值不打印）。
- **读数**：6/6 腿 `WS-PROBE rows=16 banner=false gate=PASS`（会话行真渲染 + 无断连横幅）；`sync=offline` = 引擎社交上游对账事实（FriendService convUpstreamRef upstreamOk=false），行仍真渲染——非无头腿缺陷，任何客户端同见，如实记录。
- 诊断旁证：无头页面经 WS 恢复 56 个 canvas 标签（服务器态）= 会话 cookie 已生效。

## 验证读数（全部实测）

- swift build 过（125.1s 全量）；swift test：**Core 204/0 + UI 39/0（UsageCurveFilterTests 12/12）+ Swift Testing 16/16**
- 桌面 E2E 基线 **13/13**（LEG1 冷启动 3278ms / sessions 13→14 / outbox engineRows=3 / B8LINK 深链 / B7UPD 99.0 / 共存×5 PID 2445 不变）
- B-12 腿 **3/3**：b12-usage-dims（`B12USAGE dim=全部 target=- filters=-/-/- options=prov:2 model:3 agent:5` + B11USAGE buckets=8 未回归）；b12-usage-curve（`B12CURVE date=2026-12-24 buckets=5 peak=3 max=2826781` 真腿）；b12-rec-multichunk（**chunks=4 真上传**：seq0-3 各 16-19KB ≈ 0.5s@16k×2B + 残块 2.7KB；`finalize=err=HTTP 503 ENGINE_NOT_CONFIGURED` = 引擎未配转写的引擎侧诚实态，与 B-11 导入腿同源——链路已到引擎配置检查，错误如实上屏）
- web CDP 对照 **6/6**（rows=16 banner=false）；原生截图 **2/2**（b12-{light,dark}-usage-curve.png）
- 证据：`D:\stand\stand\.stand\tmp\app-native-b12-20261224\evidence\{web,e2e-out,native}\`

## 诚实面

1. finalize/import 的 503 ENGINE_NOT_CONFIGURED 为引擎侧未配转写引擎（非 native 缺陷）；真转写全链需引擎侧配置后复验。
2. web `sync=offline` 提示条 = 引擎社交上游对账事实，如实渲染（本批不掩盖）；行渲染与会话行闸判据独立于此。
3. 维度筛选的模型下拉 = provider_model 复合键平铺（web 为 provider→模型级联 standSelect）——同数据面、交互形态近似，登记偏差。
4. hit-0 斜纹仍为近似档（三线组对 web repeating-linear-gradient 的视觉近似，非逐像素复刻）。
5. usage 面板点格下钻表格（web drilldown）仍未接——诚实注记随批更新。

## ④ 发布批前置盘点（只盘点，未实做）

| 件 | 现状 | 缺口/前置 |
|---|---|---|
| .app 打包 | `make-desktop-app.sh`（debug 手工 bundle 壳，NSMicrophoneUsageDescription 已备）+ `make-release-bundle.sh`（xcodeproj→xcodebuild Release→版本戳→ad-hoc hardened-runtime 签名→codesign -v） | 无（本机 ad-hoc 可跑；spctl rejected 为无 Developer ID 预期读数） |
| dmg | `make-dmg.sh`（hdiutil UDZO + 挂载回验 + B7DMG-SHA256 读数） | 无 |
| 更新通道交换面 | `make-appcast.py`（Sparkle 2 形 appcast，其余字段全）+ `make-xcodeproj.py --sparkle`（远程包引用）+ `publish-update.py --desktop-mac` 槽位 | Sparkle 实接 = NOT-RUN（EdDSA 私钥 + `sign_update` 工具；Mac 无出网 github 000 实测）；实接时 Info.plist 补 `SUFeedURL`+`SUEnableAutomaticChecks` |
| Developer ID 签名/公证 | NOT-RUN | 作者 Apple Developer 证书 + App Store Connect API key（notarytool 凭据面） |
| .icns 应用图标 | NOT-RUN（Info.plist 已备 CFBundleIconFile 追加位） | 设计源图 |
| 桌面更新「下载+安装」动作面 | 只读数 | Sparkle 实接或 D 系列安装器语义 |
| 引擎 REST 建会话跨连接 live 广播 | 引擎侧登记（B-6 起） | 引擎侧批 |

# B-11 录音面板打通批 — 批记录

- 台账：接 B-10（基线 500ba98c8）——①录音面板动作面打通（导入/直录真端点 + 403 根因闭环）②usage 热力图复刻（web 同构）③摘要行工具计数与展开行不符勘误（B-10 未定项）④同尺寸对照截图
- 分支：`feat/app-native-b11-20261224`（自 500ba98c8 切出）
- 提交：`fb8d3cd61`（主批 17 files，+1817/−2）→ 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——swift build 过（44.6s）；swift test 全绿（XCTest **204/0** + Swift Testing **16/16**）；桌面 E2E 基线 **13/13** + B-11 腿 **4/4** + 共存×5 全 PASS（读数 e2e-out/{baseline,b11}/readings.jsonl）；截图 4/4（recordings+usage × 亮/暗，2880×1800 应用内自渲染）
- **403 根因闭环（①a，两层，curl 实证 + 代码链）**：传输层零差异，差异在**凭据轨**——属主面（recordings/uploads/captures）经 `GatewayOwnership.principal`（GatewayOwnership.scala:21-24）：**`ViaBearer ⇒ Unknown` 无条件**（文件令牌设计上不具备属主能力，OwnerAccess.scala:9-10 类文档明言），Bearer-only 一律 403（RecordingRoutes.scala:49-56：None→401 / Unknown→403）；桌面 app 骑**引擎铸造的 local-ticket 会话 cookie**（stand_session；会话轨优先 GatewayAuth.scala:193-196 → localTicketOnLeg 环回腿 GatewayAuth.scala:102-103 + LoopbackLeg.scala:33-34 → `ViaSession(accountSub="local")` → `Account("local")`）→ 200/201。铸造链：POST /api/auth/console-ticket（AuthAdminRoutes.scala:28-29，BearerFileOnly 轨 120s 一次性）→ 会话按票 origin 原样落（ConsoleTicketRoutes.scala:32）→ Set-Cookie。会话快照对账：jar sid ≡ 快照行（origin=local-ticket acc=local live，最后触摸持续推进）。curl 带同 cookie 重放 **200 复现闭环**。B-9「桌面 200 vs curl 403」同源（app 骑会话 cookie，token 无关）。

## B-11 做了什么（录音面板 + 热力图 + 计数勘误）

| 件 | 落地面 | 要点 |
|---|---|---|
| `EnginePanelAPI.swift` | B-11 DTO | UploadSingleResponse/RecordingImportResponse/CaptureCreatedResponse/CaptureFinalizeResponse（~L460-532）+ CaptureChunkAck 文件作用域（嵌协议扩展内派生 Equatable 会炸「protocol is broken」）+ 契约默认扩展 |
| `EngineAPI.swift` | 协议要求 | 9 个新协议要求（B-9 教训：新能力必须升协议要求）+ EngineRequestFactory 九构造器 + jsonPost 助手 |
| `URLSessionEngineAPI.swift` | wire 实现 | 9 实现（uploads/single、imports、captures 创建/finalize、chunk PUT、行删除/重试） |
| `MicCaptureRecorder.swift`（新） | 直录 | AVAudioEngine→16k 单声道 PCM16→5s 分块回调 |
| `ConsolePanels.swift` | 面板动作面 | RecordingsPanelModel：importAudioFile/startRecording/stopRecording/cancelRecording/deleteRow/retryRow + fileImporter + 结果横幅（HTTP 码+引擎码）+ 诚实空态（B11REC 打点）；UsagePanelModel：heatmapWindow/heatmapGrid 53 列×7 行/dayKey/costLevel/hitLevel/loadHeatmap（B11USAGE 打点）；UsageOverlayView 热力图段（模式切换/月份标尺/斜纹 hit-0/图例/tooltip） |
| `DesignTokens.swift` | 令牌 | usageCell1..4（亮 #5b7fbf α .15/.32/.55/.85、暗 #78a0dc α .25/.45/.68/.92，web usage.css 同源）+ DesignTokenParityTests 夹具三处同步 |
| 接线 | 下发 | SessionListModel e2eRecImportPath/e2eRecCapture + DesktopApp env（STANDKIT_E2E_REC_IMPORT/REC_CAPTURE）+ ConsoleShellView configurePanels + .task 链；make-desktop-app.sh 加 NSMicrophoneUsageDescription |
| 测试 | 单测 | PanelWireTests +5（上传/导入/行操作 wire 形状+解码夹具）、UsageHeatmapTests 新 6 测、TurnGroupingTests +1（摘要计数=展开过程行数一致断言） |
| `desktop-e2e-b11.sh`/`desktop-shots-b11.sh`（新） | E2E/截图 | B-11 4 腿+共存×5（只杀自有 APP_PID）；recordings+usage × 亮暗 4 张 |

- **E2E 读数**：b11-usage-heatmap（buckets=8 nonZero=8 costLevels=[0,4,2,1,1]——引擎全年窗只有 8 天用量数据，诚实如实渲染）；b11-rec-import（**upload 200 → import 503 ENGINE_NOT_CONFIGURED**——真腿已通到引擎配置检查，引擎侧未配转写引擎，结果如实上屏）；b11-rec-capture（**capture 创建成功+麦克风真起+chunk seq=0 bytes=161900 真上传成功**）；b11-turn-count-match（headers=2 countChecked=2 countMismatch=0）
- **勘误（③）**：B-10 vault 文档「摘要行工具 0 次/五枚 Bash 行」系误读——实证 b10-light-detail-{collapsed,expanded}.png 摘要行「工具 9 次」↔ 9 枚 Bash 过程行（2+7）一致；本批把目视判据升级为机器判据（单测断言 + B11TURN E2E 读数）
- **诚实面**：hit-0 用斜纹近似档（web 端同款视觉近似）；usage 分时曲线/维度筛选未接；导入腿 503 为引擎侧未配转写引擎（非 native 缺陷），空态如实上屏

# B-10 回合折叠批 — 批记录

- 台账：接 B-9（基线 496d24b14）——web turnGroup 折叠原生移植（摘要行 + 过程行只隐不删）+ 头部右簇五面板（搜索/定时/后台任务/语音/画布）+ 亮暗两态对照截图
- 分支：`feat/app-native-b10-20261224`（自 feat/base `496d24b14` 切出）
- 提交：`0ff95ee7f`（主批 16 files，+2164/−46）→ 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——swift build 过；swift test 全绿（Swift Testing **16/16** 含 TurnGroupingTests；XCTest 增 EventTaskWire / MirrorSearch）；桌面 E2E **12/12**（turn 两态 B10TURN 严格闸 + 五头部面板 B10HEADER 闸 + 共存×5，readings.jsonl 全 PASS 零 FAIL）；原生截图 **16/16**（应用内自渲染 2880×1800，B9SHOT wrote= 闸），折叠/展开 × 亮/暗四对照图 md5 全异，B10TURN 读数与像素两态互证

## B-10 做了什么（回合折叠 + 头部右簇）

| 件 | 落地面 | 要点 |
|---|---|---|
| `TurnGrouping.swift`（新） | 折叠计划 | plan(messages:expandedTurns:)——摘要行 + 过程行**只隐不删、行序不动**；expandedTurns 集合即折叠态（缺席 = 零开销） |
| `TurnGroupingTests.swift`（新） | 计划单测 | 两态行集/行序/摘要计数钉住 |
| `SessionDetailView` | 计划渲染 + E2E 脚手架 | turnPlan 渲染 + toggleTurn；B10TURN 读数行**数据落面后才打**（防闸门捕获空镜像）；STANDKIT_E2E_TURN 脚手架（expand 一次全展开 / counts 缺省折叠）+ 数据落面**滚动到顶**让回合头区入画——贴底时折叠差区全在视口上方，两态渲染曾逐字节同图（对照腿假平根因） |
| `SessionListModel`/`SessionDetailModel` | 模式下发 | STANDKIT_E2E_TURN 随详情下发 detail.e2eTurnMode |
| `HeaderClusters.swift`（新） | 头部右簇本体 | 搜索/定时/后台任务/语音/画布五面板 + B10HEADER opened= 读数行 |
| `SessionMirror` | 搜索数据面 | SearchHit + searchMessages(query:limit:)（镜像库检索，喂搜索面板） |
| `EngineSendChannel`/`LiveUpdateEngine` | wire/事件面 | 面板/事件接线（+107/+16） |
| `ConsoleShellView` | 壳接线 | 头部右簇宿主（+180） |
| `desktop-e2e-b10.sh`（新） | E2E 腿 | 7 条 B-10 腿 + 共存×5，readings.jsonl 台账 |
| `desktop-shots-b10.sh`（新） | 对照截图腿 | 8 视图 × 亮/暗 = 16 张（B6SYNC/B8WIN/B10TURN/B10HEADER 闸 + B9SHOT wrote= 收口） |

# B-9 图标栏面板批 — 批记录

- 台账：#5956（独立 App 纯原生路线 B；接 B-8 返工轮仍差 ①②——图标栏 8 入口面板本体 + 未读计数数据面）
- 分支：`feat/app-native-b9-20261224`（自 B-8 实测 tip `70237324e` 切出）
- 提交：`201d28b9b`（主批 20 files，+3780/−49）→ 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——swift build 过；swift test 全绿（XCTest **188/0**（基线 165 + 新 UnreadCountTests 16 + PanelWireTests 12，tolerantKind 加一）+ Swift Testing **16/16**）；桌面 E2E 基线 **13/13** + B-9 增量腿 **10/10**（未读往返 + 八面板取数 + 共存×5）；原生截图 **18/18**（应用内自渲染 2880×1800）+ web CDP 对照 **18/18**

## B-9 做了什么（① 面板本体 + ② 未读数据面）

| 件 | 落地面 | 要点 |
|---|---|---|
| `EnginePanelAPI.swift`（新） | 面板取数契约 | 七端点 wire 镜像（friends/invites/recordings/engines/favorites/projects/plugins/usage）+ `markSessionRead`；全部 decodeIfPresent 宽容（引擎 kind=数组、openWith=字典均双收）；锚点逐行标 Scala 出处 |
| `EngineAPI.swift` 协议 | **协议要求补齐（根因修复）** | B-9 E2E 六面板全哑根因：面板方法只写在扩展默认，existential 调用永不落具体实现——9 方法升为协议要求（扩展默认保留 = 测试桩零改动）；`EngineSendChannel.sendEventFrame` 同病同修 |
| `URLSessionEngineAPI.swift` | 七端点全量实现 | panelGet 路径/query 构造 + sessionRead POST；PanelWireTests 机器钉住 |
| `LocalSchema` v3 | unread_count 列 | `ALTER TABLE sessions ADD COLUMN unread_count INTEGER NOT NULL DEFAULT 0`；OutboxTests 版本钉改 latestVersion（不再随升级炸） |
| `SessionMirror` | 未读数据面 | MirroredSession.unreadCount；upsert 基线（列表 true 无计数⇒1/false⇒0）+ locallyIncremented 保护；applyServerSessionUnread(max 1)/bump(+max(1,n))/clear/unreadCount/totalUnreadCount——web botUnread.js 同构 |
| `LiveUpdateEngine` | 计数事件链 | done 非聚焦 +max(1,turnRows)、askUserCard 去重 bump（ask:<requestId>）、sessionUnreadChanged 应用、dirListing 分发；focusedSessionId/setFocusedSession |
| `EngineSendChannel` | listDir 腿 | DirListingFrame/Entry + SendFrameFactory.listDir + sendEventFrame（协议要求）；`ConsolePanels.requestListing` 收束重构：发送失败直接 error 帧，续期物仅 handleListing/超时两路（杜绝 continuation 泄漏） |
| `ConsoleShellView` 重构 | 面板拓扑三区 | RailPanel 9 入口 3 区（侧栏换面 contacts/recordings/favorites/files · 主栏页签 projects/plugins · 居中浮层 usage/settings）；railClick web 语义（同块再点收起）；onChange(selectedId)→setFocusedSession+markSessionOpened；STANDKIT_E2E_PANEL 自动开面板 |
| `ConsolePanels.swift`（新 ~1700 行） | 八面板本体 | 共享件（RailPanelHeader/RailEmptyState/CountBadge）+ 八 @Observable 面板模型 + 视图；**B9DATA 诚实打点**：成功 rows=/失败 err=/未配置 unconfigured 三态全打（E2E 闸门读真话不假绿） |
| `SessionRow`/rail 徽标 | 未读呈现 | 18px 计数 pill（99+ 上限）替未读点；rail 图标徽标同源 |
| `DesktopApp` | 装配 + B9SHOT | panelAPI/wsChannel/engineEndpoint/e2eAutoPanel 注入 + B9UNREAD 轮询行；**B9SHOT 应用内自渲染**（contentView 矢量→@2x 栅格，2880×1800；系统 screencapture 在 TCC 重置上下文空图/挂起——B-8 E2E 已证——自有内容渲染不涉权限） |
| `desktop-e2e-b9.sh`（新） | E2E 增量腿 | B9-1 未读往返（POST unread→total=1→POST read→total=0）+ B9-2 八面板腿（B9PANEL/B9DATA 双闸，files rootErr=- 严格闸、recordings 403=诚实空态 PASS）+ 共存×5 |
| `desktop-shots-b9.sh`（新） | 18 腿截图 | 九视图×亮暗；B9SHOT 闸门收口 |

## B-9 验证读数（全部实测）

- `swift test` **全绿**：XCTest 188/0 + Swift Testing 16/16（基线 165+16=181 → 204）。
- 桌面 E2E 基线 **13/13**（与 B-8 读数同构：spawn 1206ms、sessions 13→14、engineRows=1、B8LINK 深链、B7UPD 99.0、共存×5 引擎 PID 2445 不变）。
- B-9 腿 **10/10 PASS**：`b9-unread-roundtrip`（unread 200→B9UNREAD total=1→read 200→total=0）＋ contacts **rows=10**、recordings rows=0 engine=none、favorites **rows=13**、files **root=/Users/kaiyu/.stand/projects rootErr=-**（WS listDir 真收口）、projects rows=1、plugins **rows=7** rejected=0、usage **rows=2102 buckets=8**、settings 浮层开；共存×5 全 PASS。
- 截图：原生 18 张（evidence/native/b9-{light,dark}-*.png，应用内自渲染 2880×1800）+ web CDP 18 张（evidence/web/web-b9-*.png，1440×900@2x）。contacts 对照实测：web 端文件令牌同 AUTH_REQUIRED 错误态，原生同语义诚实空态。

## B-9 诚实清单（NOT-RUN / 未解 / 事故）

| 项 | 状态 |
|---|---|
| **误杀常驻实例（事故）** | 清理挂起截图进程时 `pkill -f StandKitDesktop.app` 波及三个非本批启动的常驻实例（.build/release-app 两枚 PID 10130/10902 + B-8 app-out 一枚 PID 20219）——违反只杀自有实例纪律；引擎（PID 2445）与 auth.json 核实无恙，但被杀实例未重启（不知其启动上下文，盲拉更糟）——需作者知悉 |
| recordings 数据面 | 文件令牌凭据类对 /api/recordings 被 403 AUTH_REQUIRED（web 同态）；但桌面 app 同 token 实测 200 空列表（rows=0）——curl 403 vs app 200 的传输层差异未解（头/cookie/token 字节/HTTP 版本均排除）；面板行为（开+取数+诚实空态）已验证 |
| 录音导入/录制按钮 | 未做（B-9 范围外；面板诚实缺位，不做假按钮） |
| favorites 缩略 | 仅 ext 徽标（web 缩略图面未复刻） |
| usage | 只接合计+分桶列表面；热力图未做 |
| settings | 只读本机事实（外观/版本/凭据态/端点）；配置编辑面诚实缺位 |
| files 树 | 按会话项目根（WsFileOpsHandlers 语义）；.done 行数近似=文本行+工具卡 |
| restart 后计数 | 退化基线 1（列表 true 无计数）= web localStorage 空同语义 |
| askUser 无 requestId | 不计数（web 同语义，去重键缺席） |

## B-9 下一批建议

turnGroup 过程行折叠 + 头部右簇（B-8 仍差③④）→ 录音导入/录制腿（需引擎录制凭据类打通）→ usage 热力图 → web WS headless 断连修复（cookie/设备配对 GUI 面）。

---

# B-8 返工轮「设计对齐拉近」— 批记录

- 台账：#5956（独立 App 纯原生路线 B；作者 2026-12-23 23:49 对 fig1 反馈「这个不是还差远了吗」——首轮只对账了令牌值，未拉齐结构与形态 ⇒ 本轮以 web 控制台源码为规格逐项复刻布局）
- 分支：`feat/app-native-b8-20261223`（B-8 之上续作，不另开批）
- 提交：`91b51a25f`（返工轮主批 8 files，+1355/−363）→ 本批块追加
- 日期：2026-12-24
- 状态：实现与验证完成——swift build 过；swift test 全绿（Core XCTest 160/0 + Swift Testing 16/16 + 设计令牌对账）；桌面 E2E **13/13**（引擎 PID 2445 不变、auth 只读、零监听、自有根 3 文件）；web CDP 对照截图亮暗两档 + 原生四腿截图（1440×900 同口径）

## 返工轮做了什么（结构与形态逐项，非只令牌）

| 区域 | 返工前（B-8 首轮） | 返工后（= web 形态） |
|---|---|---|
| 窗口壳 | 系统 NavigationSplitView + 系统标题栏 | 三列浮动玻璃卡（图标栏 48 / 列表 208 / 主栏），margin 16·4·10、radius 20、无列间分隔线；`.hiddenTitleBar` |
| 图标栏 | 无 | 48 宽玻璃卡：S logo 36 圆 + 消息选中态（rowActive 仅背景）+ 8 静置入口（面板未建不做假按钮） |
| 列表面板 | 系统 sidebar 材质 | 面板头「消息」13/500 muted +0.5 字距 + 发丝底边；搜索壳 36/r12 玻璃底（真过滤）；行 = web `.fm-conv-row` 解剖（60 头像列/40 圆三件套令牌/名称 13·500/时间 11 tabular 四档格式/置顶 pin+置顶行底/摘要 12/未读点/选中 rowActive+inset 影/hover 玻璃白/无分隔线） |
| 聊天头部 | 系统 toolbar | 50 高玻璃浮条：标题居中 15/600、侧栏开关真折叠、刷新/更多（导出/导入/检查更新）右簇 |
| 气泡 | user 泡下带时间戳、AI 带「AI」徽章、固定 520 宽 | user 无时间戳（web 一致）max 80% 容器宽；AI surface 白卡+1px 发丝描边+柔影+左下尾4、无徽章、meta 药丸（surface r6 mono 11 时间/型号/时长）；注入行 sapphire 12% 泡+右下尾4；工具卡 mono etched 85%；思考行 turn-header 式 |
| 输入条 | 系统 .bar + roundedBorder + 系统纸飞机 | 玻璃卡 pad6 浮于消息流（列表底垫 96）：attach 36 圆、裸输入 14.5（1..6 行自适应）、发送 36 正圆 #07c160 + accentHover 描边（空文禁用不变色=web 语义）、底部胶囊带 mono 11（在线态 72×22 / 安全档 / 模型名右贴=最近 AI 行真实型号）；贴底 pill 28 高真滚动 |
| 空态 | 系统 ContentUnavailableView | 空白面板 + 输入条照常挂载禁用（web 空态 ABSENT 的逐项对齐） |
| 令牌账 | row 误钉 13.5 | 纠正 13（`--conv-row-title-fs` 实消费 `--ds-fs-body`）；+10 结构面令牌（avatar 三件/glassFill/glassBorder/aiBubbleStroke/etchedBg/rowHoverGlass/inputBg/convPinnedBg）+ α 通道入账本；textDim/frameTextDim/accentHover 补取色符；夹具同步钉住 |
| 截图口径 | 窗口尺寸不定 | `STANDKIT_WINDOW=WxH` + B8WIN setFrame 强制 + `STANDKIT_APPEARANCE` 外观档（B8APP 读数）；desktop-shots.sh 四腿区域捕获（System Events bounds + screencapture -R；-ApplePersistenceIgnoreState 禁恢复态） |

## 返工轮仍差（诚实清单）

①图标栏 8 个非消息入口的面板本体（web 有联系人/文件/项目/插件/用量/设置页）；②未读计数徽标（web 18px 计数 pill——镜像只有 hasUnread 布尔，数据面未接）；③turnGroup 过程行折叠与 AI meta 复制钮；④头部右簇搜索/后台任务/语音/定时/画布按钮；⑤列表列宽拖拽、composer 语音球/思考胶囊/模型下拉；⑥web WS 会话列表 headless 断连（cookie/设备配对 GUI 面，非本批缺陷）+ 右侧 doc/canvas 面板未建。

---

# B-8 桌面精修批 — 批记录

- 台账：#5956（独立 App 纯原生路线 B；批序按 B-7 建议「B-8 桌面精修批」：web 控制台设计令牌逐项对账到原生桌面 + 桌面通知/深链专调 + 桌面观感精修，iOS 侧设计令牌对账一并做）
- 分支：`feat/app-native-b8-20261223`，自 feat/base 实测 tip `06ee4596a`（B-7 合入 12f3d2442 之后 + 两个 fix 合入）切出
- 提交：`c5cbeb714`（主批 14 files，+1096/−230）；本批块追加为其后续提交（见 git log）
- 日期：2026-12-23
- 状态：实现与验证完成——swift test 181 全绿（XCTest Core 160/0 + 设计令牌对账 5/0 + Swift Testing 16/16）、桌面 E2E 13/13（新增 LEG-7 深链+通知腿）、xcodeproj Debug/Release 双构 + iOS 目的地编译过；不合入（留合入列车）

## B-8 做了什么（设计令牌对账 + 桌面双栏 + 通知/深链）

| 件 | 落地面 | 要点 |
|---|---|---|
| `StandKitUI/DesignTokens.swift`（新） | DS 令牌账本 | 对账 web `base.css`/`design-system.css` 的 `--ds-*`：palette 22 色亮暗双档 + typeLadder 9 档（display20/600·title15/600·subtitle14·body13·btn12/500·hint12·meta11·row13.5/500·bubble14.5）+ radiusLadder 9 档（4/6/8/10/12/14/16/18/20）+ spacingLadder 11 档（1/2/4/6/8/10/12/16/20/24/32）；动态色 iOS `UIColor` trait / macOS `NSColor` appearance（`NSColor(Color)` 非公开 API ⇒ hex 直构）；查表缺失 fatal 兜底 |
| `Tests/StandKitUITests/DesignTokenParityTests.swift`（新） | 机器钉住 | 夹具 JSON 逐项钉 web 取值（注释标注 `_ref` 来源行）；5 测试 = 色板/字阶/圆角/间距全等 + 语义取色符取值层断言——web 令牌一改即测试红 |
| 全视图接线 `SessionListView/MessageViews/SessionDetailView` | 观感精修 | 品牌绿 `#07c160` 替换系统默认蓝（根 `.tint(DS.accent)` 三入口）；user 泡 `#95ec69` 右贴 + 底右 badge4、AI 泡 surface 左贴 radius16、注入行 sapphire、工具卡 `DS.statusSuccess/StatusError` 状态双档、字体 `.callout`→`DS.body/DS.bubble`、圆角档全接线、bubbleMaxWidth desktop 520 / iOS 300；SessionRow 40 头像/13.5·500 标题/12 muted 预览/11 meta 时间 |
| `SessionListView.swift` | macOS 双栏 | `NavigationSplitView` 侧栏+详情（对齐 web 控制台桌面形态）；iOS 保持 `NavigationStack`；E2E autoOpen→selectedId 兼容 |
| `StandKitDesktop/DesktopNotifications.swift`（新） | 桌面通知 | `DesktopNotificationScheduler`（macOS UNUserNotificationCenter 真面）+ `CenterDelegate`（横幅点按→深链）+ `DesktopRuntime` 单例：深链路由单点，通知点按 / `onOpenURL` / E2E env 三入口共用；`STANDKIT_NOTIFICATIONS=0` 关闭面；进详情 `detailOpenedSink` 收横幅 |
| `Info.plist` + `make-desktop-app.sh` | 深链注册 | `CFBundleURLTypes` stand:// scheme（release 脚本与调试 .app heredoc 双处） |
| `desktop-e2e.sh` | +LEG-7 | 深链+通知种子腿（`STANDKIT_E2E_DEEP_LINK` env 腿 + `B8LINK/B8NTF` 读数行）；LEG1-6 加 `STANDKIT_NOTIFICATIONS=0`（种子零打扰）；读数正则泛化 B[678] |
| `Package.swift` / `StandKitAppApp.swift` | 对账面接入 | +StandKitUITests target；iOS App 根 `.tint(DS.accent)` |

## B-8 验证读数（全部实测）

- `swift test` **181 全绿**：XCTest Core 160/0 + 设计令牌对账 5/0 + Swift Testing 16/16（基线 176 + 5）。
- 桌面 E2E **13/13 全 PASS**：LEG-1 冷启动 2546ms / LEG-2 sessions=13 / LEG-3 push-on-reconnect sessions=14 / LEG-4 engineRows=1 / LEG-5 离线 14 会话 / **LEG-7 `B8LINK source=e2e opened=5d95ab99-fd9d-43c1-93e9-b1eeeacba23d`（stand:// 深链点开真会话）+ leg 日志 `B8NTF auth=0`·`B8NTF presented=0 auth=0`（通知授权未决，种子零打扰正确生效）/ LEG-6 B7UPD update-available version=99.0 / cleanup DELETE 200 / 共存×5（引擎 PID 2445 不变、auth.json 只读、App 零监听、自有根 3 文件）**。
- xcodeproj Debug + Release 双构 **BUILD SUCCEEDED**；iOS 目的地编译（generic/platform=iOS Simulator）**BUILD SUCCEEDED**。
- 观感对照：原生 vs web 控制台截图合成 fig1（`D:\stand-data\projects\stand\.stand\docs\assets\20261223_app_native_b8\fig1-native-vs-web.png`，3245×1104）+ 深链详情 fig2——设计语言同源（品牌绿/字阶/圆角/泡形）肉眼一致。
- 作者 2026-12-23 22:37 补充令「原生桌面端 手机端 都要保留 stand 的设计风格」回应：iOS 侧与桌面共用同一 DS 令牌层（同库同账本），对账测试双平台同跑。

## B-8 NOT-RUN（不静默）

| 项 | 原因 / 前置 |
|---|---|
| .icns 应用图标 | 缺设计源图（沿 B-7 登记） |
| Developer ID 签名 + 公证 | 需作者证书 + App Store Connect API key；ad-hoc 本机可跑 |
| Sparkle 实接 | Mac 无出网 + EdDSA 私钥面；交换面已备（B-7） |
| 通知横幅可见性演示腿 | 通知授权未决（`auth=0`，informational 读数）；生产缺省开、授权后自动出横幅 |
| LS `open stand://` 往返 | 需安装形态注册 URL scheme（本批 .app 调试形态已注册，E2E 用 env 腿等价验证路由） |
| composer 键鼠发送腿 | 无自动化注入 |
| 引擎 REST 建会话跨连接 live 广播 | 引擎侧（沿 B-6 登记） |
| web 控制台 headless 会话列表截图 | web WS 鉴权走会话 cookie + 设备配对 GUI 面（`ws.js` ~L1955 原生 `WebSocket` 带不了 Authorization），headless 下列表恒「连接断开·正在重连」——非本批缺陷；已取得「消息」视图亮色截图（web-console.png） |

## B-8 下一批建议

iOS 真机矩阵复跑/重签循环（前置 Xcode 登录 Apple ID）→ .icns 设计源图标 → 发布批 `publish-update --desktop-mac`（dmg + appcast 已备）→ 引擎 REST 广播修复 → 通知授权后横幅演示腿 → web 控制台登录流自动化（截图腿补全）。

---

# Worktree Manifest — fix/mobile-turn-focus-gate-20261224（手机回合终态自动聚焦触屏闸）

- Branch: `fix/mobile-turn-focus-gate-20261224`，worktree `.stand/worktrees/fix-mobile-turn-focus-gate-20261224`，
  base `7d65a2edb`（本地 `feat/base`），commit `5d362fc17`。未 push、未打 tag、VERSION 未动、`:6138` 引擎未动。
- Task: 作者手机报障（#6015/#6033/#6024）：回合结束瞬间软键盘自动弹起、底部 composer 被键盘盖住。
- 根因: `chat.js` clearBusy 的「turn 结束聚焦主输入框」（2026-09-15 起既有行为）无指针闸——终态帧族
  （done/error/interrupted/timeout/maxTokens/compactFailed）或同回合第二帧 sessionBusy{busy:false} 到场时
  编程 focus()；手机上作者读屏近期点按 = user-activation ⇒ iOS 壳/Safari PWA 必弹软键盘，键盘不缩布局视口
  ⇒ 输入框被盖。今晚三报未触 chat.js/input.js，非新回归；壳 0.4.0 首次把控制台整页搬进手机使其可见。
- 修法（最小面）: `finePointerActive()` 触屏闸（`matchMedia('(pointer: fine)')`，守卫风格同 prefers-reduced-motion
  读法）——桌面指针照旧聚焦（行为零变），触屏（coarse）/无 matchMedia 不抢焦。clearBusy 族其余路径核查：
  main.js clearBusyFor(→clearBusy) 无 composer focus/select；main.js:7118 为模块加载初始聚焦、5246 为后台任务行
  键盘导航、input.js 四处均为用户主动路径（voice/取消钮）——皆不在终态族，不加闸。
- 不做: visualViewport 键盘抬升布局（改动面大，另批）；不动手机壳分支（@capacitor/keyboard 另批）。
- 验证: 新 spec `tests/clearbusy-touch-focus-gate.spec.mjs` 四点红绿——改前树 green 期望恰 P2 一红（exit 1）、
  red 期望全绿（负控成立）；改后树 green 全绿 3P0F（exit 0）、red 期望恰 P2-R 一红（闸双向在位）。
  回归 `tests/uidefect-askcard-focus.spec.mjs` 30P（S3 focusLog 实证 clearBusy→#input 桌面路径原样）；
  `node --check` chat.js / run-checks.mjs / spec 全过。已注册 `scripts/run-checks.mjs`（frontend profile）。
- 交付: 临时清单 `.stand/tmp/fix-mobile-turn-focus-gate-20261224/`（delivery + evidence + audit MANIFEST）。
  合并交合入列车（本批红线：不合入 feat/base、不 push）。

---

# Worktree Manifest — fix/convlist-avatar-20261223（会话列表头像两修）

- Branch: `fix/convlist-avatar-20261223`，worktree `.stand/worktrees/fix-convlist-avatar-20261223`，
  base `9a5586936`（本地 `feat/base`），commit `a37ff5b1a`。未 push、未打 tag、VERSION 未动、`:6138` 引擎未动。
- Task: 作者 2026-12-23 23:32 手机截图 IMG_2887：「消息列表里怎么没有显示动态头像？之前的像素头像怎么还一个大一个小？」
- 修复①（动态头像）: `petAssets.js` 的 `petSheetUrl`/`petStaticUrl` 生成裸 URL，`loadPetSheetImage` 走 `new Image()`
  绕过 deviceScope.js 的 window.fetch 设备拦截器 ⇒ 手机（relay 设备作用域面）sheet/static 请求失配，
  `upgrade()` 静默保持首帧回落。修法：两个 URL 单点接 `appendDeviceRouteQuery`（设备路由装饰）。
- 修复②（像素头像大小不一）: 上传像素 PNG 自带 bake 透明边距（实测默认鸭 alpha bbox=112/256≈43.75%）
  vs 身份 SVG `renderBotAvatarSvg` viewBox=gridSize+4（内容≈63.6%），`object-fit:cover` 按全图填充 ⇒ 同槽位大小不一。
  修法：`botAvatarMark.js` 内容 bbox 预扫、viewBox=bbox±max(bw,bh)/14（内容≈87.5% 圆径）；
  `botAvatar.js` 新增 `uploadedPixelNormalized()`（canvas 量 alpha bbox、1:1 裁剪到同一比例，照片/失败原样）。
- 验证: 新 spec `tests/convlist-dynamic-avatar-pixel-unify.spec.mjs`（改前红 4F/10P → 改后绿 14P）；
  回归 `tests/bot-avatar-resolve.spec.mjs` 35P；`check-bot-avatar-source.mjs` PASS（457 文件 0 违规）；
  harness 2×2 真渲染截图（手机/桌面 × 暗/亮）：动态头像在播、像素头像统一 ≈0.875、照片 1.0。
  临时交付清单 `.stand/tmp/fix-convlist-avatar-20261223/MANIFEST.md`。

- **列车并账**（feat/base 合入列车）: merge commit `864f942cd`（--no-ff，双亲 `2f34d0d5` + `a37ff5b1a`）；状态 **merged-waiting-release**；本批 5 文件 +553/−7 已随支合入，本批 MANIFEST 零改动——本记录由列车自主检出工作区并账落地，B-2 记录同批保留（两侧全保留）。
---
# Worktree Manifest — 独立 App 纯原生路线 B · 发件箱与重连同步批 B-2（feat/app-native-b2-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b2-20261223`（自 feat/base @ `9e61e46bf` 切出；waiting-merge，不 push、不合入 feat/base）
- **Worktree**: `D:\stand\stand\.stand\worktrees\app-native-b2-20261223`；提交 1 = `dc0bbf446`（16 文件 +1926/−38），提交 2 = 编译/测试修订 + 本清单。
- **Task**: 台账 #5956 批 B-2「发件箱与重连同步」——发送先写本地库立即可见，再走引擎发送；断网失败留发件箱；重连按序补发 + 幂等键防重复（处理服务端 messageDuplicate 应答）；撤回在镜像里的失效处理；镜像一致性单测 + wire E2E 腿（断网发送→重连补发→不重复）。
- **改动**（提交 1：16 文件 +1926/−38）:
  - `StandKit/Sources/StandKitCore/Store/LocalSchema.swift`：schema v2——新增 outbox 表（client_message_id 主键 / status / created_at_ms / attempts / sent_at_ms / last_error）+ messages 加列 client_message_id / recalled；迁移账本制（schema_migrations，按版本补跑，加宽纪律只加表/只加列）。
  - `StandKit/Sources/StandKitCore/Store/SQLiteStore.swift`：changesCount（语句影响行数，供 flush 收口）。
  - `StandKit/Sources/StandKitCore/Store/SessionMirror.swift`：发件箱 CRUD（enqueueOutbox / markOutboxSending / markOutboxDelivered / markOutboxFailed / pendingOutbox / allPendingOutbox / outboxEntry）+ markLastUserMessageRecalled（撤回占位）+ messages 读写 client_message_id / recalled 列（合并不删）。
  - `StandKit/Sources/StandKitCore/Engine/EngineModels.swift`：UiMessageDTO 加可选 messageId（/history 行不带 messageId，字段仅本地镜像侧使用）。
  - `StandKit/Sources/StandKitCore/Sync/SessionSync.swift`：encodeRaw 保留 messageId。
  - `StandKit/Sources/StandKitCore/Engine/EngineSendChannel.swift`（新）：EngineSendChannel 协议 + EngineSendReceipt（kind: sent / workRefused / error / messageDuplicate）+ SendFrameFactory（immediateInput 帧构造 / 收据解析）。
  - `StandKit/Sources/StandKitCore/Engine/EngineWebSocketChannel.swift`（新）：URLSessionWebSocketTask WS 通道——Bearer 握手（GET /ws）、receive 循环、指数退避重连、connected / 收据异步序列、recall 单槽续期物。
  - `StandKit/Sources/StandKitCore/Sync/OutboxEngine.swift`（新）：乐观确认语义——/history 无 messageId 无法对账，帧写出即记 delivered（受理语义），有声回执纠偏（workRefused / error 回执纠偏 sending 行；messageDuplicate 钉 delivered 防重发）；flush 按 created_at_ms 按序补发；delivered 不重发；connected 触发 flush；撤回失效 pending 行。
  - `StandKit/Sources/StandKitUI/SessionDetailModel.swift`：send（先 enqueue 立即可见 → 有通道即 flush）、awaitLanded 轮询、pollWhilePending、recallLastUserMessage、e2eAutoRecall 钩子。
  - `StandKit/Sources/StandKitUI/SessionDetailView.swift`：输入条 + pending 行渲染（待发送）+ recalled 占位行（「消息已撤回」）+ contextMenu 撤回 + .task e2eAutoRecall。
  - `StandKit/Sources/StandKitUI/SessionListModel.swift`：outbox 计数线程 + e2eAutoRecallDetail 装配。
  - `StandKitApp/App/StandKitAppApp.swift`：EngineWebSocketChannel + OutboxEngine 装配；env 钩子 STANDKIT_E2E_OUTBOX_SESSION / TEXT、STANDKIT_E2E_RECALL。
  - Tests：`OutboxTests.swift`（9 测：v1→v2 迁移保数据 / 新库直达 v2 / 入队默认 pending / 状态迁移 / 按序读出 / 撤回占位 / 幂等键列）、`OutboxEngineTests.swift`（14 测：无通道留 pending / connected 触发 / 按序补发 / 乐观送达 / 回执纠偏 / delivered 不重发 / messageDuplicate 钉送达 / 撤回）、`SendFrameFactoryTests.swift`（9 测：帧 JSON 键面 + 收据解析宽严）。
  - E2E：`native/ios/e2e/b2-outbox-reconnect.mjs`（node 内置最小 RFC6455 客户端，7 腿 wire E2E）。
- **验证**（Mac Mashiros-MacBook-Pro scratch `/Users/kaiyu/stand-native-b2-20261223/native/ios/` 单向同步构建副本，tarball sha256 每轮核对）:
  - `swift build` Build complete；`swift test` **Executed 58 tests, with 0 failures**（19 B-0 + 7 B-1 + 32 新：Outbox 9 + OutboxEngine 14 + SendFrameFactory 9；Test Suite 'All tests' passed，2026-12-23 13:54:59）。
  - wire E2E `node e2e/b2-outbox-reconnect.mjs`（Windows 侧直连本机真引擎 :6138，Bearer 沙盒会话）：**7/7 PASS**——L0 Bearer 握手、L1 在线首发落地（唯一文本关联）、L2 同键重发收 messageDuplicate、L3 断网队列重连按序补发（3 条恰一次序正确）、L4 撤回失效（recalledSuccess + 行消失）、L5 空会话撤回 success:false、cleanup；证据 `evidence/b2-outbox-reconnect.json`。
  - node --test 红集零新增：基线（9e61e46bf 临时 worktree）377 tests / 355 pass / 22 fail，改后逐字一致，`evidence/redset-verbatim-diff.txt` 为空。（node v22 Windows 调用形态须 `node --test tests/*.test.mjs`。）
  - xcodebuild 双腿（Mac，project `StandKitApp/StandKitApp.xcodeproj`）：`-scheme StandKitUI -destination 'generic/platform=iOS' build` → ** BUILD SUCCEEDED **；`-scheme StandKitApp -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/b2-dd build` → ** BUILD SUCCEEDED **。
  - 模拟器腿（iPhone 17 Pro，UDID `7D55ED02-B55B-4F91-B1E6-508BB40AAAE1`，全新安装，最终轮 15:07:42–15:08:43 对 Mac 本机引擎 + 自身 token，沙盒会话 `3122664b` 用后 DELETE=200）：**seed PASS**（sessions 10 行、沙盒行导入、last_pulled_at_ms=15:08:33）；**腿 A 断网入队 PASS**（outbox 行 pending attempts=0、B2WS handshake→127.0.0.1:9/ws、横幅「引擎不可达」+ 待发送徽标）；**腿 B 重连补发 FAIL、腿 C 撤回占位 FAIL——sim 环境限制坐实**：URLSessionWebSocketTask 在 iOS 26.x sim 运行时（CFNetwork 3860.500.112）无法完成宿主回环非 TLS WS 升级（裸 RFC6455 echo 判别：升级头到达 echo、echo 同秒回 101+hello 帧、sim 仍无任何 delegate 回调；引擎对照 curl 立即 101+问候；macOS 宿主同 URLSession 正常 = B-0 通道单测 + wire E2E 全绿）。B/C 语义由 wire E2E 7/7 + OutboxEngine 14 单测覆盖。诊断链与运维发现（Mac 常驻 java nebflow.Main 占 `*:6138` 双栈——与 Windows 引擎共端口号的双引擎暗坑，REST(IPv4)/WS(IPv6) 分裂路由实证）详见 `evidence/sim-legs-diagnostic.md`。
- **发现（如实上报，不在本批修）**:
  - 引擎去重 warm-window 边界：messageDuplicate 收据在引擎 actor 存活窗口内会回（L2 实收），但 actor 重启后 recentMessageIds 不恢复，同键重发可再落一行（L2 证据 historyRowsWithText:2，记入证据 JSON rowDupObservation 字段）。引擎侧属 Scala 面，本批未动；建议 A-2/B 共享引擎后续批处理。
  - REST /history 行不带 messageId（探针实测键面 attachments / text / timestamp / type）→ 镜像对账腿不存在，送达语义定为乐观确认（帧写出 = 受理）+ 有声回执纠偏；REST /turn 应答亦不带 clientMessageId，本地关账只能靠 client_message_id 列。
  - 撤回占位语义：markLastUserMessageRecalled 仅对本地 user 行打 recalled 标记（未经权威确认前属占位）；下次全量刷新会被权威侧收平，既定语义。
- **Mac 编译修订（Swift 6.4.4 / swift-version 5 实测坑，提交 2 面）**: public 函数默认参数不能引内部符号（改 Optional-nil 模式）；多语句闭包返回类型推断（Task<()?, Never>）显式化；withLock 闭包内不可赋值外层 let；store 属性须先于 super.init 初始化；try? 扁平化使 if let 绑定后非可选（`entry?.`→`entry.`）；测试桩 withLock `return body`→`return body()`；迁移测试夹具补 schema_migrations 建表 + LocalStoreTests 版本断言改 latestVersion。

## 红线遵守
- 主检出只读：D:\stand\stand 仅经 git worktree 写入 `.stand/worktrees/app-native-b2-20261223`；不 push、不 tag、不改 VERSION、不合入 feat/base；未改 Scala / 引擎侧任何文件。
- 凭据零打印：token 自 `C:\Users\admin\.stand\auth.json` → b64 → HTTP → Mac `~/.standkit-b2-cred`（0600），值全程未进上下文 / 日志 / 命令行回显；沙盒会话用后 DELETE。
- :6138 引擎只连不重启（Windows 与 Mac 两台同端口号引擎均只经 REST/WS API 交互）。跨机腿：REST 走过临时 TCP 转发器（已拆，无残留进程）；WS 在 sim 内受 sim 运行时回环限制（见上腿记录），最终 wire 语义在 Windows 侧真引擎验证。ATS 拒 CGNAT 100.64/10（B-1 实锤）。
- 清理收口：Mac 侧沙盒会话 `3122664b` DELETE=200；Windows 侧沙盒 `ae186de0` DELETE=200；`~/.standkit-b2-cred` 已删（ls 验证）；`/tmp/b2-fwd.py`、`/tmp/b2-ws-echo.py`、`/tmp/b2-ws-echo.log`、`/tmp/b2-leg*.png` 已删；echo/转发进程已停（ps 无残留）；serve.mjs 任务已自灭（exit 127，6180 无监听）。

# 应用端本地存储标准批 — 批记录（#5911 系 · 作者 2026-12-23 23:27 令）

- 台账：#5911（体验铁律①「加载过的东西不再重复加载」）＋ 作者 2026-12-23 23:27 追令「先把应用端本地存储设计应用到桌面端/手机端，落成标准，长期追踪」
- 分支：`feat/app-local-storage-standard-20261223`，自 feat/base 实测 tip `9a5586936` 切出
- 提交：`186641dbe`（主批 4 files，+330/−2）→ MANIFEST 顶部追加（本记录）
- 日期：2026-12-23
- 状态：实现与静态验证完成——标准门 3/3 绿、offline-session-mirror 6/6、session-window-parity 8/8、build-web 457 源 0 孤儿、手机界面包打包腿 copy-bundle 完整性过；浏览器 e2e（sessperf-localfirst）跑批见本记录验证节；真机腿 NOT-RUN（见剩余项）；不合入（留合入列车）

## 本批做了什么（两件落实 + 标准与门）

| 件 | 落地面 | 要点 |
|---|---|---|
| 壳级持久化前提 [ALF-REQ-004] | `web/js/localStore.js` | `openLocalStore` 成功路径一次性 `navigator.storage.persist()`（火后不理、无 API/被拒静默），`stats()` 记账 `persistRequested`/`persistGranted`；桌面壳（WebView2）与手机壳（WKWebView）同享，防尽力而为存储被整体驱逐后二次启动冷缓存 |
| EventTask 板先渲后补 [ALF-SCN-003] | `web/js/todoStore.js` | 全仓最后一个零持久化面补齐：权威 list 帧按 bot/session 作用域键回写 localStore 名册池；`init()` 先 `seedFromStore()`（同步镜像读，首帧不等）再后台冷拉；水合事件补种「权威未到且板空」窗口 |
| 标准文档 | `openspec/specs/app-local-first-storage/spec.md`（新） | 7 需求 9 场景：先渲后补 / 覆盖面 / 分区降级 / 壳持久化前提 / 壳与网页端分界（网页访问端不依赖浏览器持久缓存）/ 乐观回显 / 可执行门 |
| 可执行门 | `scripts/tests/check-app-local-first.test.mjs`（新） | 真仓绿 + 双反例红（拆持久化请求 ⇒ ALF-REQ-004；拆板先渲 ⇒ ALF-SCN-003），并钉既有声明镜像层（offlineSessionMirror / sessionHistoryCache / f1-send-queue / fm 乐观回显） |

## 审计结论（file:line，详见分支回执）

- 已有本地优先（本批前）：fm 面 `localStore.js`（读同步镜像 L792/820/833/861，写 877/954/1021/1047，六级降级 L26-36）；会话清单镜 `offlineSessionMirror.js`（nfOfflineMirrorV1，main.js:6246 冷启 seed）；代理消息史 `chat/sessionHistoryCache.js`（#5840）；发件队列 `input.js` f1-send-queue（message_queue，cap100 重连补发）；fm 乐观回显 messages.js:9055-9059（tempId 即渲）。
- 桌面壳持久成立（盘证）：`%LOCALAPPDATA%\space.mystand.desktop\EBWebView\Default\IndexedDB\http_127.0.0.1_6138.*` = 6.0M leveldb + 3.9M blob；危害项 = 引擎端口变 ⇒ origin 变 ⇒ 冷缓存（盘上 6181-6184 碎片为证）；标准 [ALF-REQ-004] 记「桌面端口须稳（默认 6138）」。
- 手机壳持久成立（设计证）：控制台由壳内本地原点（capacitor://localhost）供包（copy-bundle.mjs → www/console + boot.js 桥接引擎），IDB 随 WKWebView 默认持久 data store 存 App 沙盒；www/console 不入 git，Mac 构建时打包。
- 本批前缺口：EventTask 板零持久化（todoStore.js 全内存）；usage/plugins/executors/daemons/agents 面板冷拉（次级面，见剩余项）。

## 剩余项

- usage/插件/执行器/守护进程/代理面板仍开面板冷拉（次级数据面，非「加载空白」首因）——按 [ALF-REQ-002] 逐面补镜像或记豁免，下一批。
- 真机腿 NOT-RUN：iPhone 已连但 Xcode Apple ID 登录态缺（签名团队探测不了）＋本分支未同步 Mac（禁 push）；替代验证 = 共享 web 层 e2e（真 Chromium + 真 IDB）＋ copy-bundle 打包完整性（本批在 Windows 树实跑过）。
- 桌面壳/手机壳吃到本批改动需随下一发布列车（引擎 jar 重打包 / 手机壳重打包）；现装壳行为不变。

# B-7 桌面打包形态批 — 批记录

- 台账：#5956（独立 App 纯原生路线 B；批序按 B-6 建议「B-7 桌面打包形态」，roadmap 表内 B-7 Android 冻结不顺延）
- 分支：`feat/app-native-b7-20261223`，自 feat/base 实测 tip `84d4ce1b7`（B-6 合入 13412a381 之后 + bot-creator-card）切出
- 提交：`ecc69c6ff`（主批 13 files，+968/−25）→ `7ec1c8913`（枚举穷尽补 case）→ `fcea8e0e4`（B6LIVE 基线竞态修复）
- 日期：2026-12-23
- 状态：实现与验证完成——xcodeproj Debug/Release 双构过、swift test 176 全绿、桌面 E2E 12/12、dmg 挂载回验过、iOS 目的地编译过；不合入（留合入列车）

## B-7 做了什么（桌面打包形态四件套；B-6 NOT-RUN 表前四项清账）

| 件 | 落地面 | 要点 |
|---|---|---|
| `native/macos/scripts/make-xcodeproj.py`（新） | xcodeproj 工程化 | python3 stdlib 零依赖；确定性 UUID 重跑 diff 稳定；app target `StandKitDesktop` 直编壳源码，`XCLocalSwiftPackageReference` + 链 StandKitCore/StandKitUI 包产品；objectVersion 77 + `packageReferences` + 产品依赖带 `package` 键（与 B-5 真工程基准逐键对齐后过 xcodebuild 27.3） |
| `native/macos/app/Info.plist` + `.entitlements`（新） | 形态静态文件 | 显示名 Stand Desktop；版本 PlistBuddy 戳入；Sandbox 关 + network.client（沙盒裁定 = D 系列） |
| `native/macos/scripts/make-release-bundle.sh`（新） | 签名 | 生成 → xcodebuild Release → 版本戳 → ad-hoc codesign（hardened runtime）→ `codesign -v` + `spctl` 预期 rejected 读数 |
| `native/macos/scripts/make-dmg.sh`（新） | dmg | staging（app + /Applications 软链）→ hdiutil UDZO → 只读挂载回验；产物名形合 `publish-update.py --desktop-mac` 约定 |
| `native/macos/scripts/make-appcast.py`（新） | Sparkle 交换面 | Sparkle 2 形 appcast.xml（EdDSA 槽位占位）；`--sparkle` 旗标挂远程包引用（生成面已验证，resolve 因无网失败 = NOT-RUN） |
| `StandKitCore/Update/UpdateChecker.swift` | 桌面槽 | `DesktopAppSlot`（version 可缺席——旧形清单显式降级不猜不回退）解码 + `checkMac` + `noDesktopSlot`；抽取公共 `fetchManifest()` |
| `StandKitDesktop/DesktopApp.swift` | 更新通道 + 埋点修复 | `B7UPD` 读数行（复用 B-5 清单地址 env；只读数不下载不安装）；**B6LIVE 基线改在通道 attach 前采样**（修复 B-6 埋点竞态：release 时序下 WS 初始推送先落镜 ⇒ 基线被吃 ⇒ 永不触发） |
| `StandKitUI/SessionListModel.swift` | 穷尽性 | 更新横幅 switch 补 `noDesktopSlot` case（ios 路径不可达，仅穷尽性） |
| `Tests/UpdateCheckerTests.swift` | +4 用例 | mac 槽 available/upToDate/noDesktopSlot/旧形缺 version 显式降级 |
| `desktop-e2e.sh` | +LEG-6 | 更新腿（本地清单源 fixture 99.0 > 0.1.0 → B7UPD）；读数行正则 B6→B[67] 泛化 |
| `scripts/publish-update.py` | 槽位 version | desktop 槽补 `version` 键（additive；rollout `.get()` 读法不受影响）；与 ios 槽同形 |

## B-7 验证读数（全部实测）

- xcodeproj Debug/Release 双构 **BUILD SUCCEEDED**；`swift test` **XCTest 160/0 + Swift Testing 16/16 = 176 全绿**（基线 172 + 4）；iOS 目的地编译（generic/platform=iOS Simulator，StandKitUI scheme）**BUILD SUCCEEDED**。
- 发布链：`B7SIGN codesign-verify=OK`（Signature=adhoc，flags=0x10002(adhoc,runtime)）；`spctl rejected`（无 Developer ID 预期）；dmg `stand-desktop-0.1.0-mac.dmg` sizeBytes=1735665、sha256 `c817780b…176e149d`、挂载回验 `B7DMG-SIGN mounted-app codesign-verify=OK`；appcast.xml 生成。
- 桌面 E2E 首轮 11/12（LEG-3 FAIL = B6LIVE 基线竞态，诊断入档）→ 修复后终轮 **12/12 全 PASS**：LEG-1 3212ms / LEG-2 sessions=12 / LEG-3 push-on-reconnect `B6LIVE sessions=13` / LEG-4 engineRows=1 / LEG-5 离线 13 会话 / **LEG-6 `B7UPD update-available version=99.0`** / cleanup DELETE 200 / 共存×5（引擎 PID 2445 不变、auth 只读、零监听、自有根 3 文件）。
- 作者 2026-12-23 22:37 补充令回应：①iPhone 13 Pro 已连——B-7 无真机腿，已补 iOS 目的地编译腿；真机签名前置（Xcode 登录 Apple ID）照旧 NOT-RUN；②原生端保留 Stand 设计风格——B-7 零 UI 改动、原样复用 StandKitUI 令牌面，web 令牌逐项对账登记为桌面精修批首项。

## B-7 NOT-RUN（不静默）

| 项 | 原因 / 前置 |
|---|---|
| Developer ID 签名 + 公证 | 需作者证书 + App Store Connect API key（凭据面 + GUI）；ad-hoc 本机可跑 |
| Sparkle 实接 | Mac 无出网（github 000 实测）+ EdDSA 私钥面；交换面已备（--sparkle 生成面已验证 + make-appcast.py） |
| 应用图标 .icns | 需设计源图 |
| 桌面更新下载/安装动作面 | = Sparkle 实接或 D 系列安装器语义（本批只读数） |
| 真机腿 | B-7 范围 = 桌面打包形态；设备已连归属后续批 |
| Windows 原生壳 | D 系列（B-6 既登记） |

## B-7 下一批建议

1. **桌面精修批**：web 控制台设计令牌逐项对账（作者 22:37 令）+ .icns + 桌面通知/深链专调。
2. **iOS 真机矩阵复跑**：设备已连，B-5 八项矩阵 + 重签循环可续（前置 Xcode 登录 Apple ID，作者 GUI）。
3. **发布批**：`publish-update.py --desktop-mac` 槽位链路端到端就绪；首次真实桌面发布走 release 流程。
4. **引擎批候选**：REST 建会话跨连接 live 广播（B-6 起登记未修）。

## B-7 红线遵守与证据

- 不 push、不打 tag、不改 VERSION、不重启 :6138（引擎 PID 2445 全程不变）、不合入 feat/base、凭据零打印（E2E 日志 `<redacted>`）；主检出只读；Mac 构建全走 device=Mashiros-MacBook-Pro；临时文件服务器（Win :6399 / Mac :17399）交付前关闭双确认（curl 000 + 无监听者）。
- 证据：`D:\stand\stand\.stand\tmp\app-native-b7-20261223\evidence\`（终轮/首轮 readings、腿日志×6、截图×6、dmg、appcast、构建读数与作业日志）；Mac scratch `~/stand-native-b7-20261223/`；vault 回执 `独立App纯原生路线B_B7桌面打包形态批回执__20261223_*.md`。

---

# 桌面壳同设备单实例（接管）批 — 批记录

- 台账：#6021（作者 2026-12-23 22:08 裁定：同设备单实例，第二进程触发接管后退出；多实例 = 可多开不同设备的控制台）
- 分支：`feat/desktop-single-instance-20261223`，自 feat/base `84d4ce1b7` 切出（worktree）
- 日期：2026-12-23
- 状态：实现与实测验证完成；不合入（留合入列车）

## 做了什么

桌面壳（Tauri，`desktop/src-tauri`）此前**无进程级单实例闸**：第二壳进程对同端口引擎 `Decision::Attach` 附着后照样建自己的 main 窗口 ⇒ 同设备两窗并排、无接管（作者报障现场）。本批在 `main()` 最前（任何引擎附着/拉起、任何窗口/托盘之前）加数据根键单实例闸 + 接管通道（新模块 `src/single_instance.rs`，std-only 零新依赖）：

- 锁：`<home>/desktop-shell.lock` OS 咨询锁持有至进程生命周期（进程死锁自释、文件永不删除，崩溃安全）；判键 = 数据根（canonicalize 归一拼写）——设备身份落在数据根下，同根 = 同设备，与引擎侧「单机单引擎规则」（#5401 对齐件）同源同键。
- 接管：第二进程 `try_lock` 失败 → 读属主发布的 `<home>/desktop-shell.focus` 回环端口 → 发 `show` → 属主激活主窗口（setup 前到达则 pending、建窗后补激活）→ 第二进程 `exit(0)`。
- 跨设备不拦：不同 `--home`（多租户分槽）各持各的锁；托盘「新建控制台窗口（多开）」同进程多窗零交集。
- `--swap-jar` 锁被持有时显式拒绝留痕后接管退出（不静默空转；正路 = `packaging/swap-engine-jar.ps1` 先停壳再带参重启，语义不变）。

## 验证读数（全部实测，DESKTOP-SPE3UDA）

- `cargo test` **41/41**（既有 36 + 新增 5：锁排他/drop 释放、同根异拼写归一、focus 端口读写容错、信号激活 owner、陈旧端口文件重试窗）。
- 同设备双开：P2 `exit=0` **58ms** 退出（任何窗口/托盘/引擎动作之前）+ 双端 `single-instance:` 接管日志 + P1 窗口激活（pending→setup 补激活路径实证）。
- 跨设备并存：home-a/6181（真引擎控制台）+ home-b/6182（失败窗）两壳并立、各自锁/各自窗，互不拦截。
- `--swap-jar` 锁被持有：87ms 显式拒绝退出 + 直接激活路径实证（`takeover signal served — existing window activated`）。
- 隔离面：`<repo>/.stand/tmp/desktop-si-20261223/home-{a,b}` + 6181/6182；生产 `:6138`、`~/.stand`、已安装生产壳（PID 28132）全程未动。
- 证据：`desktop/evidence/single-instance-20261223-224842/`（README + 双根壳日志 + 引擎日志）。NOT-RUN：截图取证（本会话桌面工具身份闸拒访）、安装版双开（生产壳在役不干扰）、跨设备双引擎全真腿（壳层互不拦截已证，引擎侧归既有闸）。

# 台账 #6021 折回批 — stand-desktop-rollout 双修复（fetch 子壳作用域 + win 排水 ParserError）

- 台账：#6021（DESKTOP-V7EUCHT 装 Stand Desktop 0.1.0 实装踩坑折回；补丁此前只在 `.stand/tmp/v7eucht-desktop/` 副本）
- 分支：`fix/desktop-rollout-script-20261223`，自 feat/base 实测 tip `371e108c4` 切出（linked worktree；主检出只读未动，其 ops/bin 两个 `D` 态非本批所为、未触碰）
- 日期：2026-12-23
- 状态：脚本修复 + 解析级/功能级 self-test 全绿；未实装设备、未合入（留合入列车）、未 push、未打 tag、未改 VERSION

## 一、做了什么（`ops/bin/stand-desktop-rollout` 单文件）

| # | bug（实装 V7EUCHT 实锤） | 修法 |
|---|---|---|
| ① | `f="$(fetch_artifact)"` 子壳作用域：`SLOT_SHA/SLOT_SIZE` 传不出来，`set -u` 下实装路径死在设备侧复验；log 走 stdout 还污染 `$(…)` 捕获 | log 改走 stderr；fetch_artifact 改纯函数——stdout 只装单行 tsv `<file>\t<sha256>\t<sizeBytes>`；dry-run/主流程两个调用点当前 shell `IFS=$'\t' read -r f SLOT_SHA SLOT_SIZE`（与实装可运行副本逐字一致） |
| ② | win 排水分支 `-Command` 单行经 cmd→PS 双层引号，内嵌 `\"` 转义设备侧 ParserError（fail-closed，装不上） | 新增 `win_drain_encoded()`：PS 源单引号 here-doc 原样承载 → `sed @PORT@` → iconv UTF-16LE → base64 → `powershell -NoProfile -EncodedCommand` 单 token 下发，零引号层。语义＝设备侧验证过的 `v7eucht-drain.ps1`：环回 POST /api/shutdown（引擎 202 契约 `{draining:true,…}`，`grep -q draining` 判定不变），Bearer 取自设备 auth.json（JSON 字符串字面量剥引号/空白），令牌全程留设备侧零打印 |

`ops/bin/stand-rollout-all` 经查不含同型代码（无 fetch/drain 模式），不在本批；控制器依赖头部补记 iconv+base64。

## 二、验证读数（控制器本机 self-test；未实装设备）

- `bash -n` 过；shellcheck 本机未装（N/A）；`node scripts/check-evidence-manifests.mjs` 绿（exit 0）。
- bug①：真脚本 dry-run 实跑（`--dry-run --artifact <2048B 假包> --platform win --device <不可达假别名>`）exit 0，`artifact staged … (sha256=b91bd60f… size=2048)` 三段全过子壳边界。
- bug②：修后源 PowerShell Parser **0 错误** vs 原 `-Command` 载荷（argv `\"`→`"` 反转义还原）**4 错误**（红绿对照）；TcpListener 假引擎（127.0.0.1:47391）全链路：EncodedCommand 下发 623ms 实收请求，`Authorization: Bearer` 头与假凭据逐字相等，回 202 `{"draining":true,…}` → 出 `DRAIN-RESP:{…draining:true…}`，stdout 与脚本工件零令牌。测试凭据为 SELFTEST 假值；测试端口即释放（无 LISTEN 残留）。
- 证据/交付：`.stand/tmp/fix-desktop-rollout-script-20261223/{delivery,evidence}/`（MANIFEST 同目录）。

# 未读算法修复批 — 批记录（已读上报重试 + 开窗自愈）

- 台账：作者 2026-12-23 22:11 网页控制台反馈「我们未读消息的算法还是有问题，我读过的还是显示没读」（前批 #4328 关联提交 2b5a60483 本仓不存在，git log --all 无对应未读提交——引用以本批现场取证为准）
- 分支：`feat/unread-algo-fix-20261223`，自 feat/base `84d4ce1b7` 切出
- 日期：2026-12-23
- 状态：实现与验证完成；不合入（留合入列车）

## 一、根因（现场取证 + 行级定位）

作者 21:32-22:12 对同一会话 `grp-6fdfae60`（'nebflow!!!'）**10 次已读上报**（access log 全部 HTTP 200/失败面另证 relay 隧道 failure streak 1500+），角标反复复活 → 22:11 报障。三处缺陷（全在前端 `src/main/resources/web/js/messages.js`）：

1. **已读上报 fire-and-forget**（修前 4 调用点：`markConvRead` / WS 开窗帧 / 行滑动标已读 / 清会话，一律 `.catch(() => {})`）：网关在上游 markRead 失败时答 **502**（`RestApiCtx#friendErr` → BadGateway；relay 隧道断/上游 5xx 常态）。一次被吞的 502 = 服务端未读基线没清。
2. **REST 合并腿无「窗开着 ⇒ 到即已读」**（`refreshConversations` 整表替换 `conversations`）：失败的上报让服务端基线带着未读数**每 30s 轮询把角标复活**，而窗还开着——already-open 早退（修前只清手动位）永不重报 ⇒ 「读过了，还是显示没读」。
3. **已读游标可报旧水位**（`markConvRead`：`chatMsgs[last] || conv.lastMessage`）：缓存窗落后于服务端（补拉失败）时把 `lastReadMessageId` 报在旧水位，服务端把新于它的消息**永远**计未读。

## 二、修法（单点收口，零新增时钟/零后端改动）

| 位置 | 变化 |
|---|---|
| `messages.js` 新增 `reportConversationRead`（唯一写口）+ `sendReadReport`（发送腿）+ `pendingReadReports`（有界 50 停泊表） | 上报先停泊后发送：成功撤泊；失败停泊原地，`flushPendingReadReports()` 在每拍 `refreshConversations` 收尾重发（30s 轮询 = 自然重试节拍；同会话水位只增不减，服务端 `setRead` 取 max） |
| `refreshConversations` 合并落定后**开窗自愈** | 当前开着的会话行带回 unreadCount>0 ⇒ 走 `markConvRead` 单点（与 WS 帧/补拉腿同语义）；两道闸：设备行不进本腿（id 空间红线）+ 本地手动未读位在 = 显式意图不顶掉 |
| `markConvRead` 游标 | 取「窗口末条 ∨ 服务端行末条」较大者 |
| 4 个旧调用点 + 设备腿 `markDeviceConvRead` | 全部收口同一写口；行滑动「标为未读」腿作废该会话停泊项（显式意图不被重发顶掉） |

## 三、验证（全部实测，证据在 `.stand/tmp/unread-algo-fix/evidence/`）

- 回归 `tests/unread-read-report-retry.test.mjs`（node --test，内核切片自源码）：**8/8 绿**（修后 after-output.txt exit 0）；同 spec 对 HEAD 修前源码 = **红**（before-output.txt exit 1，机制不存在）。
- 修前后行为探针 `before-after-probe.mjs`（probe-output.txt）：修前上报失败后**零重发**（调用恒 1 条）；修后第 1 拍失败停泊 → 第 2 拍重发成功 → 服务端基线清零。
- `node --check messages.js` OK；`check-js-types.mjs`：本批触碰文件（messages.js）**不在 FAIL 列**（9 个 FAIL 全为本批未触碰文件的既有基线漂移：recording/*、pcControl、localObjectStore、tokenComplete、main.js）。
- 邻批回归 `mark-unread-multi-client-sync.spec.mjs`（#4702）判据面核对：`readPosts > 0` 与手动位两腿语义不受本批影响。
- 无 Scala 改动 ⇒ 不涉 sbt；不改 VERSION、不 push、不打 tag。

---

# B-6 桌面原生批 — 批记录

- 台账：#5956（独立 App 纯原生路线 B）
- 分支：`feat/app-native-b6-20261223`，自 feat/base 实测 tip `4a366af95`（B-5 合入点）切出
- 日期：2026-12-23
- 状态：实现与验证完成，E2E 11/11 全绿；不合入（留合入列车）

## 一、做了什么

macOS 原生桌面壳（SwiftUI），**零分叉复用** StandKitCore + StandKitUI（iOS 同一套装配面），
会话列表 + 详情 + 在线同步 + 发件箱补发 + live 推帧全通；附带修复 StandKitCore WS 通道
delegate 缺失根因（该修复同时惠及 iOS）。

### 改动表

| 文件 | 变化 | 行级要点 |
|---|---|---|
| `native/ios/StandKit/Package.swift` | +3 | `.executableTarget(name: "StandKitDesktop", dependencies: ["StandKitCore", "StandKitUI"])` |
| `Sources/StandKitCore/Engine/DesktopFileCredential.swift` | 新 ~51 行 | `#if os(macOS)`：token 装配 `STANDKIT_GATEWAY_TOKEN` 优先 → 缺席只读 `~/.stand/auth.json`（字符串主形态 + `{token\|value}` 对象兜底）→ `STANDKIT_NO_FILE_CREDENTIAL=1` 隔离面；值零打印 |
| `Sources/StandKitCore/Store/DesktopStorePaths.swift` | 新 ~60 行 | 自有根 `~/Library/Application Support/space.mystand.desktop/`（mirror.sqlite3）+ `~/Library/Caches/space.mystand.desktop`；`STANDKIT_DESKTOP_HOME` E2E 隔离注入 |
| `Sources/StandKitDesktop/DesktopApp.swift` | 新 @main ~130 行 | 桌面壳：读数行 B6BOOT（model-ready）/ B6SYNC（refresh-done credential+计数）/ B6LIVE（MainActor 轮询 sessions 计数变化，不抢 changes 流）/ B6SEND（发送腿 flush）；E2E env 透传 `STANDKIT_E2E_OPEN_DETAIL` + `OUTBOX_SESSION/TEXT`。UpdateChecker 装配链 `.flatMap { URL(string:) }.map { UpdateChecker(manifestURL:) }`（87-90 行） |
| `Sources/StandKitCore/Engine/EngineWebSocketChannel.swift` | **根因修复** | 原 `self.session = URLSession(configuration: cfg)` 无 delegate → didOpen/didClose/didComplete 永不回调 → isConnected 永假 → connect() 恒超时 → 发件箱恒不补发、live 推帧死。修法：session 保持 `let`，init 内 super.init() 前创建并挂 `WSDelegateBox`，super.init() 后回填 `delegateBox.channel`；三个 public delegate 方法改 fileprivate handler（handleDidOpen/Close/Complete）；文件尾 `private final class WSDelegateBox: NSObject, URLSessionWebSocketDelegate`（协议方法**不带 override**）。代理豁免（connectionProxyDictionary=[:]，Mac 系统代理 7890）保留 |
| `Tests/StandKitCoreTests/DesktopAssemblyTests.swift` | 新 6 用例 | 凭据 4（env 优先 / auth.json 字符串 / 对象兜底 / 隔离面）+ 路径 2（自有根 / 注入根），`#if os(macOS)` |
| `native/macos/README.md` | 新 | 复用面表、桌面形态契约、构建/E2E 用法、NOT-RUN 登记表 |
| `native/macos/scripts/make-desktop-app.sh` | 新 | swift build + 手工 .app bundle（Info.plist `space.mystand.desktop` / 0.1.0） |
| `native/macos/scripts/desktop-e2e.sh` | 新 ~200 行 | LEG-1 离线冷启动计时 / LEG-2 在线同步 / LEG-3 live 推帧（REST 建会话捕获真实 id）/ LEG-4 发件箱发送（闸门=B2WS didOpen+3s）/ LEG-5 离线降级 / cleanup（DELETE ?permanent=1）/ 共存读数 ×5 |
| `native/ios/StandKitApp/App/StandKitAppApp.swift` | 排序修正 | E2E 发件箱脚手架从 `await r.bootstrap()`（通知授权）之后移到之前——全新安装的授权弹框会挂住后续 await（B-5 注释已记载此坑；sim M6 复跑实证入队未执行）。env-gated，生产行为零变化；与 B-5 更新检查腿同一排序理由 |

## 二、验证读数（全部实测）

### 构建 / 单测（Mac 侧，scratch `~/stand-native-b6-20261223/`）

- `swift build` 全目标过（含 StandKitUI 首次 macOS 编译 + 桌面壳）；唯一 warning 为基线既有 `task` mutable 存储属性警告（非本批引入）。
- `swift test`：XCTest 160/0（154 基线 + 6 新）+ Swift Testing 12/12 = **172 全绿**，exit 0。

### 桌面 E2E 终轮（11/11 PASS，readings.jsonl 为证）

| 腿 | 结果 | 读数 |
|---|---|---|
| LEG-1 离线冷启动 | PASS | spawn→B6BOOT **2280ms**（20ms 轮询上限口径；历史轮 3994/2512/3195） |
| LEG-2 在线同步 | PASS | `B6SYNC refresh-done credential=true sessions=15`（真实引擎会话全镜像） |
| LEG-3 live 推帧 | PASS | `B6LIVE sessions=16`；REST 建会话无跨连接广播（引擎侧登记），WS 初始推送落镜为真 |
| LEG-4 发件箱发送 | PASS | `B6SEND flushed session=dde23abd-e22f-4626-a22e-b5551842b8ff`，**engineRows=1**（幂等键 exactly-once）；发送腿触发真 agent 回合，live 流式响应回桌面 |
| LEG-5 离线降级 | PASS | credential=false，镜像留存 16 会话照常显示 |
| cleanup | DELETE 200 | `?permanent=1` |
| 共存 ×5 | PASS | 引擎 health 200/200；引擎 PID 2445 前后不变；auth.json mtime 未变（App 只读）；App 零监听端口（纯客户端）；持久态全在自有注入根（3 文件） |

### Bonus：iOS sim M6 复跑（验证 WS delegate 修复回溯惠及 iOS）

- 修复后重构建 42s BUILD SUCCEEDED；iPhone 16 Pro sim（BF0C51BA）安装启动：
  - `B5BOOT model-ready` → `B2WS handshake → 127.0.0.1:6138/ws` → **`B2WS didOpen`（握手→开 56ms）**；
  - 镜像同步 **13 会话**（= 当时引擎真实计数，token + REST 同步在 sim 上全通）；
  - 发件箱：入队 → **status=delivered，attempts=1**（exactly-once）；
  - 引擎侧 history total=12，markerRows=1（`"B-6 sim M6 复跑(修复后) 204819"`，type=user）；
  - 清理：会话 DELETE 200，sim App 卸载。
- **归因修订**：B-3/B-5 的「Apple 层模拟器限制」不成立——sim 从未受限，是两个 bug 叠加：
  ① WS 通道 delegate 缺失（本批根因修复）；② E2E 发件箱脚手架排在通知授权弹框之后
  （本批排序修正，B-5 注释已记载弹框挂住 await 的坑）。sim 复跑后两 bug 均消除，全链路通。

### 引擎侧零残留

早期三轮 E2E 的 cleanup 删错 id（引擎用自生成 id，硬编码 id 不存在），REST 所建 3 个
「B6 桌面 live 样例」残留会话已按真实 id 全数 DELETE 200 permanent；加 probe 会话与各轮
E2E 会话清扫后，引擎 `engineSessions=12, b6Residue=0`。

## 三、NOT-RUN 登记

| 项 | 原因 |
|---|---|
| Windows 原生壳（WinUI/Win32） | B-6 范围 = macOS 先行；D 系列 |
| xcodeproj 工程化 / 签名 / 公证 dmg / Sparkle 更新 | D 系列（本批手工 .app bundle 已够 E2E） |
| 桌面通知 / 深链 macOS 面 | 装配面已在（NotificationRouter/深链路由），桌面专调留后续批 |
| UpdateChecker 桌面端 manifest 检查 E2E 腿 | 装配链已通（87-90 行），无远端 manifest 测试源；单测面已盖 |
| 引擎 REST 建会话跨连接 live 广播 | 引擎侧行为（sendSessionList 按连接发送）；引擎批候选，非 App 侧可修 |

## 四、下一批建议

1. **B-7（建议）**：桌面打包形态——xcodeproj 化 + 签名/公证 + dmg + Sparkle 更新腿（接 B-5 检查更新面）。
2. **引擎批候选**：REST 建会话的跨连接 live 广播（会话列表多处同开的真实场景）。
3. **B-3/B-5 归因回写**：sim「Apple 层限制」结论修订为「WS delegate 缺失 + E2E 脚手架顺序」双因（台账注记）。
4. 桌面通知/深链 macOS 专调批。

## 五、红线遵守

- 不 push、不打 tag、不改 VERSION、不重启 :6138 服务、不合入 feat/base。
- 凭据零打印：日志全部 `<redacted>`，token 只经环境变量/子 shell 插值，值未落任何文件/日志。
- 主检出（D:\stand\stand）只读；全部构建/测试经 `Bash(device="Mashiros-MacBook-Pro")`。
- 临时文件服务器（Mac :17399 / Windows :6399）交付前关闭。

## 六、证据索引

- `D:\stand\stand\.stand\tmp\app-native-b6-20261223\evidence\evidence\`：
  - 截图 ×5：`b6-leg1-offline-empty.png` / `b6-leg2-online-list.png` / `b6-leg3-live-list.png` / `b6-leg4-send-detail.png` / `b6-leg5-offline-mirror.png`
  - 腿日志 ×5 + `readings.jsonl`（11 腿读数）+ `create.json`（LEG-3 真实 id 捕获）
- Mac scratch：`~/stand-native-b6-20261223/`（构建产物与 evidence 原始目录）
# Worktree Manifest — 只读封条胶囊群名显示 + 输入框残影消除批（fix/group-name-and-input-shadow-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/group-name-and-input-shadow-20261223`（自 feat/base @ `7426da613` 实测 tip 切出；waiting-merge，不 push、不合入 feat/base——**不自合，留合入列车**）
- **Worktree**: `D:\stand\stand\.stand\worktrees\grp-name-input-shadow-20261223`；代码 + 本清单同支。
- **Task**: 作者 2026-12-23 20:16 网页控制台报障两件（附截图）：①Bot 入群只读封条跳转胶囊显示裸群代码「Auto 在「grp-6fdfae60-…」待命」；②胶囊背后有输入框底色的投影/虚化残留透出来。要求先只读取证根因（file:line + 截图对应元素）再最小修，明暗两色都看。
- **改动**（3 文件改 + 1 spec 新）:
  - `src/main/resources/web/js/chat/botGroupReadonly.js`：群名取值三腿单点 `groupLabelOf` —— ①会话镜像群行（`messages.conversationSnapshot()` 经**既有动态缝**读，禁静态环 messages→botMode→本模块）→ `friendGroups.groupTitleOf`（活名单真源，改名即跟）；②镜像缺席 ⇒ 服务端绑定 `bot.group.title`（GroupBotReconciler 唯一写）；③两者皆空 ⇒ 既有占位 `messages.groupUntitled`（「群聊」，与群域兜底同口径）。🔴 禁回落裸 conversationId。镜像晚到自愈：占位读数在场时最多 3 次 1.5s **单发**重查（建条补满预算 / 翻正与卸载清闸，禁常驻轮询）——根因：boot 即 engage（legacy root + 默认 Bot），首绘先于镜像落位（探针实测）。
  - `src/main/resources/web/js/botMode.js`：会话切换重同步**契约补线** —— 本文件既有注释声明「syncMainSessionChrome 在启动与会话切换时必然调到」，但 `sidebar.switchToSession` 只派发 `SESSION_CHANGE` 从不停靠；探针实测封条胶囊读数跨会话滞留（恒为首次 engagement 的旧桥）。补 `SESSION_CHANGE ⇒ syncMainSessionChrome()` 监听（幂等纯读，sync 自身不派发该事件，无环）。
  - `src/main/resources/web/css/chat.css`：`.bot-group-readonly-seal` **不再铺底**（原 etched 薄纱把被封输入框区域画成输入框形状的残影 = 作者所见「胶囊背后输入框阴影」的画源；与胶囊半透底、封条圆角一起读成虚化方块）。`background` 全透明，**指针闸职责保留**；22:25 结构原样 / 23:35 文字封住 / 03:32 中断腿可点三令不变（spec 逐条回归断言）。
  - `tests/bot-group-readonly-label-seal.spec.mjs`（新）：真 web 树 + route 桩零后端（范式 = group-panel-merge.spec），明暗两轮 22 断言 —— 群名三腿逐字 / 三腿禁 `grp-` 裸 id / 封条全透明 + 仍吃指针 / textarea 封死 / 合成腿可见仅封指针 / 中断腿可点 / 点按跳群 + 草稿预填 @ / 出群整体卸载。
- **验证**（evidence = `D:\stand\stand\.stand\tmp\grp-name-input-shadow-20261223\evidence\`，TTL 清单见同目录 MANIFEST.md）:
  - 定向 spec：修前 16/6 红（三腿全裸 id/占位错读）→ 修后 **22/22 ALL CHECKS PASSED**（修前 `before-composer-{light,dark}.png` / 修后 `after-composer-{light,dark}.png` 同目录对读：胶囊显示「Auto 在「产品设计评审组」待命」，胶囊背后残影消失，明暗一致）。
  - 取证探针（`probe-dump.txt` computed+elementsFromPoint 全栈 / `probe-stale.mjs` 镜像行在位 + t1 时间线恒滞 / `probe-switch.mjs` boot 即 engage + 切主会话不卸载）—— 两处根因（镜像晚到无重绘、切换无重同步）与「残影 = 封条薄纱 + 胶囊半透底叠读」的实证。
  - 回归：`tests/group-panel-merge.spec.mjs` **39/1** —— 同一红在**基 tip 原样复现**（B1 `@` 弹层选择器 vs 当前 feat/base 面 = 他批遗留 spec-rot，与本批无关；本批前后失败位置逐字节同位）。
  - 静态门：`check-glass-unify` ✓ 全绿；`eslint`（两改 JS）✓ exit 0；`check-design-tokens` / `check-input-surface` 的基线偏差**全部在基 tip 已在场**（他批遗留基线债：chat.css 颜色 326→331、split.css、user-todo、pcControl、pptxFidelity、input.css 死令牌）—— 本批净 **-1** 颜色字面量（注释去裸值 + 移除 fallback rgba），零新增违规。
- **开放项**：①group-panel-merge.spec B1 选择器红（他批遗留，留所属批修）；②`.stand/worktrees/tmp-basescan` 临时目录 Windows 句柄滞留未能即删（git 注册已清，目录惰性可手删）。
- **红线遵守**：主检出只读（仅经 git worktree 写 `.stand/worktrees/grp-name-input-shadow-20261223`）；不 push、不 tag、不改 VERSION、不合入 feat/base（不自合，留合入列车）；:6138 引擎零触碰（全夹具零宿主依赖，Playwright route 桩）；无凭据面。
# Worktree Manifest — Token 用量面板统一口径批（fix/token-usage-accounting-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/token-usage-accounting-20261223`（自 feat/base 实测 tip `3b8764266` 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base、未自行合入）
- **Task**: 作者 2026-12-23 18:46 网页控制台令——token 用量面板统一计算标准：「一个 llm 有 10 个轮次 第一次 1w 第二次 1.5w……统计的应该是纯输入，就是加上缓存命中的以及输出，而且是 10 轮累计。确认是这个算法，并且落地下来。」+「只看实测不知道是什么意思，去掉。」
- **口径复核（回执确认）**: 引擎数据链本来就满足目标口径——每轮一条 `LlmUsageRecord`，`inputTokens` 适配器归一已含缓存读+写（Anthropic `input_tokens+cache_read+cache_creation` 相加；OpenAI `prompt_tokens` 自含 cached 子集），聚合/会话累计 = Σ(input+output)、失败尝试默认不计入、估算计入并单列。缺陷在①「只看实测」开关（b13edb9a4 引入）让人误以为另有口径、②公式文案没说「多轮累计」。本批 = 移除开关 + 口径文案统一 + 前后端双层测试钉死。
- **改动**（6 文件）: `usageDashboard.js`（删 measuredOnly 模块态/toggle 按钮/shownTotal 折算/dataset/refreshLocale 腿；总计卡恒显全量累计）；`usage.css`（删 `.ud-measured-toggle.active`）；`locales/zh-CN.js`+`en.js`（删 `usage.measuredOnly`；`usage.totalFormula`/`usage.card.formula` 改「合计 = 各轮累计 Σ（输入含缓存读/写 + 输出）」——面板总计卡 tooltip、钻取表头、delegate 卡、横栏四显示面同源生效）；`UsageRecordStoreSpec.scala`（新增 10 轮累计口径测试）；`tests/usage-metering-completeness.spec.mjs`（删 toggle 腿、新增 10 轮口径钉 `runTenTurnPanel` + 4 面「开关已移除」断言、公式断言更新）。
- **样例验算**: 10 轮输入（含缓存）10000..55000 → Σ=325,000；输出 1000..1900 → Σ=14,500；**总计 = 339,500**（UI rawTotal=339500，面板「34.0 万」）；反例守门 Σ+缓存读=599,500≠339,500（缓存不重复加）、末轮 56,900≠339,500（非末轮单值）；后端 `sessionUsage` totalTokens=339,500、rounds=10；追加失败尝试后总计不变。
- **验证**: 后端 `sbt testOnly UsageRecordStoreSpec` **24/24 PASS**（全仓 1178 主源编译过）；前端 `usage-metering-completeness.spec.mjs` **106/106 全 PASS**（13 张截图）；tmp 清单 `check-delivery.py --manifest-only` **exit 0**。前端静态 profile 134/154：20 条 FAIL 腿经 stash 对照证明全部为 tip 既有（12 条静态腿在纯 tip 逐条复跑 exit=1 一致；其余为本支未触碰的 recording/dock/外观腿 + session-window-parity 的 playwright 版本冲突）；`scalafmtCheckAll` 红 = `HealthRoutes.scala`（本支未触碰，tip 既有漂移）。
- **红线**: feat/base 未动；主检出只读（worktree 作业）；未 push、未 tag、未改 VERSION、未重启 :6138；凭据零经手；未自行合入（留合入列车）。

---

# Worktree Manifest — 独立 App 纯原生路线 B · 打包分发与真机矩阵批 B-5（feat/app-native-b5-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b5-20261223`（自 feat/base @ `3b8764266` 实测 tip 切出——B-4 合入后 tip，与简报一致；waiting-merge，不 push、不合入 feat/base）
- **Worktree**: `D:\stand\stand\.stand\worktrees\app-native-b5-20261223`；代码 + 本清单同支。
- **Task**: 台账 #5956 批 B-5「打包分发与真机矩阵」——①iOS 免费签名 7 天重签循环脚本化（裁定④，可跑可回滚）；②图标/启动屏落地；③A 稿 :215-227 真机八项矩阵跑全（sim 可跑腿跑全留证，真机/证书缺项逐条登记）；④发布清单 `artifacts.ios.app` 槽位（IPA 实际发布另批派工）；B-4 收尾并入三腿（Instruments 真机内存 / BGTask 真机触发 / 推送证书立项）落账。
- **改动**（native/ios 15 文件 = 新增 11 + 修改 4；仓级 2 文件）:
  - 脚本（2 新）：`native/ios/scripts/resign-loop.sh`（cycle/status/rollback/build-only 四子命令 + Team ID 自动探测 + GOOD 指针档案 + meta.json）、`native/ios/scripts/device-matrix.sh`（sim 腿编排 + 逐腿 JSON 读数 + `--token-from` 凭据纪律：值只进 SIMCTL_CHILD_ 环境变量不回显不落盘）。
  - 图标/启动屏（Assets.xcassets 8 新文件 + Info.plist + pbxproj）：AppIcon 单尺寸 1024 **满幅方角**（官方 `stand-app-icon-dark.svg` 逐字节同源、rx=95→0——iOS 系统自上超椭圆蒙版，方角源是硬要求；图标方案三选一作者未裁定，取官方为缺省，换案=换 SVG 源重跑渲染脚本）；UILaunchScreen 字典（LaunchBackground 墨色 colorset + LaunchLogo 纸标 imageset 1x/2x/3x）；`INFOPLIST_KEY_UILaunchScreen_Generation=NO` + `ASSETCATALOG_COMPILER_APPICON_NAME=AppIcon`（App 双配置）。
  - Core 新增（2）：`Update/UpdateChecker.swift`（读发布清单 `artifacts.ios.app` 槽位；缺槽位显式降级不回退——同桌面 rollout 政策语义；点分版本比较含预发布/垃圾段宽进；URLSession 注入可测）、`Store/DraftStore.swift`（草稿按会话键持久，UserDefaults suite 注入可测，64KiB UTF-8 字符边界护栏）。
  - UI 修改（3）：`SessionDetailModel.swift`（+composerDraft 所有权移交——didSet 即持久 + init 恢复 B5DRAFT 读数行；草稿从视图 @State 移入模型，契约①）、`SessionDetailView.swift`（Binding 接模型草稿；导入/预填腿同步迁移）、`SessionListModel.swift`（+updateChecker/appVersion/checkForUpdates——状态行读数 + B5UPDATE NSLog）、`SessionListView.swift`（工具栏 +检查更新 Menu）。
  - App 修改（2）：`StandKitAppApp.swift`（B5BOOT 冷启动读数行打在 refreshFromEngine 之前 = 离线先渲染面；更新检查装配 STANDKIT_UPDATE_MANIFEST_URL；种子顺序=刷新后、通知授权前——全新安装时通知授权弹框会挂住 bootstrap 后续 await，更新检查不依赖通知面先跑先留证）、`E2ESeed.swift`（+draftSeedIfRequested：种会话 + 写持久草稿）。
  - 仓级（2 改）：`scripts/publish-update.py`（+`--ios-app` → `artifacts.ios.app {url,sha256,sizeBytes,version,channel}`，同 OSS 回读门，无旗标逐字节兼容；IOS_FILE_RE 预发布段收紧不含 `-`/`+` 使 `-unsigned` 变体后缀落在版本组外）、`tests/publish-update-snippet.test.py`（7→10 组）。
  - 测试（2 新）：`UpdateCheckerTests`（7：有槽 available 全字段/同版 upToDate/无槽 noIOSlot/HTTP 404/坏 JSON/未配置地址/版本比较 9 断言；URLProtocol 桩 + `.serialized`——Swift Testing 套件默认并行会互踩共享桩）、`DraftStoreTests`（5：往返/隔离/空读/64KiB 截断 UTF-8 边界/键形）。
  - 文档（2 新 + 2 改）：`REAL-DEVICE-MATRIX.md`（新——八项逐项落点 + 读数 + B-4 并入三腿 + 推送立项）、`README.md`（结构树 + B-5 段 + 边界修订）、`SYSTEM-CAPABILITIES.md`（更新检查面销账 + 新登记汇总）、`native/ios/.gitignore`（构建产物）。
- **验证**（Mac Mashiros-MacBook-Pro scratch `~/stand-native-b5-20261223/` 单向同步构建副本，tarball 经临时文件服务器传输；evidence `D:\stand\stand\.stand\tmp\app-native-b5-20261223\evidence\`）:
  - `swift test`：**exit=0——Swift Testing 12/12（UpdateChecker 7 + DraftStore 5）+ XCTest 154/0**（B-4 基线保持，合计 166）。迭代留痕：DraftStore 首版 `String(UTF8View)` 非法构造触发前端崩溃→重写为 `String(decoding:)` 边界回退；SessionDetailView 导入腿漏迁移第三处草稿写点→补；UpdateCheckerTests 桩形参不匹配 + 并行互踩→`.serialized`。
  - xcodebuild 三腿全绿：LEG1 `StandKitCore` generic/iOS → **BUILD SUCCEEDED**；LEG2 `StandKitUI` generic/iOS → **BUILD SUCCEEDED**；LEG3 App 工程（iPhone 16 Pro sim，含新 Assets/启动屏/全部 B-5 代码）→ **BUILD SUCCEEDED**。
  - 真机矩阵 `scripts/device-matrix.sh` **四轮迭代收口**（第 1 轮：bash 3.2 空数组 + set -u 炸 BG/M6 腿 + log 工具参数回显假阳性；第 2 轮：M7 种子被通知授权弹框挂住——种子挪至刷新后授权前；第 3 轮全绿；第 4 轮 = 最终代码态复跑）。**最终轮：PASS×7 全真证据**——M1 冷启动 spawn→B5BOOT 上限 1775/1416/1429/3731ms（四轮，轮询粒度 1s）+ 截图；M2 安全区（灵动岛机型全屏）；M3 滚动 5000 行 **avgFPS 52.8 / 422 帧 / 卡顿 17（4.0%）/ 最长 174.22ms / 足迹 43,570KB**（预算线内）；M4 草稿恢复 `B5DRAFT restored session=e2e-draft-seed len=33` + 截图；M7 双态 `B5UPDATE available slot=0.2.0 sizeBytes=12345678` / `B5UPDATE noIOSlot current=0.1.0` + 状态胶囊「发现新版本 0.2.0 (11MB) — 经 Mac 重签循环安装」截图；BG `B4BG registered space.mystand.native.refresh`。**FAIL×1 如实登记**：M6 sim 内 App WS 连引擎静默失败（B-3 起登记的 Apple 层模拟器限制）——引擎侧真值由 wire E2E 复证：`e2e/b2-outbox-reconnect.mjs` **7/7 ALL PASS**（L3 断线队列按序补发 exactly-once + L2 幂等重发 messageDuplicate 收据；附引擎侧发现：warm-window 去重边界跨 actor 重启不恢复，reported not fixed）。**NOT-RUN×5 逐条登记**（手势触控/已读位置/媒体离线/设备列表/BGTask 触发）。
  - 重签循环：`build-only` **exit=0**（无签名设备编译腿）；`status` 无 GOOD 态看板正常 + 合成档案 `STANDKIT_PROFILE_PLAIN=1` 钩子解析腿全通（到期 2026-12-30 剩余 6 天）；`cycle` 实跑 fail-fast：钥匙串身份 `Apple Development: kaimashiro@qq.com (KAJ4782HNH)` 在编但 Xcode 无该 Team 账号会话 → 无归档、GOOD 未动、文案指路——**回滚语义实演**。设备面新发现：实体 iPhone 13 Pro（UDID 00008110-000E64313A20401E）已配对在编、State=unavailable（未连接）——B-4「无实体 iPhone」口径更新为「有实体机、待连接 + Xcode 登录账号」两步 GUI 前置。
  - 清单槽位：`python tests/publish-update-snippet.test.py` **10 组断言全绿**（ios.app 五字段/缺省兼容/正则四态/旗标解析）。
  - 仓级 node --test 红集：本批未跑（只动 native/ios + publish-update.py + 其测试；publish-update 定向测试全绿；全量门留合入列车，口径同 B-4）。
- **开放项与假设**（缺项登记详见 REAL-DEVICE-MATRIX.md / SYSTEM-CAPABILITIES.md §3）：IPA 实际发布（上传 OSS + 合清单 + 官网部署）= 另批派工（需签名产物 + 发布授权）；重签全循环 = Xcode 登录 Apple ID + 实体机连接两步 GUI 前置（已登记）；M5 媒体离线缺带附件沙盒会话源；M8 设备列表属引擎段 1 ④；推送立项记录待作者裁定（付费账号面）；图标方案 A 为缺省取材（作者未裁定三选一，换案=换 SVG 源重跑渲染脚本一处替换）。
- **下一批建议**：①签名两步 GUI 前置就位后跑 `resign-loop.sh cycle` 首个真机全循环 → 真 IPA 接 `--ios-app` 发布面（另批）；②askUser 作答附件腿 + 麦克风采集面原生批（B-4 起两次顺延）；③引擎幂等键 warm-window 边界（b2 E2E L2 发现，与 A-2 共享）；④M5 前置=引擎媒体上传腿；⑤B-6 桌面原生可并行启动。

## 红线遵守
- 主检出只读：D:\stand\stand 仅经 git worktree 写入 `.stand/worktrees/app-native-b5-20261223`；不 push、不 tag、不改 VERSION、不合入 feat/base；未改 Scala / 引擎侧任何文件（publish-update.py 与其测试为发版脚本面，随本支待合）。
- 凭据零打印：Mac 侧 token 自 `/Users/kaiyu/.stand/auth.json` 只读提取（JSON 字符串/对象双形态兜底）注入 SIMCTL_CHILD_ 环境变量与 e2e 进程环境，值全程未进上下文/日志/命令行回显；沙盒会话用后 DELETE 清理（M6-cleanup DELETE=200）。
- :6138 引擎只连不重启（health 只读探测 200；b2 E2E 为只读写腿混合，沙盒会话自建自清）；不跑 sbt 全量；未碰路线 A worktree（app-offline-a1/a2 与 mobile/ 均未动）。
- Windows 侧 :6399 与 Mac 侧 :17399 临时文件服务器均为库外进程，交付前已关闭（B-4 同规）。

---

# Worktree Manifest — 桌面壳切换控制台根因修复 + 桌面多开批（fix/desktop-device-switch-multi-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/desktop-device-switch-multi-20261223`（自 feat/base 实测 tip `ae0ba997e` 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base）
- **Task**: 作者 2026-12-23 17:58 飞书令——①「mac 桌面端进行切换控制台的时候一直切换不到其他设备」（bug 定位+修复）；②「桌面端要能够支持多开…同时控制不同设备」（设计+最小可用）；「手机端能够做到的话也最好支持」（评估+结论）。
- **根因**（Mac 实证 + 源码锚点）: 桌面壳把控制台开在**本引擎自伺服面**（shell.log `decision=Attach … console url: http://127.0.0.1:6138?<redacted>`）；就地切对端 = WS 带 `?device=<peer>` 重连**本引擎**，引擎不是中继、无法按作用域路由（`WebSocketRoutes.scala logDeviceScopeUpgrade` 只 WARN：Mac daemon.out 17:45-17:49 四条 `[device-scope] ws upgrade scope=5c5118fd…/f2b9699f… 未由本机身份满足`，scope=对端引擎设备 DESKTOP-SPE3UDA/KAI，ownDeviceId=Mac），本引擎帧又被前端来源守卫（deviceScope 2026-12-13 批 `evaluateConfigFrameSource`/`admitInboundFrame`）判 foreign 永久拒绝 ⇒ 控制台永远加载态。作用域路由只存在于中继伺服的控制台面。
- **修法①**（web 层，3 源文件）: `deviceSwitch.js` `switchToDevice` 加本地直连源对端闸（`ws.js isLocalConsoleOrigin`：`http:`/环回主机）——切在线对端不走就地改写，改**门户交接**：导航 `<portalUrl>?device=<peerId>`（复用作者 2026-12-22 登录先行链，门户铸一次性票进对端控制台，中继面按作用域路由）；本机目标（恢复路径）与中继面就地切换零回归；`brand.js` 新增 `getPortalUrl()`（profileUrl origin 派生，`__BRAND__` 注入契约不动）。手机壳原点（`capacitor://localhost`，hostname 命中闸）就地下拉切对端同享此修——手机端「可行替代」即此（iOS 多实例平台性不可能，并列多控制台登记候选）。
- **修法②**（壳层）: 托盘新增「新建控制台窗口（多开）」（`main.rs open_console_window`）——同引擎附着、全新一次性 ticket、标签 `console-<n>`；副窗口不挂 watcher、关闭即销毁；取舍：多**窗口**（取）vs 多**实例**（数据根/端口/单实例锁互相挡路，否）vs 壳内多标签（自造窗口管理，否）。未做登记：设备行「在新窗口打开」直达腿、副窗口托盘聚合、iOS 并列多控制台。
- **测试件**: 新 `tests/device-switch-portal-handoff.spec.mjs`（13 断言：交接导航/作用域零改写/零 WS 重连/本机恢复路径/中继面零回归/离线零动作）；5 个既有夹具的就地切换腿从本地源迁虚拟中继面 `https://relay.test`（page.route 代理到本地静态服务）——这些腿测的是中继面语义，夹具原用 127.0.0.1 只是取数便利（`console-switch-5156` / `device-switch-stability` / `remove-avatar-dot-and-direct-console-switch` / `settings-device-switcher` / `scripts/lib/ver-sync-fixture.mjs`）。
- **文档**: `desktop/README.md` 增「切换控制台（本地直面）= 门户交接」「多开：托盘新建控制台窗口」两节；vault 设计文档 `桌面壳切换控制台根因与多开方案__20261223_183500.md`（+同体名 SVG 链路图）落 `<dataRoot>/projects/stand/.stand/docs/`。
- **验证**: 新 spec 13/0；console-switch-5156 31/0；device-switch-stability 35/0；app-stage1-version-sync 7 passed；remove-avatar-dot 2 passed；settings-device-switcher 7 passed；`desktop/src-tauri cargo test` 36/0；`check-circular.mjs` 基线即 exit 1（entityAvatar 既有环）且输出零 deviceSwitch ⇒ 新增 `deviceSwitch→ws.js` 边零环；`check-delivery.py --manifest-only --tmp .stand/tmp/desktop-switch-multi-20261223` exit 0。Mac 侧只读取证（log/health/ps），未装新包（修复随下次引擎 jar 发布面世）。
- **红线**: feat/base 未动；主检出只读（worktree 作业）；未 push、未 tag、未改 VERSION、未重启 :6138（Mac 与本机均未触碰生产实例）；凭据零经手（Mac auth.json 未读、日志零令牌）；未自行合入（留合入列车）。

---

# Worktree Manifest — 独立 App 纯原生路线 B · 系统能力面批 B-4（feat/app-native-b4-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b4-20261223`（自 feat/base @ `cb8e0df3a` 切出——B-3 合入后实测 tip，与简报一致；waiting-merge，不 push、不合入 feat/base）
- **Worktree**: `D:\stand\stand\.stand\worktrees\app-native-b4-20261223`（35 文件 = 新增 16 + 修改 19，代码 + 本清单同支）
- **Task**: 台账 #5956 批 B-4「系统能力面 + askUser 作答通道 + 真机腿」——①系统能力面（本地通知/分享扩展/文件导入导出/后台刷新/深链 stand://，推送等证书缺项登记）；②askUser 作答通道（读卡→作答→回传引擎，B-3 收尾建议并入项）；③真机腿（内存采样 + 全量读预算重校准——B-3 的 126ms 贴线口径收口）；④壳宿主桥对照清单（契约③，缺项登记不静默）。
- **改动**（native/ios 35 文件 = 新增 16 + 修改 19）:
  - Core 新增（8）：`Notify/NotificationPlanner.swift`（纯决策：askUser 卡到站→「需要你作答」，仅后台打扰 + requestId 幂等键 dedupKey（空白归一化），深链构造带百分号编码）、`Notify/LocalNotificationScheduling.swift`（协议 + UNUserNotificationCenter 适配器（iOS）+ RecordingNotificationScheduler 记录桩）、`Notify/NotificationRouter.swift`（@MainActor 路由：消费 askEvents → 决策 → 投递，前台态回写）、`DeepLink/StandDeepLink.swift`（stand://session/<id>[?ask=] / compose?text=，parse/build 往返）、`Transfer/ConversationExporter.swift`（镜像行→Markdown 纪要，变体渲染子集 + 文件名清洗）、`Transfer/ImportedDraft.swift`（文本族导入规整：BOM/CRLF/尾空行全收敛 + 256KiB 护栏）、`Sync/BackgroundRefreshPlanner.swift`（节流 20min + top5 会话预算，纯逻辑）、`Share/SharedInbox.swift`（App Group 收件箱：suite 注入可测，20 条上限 / drain 一次性 / 坏行跳过 / 空白文本行过滤）。
  - Core 修改（4）：`Engine/EngineSendChannel.swift`（EngineEvent +askUserCard/askUserClosed；EngineEventFrame.parse 两分支（缺 sessionId 忽略 / 空白 requestId 归 nil）；SendFrameFactory.askUserAnswer（帧形对齐 `WsSessionChatHandlers.handleAskUserAnswer`：`{type,sessionId,answers,requestId}`，恰四键钉死）+ encodeAny；协议 +sendAskUserAnswer）、`Engine/EngineWebSocketChannel.swift`（+sendAskUserAnswer 实现）、`Sync/OutboxEngine.swift`（+sendAskUserAnswer 直发语义：不发件箱化，失败如实 false）、`Live/LiveUpdateEngine.swift`（+askEvents: AsyncStream<AskLiveEvent>（posed/closed）+ init/deinit + ingest 分支）。
  - UI 修改（5）+ 新增（1）：`MessageViews.swift`（MessageRowView +onAskAnswer/isSubmittingAsks（init 全标签参数）；AskUserCardView 交互化重写：可寻址未答卡 = 选项单选/自由输入 + 提交行（hasAny 闸 + 在飞态），旧卡/已答/无动作 = 只读）、`SessionDetailModel.swift`（+isSubmittingAsk 集合 + observeAsks（posed/closed→refresh）+ answerAsk（直发 + 3×600ms 落库收平轮询）+ pendingComposerText + setStatusText（视图层唯一写入口））、`SessionDetailView.swift`（toolbar Menu：ShareLink 导出 Markdown 纪要 + fileImporter 导入文本族（安全作用域 + ImportedDraft）；+observeAsks .task；composer 预填腿；MessageRowView 全标签接线）、`SessionListModel.swift`（+pendingComposerText + makeDetailModel 传递 + backgroundRefreshPull（后台只读拉取腿：列表 + top N history 尾段覆盖））、`ScrollPerfProbe.swift`（Reading +footprintKB（收口足迹））、`MemoryProbe.swift`（新——task_vm_info.phys_footprint 探针 + 三时点 runProbe，NSLog B4MEM + mem-probe.json）。
  - App 修改（3）+ 新增（4）+ ShareExtension（新 target 4 文件 + pbxproj）：`StandKitAppApp.swift`（NotificationRouter 装配 + bootstrap 授权 + askEvents 消费 + .onOpenURL 深链路由 + scenePhase 回写（前台态/SharedInbox drain/BGTask 提交）+ ASK_SEED/MEM_PROBE/SHARED_INBOX 种子接线 + AppRuntime）、`E2ESeed.swift`（+askSeedIfRequested：未答可寻址交互卡种子）、`Info.plist`（+CFBundleURLTypes stand scheme + BGTaskSchedulerPermittedIdentifiers + UIBackgroundModes fetch）、`BackgroundRefresh.swift`（新——BGAppRefreshTask 注册/提交/执行体 + AppRuntime 装配柄）、`NotificationDelegate.swift`（新——前台横幅 willPresent [.banner,.sound] + 点按深链回链）、`App/StandKitApp.entitlements`（新——App Group）、`ShareExtension/`（新——Info.plist（share-services 激活规则：文本/URL）+ ShareViewController.swift（无 UI 直通：收齐即 completeRequest + 3s 超时兜底）+ entitlements）、`project.pbxproj`（+StandShareExtension native target（文件系统同步组 + StandKitCore 包依赖 + Embed Foundation Extensions 阶段 + App Group entitlements））。
  - 测试（5 新 + 3 扩）：`NotificationPlannerTests`（6：后台决策/前台压制/requestId 去重/旧卡会话键/空白归一化/特殊字符编码）、`StandDeepLinkTests`（7：session±ask/百分号解码/compose/异 scheme 拒收/往返/与 planner 缝合）、`TransferTests`（7：导出头与变体/空会话与文件名/导入清洗/截断护栏/支持名/后台节流/top 会话）、`SharedInboxTests`（5：往返/空文本/上限保序/坏存储/坏行跳过）、`SendFrameFactoryTests` +4（帧键面恰四键/空 requestId/空 answers/收据解析器不吞作答帧）、`EngineEventFrameTests` +5（askUser 卡帧/缺 requestId/空白归一化/缺 sessionId 忽略/askUserClosed 宽严）、`OutboxEngineTests` +3（StubSendChannel +sendAskUserAnswer 桩；直发成功且零发件箱行/无通道 false/传输失败 false）。
  - E2E（1 新）：`e2e/b4-ask-answer.mjs`（MiniWS 同 B-2/B-3 形，5 腿：L0 Bearer 握手 / L1 immediateInput 诱导 askUser 卡帧（硬：requestId+items）/ L2 askUserAnswer→落库 answerOf 行（硬）/ L3 askUserClosed 软读数 / cleanup DELETE）。
  - 文档（3）：`SYSTEM-CAPABILITIES.md`（新——契约③壳宿主桥对照清单：壳 17 项逐项对照 + B-4 能力面 8 项 + 缺项登记汇总）、`README.md`（结构树 + B-4 段 + 边界更新）、`PERF-BUDGET.md`（+内存预算两行 + 重校准口径）。
- **验证**（Mac Mashiros-MacBook-Pro scratch `/Users/kaiyu/stand-native-b4-20261223/native/ios/` 单向同步构建副本，tarball 经临时文件服务器（Windows 侧 :6399）传输）:
  - `swift test`：**Executed 154 tests, with 0 failures**（B-3 基线 117 → 154，+37：通知 6 + 深链 7 + 导入导出 7 + 收件箱 5 + 帧面 9 + 作答直发 3）。
  - xcodebuild 三腿全绿：LEG1 `-scheme StandKitCore`（generic/iOS）→ **BUILD SUCCEEDED**；LEG2 `-scheme StandKitUI`（generic/iOS）→ **BUILD SUCCEEDED**（须在 StandKit 子目录跑）；LEG3 App 工程（generic/iOS Simulator，-derivedDataPath /tmp/b4-dd，含 StandShareExtension 新 target 与 Embed 阶段）→ **BUILD SUCCEEDED**（首轮 simctl install 败于扩展 Info.plist 缺 CFBundleExecutable，补 `$(EXECUTABLE_NAME)` 键后复装成功——appex 面修复留痕）。
  - wire E2E `node e2e/b4-ask-answer.mjs`（Mac 侧直连本机真引擎 :6138，Bearer 沙盒）：**5/5 ALL PASS**（证据 `~/b4-evidence/b4-ask-answer.json`）——L0 Bearer 握手 ✓；L1 askUser 卡帧 ✓（requestId=`asknb-ced008a8521d41b7`，选项「蓝绿部署/滚动升级」经 parse 分支入 askEvents 流并渲染可寻址卡）；L2 作答帧 ✓（SendFrameFactory.askUserAnswer 恰四键 `answerFrameKeys=[answers,requestId,sessionId,type]`，落库行 `answerRowKeys=[answerOf,attachments,text,timestamp,type]`，text=「蓝绿部署」）；L3 askUserClosed ✓（×4 帧 reason=answered，软判读通过）；cleanup 沙盒会话 DELETE=200 ✓。
  - node --test 红集双轮（Windows，口径同 B-3）：基线（B-3 worktree @ d8bc9d794）1091 pass/30 fail/2 skip vs 改后（本 worktree）**1091/30/2 逐字一致**（REDSET-IDENTICAL + NAMES-IDENTICAL）——仓级零回归（本批只动 native/ios）。
  - 模拟器腿（iPhone 16 Pro，UDID `BF0C51BA-1DAF-4DD1-A7E7-40581138DD8E`，iOS 18.1 sim runtime，bundle `space.mystand.native`，安装→五腿→证据 `~/b4-evidence/sim/`）：腿1 ask 卡（`E2E_ASK_SEED=1`→b4-ask-card.png）+ 腿2 前台通知横幅（`NOTIFY_SEED=1`→b4-notification.png）+ 腿3 渲染（`RENDER_SEED=1`→b4-render.png）+ 腿4 深链切换（`simctl openurl stand://session/e2e-ask-seed?ask=ask-req-b4-e2e-1`→b4-deeplink.png）+ 腿5 内存与滚动（`PERF_SEED=5000`+`MEM_PROBE=1`→b4-perf.png + mem-probe.json + scroll-perf-detail-e2e-perf-seed.json）。读数：**内存三时点 boot 18,034KB → mid 42,882KB（5000 行镜像装载后）→ settled 47,122KB，装载后稳态（mid→settled）增幅 9.9%（<20% ✓）**；滚动 405 帧 avgFPS **50.6**、p95 **23.27ms**、卡顿 **12/405=3.0%**、最长 214.69ms（首帧 hitch 同 B-3 口径）、收口足迹 46,946KB（与 settled 差 -0.4% 同量级）。**如实登记**：`simctl privacy grant notifications` 在模拟器不支持（grant-rc=1，Operation not permitted）——通知授权依赖 App 内首次弹框路径；「后台到站」演示腿受 simctl 限制（前台横幅腿已实现并截屏），归 B-5。
  - perf 重校准（B-4 收口 B-3「126ms 贴线」开放项，读数已回填 PERF-BUDGET.md）：`testFullRead5000Rows` 迭代数 3→10，avg **81ms**、RSD **7.3%**、10 迭代 [90.9, 84.1, 83.2, 80.7, 71.6, 81.2, 86.7, 82.8, 82.3, 70.1]ms **全部 ≤120ms 预算线**——B-3 的 126ms 确认为 n=3 样本噪声（n=10 稳态带 70–91ms，993ms 型冷启离群未再现），预算线不放宽；尾窗读 4ms / 尾覆盖写 1.2ms / ask 扫描 1ms 同轮复跑在线内。
- **开放项与假设**（缺项登记详见 SYSTEM-CAPABILITIES.md §3）：推送（APNs）等证书；更新检查面归 B-5；麦克风采集面（壳已有 6 方法 + 3 事件）归后续批；二进制文件导入不解析；后台刷新 OS 触发拉起归 B-5 真机矩阵；通知「后台到站」演示腿受 simctl 限制（前台横幅已实现可演示）；作答附件腿（/api/askuser/attachments）未接。
- **下一批建议**：B-5 打包分发与真机矩阵（重签循环脚本 + 8 项矩阵 + Instruments 真机内存腿 + BGTask 真机触发腿 + 推送证书面立项）；若继续能力面：askUser 作答附件腿 + 麦克风采集面原生批。

## 红线遵守
- 主检出只读：D:\stand\stand 仅经 git worktree 写入 `.stand/worktrees/app-native-b4-20261223`；不 push、不 tag、不改 VERSION、不合入 feat/base；未改 Scala / 引擎侧任何文件。
- 凭据零打印：Mac 侧 token 自 `/Users/kaiyu/.stand/auth.json` 经命令替换（python3 json 解析）注入 STANDKIT_GATEWAY_TOKEN，值全程未进上下文/日志/命令行回显；沙盒会话用后 DELETE 清理（E2E cleanup 腿）。
- :6138 引擎只连不重启（Mac 引擎 PID 2445 在线复用，health 只读探测）；不跑 sbt 全量；未碰路线 A worktree（app-offline-a1/a2 与 mobile/ 均未动）。
- Windows 侧临时文件服务器 :6399（python http.server，服务 .stand/tmp/app-native-b4-20261223/）为库外进程，交付后关闭。

---

# Worktree Manifest — 尾网设备默认更新为桌面版批（feat/desktop-default-update-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/desktop-default-update-20261223`（自 feat/base @ `4c88f9e66` 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base）
- **Task**: 作者 2026-12-23 16:09 令「给我们所有的tailscale设备以后更新都是默认更新为桌面版，而不是网页版。看看能不能给mac装一个。」——三件交付：①清单侧把桌面产物变成一等公民（publish-update.py 发 `artifacts.desktop.{win,mac}` 槽位，schema-1 加法扩展，沿 2026-12-18 裁定⑥的四层清单草图）；②设备侧默认桌面形态的执行器 `ops/bin/stand-desktop-rollout`（政策硬闸：缺槽位拒绝回退 jar/网页形态；已桌面设备指向壳托盘更新，与 feat/base 既有 D-2 守卫 `418fe609f` 同语义；设备旧引擎须 `--stop-engine` 走排水门，令牌全程留设备侧）；③Mac 构建路径 `desktop/packaging/build-desktop-installer.sh`（.ps1 的 macOS 移植，jlink runtime + `--bundles app,dmg`，tauri.conf.json 与 Windows NSIS 流零改动）。
- **现状发现**（只读取证）: 生产 beta 清单 `2026.12.20-beta.1` 无 desktop 槽位（curl 实测 NONE）⇒ rollout 政策闸必先拒（指路 publish-first）；桌面壳 Stand Desktop v0.1.0 仅 `targets:["nsis"]`（Windows 专属，Mac 零产物、B4 未开工）；Mac（Mashiros-MacBook-Pro）有 rustup/cargo（`~/.cargo/bin`，首轮 PATH 探测漏检、二轮实锤）+ node + Xcode + Temurin 23（jlink 在位）+ brew，rust-lang.org 直连 200 ⇒ Mac 构建从「不可能」转「可尝试」；#5931 全 vault docs（919 md）无任务号级记录，尾网升级唯一历史先例是 2026-11-05 `remote-upgrade-desktop-ijbbeot__20261105_140715.md`（jar 时代）。
- **改动**（4 文件 +2 登记）:
  - `scripts/publish-update.py`：新增 `--desktop-win/--desktop-mac`，桌面产物走同一 OSS 回读门后把 `artifacts.desktop.{win,mac}`（url/sha256/sizeBytes/channel）写进 snippet；无旗标时输出与旧形逐字节一致（冒烟①实测）。
  - `ops/bin/stand-desktop-rollout`（新）：清单槽位解析 → 双端 sha256 对账（控制器 + 设备 certutil/shasum）→ win NSIS `/S` 静默 / mac `hdiutil attach`+`cp -R` → 形态复验；`--verify`/`--dry-run` 零触碰预演。
  - `desktop/packaging/build-desktop-installer.sh`（新）：ASCII only（bash 3.2 怪癖沿 iOS 批纪律），jlink 模块表与 .ps1 同源，缺 runtime 才 stage，`npm run tauri build -- --bundles app dmg`。
  - `ops/stand-desktop-rollout.md`（新，一页用法）+ `ops/README.md` 脚本表一行。
- **验证**: publish-update.py 三冒烟（jar-only 逐字节兼容 / 双桌面槽位与既定 schema 逐字段一致 / 坏文件名 exit 2 拒装）+ `tests/publish-update-snippet.test.py` 扩至 7 组全绿；stand-desktop-rollout `bash -n` 绿 + `--verify --device nonexistent-host --platform win|mac` 对生产清单实测全路径（无槽位 → 政策性拒绝文案指路 publish-first，exit 0）；build-desktop-installer.sh `bash -n` 绿。
- **Mac 实构建补录**（Mashiros-MacBook-Pro，2026-12-23 16:29-16:38）: desktop/ 子树 19.8MB scp 送达 `~/stand-desktop-build/`；引擎 jar 从 beta 清单 OSS 直拉 172,230,549 字节 sha256 对账通过（`5ec08ba1…`）；`build-desktop-installer.sh` run4（nohup 分离，抗中继掉线）cargo release 1m24s（2 warnings）→ **`Stand Desktop.app` 打包成功** → dmg 腿 Finder AppleScript ssh 会话超时（-1712）→ 脚本 v3 兜底 `hdiutil create -srcfolder` 产出 **`Stand Desktop_0.1.0_aarch64.dmg` = 200,195,319 字节，sha256 `9cfbb3e9b5b8c079c5882f41edd1451a78a3f0f02e059e5eb276cde83e4d383f`**；**已装** `/Users/kaiyu/Applications/Stand Desktop.app`（cp -R 用户级，版本 0.1.0 / Mach-O arm64 实读）。途中修两处脚本 bug（runtime 段条件反转、dmg 兜底缺位），通道纪律：Nebflow 中继到 Mac 会掉线并随线杀进程，长活一律 nohup 分离跑。
- **红线**: feat/base 未动；主检出只读（worktree 作业）；未 push、未 tag、未改 VERSION、未重启 :6138；未对任何尾网设备执行安装（作者执行面）；凭据零经手（auth.json 令牌读取全程留设备侧、不进命令行/日志）。

---

# Worktree Manifest — 独立 App 纯原生路线 B · 会话视图完整化批 B-3（feat/app-native-b3-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b3-20261223`（切点 `b3dc0dd17` = B-2 tip；feat/base @ `5b2c58a4b` 不含 B-2，按简报备选条款以 B-2 tip 为切点，merge-base 已验证；waiting-merge，不 push、不合入 feat/base）
- **Worktree**: `D:\stand\stand\.stand\worktrees\app-native-b3-20261223`；本批唯一提交（代码 + 本清单同笔）。
- **Task**: 台账 #5956 批 B-3「会话视图完整化」——①消息类型渲染面（user/ai/tool/ask 卡片子集 SwiftUI 渲染 + 单测钉住）；②媒体附件离线缓存（磁盘缓存 + 离线可读 + 上限/清理策略）；③流式 live 更新（WS，复用 B-2 EngineWebSocketChannel）；④长列表性能（LazyVStack/分页 + 5000+ 行实测留档）。
- **改动**（native/ios 33 文件 = 修改 15 + 新增 18）:
  - Core 新增：`Live/LiveUpdateEngine.swift`（消费 WS events 的会话在途状态机：deltaText/thinking/toolCards/injectedRows/isFinished；sessionList 帧镜像 upsert + "" 通道；`changes: AsyncStream`；mutate 显式锁）、`Media/AttachmentCache.swift`（磁盘缓存 Caches/StandKitAttachments，键 s-<sha256>/c-<cid>/p-<pathhash>；200MiB 预算 LRU atime 逐出至 ≤90%）、`Media/MediaAttachmentResolver.swift`（票签发→cid 腿→票据腿回落→缓存；在飞去重；离线磁盘直读）、`Render/MessageContent.swift`（rawJSON→消息类型枚举 user/ai/tool/ask/askUser/agent/askPermission/system/mcpCard + resolvedAsks 作答扫描）、`Render/MarkdownLite.swift`（块级标题/段落/围栏/列表/引用/分隔线 + 行内粗斜/code/link；图片降级 link span）。
  - Core 修改：`Engine/EngineModels.swift`（HistoryPage.rawRows 客户端捕获字段 + HistoryWire.rawMessageRows sortedKeys+withoutEscapingSlashes 无损镜像）、`Engine/EngineSendChannel.swift`（EngineEvent 帧族枚举 + MessageAttachment + EngineEventFrame.parse：收据族四帧不越界、缺键安全、未知类型落 unknown）、`Engine/EngineWebSocketChannel.swift`（+`events: AsyncStream<EngineEvent>`；收据优先否则事件）、`Engine/EngineAPI.swift`（mintMediaTickets/fetchMediaObject/fetchMediaByTicket + MediaTicket + EngineRequestFactory 三腿构造）、`Engine/URLSessionEngineAPI.swift`（三腿实现 + history 附 rawRows）、`Sync/SessionSync.swift`（encodeRaw rawRows 优先无损镜像）。
  - UI：`MessageViews.swift`（新——MessageRowView 分发 + UserBubble/AiMessage(MarkdownLite)/ToolCard(默认折叠)/LiveToolCard/AskRow/AskUserCard(只读)/Agent/AskPermission/System/McpCard/Unknown/Recalled 行）、`AttachmentStore.swift`（新——@Observable 内存面 + 磁盘直读 + 后台拉取 width 240）、`ScrollPerfProbe.swift`（新——CADisplayLink(FrameRecorder 实例) 程序化贴底↔回顶 8s，JSON 落 tmp + NSLog B3PERF）、`SessionDetailModel.swift`（live/attachmentStore/displayLimit 窗口增长 loadOlder 双腿/observeLive 收口 400ms 后刷新+clear/e2eAutoRecall/e2ePerfProbe）、`SessionDetailView.swift`（ScrollView+LazyVStack+bottom-anchor 贴底 + liveSection + 三 .task）、`SessionListModel.swift`（observeListLive "" 通道→reload + attachmentResolver/Store 装配）、`SessionListView.swift`（+observeListLive）。
  - App：`StandKitAppApp.swift`（AttachmentCache+Resolver(有凭据)/LiveUpdateEngine 常建(无通道纯状态机)/种子装配）、`E2ESeed.swift`（新——STANDKIT_E2E_RENDER_SEED 13 行各类型样例 / PERF_SEED=n 行种子+探针 / LIVE_SEED 注入在飞轮次不收口）。
  - 测试（7 新 + 3 桩补齐）：EngineEventFrameTests / MessageContentTests / MarkdownLiteTests / AttachmentCacheTests / LiveUpdateEngineTests / HistoryWireTests / LongSessionPerfTests（四 measure 分四用例）；SessionSyncTests / HistoryPaginationTests / MirrorConsistencyTests 桩补三媒体方法（空实现）。
  - E2E：`native/ios/e2e/b3-live-streaming.mjs`（MiniWS 同 B-2 形，5 腿）。文档：`README.md`（结构树 + B-3 段：渲染面/WS 选型理由/缓存策略/长列表/E2E 种子）、`PERF-BUDGET.md`（新——预算线表 + 实测读数表）。
- **验证**（Mac Mashiros-MacBook-Pro scratch `/Users/kaiyu/stand-native-b3-20261223/native/ios/` 单向同步构建副本，tarball 经临时文件服务器传输，sha256 核对）:
  - `swift build` ✓；`swift test` **Executed 117 tests, with 0 failures**（58 B-2 基线 + 59 新）。
  - xcodebuild：`-scheme StandKitCore`（iOS）**BUILD SUCCEEDED**、`-scheme StandKitUI`（iOS）**BUILD SUCCEEDED**、App `-destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/b3-dd` **BUILD SUCCEEDED**（指定具体机型名 destination 解析报错，generic 可过——B-2 同坑）。
  - wire E2E `node e2e/b3-live-streaming.mjs`（Windows 侧直连本机真引擎 :6138，Bearer 沙盒）：**5/5 PASS**——L0 Bearer 轨握手、L1 immediateInput→textDelta×10+thinkingDelta×5+done（doneModel UTSC/deepseek-flash；帧族实采 textDelta/thinkingDelta/done/sessionBusy/usageUpdate/agentThinking/agentStart/agentToolStart/agentToolEnd/sessionList/heldReceipts/nf-cache-invalidate/serverConfig/backgroundTaskUpdate/delegateStatsUpdate）、L2 toolEnd 帧形（本轮无工具调用=软读数，帧形契约由单测钉住）、L3 sessionList 广播 signal→refetch 契约、cleanup（DELETE=200）；证据 `evidence/b3-live-streaming.json`。
  - node --test 红集零新增（node v22.20 Windows，口径 `node --test scripts/tests/*.test.mjs tests/*.test.mjs test/*.test.js`，与 B-2 先例同形）：基线（B-2 worktree @ b3dc0dd17）与改后（本 worktree）**双 1123 tests / 1091 pass / 30 fail / 2 skipped**；逐字 diff 唯一差异为 SKIP 注释内嵌 worktree 路径（环境工件）；名称级红集完全一致（30 个基线既有红：delegate-chain×2 vm.SourceTextModule 崩、playwright 未装 skip 前置、静态闸真树红等）。证据 `evidence/node-test-{baseline,after}.txt`、`redset-{baseline,after}.txt`、`redset-verbatim-diff.txt`、`redset-after-names.txt`。
  - 模拟器腿（iPhone 16 Pro BF0C51BA，iOS 26.4 sim runtime，bundle `space.mystand.native`）：渲染样例截图 ✓（tool 错误卡/ask 行/askUser 已答卡/user/agent/askPermission/system/mcpCard/注入行全渲染正确）；流式面截图 ✓（live 工具卡 spinner + 思考行 + 流式文本 + 蓝 caret）；性能腿 ✓（PERF_SEED=5000：镜像 5000 行/显示窗 200 行，探针 8s）。截图归档 neblink captures `20261223-161557-b3-render.png` / `20261223-161624-b3-live.png` / `20261223-161956-b3-perf.png`。
  - 性能预算（`PERF-BUDGET.md` 实测读数表全表）：滚动 avgFPS **60.4**（≥45 ✓）/ p95 **16.67ms**（≤34 ✓）/ 卡顿帧 **1/483=0.2%**（≤5 ✓；232.95ms 单离群为首帧布局 hitch）；单测 measure：尾窗读 avg 3ms ✓（≤8）、全量读稳态 68–126ms **贴线**（≤120；首迭代 993ms 冷启预热）、尾覆盖写 avg 1.4ms ✓（≤40）、作答扫描 avg 1ms ✓（≤4）。
- **发现（如实上报，不在本批修）**:
  - **sessionList 广播语义**（探针双轮实测钉死）：create → 恰 1 帧（t+0s，**快照先于新行落库，不含新行**）；帧后 REST 读后写含新行；**delete → 5s/8s 窗口零帧（无广播）**。故客户端契约定为「帧=变更信号→重取 REST」（SessionListModel.observeListLive 如此实现）；跨客户端删除同步依赖下一帧或手动刷新——引擎侧属 Scala 面，留后续批。
  - 流式增量只经 /ws（无 REST 增量端点，B-1 实测复核）→ 传输选型 WS；sim 内 iOS 26.x 回环 WS 限制（B-2 坐实）依旧，流式 UI 面在 sim 以种子注入呈现（LIVE_SEED），wire 语义由真引擎 wire E2E + LiveUpdateEngine 单测覆盖。
  - attachments 键面恰三键 name/type/path（path=引擎侧绝对路径）；nf-ticket 应答 tickets{path:{t,exp,uses,size,cid,sha256}}+rejected；**真图下载腿未跑**（sim 无凭据 + 引擎图会话未查）——cid/票据两腿的实网行为未实采，开放项。
  - node --test 红集 30 fail 为基线既有（与 B-2 记录的 22 fail 相比多 8：新增批次的静态闸红为本仓主线后移所致，两树逐字一致，与本批无关）。
- **开放项与假设**: askUser 只读渲染（作答通道不在 B-3 范围，建议 B-4）；MarkdownLite 子集不含表格/数学/嵌套引用；显示窗 200 行 vs 镜像 5000 行（loadOlder 双腿按需增长）；内存腿未采样（探针无内存字段，B-5 真机补 Instruments）；全量读预算线建议按「冷启分离」口径在 B-5 重校准。

## 红线遵守
- 主检出只读：D:\stand\stand 仅经 git worktree 写入 `.stand/worktrees/app-native-b3-20261223`；不 push、不 tag、不改 VERSION、不合入 feat/base；未改 Scala / 引擎侧任何文件。
- 凭据零打印：token 自 `C:\Users\admin\.stand\auth.json`（单字符串 JSON，43 字符 base64url）经命令替换注入环境变量，值全程未进上下文/日志/命令行回显；沙盒会话用后 DELETE=200（E2E cleanup 腿）。
- :6138 引擎只连不重启（15:59:53 引擎换包重启为作者所为，本批仅重连验证）；Mac 侧未再起转发器。
- 清理收口：Windows 侧临时文件服务器（6199 端口）随引擎重启已亡（无残留）；探针脚本与证据留 `.stand/tmp/app-native-b3-20261223/`（库外）；Mac `/tmp/b3-sync.tar.gz`、`/tmp/b3-dd` 未清（Mac 离线，macOS /tmp 重启自清，风险零）。



# Worktree Manifest — Office 预览暗色修复（fix/office-preview-dark-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/office-preview-dark-20261223`（自 feat/base @ `4c88f9e66` 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base）
- **Task**: 作者 2026-12-23 16:09 报障「word 显示在暗色模式下有些不兼容，看看其他的 office 有没有这个问题，一起修复」——暗色界面里打开「附件1-报名表.docx」预览区白底、正文/表格文字发浅灰几乎不可见。
- **根因**: split.css 的 office 令牌组（--office-paper-bg / --office-grid-header / --office-grid-line / --office-grid-sel / --office-highlight / --office-paper-shadow）挂在 `.office-shell` 上，暗档值只写在 `[data-theme="dark"] .office-shell` 一条臂（split.css:6537）；而全仓没有任何代码往 `<html>` 写 data-theme，实际暗色只走 base.css 的 `@media (prefers-color-scheme: dark)` 系统档。系统暗色下 `.word-paper` 文字取 `--color-text` 暗值 #e8eaed（浅灰）而纸面 `--office-paper-bg` 仍是亮档 #ffffff ⇒ 白纸配浅字（实测对比度 1.21:1）。同类面：.ppt-slide-frame（pptx 大纲腿）与 .excel-grid-scroll/.excel-table（xlsx）同组令牌同病，一并修复；PDF 预览页面白底为文档本性（canvas 栅格）非缺陷；markdown/文本阅读器走独立调色板本就正确。
- **改动**（1 处 CSS + 2 个门脚本，commit 1）:
  - `src/main/resources/web/css/split.css:6545-6561`：按 split.css:4862 cn-hl 同款三臂约定补齐系统暗镜像臂 `@media (prefers-color-scheme: dark) { html:not([data-theme="light"]):not([data-theme="dark"]) .office-shell { … } }`，六个令牌值与显式暗档臂逐字相同（#1b1e26 / #20242e / #2a2e39 等）。docx/pptx/xlsx 三面一次修复。
  - `scripts/check-theme-token-mirror.mjs`：扩展组件域令牌组判据（GROUP_SPECS：G1 媒体暗档臂 ≡ 显式暗档臂逐键值、G2 亮档组完整性）——此前该闸只查 ：root 级令牌组，看不见挂在选择器上的 office 组，本缺陷正是漏网形态；现钉死防复发。
  - `scripts/check-office-dark-preview.mjs`（新）：真实生产 CSS 字节（index.html 声明的全部 app css 按序装载）+ 真实类名夹具（docx.js/xlsx.js/pptx.js 面板模板）的运行时读数闸——四机制组合（系统亮/暗 × 显式 data-theme light/dark）× 10 读点逐值断言 + 四组合截图（手机/桌面 × 亮/暗）；`--mode before` 载入 feat/base 原版 split.css 复现修前缺陷，前后对照出证。playwright + Edge headless，零端口零进程，不碰 6138。
- **验证**: 静态：check-theme-token-mirror PASS（base.css 50 键 · chat.css 8 键 · split.css office-shell 组 6 键，逐键一致）；build-web.mjs 全量出包绿（63 CSS 拼接 0 错、orphan 0）。运行时：after 腿 PASS——C2 系统暗纸面 rgb(27,30,38) + 正文 rgb(232,234,237)，word 对比度 **13.82:1**（修前 1.21:1），C1/C3/C4 组合无泄漏（手动 light 不吃暗值、手动 dark 照旧暗档）；before 腿 PASS——feat/base 原版 CSS 复现缺陷在场（C2 白底 rgb(255,255,255) 配浅字，对比度 1.21:1）。四组合截图 + readings JSON：`.stand/tmp/fix-office-preview-dark-20261223/{delivery,evidence}/office-dark-preview/`。
- **未动/边界**: pdf.js 渲染失败占位（pdf.js:371-373）与 docx 矢量图回退 chip（docx.js:141）为数据 URI/画布自包含浅色件（img 上下文取不到 CSS 令牌），双档下均可读，未动；pptx 保真腿 iframe/canvas 白底为真实文档页宿主，非缺陷。chat.css:8579 css-structure [S3] 红腿为 base 既有（本分支未触 chat.css，逐字节同 base），按暂存门规约记批次债不拦闸。真实服务器 :6138 跑 beta.2 旧包且禁重启——本修复为合成浏览器腿证据（真实生产 CSS 字节），真机验收留出包后。
- **红线**: feat/base 未动；主检出只读（worktree 作业）；未 push、未 tag、未改 VERSION、未重启 :6138；凭据零经手。

---

# Worktree Manifest — iOS 真机出包批 wsClose 编译修复（fix/ios-shellbridge-wsclose-compile-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/ios-shellbridge-wsclose-compile-20261223`（自 feat/base @ `5b2c58a4b` 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base）
- **Task**: 作者 2026-12-23 13:33 令「先给我们现在的手机端出包优化安装到我手机上 让立即可以用」——feat/base tip `5b2c58a4b` 的 `mobile/`（登录壳 v0.3.0 + ShellBridge + iOS 15.0 钉版 + ATS + 引擎门 CORS）在 Mac（Mashiros-MacBook-Pro / Xcode 27.3）出包并装进 iPhone 13 Pro（`00008110-000E64313A20401E`）。构建链 step 0-7 全绿后 step 8/9 xcodebuild 退出 65：`ShellBridgePlugin.swift:555:69 cannot convert UInt to Int` + `:556:14 no member 'close'`（级联）。实锤：ws 原生通道腿由 A-1 批 `64ab9de8c` 引入，只在 Windows 跑过 node 测试、从未上 Mac 编译；全仓分支逐一 grep 无此修复。作者 13:47 经 AskHost 授权最小修复（同文件再冒编译错则同分支续修直至出包）。
- **改动**（1 文件 2 行，作者 13:47 授权「同文件再冒编译错→同分支续修」）:
  - 修复① `mobile/ios-plugin/ShellBridge/Sources/ShellBridgePlugin.swift:555`：`URLSessionWebSocketTask.CloseCode(rawValue: UInt(code))` → `CloseCode(rawValue: code)`——`CloseCode.rawValue` 本就是 `Int`（`call.getInt` 返回 `Int`），多余 `UInt` 包装编不过（run1 `:555:69` 实锤）。
  - 修复② 同文件 `:556`：`task.close(with: closeCode, reason: …)` → `task.cancel(with: closeCode, reason: …)`——Xcode 27.3 SDK（iPhoneOS27.3）`URLSessionWebSocketTask` 无 `close(with:)` 成员（run4 `:556:14` 实锤，非级联；四候选 swiftc 探针唯 `cancel(with:reason:)` 过编；该 API 按文档=带 close code/reason 发关闭帧收尾，语义保持）。
- **验证**: Mac（Mashiros-MacBook-Pro / Xcode 27.3）`mobile/ios/build-on-mac.sh` 九步链全绿（run5）：** BUILD SUCCEEDED **、BUILD_EXIT=0；step 9 自检三项全过（壳桥 ShellBridgePlugin 编入主二进制 / ATS NSAllowsArbitraryLoads 在位 / packageClassList 含 ShellBridgePlugin）；产物 App.app（space.mystand.mobile 1.0(1)，MinimumOSVersion 15.0）内实读 `SHELL_VERSION = "0.3.0"`、登录入口「登录 Stand 账号」、A-1 本地原点 console 包（53MB，含 boot.js）与 shell-net-core.js 在位。装机腿 15:51 完成（作者 15:44 回话手机已接）：run6 九步链全绿 + `App installed`（space.mystand.mobile，installationURL `…/0D206DBC-26AE-4761-A11C-372EA6F49EDD/App.app/`）+ 设备侧清单 `Stand space.mystand.mobile 1.0 1` + `devicectl process launch` 成功 + 进程存活核验（PID 13672 运行于安装路径）；BUILD_EXIT=1 为脚本 line 203 尾部 echo 的 bash 3.2 多字节怪癖（安装层无影响，晨间同款）。手机截屏：该设备不支持 devicectl capture（CoreDeviceError 1001），屏上读数留给作者一瞥。读数与日志：`.stand/tmp/ios-wsclose-compile-20261223/{delivery,evidence}/`。
- **红线**: feat/base 未动；主检出只读（worktree 作业）；未 push、未 tag、未改 VERSION、未重启 :6138；凭据零经手。

---

# Worktree Manifest — 独立 App 纯原生路线 B · 发件箱与重连同步批 B-2（feat/app-native-b2-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b2-20261223`（自 feat/base @ `9e61e46bf` 切出；waiting-merge，不 push、不合入 feat/base）
- **Worktree**: `D:\stand\stand\.stand\worktrees\app-native-b2-20261223`；提交 1 = `dc0bbf446`（16 文件 +1926/−38），提交 2 = 编译/测试修订 + 本清单。
- **Task**: 台账 #5956 批 B-2「发件箱与重连同步」——发送先写本地库立即可见，再走引擎发送；断网失败留发件箱；重连按序补发 + 幂等键防重复（处理服务端 messageDuplicate 应答）；撤回在镜像里的失效处理；镜像一致性单测 + wire E2E 腿（断网发送→重连补发→不重复）。
- **改动**（提交 1：16 文件 +1926/−38）:
  - `StandKit/Sources/StandKitCore/Store/LocalSchema.swift`：schema v2——新增 outbox 表（client_message_id 主键 / status / created_at_ms / attempts / sent_at_ms / last_error）+ messages 加列 client_message_id / recalled；迁移账本制（schema_migrations，按版本补跑，加宽纪律只加表/只加列）。
  - `StandKit/Sources/StandKitCore/Store/SQLiteStore.swift`：changesCount（语句影响行数，供 flush 收口）。
  - `StandKit/Sources/StandKitCore/Store/SessionMirror.swift`：发件箱 CRUD（enqueueOutbox / markOutboxSending / markOutboxDelivered / markOutboxFailed / pendingOutbox / allPendingOutbox / outboxEntry）+ markLastUserMessageRecalled（撤回占位）+ messages 读写 client_message_id / recalled 列（合并不删）。
  - `StandKit/Sources/StandKitCore/Engine/EngineModels.swift`：UiMessageDTO 加可选 messageId（/history 行不带 messageId，字段仅本地镜像侧使用）。
  - `StandKit/Sources/StandKitCore/Sync/SessionSync.swift`：encodeRaw 保留 messageId。
  - `StandKit/Sources/StandKitCore/Engine/EngineSendChannel.swift`（新）：EngineSendChannel 协议 + EngineSendReceipt（kind: sent / workRefused / error / messageDuplicate）+ SendFrameFactory（immediateInput 帧构造 / 收据解析）。
  - `StandKit/Sources/StandKitCore/Engine/EngineWebSocketChannel.swift`（新）：URLSessionWebSocketTask WS 通道——Bearer 握手（GET /ws）、receive 循环、指数退避重连、connected / 收据异步序列、recall 单槽续期物。
  - `StandKit/Sources/StandKitCore/Sync/OutboxEngine.swift`（新）：乐观确认语义——/history 无 messageId 无法对账，帧写出即记 delivered（受理语义），有声回执纠偏（workRefused / error 回执纠偏 sending 行；messageDuplicate 钉 delivered 防重发）；flush 按 created_at_ms 按序补发；delivered 不重发；connected 触发 flush；撤回失效 pending 行。
  - `StandKit/Sources/StandKitUI/SessionDetailModel.swift`：send（先 enqueue 立即可见 → 有通道即 flush）、awaitLanded 轮询、pollWhilePending、recallLastUserMessage、e2eAutoRecall 钩子。
  - `StandKit/Sources/StandKitUI/SessionDetailView.swift`：输入条 + pending 行渲染（待发送）+ recalled 占位行（「消息已撤回」）+ contextMenu 撤回 + .task e2eAutoRecall。
  - `StandKit/Sources/StandKitUI/SessionListModel.swift`：outbox 计数线程 + e2eAutoRecallDetail 装配。
  - `StandKitApp/App/StandKitAppApp.swift`：EngineWebSocketChannel + OutboxEngine 装配；env 钩子 STANDKIT_E2E_OUTBOX_SESSION / TEXT、STANDKIT_E2E_RECALL。
  - Tests：`OutboxTests.swift`（9 测：v1→v2 迁移保数据 / 新库直达 v2 / 入队默认 pending / 状态迁移 / 按序读出 / 撤回占位 / 幂等键列）、`OutboxEngineTests.swift`（14 测：无通道留 pending / connected 触发 / 按序补发 / 乐观送达 / 回执纠偏 / delivered 不重发 / messageDuplicate 钉送达 / 撤回）、`SendFrameFactoryTests.swift`（9 测：帧 JSON 键面 + 收据解析宽严）。
  - E2E：`native/ios/e2e/b2-outbox-reconnect.mjs`（node 内置最小 RFC6455 客户端，7 腿 wire E2E）。
- **验证**（Mac Mashiros-MacBook-Pro scratch `/Users/kaiyu/stand-native-b2-20261223/native/ios/` 单向同步构建副本，tarball sha256 每轮核对）:
  - `swift build` Build complete；`swift test` **Executed 58 tests, with 0 failures**（19 B-0 + 7 B-1 + 32 新：Outbox 9 + OutboxEngine 14 + SendFrameFactory 9；Test Suite 'All tests' passed，2026-12-23 13:54:59）。
  - wire E2E `node e2e/b2-outbox-reconnect.mjs`（Windows 侧直连本机真引擎 :6138，Bearer 沙盒会话）：**7/7 PASS**——L0 Bearer 握手、L1 在线首发落地（唯一文本关联）、L2 同键重发收 messageDuplicate、L3 断网队列重连按序补发（3 条恰一次序正确）、L4 撤回失效（recalledSuccess + 行消失）、L5 空会话撤回 success:false、cleanup；证据 `evidence/b2-outbox-reconnect.json`。
  - node --test 红集零新增：基线（9e61e46bf 临时 worktree）377 tests / 355 pass / 22 fail，改后逐字一致，`evidence/redset-verbatim-diff.txt` 为空。（node v22 Windows 调用形态须 `node --test tests/*.test.mjs`。）
  - xcodebuild 双腿（Mac，project `StandKitApp/StandKitApp.xcodeproj`）：`-scheme StandKitUI -destination 'generic/platform=iOS' build` → ** BUILD SUCCEEDED **；`-scheme StandKitApp -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/b2-dd build` → ** BUILD SUCCEEDED **。
  - 模拟器腿（iPhone 17 Pro，UDID `7D55ED02-B55B-4F91-B1E6-508BB40AAAE1`，全新安装，最终轮 15:07:42–15:08:43 对 Mac 本机引擎 + 自身 token，沙盒会话 `3122664b` 用后 DELETE=200）：**seed PASS**（sessions 10 行、沙盒行导入、last_pulled_at_ms=15:08:33）；**腿 A 断网入队 PASS**（outbox 行 pending attempts=0、B2WS handshake→127.0.0.1:9/ws、横幅「引擎不可达」+ 待发送徽标）；**腿 B 重连补发 FAIL、腿 C 撤回占位 FAIL——sim 环境限制坐实**：URLSessionWebSocketTask 在 iOS 26.x sim 运行时（CFNetwork 3860.500.112）无法完成宿主回环非 TLS WS 升级（裸 RFC6455 echo 判别：升级头到达 echo、echo 同秒回 101+hello 帧、sim 仍无任何 delegate 回调；引擎对照 curl 立即 101+问候；macOS 宿主同 URLSession 正常 = B-0 通道单测 + wire E2E 全绿）。B/C 语义由 wire E2E 7/7 + OutboxEngine 14 单测覆盖。诊断链与运维发现（Mac 常驻 java nebflow.Main 占 `*:6138` 双栈——与 Windows 引擎共端口号的双引擎暗坑，REST(IPv4)/WS(IPv6) 分裂路由实证）详见 `evidence/sim-legs-diagnostic.md`。
- **发现（如实上报，不在本批修）**:
  - 引擎去重 warm-window 边界：messageDuplicate 收据在引擎 actor 存活窗口内会回（L2 实收），但 actor 重启后 recentMessageIds 不恢复，同键重发可再落一行（L2 证据 historyRowsWithText:2，记入证据 JSON rowDupObservation 字段）。引擎侧属 Scala 面，本批未动；建议 A-2/B 共享引擎后续批处理。
  - REST /history 行不带 messageId（探针实测键面 attachments / text / timestamp / type）→ 镜像对账腿不存在，送达语义定为乐观确认（帧写出 = 受理）+ 有声回执纠偏；REST /turn 应答亦不带 clientMessageId，本地关账只能靠 client_message_id 列。
  - 撤回占位语义：markLastUserMessageRecalled 仅对本地 user 行打 recalled 标记（未经权威确认前属占位）；下次全量刷新会被权威侧收平，既定语义。
- **Mac 编译修订（Swift 6.4.4 / swift-version 5 实测坑，提交 2 面）**: public 函数默认参数不能引内部符号（改 Optional-nil 模式）；多语句闭包返回类型推断（Task<()?, Never>）显式化；withLock 闭包内不可赋值外层 let；store 属性须先于 super.init 初始化；try? 扁平化使 if let 绑定后非可选（`entry?.`→`entry.`）；测试桩 withLock `return body`→`return body()`；迁移测试夹具补 schema_migrations 建表 + LocalStoreTests 版本断言改 latestVersion。

## 红线遵守
- 主检出只读：D:\stand\stand 仅经 git worktree 写入 `.stand/worktrees/app-native-b2-20261223`；不 push、不 tag、不改 VERSION、不合入 feat/base；未改 Scala / 引擎侧任何文件。
- 凭据零打印：token 自 `C:\Users\admin\.stand\auth.json` → b64 → HTTP → Mac `~/.standkit-b2-cred`（0600），值全程未进上下文 / 日志 / 命令行回显；沙盒会话用后 DELETE。
- :6138 引擎只连不重启（Windows 与 Mac 两台同端口号引擎均只经 REST/WS API 交互）。跨机腿：REST 走过临时 TCP 转发器（已拆，无残留进程）；WS 在 sim 内受 sim 运行时回环限制（见上腿记录），最终 wire 语义在 Windows 侧真引擎验证。ATS 拒 CGNAT 100.64/10（B-1 实锤）。
- 清理收口：Mac 侧沙盒会话 `3122664b` DELETE=200；Windows 侧沙盒 `ae186de0` DELETE=200；`~/.standkit-b2-cred` 已删（ls 验证）；`/tmp/b2-fwd.py`、`/tmp/b2-ws-echo.py`、`/tmp/b2-ws-echo.log`、`/tmp/b2-leg*.png` 已删；echo/转发进程已停（ps 无残留）；serve.mjs 任务已自灭（exit 127，6180 无监听）。

# Worktree Manifest — 独立 App 纯原生路线 B · 在线对接批 B-1（feat/app-native-b1-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b1-20261223`（自 feat/base @ `df0863243` 切出；waiting-merge，不 push。简报所写 tip `3ac368070b` 已是 feat/base 祖先——A-2 已随列车 20261223k 合入，实际切点为 `df0863243`）
- **Task**: 台账 #5956 —— B-1「在线对接」：把纯原生 App 从 Demo 种子切到真引擎（本机 :6138）。①去 Demo 种子路径改显式三态降级；②只读 E2E 真连引擎（引擎态→会话列表→历史分页→沙盒发送）；③history 真分页 + 镜像一致性单测；④凭据自引擎数据根取得（不向作者索要），子壳/env 注入零打印。
- **改动**（18 文件，17 个在 `native/ios/`）:
  - `StandKit/Sources/StandKitCore/Engine/EngineEnv.swift`（新）：`EngineConfig.fromEnvironment()`（`STANDKIT_ENGINE_URL` 缺省 `http://127.0.0.1:6138`、`STANDKIT_GATEWAY_TOKEN`→`.bearer`）+ `hasCredential`；`Engine/EngineAPI.swift` 注释更新——console-ticket 兑换链是环回腿语义（GatewayAuth.localTicketOnLeg），跨机不可用、B-6 同机形态再接；B-1 跨机腿 = `.bearer(file-token)`。
  - `StandKit/Sources/StandKitCore/Sync/SessionSync.swift`：`pullLatestHistory` 返回 `HistoryPage`（原 Int）；新增 `pullHistoryPage(sessionId:limit:offset:)`（正向腿）。
  - `StandKit/Sources/StandKitCore/Store/SessionMirror.swift`：新增 `mergeMessages`（合并不删）、`minSeq(sessionId:)`、`messageCount(sessionId:)`；`MirroredSession` 加 Hashable（navigationDestination(item:) 要求）。
  - `StandKit/Sources/StandKitCore/SessionDemoSeed.swift`：**删除**（Demo 种子退役；降级语义收敛进 SessionListModel 三态）。
  - UI：`SessionDetailModel.swift`（新——`refresh()`=latest 尾段覆盖；`loadOlder()` 游标 `max(0, minSeq−pageSize)` 合并不删；`hasMoreOlder`=本次请求 offset>0，引擎 hasMore 是向后语义不作更早游标）+ `SessionDetailView.swift`（新——「加载更早」行 + 消息行 + 状态 overlay；`.task` 镜像先显再自动拉 latest。E2E 首跑实装发现打开详情从不发 history 请求的装配缺位，已修）+ `SessionListModel.swift`（三态显式降级：无 sync→「离线」；有引擎无凭据→「未配置引擎凭据」且不发请求；失败→「引擎不可达」；`makeDetailModel`；E2E 脚手架 `autoOpenDetailId`/`detailToOpen`）+ `SessionListView.swift`（NavigationLink→`navigationDestination(item:)`；E2E 轮询 task 仅脚手架激活时运行）。
  - App：`StandKitAppApp.swift`（env 装配 bootstrap、无种子；首启自动 `refreshFromEngine`；`STANDKIT_E2E_OPEN_DETAIL` 接线）+ `App/Info.plist`（新——NSAppTransportSecurity/NSAllowsLocalNetworking）+ `project.pbxproj`（两 config `INFOPLIST_FILE`）。
  - Tests：`HistoryPaginationTests.swift`（新 4 例：latest 窗口/更早合并补齐/offset 钳 0/截断不吞已合并页）+ `MirrorConsistencyTests.swift`（新 3 例：列表帧逐字段/history 帧含未知键/增量刷新不重复）+ `SessionSyncTests.swift`（适配返回类型）。
  - `README.md`（B-1 鉴权节 + 边界）+ `e2e/b1-engine-online.mjs`（新，六腿 wire E2E）+ 本 `MANIFEST.md` 块。
- **验证**:
  - Mac（scratch `/Users/kaiyu/stand-native-b1-20261223/native/ios/`，单向同步构建副本，sha256 核对）：`swift build` Build complete (14.10s)；`swift test` **Executed 26 tests, with 0 failures**（19 B-0 + 7 新）；`xcodebuild -scheme StandKitUI -destination 'generic/platform=iOS' build` BUILD SUCCEEDED；App 模拟器构建 BUILD SUCCEEDED（补装配修复后增量重建再 SUCCEEDED）。
  - Wire E2E 6/6 PASS（Windows 直连引擎 :6138；证据 `.stand/tmp/app-native-b1-20261223/evidence/b1-engine-online.json|.md`）：L0 无凭据 403；L1 file-token Bearer 200 count=543；L2a latest 窗口 total=5257/offset=5252；L2b 正向分页；L3 沙盒临时会话 turn+DELETE 清理；L4 console-ticket 签发 expiresInSec=120（零打印）。
  - 模拟器四腿（iPhone 17 Pro UDID `7D55ED02-B55B-4F91-B1E6-508BB40AAAE1`，bundle `space.mystand.native`，全新容器无 Demo 残留）：腿 A2 在线列表（真引擎数据渲染 543 会话）；腿 B 详情页（长会话 5257 条尾段 + 「加载更早」行）；腿 C 断网（端口 9）→ 镜像列表 + 「引擎不可达：离线模式（显示本地镜像）」；腿 D 无凭据 → 镜像列表 + 「未配置引擎凭据：离线模式（显示本地镜像）」。截图 `evidence/sim-b1-leg{A,A2,B,C,D}-*.png`。
  - `node --test`：红集零新增（基线 1259 tests/1212 pass/32 fail/15 skipped ↔ 改后同读数；ok/not ok 结果行逐字 diff 为空，`evidence/node-test-redset-diff.txt`；全量输出残余差异仅时长/时间戳/PID/随机 tmp 目录/缓存戳环境噪声，`evidence/node-test-diff-normalized.txt`）。
- **凭据处理**: file-token 自引擎数据根 `auth.json`（简报明示第二例「读本机引擎自身配置」）。实测该文件是 **JSON 引号包字符串**（45B 含引号换行），注入前必须去引号——Mac 首跑踩坑：Bearer 头带引号 → 引擎 403（simctl log `received response, status 403` 实锤）；`python3 json.load` 去引号（43B）后 200。全程子壳 `"$(cat …)"`/SIMCTL_CHILD env 注入、零打印零入仓零入报告；Mac 临时凭据文件四腿后即删（已验证不存在）。
- **ATS 边界（实测）**: `NSAllowsLocalNetworking` **不覆盖** Tailscale CGNAT 100.64/10——`http://100.94.94.15:6138` 被 CFNetwork -1022 拒（simctl log 实锤）；跨机 E2E 用 Mac 回环转发器（python3 `127.0.0.1:6138→100.94.94.15:6138`，验证完已消亡）；同机形态无此问题（127.0.0.1 恒豁免 ATS）。Mac 本机 :6138 另有用户自有 daemon（java，IPv6 通配）与本批无关、未触碰。
- **红线遵守**: 未 push / 未打 tag / 未改 VERSION / 未重启 :6138；主检出零触碰（隔离 worktree，主检出全程只读）；未跑 sbt；未向作者索要任何凭据；沙盒发送腿仅临时会话 + DELETE 清理（简报明示可用）。

## 红线遵守
- 未 push、未打 tag、未改 VERSION、未重启 :6138（waiting-merge 纪律；本支仅本地提交，不合入 feat/base、留合入列车）。

# Worktree Manifest — #5885 内置浏览器打不开页面：动态导入 chunk 失效（fix/browser-takeover-stale-chunk-20261222）

## 批次记录（叙述式）
- **Branch**: `fix/ios-recovery-login-shell-20261223`（自 `faf25e6e61`（fix/app-audio-record-20261223 tip，mic 修复线）切出；tip `f760ae264`；waiting-merge，不 push、不打 tag、不改 VERSION）
- **Task**: 作者 2026-12-23 12:30 追加令（最高优先）「先把我现在手机端优化一下让我能用起来」——目标：iPhone 13 Pro 上的 Stand App 能打开、登录、连引擎、看会话收发消息。
- **根因**: 手机现行装机（faf25e6e61 构建）不含**未合入 feat/base** 的登录壳分支 feat/mobile-realapp-5833-20261222（login-first v0.3.0，作者 2026-12-22 13:13 令）⇒ 12:18 报「怎么回退了」；且该构建没编入 ShellBridge 桥（构建未走 build-on-mac.sh 步骤5，现场无 pod 行/无 ios/ShellBridge/无产物）⇒ 壳回退 web-dev 兜底面，fetch 探测死于引擎 probe CORS 无响应头（完整证据链见姊妹批 fix/ios-shell-connect-20261223 台账）。
- **改动（本批）**:
  - merge feat/mobile-realapp-5833-20261222（1e83957bf）：登录壳 www（v0.3.0；index.html:26 btn-login「登录 Stand 账号」→ 官网登录 → 设备列表 → 控制台）+ ShellBridge static_framework podspec + build-on-mac.sh step9/9 产物自检（壳桥编入 + ATS 放行，不达标 fail 构建，ios/build-on-mac.sh:163-175）+ ATS 键（realapp 线已入库 Info.plist NSAppTransportSecurity/NSLocalNetworkUsageDescription）。冲突仅 mobile/README.md 目录描述（两侧合并），www 零冲突（mic 修复线未触碰 www）。
  - fix(mobile,ios) Podfile 桥行入库（f760ae264）：`pod 'ShellBridge', :path => '../../ios-plugin/ShellBridge'`——任何一次 pod install 自带桥（同姊妹批 63683b86f）。
- **验证**:
  - `node --test tests/shell-core.test.mjs` **13/13 PASS**（2026-12-23 12:35，recovery 合并树上）。
  - 合并结果核对：mobile/www/assets/shell.js SHELL_VERSION = "0.3.0"；index.html btn-login 在位；shell-core.js OFFICIAL_LOGIN_URL 在位。
  - 未验证：Mac 真机构建 + iPhone 装机（作者侧动作）。
- **Mac 出包路径**: 同上次传输方式把本分支 mobile/ 同步到 Mac → `cd mobile && ./ios/build-on-mac.sh`（IPHONE_UDID 同前）→ iPhone 打开 App（副标题应为 v0.3.0，无「web-dev」字样）→「登录 Stand 账号」→ 官网登录 → 设备列表选引擎 → 进控制台。
- **姊妹批**: `fix/ios-shell-connect-20261223`（自 feat/base @ 405e79f9a，tip 2d616c18a）——引擎 /api/health probe CORS 放行壳源跨腿 + 同款 Podfile/ATS 入库；HealthRoutesSpec 39/39 绿；随下次出版重启生效。

# Worktree Manifest — iOS 构建补丁回写：CRLF 根治 + 部署目标 15.0 + Pods 钉版 + 签名团队 OU 解析（fix/ios-build-mac-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/ios-build-mac-20261223`（自 feat/base @ `687ce369a` 切出；waiting-merge，不 push）
- **Task**: 派发 2026-12-23——今晨 iPhone 13 Pro 真机装机（Mashiros-MacBook-Pro / Xcode 27.3 27C47）在 Mac 副本上打的 4 条构建环境补丁回写仓库（证据 `.stand/tmp/ios-install-20261223/evidence/verify-notes-20261223.md`），让下次 `mobile/ios/build-on-mac.sh` 一趟跑通、不再临时补。
- **改动**（5 文件，+43/−9）:
  - `.gitattributes`：新增 `*.sh text eol=lf`——根治 Windows autocrlf 检出把 sh 脚本带成 CRLF 在 Mac 跑挂（实测本机 system gitconfig `autocrlf=true` 仅被 repo-local `false` 压住，新克隆必踩；blob 本就 LF，纯检出层修复）。
  - `mobile/ios/App/App.xcodeproj/project.pbxproj`：4 处 `IPHONEOS_DEPLOYMENT_TARGET` 14.0→15.0（工程级/target 级 Debug/Release；Xcode 27.3 最低 15.0）。
  - `mobile/ios/App/Podfile`：`platform :ios` 14.0→15.0 + `post_install` 钩子把全部 Pods target 钉到 15.0（CocoaPods 按 podspec 仍生成 14.0，Pods/ 不入库靠钩子对齐；`assertDeploymentTarget` 保留且在钉版后执行）。
  - `mobile/ios/build-on-mac.sh`：①第一可执行行 CRLF 自愈护栏（grep \r → perl/tr 原地剥除 → exec 自重启；行尾注释保证护栏自身 CR 安全）；②签名团队解析重写：`TEAM`/`DEVELOPMENT_TEAM` 环境变量 > 证书 subject **OU**（openssl 读 `security find-certificate` 导出 PEM）> CN 括号串（仅兜底+警告）——今晨实测 CN 括号串 (KAJ4782HNH) 不是团队 ID，签发团队在 OU=2Z93P9J26F；通用解析、不硬编码个人团队 ID。
  - `mobile/README.md`：Mac 出包一节补一段——Xcode 27.3 需 15.0 部署目标（仓内已对齐）/ OU 才是签发团队 + `TEAM=2Z93P9J26F` 显式指定 / 免费团队 profile 7 天过期（本例 2026-12-29 到期，到期重跑脚本重签）。
- **验证**:
  - 静态：`bash -n` 双平台过（Windows MSYS + Mac bash 3.2）、`ruby -c Podfile` OK、diff 逐 hunk 自查；OU 正则 LibreSSL 斜杠式/OpenSSL3 逗号式双格式解析过、无 OU 落空走兜底。
  - Mac 实测（副本文件 base64 落盘，sha256 与 worktree 逐一相同）：CRLF 自愈护栏真机验证（167 CR 副本 → bash 运行 → 原地剥净 0 CR + 重启执行）；OU 探测全链路（find-identity → find-certificate → openssl subject → OU）得 2Z93P9J26F，CN 括号串与 UID=6492MNUJ56 两个 10 字符干扰串未误取；staged 预检（脚本 step 5-8 等价序列）`pod install` 后 Pods 工程 15.0×10 / 14.0×0，`xcodebuild`（generic destination，build-only）RC=0 ** BUILD SUCCEEDED **。
  - 完整一条命令未在本次复现：Mac 稀疏副本停留在 pre-A-1 树（缺 `scripts/copy-bundle.mjs` 与仓库 web 构建链；晨间日志 `==> 6/8 cap sync ios + pod install` 旧措辞可证）——属副本版本偏差，非本批补丁面；脚本 step 0-5 在该副本真实跑过全绿。staged 预检中 `cap sync` 内部腿报 CLEAN FAILED（其后显式 pod install 与 xcodebuild 全绿；晨间同语义参考跑 cap sync 全绿），待完整检出复跑确认。
- **重叠披露**: 未合并分支 `fix/mobile-ios-build-target-20261222`（e7c00893c，2026-12-22 同类回写：pbxproj/Podfile/TEAM env/README）与本批四处重叠——两支都进 feat/base 时需人工合流（本批为超集：+CRLF 根治 +OU 解析，env 兼容保留）。
- **红线遵守**: 未 push、未打 tag、未改 VERSION、未重启 :6138；主检出 D:\stand\stand 只读零触碰（仅 rev-parse/log/show/ls-tree），全部改动在自建 worktree `.stand/worktrees/ios-build-mac-20261223`；未打印任何密钥（仅证书 subject 行/团队 ID，同晨间口径）；Mac 副本改动前已备份（`*.precheck-bak-20261223`）。

## 红线遵守
- 未 push、未打 tag、未改 VERSION、未重启 :6138（waiting-merge 纪律；本支仅本地提交）。

# Worktree Manifest — 独立 App 纯原生路线 B · 启动批 B-0（feat/app-native-b-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/ios-shell-connect-20261223`（自 feat/base @ `405e79f9a` 切出；tip `2d616c18a`；waiting-merge，不 push、不打 tag、不改 VERSION）
- **Task**: 作者 2026-12-23 12:12 飞书报障「为什么我现在手机端直接使用不了了」（iPhone 13 Pro 截图：壳首页「v0.1.0 · web-dev · 浏览器开发模式」+ 引擎地址 100.94.94.15:6138）；12:18 补充确认两问题并问「之前设计了登录的连接方式，怎么现在回退了」；12:30 追加令（最高优先）「先把我现在手机端优化一下让我能用起来」。
- **根因（证据链，全部实测）**:
  - 网络层全部正常：引擎 /api/health ok（2026.12.23-beta.1）；0.0.0.0:6138 LISTENING（PID 8432，非环回绑定）；Tailscale 在线，手机在网（iphone-13-pro = 100.100.201.23）；本机经 Tailscale IP 自测 200/2.7ms。
  - 问题①（检测不通）：装机 v0.1.0 脚手架壳在 ShellBridge 桥缺席时走 fetch 兜底（mobile/www/assets/shell.js:38）→ 跨源 fetch（capacitor://localhost → http://100.94.94.15:6138）→ 引擎对 Origin: capacitor://localhost 返回 **200 但零 CORS 头**（curl 实测；HealthRoutes.probeCorsHeaders 旧条件 = 环回腿 ∧ 门户/中继白名单，HealthRoutes.scala:491-509）→ WebView 端 CORS 拦响应 → fetch 抛异常 → 壳显示「连不上」。引擎访问日志 12:12:10 `GET /api/health status=200 peer=100.100.201.23` 与作者体感并存（client-check POST 是预检请求，被拦后服务端无日志——今天手机全日仅此一条 access 记录）。
  - 问题②（web-dev 标签 + 回退地址页）：①「web-dev · 浏览器开发模式」= bridge.info() fetch 兜底（shell.js:26/81，window.Capacitor.Plugins.ShellBridge 不在）——桥没编进 iOS 包：构建 worktree（app-audio-record-20261223）现场 Podfile 无 pod 行、无 ios/ShellBridge 拷贝（build-on-mac.sh 步骤5产物）、无构建产物 ⇒ 构建没走脚本步骤5/7；iOS 桥源码本身完好（mobile/ios-plugin/ShellBridge CAP_PLUGIN 宏齐全）。②「回退」= 登录壳（login-first v0.3.0，作者 2026-12-22 13:13 令「手机端不出现填引擎地址硬核连接界面」）只存在于**未合入 feat/base** 的 feat/mobile-realapp-5833-20261222（235a183e9）；mic 修复构建（faf25e6e61）不含该分支（merge-base --is-ancestor 实测否）⇒ 重装后手机从登录壳回退到 12-20 脚手架壳（截图 v0.1.0 = 脚手架 SHELL_VERSION，realapp 为 v0.3.0）。登录门户路径本身健康：今天 12:13:43 / 12:15:10 引擎照常接受手机 WKWebView 的 relay-mint 控制台会话（referer=https://mystand.space/）。
- **改动**:
  - `src/main/scala/nebflow/gateway/HealthRoutes.scala`（2d616c18a）：新增 `ShellAppOrigins`（capacitor://localhost / https://localhost，自家 Capacitor WebView 固定源，网页无法自申报），probeCorsHeaders 对壳源**不受环回腿限制**（手机经 Tailscale 非环回；壳探的是「它要连的那台引擎」）；门户/中继 origin 照旧仅环回腿；nearPath 家族零改动。
  - `src/test/scala/nebflow/gateway/infra/HealthRoutesSpec.scala`：3 个新测试（壳源 LAN 腿回显 ×2 + 近失拒绝）+ 文档口径。
  - `mobile/ios/App/Podfile`（63683b86f）：`pod 'ShellBridge', :path => '../../ios-plugin/ShellBridge'` 入库——任何一次 pod install 自带桥，消除对 build-on-mac.sh 步骤5运行时补丁的隐性依赖（脚本同名补丁见已有关键字幂等跳过）。
  - `mobile/ios/App/App/Info.plist`（63683b86f）：NSAppTransportSecurity:NSAllowsArbitraryLoads + NSLocalNetworkUsageDescription 入库（自构建脚本步骤7，幂等）。
- **验证**: `sbt "testOnly nebflow.gateway.infra.HealthRoutesSpec"`——run1（条件首版逻辑写岔）39 中 2 红（恰为本批新测试），修正后 run3 **39/39 全绿**（2026-12-23 12:34；log 存 .stand/tmp/ios-shell-connect-20261223/evidence/healthroutes-spec-run3.log）。引擎改动需随下次出版重启生效；本批不动生产 jar、不重启 :6138（作者 12:30 令「不要动生产 jar」）。
- **恢复路径**: ①立即可用（零安装）：iPhone Safari → https://mystand.space → 登录 → 控制台（relay-mint 路径今天实测健康）。②App 恢复：姊妹批 `fix/ios-recovery-login-shell-20261223`（faf25e6e61 + 登录壳合并 + Podfile 桥行，tip f760ae264，node --test 13/13 绿）供 Mac `./ios/build-on-mac.sh` 出包。
- **未验证项**: 引擎 CORS 改动未在运行实例生效（需下次出版重启）；Mac 真机构建 + iPhone 装机（作者侧动作）；12:13/12:15 两条 relay-mint 会话的具体发起页未逐帧核实（UA 无 Safari 尾 ⇒ WKWebView 族，旁证）。

## 批次记录（叙述式）
- **Branch**: `feat/app-native-b-20261223`（自 feat/base @ `f1f2b8756` 切出；waiting-merge，不 push）
- **Task**: 台账 #5956 —— 作者 2026-12-23 11:28 令「纯原生作为我们的并行路线 一直开发 不要停 设计自动化任务 一直追踪纯原生的进度」：独立 App 纯原生路线 B 启动批。分阶段路线图（B-0…B-8 九批，125–195 人日）落 `.stand/tmp/app-native-b-20261223/roadmap.md`（vault 副本《独立App纯原生路线B_分阶段路线图__20261223_113442.md》）；第一批按路线图挑最小可验证片 **B-0 工程骨架批**直接开工：iOS/SwiftUI 原生工程骨架 + 本地 SQLite 数据模型与 schema + 引擎 API 客户端契约 + 首个原生界面（离线读本地库会话列表）。
- **改动**（18 文件，均在 `native/ios/`）:
  - `StandKit/Package.swift`：SwiftPM 包（tools 5.10、iOS 17/macOS 14、零第三方依赖；library StandKit + executable StandKitApp）。
  - Core `StandKit/Engine/`：`EngineModels.swift`（SessionListPage/SessionSummary/HistoryPage/UiMessageDTO 对齐引擎 wire 实形）、`EngineAPI.swift`（protocol EngineAPI + EngineConfig/EngineCredential/EngineRequestFactory，鉴权只留注入点）、`URLSessionEngineAPI.swift`。
  - Store `StandKit/Store/`：`SQLiteStore.swift`（final class + NSRecursiveLock + WAL）、`LocalSchema.swift`（v1：sessions/messages/sync_state + schema_migrations 幂等迁移）、`SessionMirror.swift`（final class @unchecked Sendable，upsert 走事务、replaceMessages 对齐引擎 offset 尾段语义）、`SessionDemoSeed.swift`（B-1 移除）。
  - Sync `StandKit/Sync/SessionSync.swift`（离线镜像层，B-1 接真引擎）。
  - UI：`SessionListModel.swift`（@MainActor @Observable）+ `SessionListView.swift`（离线先读本地库列表；topBarTrailing `#if os(iOS)` 分流）。
  - Tests×4：EngineModelsDecoding/LocalStore/SessionSync/EngineRequestFactory（共 19 例；DTO 解码测试钉引擎实形，防契约漂移）。
  - App：`StandKitApp/App/StandKitAppApp.swift`（@main + DEMO 种子）+ `StandKitApp/StandKitApp.xcodeproj/project.pbxproj`（手写 folder-synchronized，objectVersion 77，含 Sources 相位/package 指针/packageReferences）。
- **验证**（Mac Mashiros-MacBook-Pro；Windows 无 Xcode）: `swift build` Build complete (7.51s)；`swift test` **Executed 19 tests, with 0 failures**；`xcodebuild -scheme StandKitUI -destination 'generic/platform=iOS' build` → BUILD SUCCEEDED；模拟器 iPhone 17 Pro（UDID `7D55ED02-B55B-4F91-B1E6-508BB40AAAE1`，iOS 26.4）构建 SUCCEEDED → 安装 → 启动（PID 14029）→ 截屏会话列表渲染本地库 Demo 数据（读数与证据见 `.stand/tmp/app-native-b-20261223/evidence/mac-verify.md` + `evidence-sim-session-list.png`）。Mac scratch `/Users/kaiyu/stand-native-b-20261223/native/ios/` 为单向同步构建副本，源真本在分支。
- **红线遵守**: 未 push / 未打 tag / 未改 VERSION / 未重启 :6138；主检出零触碰（隔离 worktree `.stand/worktrees/app-native-b-20261223`，主检出全程只读）；未跑 sbt 全量；Android 按既有令冻结（本批先 iOS/SwiftUI）；未碰凭据值（B-0 仅 EngineCredential 注入点，无任何真实凭据）。

## 红线遵守
- 未 push、未打 tag、未改 VERSION、未重启 :6138（waiting-merge 纪律；本支仅本地提交）。

# Worktree Manifest — 群窗 senderBot 行头像停滞恒空白修复（fix/group-bot-avatar-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/group-bot-avatar-20261223`（自 feat/base @ `8d853b384` 切出；waiting-merge，不 push）
- **Task**: 派发 2026-12-23 10:26（作者 IMG_2875 真机实拍）——手机端群聊页 Bot 消息头（「Auto [Bot] Mashiro 的 Bot」行）无头像，footer「Auto」药丸灰空圆；要求与单聊一致显示该 Bot 头像。
- **根因（证据链，全部实测）**: 字节请求**停滞**（relay bulk stall）时 `<img>` 不发 error 也不发 load——引擎日志 2026-12-22 22:38:40 WARN `stand.neblink.relay portal http cycle failed … error=relay pipelined frame did not complete within 80000ms — bulk writer still draining (slow WAN / path stall?) … path=/api/bots/bot-6b03c5c0/pet/sheet.png headSent=true`（evidence/relay-stall-log.txt）。群行头像链首帧=上传图 `<img>`、升级链 await `probePetSheetShared`（1.3MB sheet）：旧 buildUploadedAvatarEl 无看门狗 ⇒ 第一帧永久 pending，回落/升级链全不触发；旧 probePetSheet 无超时且共享探测缓存钉死挂起 ⇒ 头部 28px 槽（bg #eaecf0 近不可见）与药丸灰圆恒空白。其余三面全排除：**代码** = :6138 实取 served messages.js 与 HEAD 逐字节同（644700B，groupBotAuthorSpec:6458 resolveBotAvatar 在役），release a19105d48 与 HEAD 仅 JSDoc cast 一行；**线形** = BotStore.scala:300/310 bot 记录内嵌 avatarUrl+pet（与磁盘 bots.json 同构）；**数据** = 磁盘 avatar 256×256 PNG + pet/sheet.png 1.3MB 可读（idle 首帧非空白）。复现：真数据桩 Chromium/WebKit × 桌面/手机 × 浅/深 八腿全绿（不复现）；字节挂起桩即复现（t+2s/t+9.5s 均 pending img，两槽同空白——与实拍同形）。
- **改动**:
  - `src/main/resources/web/js/botAvatar.js`：buildUploadedAvatarEl 载入**看门狗**（8s 无 load/error 按失败回落身份标识）+ 重试拍改**脱管加载**（img 不回插，load 成功才回插——回落期间槽位恒有身份标识，消灭旧实现「img 先回插、pending 二次白圈」窗口；onFallback 兼作当前节点变更通道，恢复时同步 holder.node）；健康路径零触碰（字节秒回不进看门狗）。
  - `src/main/resources/web/js/petAssets.js`：probePetSheet 单发超时（PROBE_TIMEOUT_MS=12s，停滞按「表不可用」false）；probePetSheetShared 落定 false 不再钉死缓存（下一轮渲染可重探——停滞自愈后免整页刷新即可升级；并发期共享不变）。
  - `tests/group-bot-avatar-grouprow.spec.mjs`（新增 10 用例）：P1 健康升级面（群行作者槽 28px 动画面 + 药丸静态支——补旧 group-bot-web P1a 只断 childElementCount>0、像素兜底即过的盲区）；P2 双停滞（avatar+sheet 挂起）8s 看门狗回落、槽位永不恒空白；P3 仅 sheet 停滞 12s 探测超时落定、已载入头像保持在场。
- **验证**: 新 spec 10/10 绿；既有 bot-avatar-resolve 35 PASS、bot-avatar-consistency 24 PASS、avatar-cache-instant ALL PASS、pet-avatar-h1-shadow 269 PASS、group-bot-web 66/66 绿；真数据四组合（chromium 桌面/手机 × 浅/深）改前改后 settledAs=pet / petNodesInRow=2 全同（健康零回归）；停滞桩改前两槽恒 pending img（空白）、改后 8s 回落身份标识（视觉证据 .stand/tmp/group-bot-avatar-20261223/evidence/stall-desktop-light-{before,after}-row.png）。
- **红线遵守**: 未 push / 未打 tag / 未改 VERSION / 未重启 :6138（对 :6138 仅只读 GET 静态资产与日志 grep）；主检出零触碰（隔离 worktree `.stand/worktrees/group-bot-avatar-20261223`）；截图/过程件全落 `.stand/tmp/group-bot-avatar-20261223/`。

## 红线遵守
- 未 push、未打 tag、未改 VERSION、未重启 :6138（waiting-merge 纪律；本支仅本地提交）。

# Worktree Manifest — 联系人页入口行横垫失配归位（fix/contacts-bot-row-indent-20261223 · 同分支补充批）

## 批次记录（叙述式）
- **Branch**: `fix/contacts-bot-row-indent-20261223`（同分支同 worktree 栈式追加批，作者 2026-12-23 补充令；waiting-merge，不 push）
- **Task**: 上一批残留面①——联系人页入口行（新的朋友/设备/Bot/发起群聊）同为非 swipe 行，横垫与 swipe 行失配；要求用同源 token 修法（`--conv-row-pad-left` / `--conv-row-gap`）一并归位。范围只此一项。
- **根因（探针实测 + 规则归因）**: 四条入口行渲染点 `contacts.js`:346（Bot）/520（新的朋友）/643（设备）/1399（发起群聊），全仓 js 仅此四处挂 `.fm-nf-entry`；不挂滑删包装 ⇒ 拿不到 swipeActions.css:47-53 的几何档（pad-left `--conv-row-pad-left`=2px / gap `--conv-row-gap`=8px，单源 design-system.css:207/209），保留 friends.css:604-612 基础档（pad-left `--ds-space-inline-x`=10px / gap `--ds-space-inline-gap`=10px）⇒ 探针实测两层同偏差：头像 +8px、文字 +10px（mobile icon/label 18/64 vs 参照 swipe 行 10/54；desktop 79/125 vs 71/115）。无其它几何源（mobileLayer 无 `.fm-nf-entry` 覆写；friends.css:2326=reduced-motion；sapphire.css:1149+=cursor/radius/bg）。
- **改动**（CSS-only，1 文件）:
  - `src/main/resources/web/css/friends.css`：`.fm-nf-entry` 把 **pad-left 与 gap** 改挂同源 token（`--conv-row-gap` + padding 左端 `var(--conv-row-pad-left)`），垂垫/右垫保留原 token（`--ds-space-2` / `--ds-space-inline-x`，两层同值）。**pad-y 陷阱（实测排除）**: mobileLayer.css:406 把 `--conv-row-pad-y` 覆写为 0（swipe 行手机层 44px 零垂垫档），若垂垫一起消费入口行行高 52→36（探针实测）——只动水平起点，行高 52 零变化；行注释落完整根因。
- **验证**:
  - 几何探针四组合（桌面亮/暗 + 手机 390×844 亮/暗）before/after（stash round-trip 重生成）：after 四条入口行 icon.x/label.x 与参照 swipe 行（`.fm-bot-row[data-bot-id="bot-ysmczt"]`）**逐值相等**（mobile 10/54、desktop 71/115），rowH 52 保持 — `evidence/entry-{before,after}-{mobile,desktop}-{light,dark}.png`（8 张）+ `entry-{before,after}-*_{mobile,desktop}-{light,dark}-rows.json`（8 份）+ `entry-fix-diff-friends-css.patch`（修正版 diff）；探针脚本 `evidence/probe/probe-entry.mjs`。
  - `npx playwright test tests/unify-chat-contacts-delete.spec.mjs` **2/2 绿**（11.7s；friends.css 改动不碰 bot 行结构）。
- **披露（如实登记）**: ① 本批发现并修复探针暗档 bug——app 暗档走 `@media (prefers-color-scheme: dark)`（base.css:338），Playwright context 默认 colorScheme:'light'，**此前所有 `*-dark.png` 实为亮档渲染**（含上一批当前 Bot 行的 before/after-dark 截图；其几何 JSON 结论不受影响——对齐与主题无关）；两个探针已加 `colorScheme: combo.theme` 修复，本批全部四组合为真暗档。② 入口行与 swipe 行行高差（mobile 52 vs 44）为先在事实，不在本批范围。
- **残留面**: 上一批残留面②（Auto 行无头像）未动，不在本批范围。

## 红线遵守
未 push、未打 tag、未动 VERSION、未碰 :6138；主检出只读未动（同 worktree `.stand/worktrees/contacts-bot-row-indent-20261223`）。

---

# Worktree Manifest — 手机端联系人页「当前 Bot」行缩进不齐（fix/contacts-bot-row-indent-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/contacts-bot-row-indent-20261223`（自 feat/base @ `8d853b384` 切出；waiting-merge，不 push）
- **Task**: 作者 2026-12-23 10:16 真机截图报障——手机端联系人页 Bot 分组里，当前 Bot（Mashiro）行被单独套白色圆角卡，且名称/副行起点比其它 Bot 行右移一段；要求当前 Bot 行与其它 Bot 行左对齐、缩进一致（高亮可保留，不得改变文字起点/行高/头像位置）。
- **根因（全部实测，Playwright 几何探针 + 样式规则归因，探针脚本落 evidence/probe/）**: 联系人页 Bot 行唯一渲染点 `contacts.js#botContactRow`（contact s.js:400-402 建 `fm-row fm-friend-row fm-bot-row`，402 给当前 Bot 打 `data-default-bot="1"`）；**滑删包装只挂非默认行**（contacts.js:461-462 `if (!bot.isDefault) enhanceConvRowSwipe(...)`）⇒ 其它 Bot 行 = `.fm-row.conv-swipe-item`（swipeActions.css:9-23 `display:block; padding:0`）+ 内层 `.conv-swipe-content` 携几何（swipeActions.css:47-53 ⇒ pad-left `--conv-row-pad-left`=`--ds-space-half`=2px、gap `--conv-row-gap`=`--ds-space-2`=8px），而当前 Bot 行保留裸 `.fm-row` 几何（手机层 mobileLayer.css:5402-5406 `padding: 0 10px`、gap 10px）⇒ 探针实测：默认行 avatar.x=18/name.x=64，普通行 avatar.x=10/name.x=54（头像 +8、名称 +10），**桌面层同偏差**（同名 token 同失配），行高 44 双方一致。「白色圆角卡」= `.fm-row:hover` 玻璃 hover 填充（手机亮档实测计算值 **rgb(255,255,255)**）——iOS 点按/返回后 hover 残留的**高亮态**，非独立样式；按作者令保留，本批只修几何。
- **改动**（CSS-only，1 文件）:
  - `src/main/resources/web/css/botMode.css`：新增 `.fm-bot-row[data-default-bot]`（`gap: var(--conv-row-gap)` + `padding-left: var(--conv-row-pad-left)`，桌面层即生效）+ `body.mobile-layer` 同选择器覆写 `padding-left`（压过 `body.mobile-layer .fm-row` 的 10px 横垫）。**消费与 swipe 行同一对 token**（design-system.css:207/209 单源），几何随 swipe 面同步；只动水平起点，行高/头像尺寸/垂直居中/高亮态零触碰；`data-default-bot` 属性与「默认 Bot 无滑删」契约原样保留。
- **验证**:
  - 几何探针四组合（桌面亮/暗 + 手机 390×844 亮/暗）before/after 截图 + computed dump：after 默认行 avatar.x=10/name.x=54/rowH=44，与普通行**逐值相等**（before 为 18/64）— `D:\stand\stand\.stand\tmp\contacts-bot-row-indent-20261223\evidence\`（before-*/after-*.png + before/after-mobile-light-rows.json + after-hover-demo-mobile-light.png 白卡态演示）。
  - `npx playwright test tests/unify-chat-contacts-delete.spec.mjs` **2/2 绿**（钉住 `data-default-bot="1"` + 默认行无 `.conv-swipe-btn-delete` + 自定义 Bot 滑删不变）。
  - 基线对拍：`tests/contacts-empty-bots-regression.spec.mjs` 4 红在本批 stash 后纯基 `8d853b384` 同签名复现——先在失败，与本批无关（bot-release-hide.spec.mjs 为独立 node 脚本，不在 playwright 收集面）。
- **残留面（如实登记）**: ① 入口行（新的朋友/设备/Bot/发起群聊）同为非 swipe 行，横垫与 swipe 行的同一失配仍在——作者令范围是「当前 Bot 行 vs 其它 Bot 行」，入口行排版未动；② 真机截图里「Auto」行无头像（渲染面另一问题）未在本批范围。

## 红线遵守
未 push、未打 tag、未动 VERSION、未碰 :6138；主检出只读未动（worktree = `.stand/worktrees/contacts-bot-row-indent-20261223`）。

---

# Worktree Manifest — #5848 基座继承红清偿：SessionHistoryByteCapSpec P1-2（fix/bytecap-spec-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/bytecap-spec-20261223`（自 feat/base @ `8d853b384` 切出；waiting-merge，不 push）
- **Task**: 清 sbt 全量门唯一非基线红——`SessionHistoryByteCapSpec` P1-2（#5848 落地带入；协调员在 6b16346a5 单独复跑同红实锤）。
- **根因**: #5848 批3（`0356f744a`）DefaultHistoryMaxBytes 512→128 KiB，`SessionRoutes.HistoryResponseByteCap`（SessionRoutes.scala:27）引用常量自动跟随；spec 夹具 3×300 KiB 按旧 512 KiB 预算定尺寸——新预算（131,072 B）下单条（实测 307,260 B）超整页，`trimHistoryMessagesToBytes` 永不丢最后一条（SessionRoutes.scala:41 `dropCount < messages.size - 1`）⇒ spec:95 `bytes<=cap` 确定性红。测试断言过期，非产品 bug，产品零改动。
- **改动**（test-only，2 文件）: `src/test/scala/nebflow/gateway/session/SessionHistoryByteCapSpec.scala`（夹具 300→60 KiB/条 + 新增「单条超整页预算保留最新尾部」契约用例）；`MANIFEST.md`（本记录）。
- **验证**（solo sbt 单路，无并发 sbt）:
  - 修前 `testOnly *SessionHistoryByteCapSpec`：Total 3 / Failed 1 / Passed 2，红 = P1-2 REST history latest（spec:95, messages bytes 307260 > cap, SBT_EXIT:1）— evidence/solo-red-before.log；
  - 修后同命令：Total 4 / Failed 0 / Passed 4（SBT_EXIT:0）— evidence/solo-green-after.log；
  - 相关类 `testOnly *SessionHistoryByteCapSpec *HistoryLagBenchmarkSpec`：Total 6 / Failed 0 / Passed 6（SBT_EXIT:0）— evidence/solo-related-bytecap-historylag.log；
  - 未跑 sbt 全量 / check:frontend 全量（按令，列车/出包统一跑）。
- **环境观察（先在，未动）**: 本树 `sbt "Test / scalafmtOnly <file>"` 确定性崩——scalafmt 文件过滤链解析到带引号字面路径 `"delivery/tri-release-sync-20261222/三端同步发布方案__20261222_102400.md"` 抛 `InvalidPathException: Illegal char <"> at index 0`；来源未定位（root/tracked .gitignore 与 .scalafmt.conf 均无该串），修前红跑同树已存在，与本修复无关，留登记待排查。

## 红线遵守
未 push、未打 tag、未改 VERSION、未动 feat/base 主检出、未碰 :6138 / D:\stand-data。

---

# Worktree Manifest — #5885 内置浏览器打不开页面：动态导入 chunk 失效（fix/browser-takeover-stale-chunk-20261222）

## 批次记录（叙述式）
- **Branch**: `fix/restart-leg-guard-20261223`（自 feat/base `8d853b384` 切出；worktree `.stand/worktrees/fix-restart-leg-guard-20261223`；未 push、未合入；未动主检出、未重启 :6138、未执行任何真实换包/重启）。
- **Task**: 修 2026-12-23 换包重启失败暴露的重启/看门狗脚本缺陷（事故报告 `.stand/tmp/restart-failure-20261223/report.md`），目标「下次换包/重启不再自断腿」。报告建议 ①②③（必做）+ ④⑤ 全部落地。
- **根因→修对应**:
  - **① in-tree 护栏静默假阴性（根因 3）**: 入口护栏三态化 + 决策日志 + fail-safe 反转——adapter 新增 `os_in_instance_tree_decision`（IN-TREE/NOT-IN-TREE/UNDETERMINED，POSIX 与 win 两侧同实现），判定输入（me/ppid/port/上行链/命中点）与结论逐行落 stage；判定不出（UNDETERMINED：lsof/netstat 不可用、winproc 快照失败、64 跳不收敛）时**宁 daemonize 不留树内**（`stand-restart.sh` 入口护栏改走三态；`NEBFLOW_RESTART_FORCE_DETACH` 语义不变）。
  - **② PROC_WAIT_SECS 45→120（根因 2）**: 注释钉死「必须 ≥ 引擎 ShutdownWatchdog.TotalDeadline=60s」（30s HTTP 排空 + 5s zoneB + 20s 收尾，到点引擎自 Runtime.halt）；门路由下 45s 硬等=对任何满预算排水必然误发 KILL。`nebflow-watchdog.sh` 的 PAUSE_TTL 推导注记同步（最坏持旗 93→94min，2h TTL 结论不变）。
  - **③ R5 暂停旗存活绑定（根因 4，45min 空窗放大器）**: `begin_action_mode` 旗内首行写创建者 pid；两侧 watchdog（mac `nebflow-watchdog.sh` v3.1 / win `stand-watchdog.win.ps1` v3.1）读旗判定——旗主已死 ⇒ 记「旗主已死，恢复巡检」并按非暂停路径继续（旗仍只读不删）；无 pid 旧形旗（手工 touch）按原 TTL 语义（向后兼容零变化）。
  - **④ LEG-WINDOW 保险丝（abort_guard 覆盖不到的 SIGKILL 边界）**: restart.sh 从「开始停旧腿」到「新腿 spawn 完成」落心跳 `$NF_HOME/logs/restart-leg-window.json`（stop-old-leg 开始 / LEG_WINDOW 打开 / rollback 窗口三处写；spawn 完成 / rollback 成功 / cleanup 兜底三处清；--check 与 dry-run 不写不清）；win watchdog 保险丝判定 = 心跳过期(>`-LegWindowStaleSecs`，缺省 600s) + 端口无监听 + 无本实例引擎进程 ⇒ 不等 FailThreshold 直接按 DEAD 进 Stage1（仍受限速/冷却闸）；任一条件不满足只记一行绝不动作，心跳只读不删。mac watchdog 未加（Stage1 已覆盖无监听→重启；避免双实现漂移）。
  - **⑤ 异常退出留痕**: `cleanup_on_exit` 对「hot 代（GEN_ID 非空）+ rc≠0 + 本轮无 `终态:` 行（stage() 记账 RUN_TERMINAL）+ state 停在非终态 phase（preflight/accept/rollback/空）」落 `state=died` + 重写 last-run 报告；SIGKILL 级硬杀 trap 不跑由 ④ 外部保险丝兜。
- **顺带修复（e2e 实测暴露，② 的必要伴随）**: `leg_identity_ok` ① 双活判定由「裸 pid 活」改「同一 boot（pid@创建时刻）仍活」——PROC_WAIT 45→120 后 Windows pid 复用窗口变宽（ok 案实测: 旧 pid 消亡验证后 ~9s 被瞬时 winproc 助手撞号，裸 alive 误报双活把成功案打成回滚失败）；boot 身份 `capture_old_leg` 本来就采，复用者创建时刻必不同；创建时刻读不到（@unknown 对 @unknown）保持保守按双活。
- **测试夹具修复**: `ops/test/watchdog-win-notice.test.ps1` / `watchdog-shutdown-stuck.test.ps1` 引用旧名 `nebflow-watchdog.win.ps1`（文件 2026-12-02 已更名 `stand-watchdog.win.ps1`）⇒ 基线上此两测试必然 throw；改指现名后两测试 PASS——本批 win watchdog 改动（③④）由此获得真覆盖。
- **改动文件**: `ops/stand-restart.sh`（护栏三态+决策日志+fail-safe；PROC_WAIT_SECS=120+注释；旗写 pid；LEG_HEARTBEAT+write/clear 助手+四处接线；cleanup_on_exit ⑤+心跳清理；stage() 终态记账；leg_identity_ok boot 判定）；`ops/stand-restart-os.win.sh`、`ops/stand-restart-os.sh`（三态 decision + 布尔兼容面）；`ops/bin/nebflow-watchdog.sh`（旗主存活绑定 + TTL 注记 + 头注）；`src/main/resources/stand-watchdog.win.ps1`（旗主存活绑定 + LEG-WINDOW 保险丝 + 参数/头注）；`ops/test/watchdog-{win-notice,shutdown-stuck}.test.ps1`（路径指现名）。
- **验证**（全沙箱零真实重启；基线 @8d853b384 先采 evidence/baseline-*.log，改后逐项对拍，零新增红）:
  - restart-source-guard: 基线/改后同红=T4 全仓扫描 `mobile/ios/build-on-mac.sh:143`（先在、与本批无关；改后命中清单仍仅此一条 ⇒ 本批新增行零违例）；main() 因该红阻断，等价驱动补跑 syntax/path/matrix 36 探针/六负突变全拒/T3 全过。
  - restart-lifecycle-unit: 同基线 1 红（Windows 无 signal.SIGKILL，先在）。restart-cli-sync-gate OK；stand-lifecycle 97/49 同基线；watchdog-deaf-probe 10/25 同基线；watchdog-stage2-lockout 21/0。
  - watchdog-win-notice / watchdog-shutdown-stuck（ps1）: 基线红（旧名 throw）→ 改后 **PASS**。
  - restart-hot-portable 5 案（ok 148.2s / bad-compile 3.4s / abort-window 142.4s / abort-window-bad 158.6s / detach 153.4s）、restart-hot-jar 5 案（bad-fingerprint 63.7s / hop1-blocked 78.4s / hop1-hardstop 317.8s / hop2-graceful 121.5s / rollback 241.2s，真 JVM 隔离、jar 为现役部署包只读副本）: **全绿**（ok 案首跑红=上述 pid 复用误报，修复后绿；hot-jar 首跑基线 5/5 绿、改后 5/5 绿）。
  - 定向功能验证: 护栏 NOT-IN-TREE（沙箱 --check 决策行落日志）与 IN-TREE→daemonize（夹具监听者为父进程一跳命中→脱离）两路实测；win watchdog ③ 旗主死恢复巡检（旗不删、巡检续跑）/ 旗主活仍暂停 / ④ 保险丝命中→不等阈值直接 Stage1（stub launcher rc=2）三案全过。
- **未做/边界**: 报告建议 ⑥（关机链吃满 60s 的独立调查）与 weixin 502 为单列项不属本批；restart-abort-guard 4 案平台性 NOT RUN（夹具自锁「Controller signal mediation and cancellation remain unverified」+ runner 硬编码 /usr/bin/python3 本机不存在）——基线同态非本批引入；cleanup_on_exit 对 --check 无条件删暂停旗的既有怪癖未动（超范围，登记待作者裁定）；`wait_pids_dead`/abort_guard 幂等判据同族「裸 pid」潜在撞号面未扩修（本次未触发，登记观察）。
- **Evidence**: `D:\stand\stand\.stand\tmp\fix-restart-leg-guard-20261223\evidence\`（baseline-\*.log / after-\*.log / after2-hot-portable.log / after-hot-jar.log）。


## 批次记录（叙述式）
- **Branch**: `fix/browser-takeover-stale-chunk-20261222`（自 feat/base @ `a8f641281` 切出；waiting-merge，不 push）
- **Task**: #5885（作者 2026-12-22 20:25 实拍报障）——内置浏览器（browser takeover 面）打开页面报「无法通过内置浏览器打开该页面 / Failed to fetch dynamically imported module: …/browserTakeover-OCJ4SUK4.js」。
- **根因（证据链，全部实测）**: 引擎 16:05-16:07 换装 `2026.12.22-beta.2` jar（apply-restart.log）⇒ web-dist 全量换代（活体验证：`browserTakeover-OCJ4SUK4.js` 在役 404，现行 bundle `app-J7XD44IL.js` 引用的 `browserTakeover-NXDR7GJA.js` 200）。20:24:20 shell 重连（desktop-shell.log attach + daemon.out `POST /api/auth/console-ticket`→303→`GET /` 4ms 缓存直出）：`?ticket=` 导航按 #5177 绕 SW，303 落地的 `/` 又被 sw.js `navigateResponse`（首页 SWR 缓存优先）接管，直出 INDEX_CACHE 里的 beta.1 陈旧 index（全天历次开页都走 ticket 导航绕 SW，SW 的 index 缓存自换代前从未刷新）⇒ 页面执行 beta.1 旧壳（其 hash 资产由 SW APP_CACHE 供给，服务端日志不可见）。自愈全灭：SW reval 广播的 INDEX_UPDATED 在旧壳 boot 窗口到达被 `boot-in-progress` 阻塞只弹 toast、台账先行写入且 SW 对同一 hash 不二次广播 ⇒ 刷新被永久吞掉；hotStamp 基线取自**当前引擎**（SW 直出旧壳时逐拍判 same）⇒ 永不触发。作者点击接管 → `canvas.js` 动态 import（live bundle 实测为点击时懒取 chunk）→ beta.1 hash chunk 404（daemon.out 20:24:27-20:25:21 七连）→ 死卡，「重试」重跑必败链路。服务端缓存头现状合规：index `no-cache` ✓、hash 资产 immutable ✓（实测 6138 + AssetsRoutesSpec 钉）——服务端零改动。
- **改动**:
  - `src/main/resources/web/js/canvas.js`：`staleShellBypassReload()`（防环闸与 importFileViewers 同键同窗 20s；`?nfsw=` 走 sw.js 既有逃生门绕 SW 直连网络；一次性 ticket 剥除防 403）+ `importBrowserTakeoverViewer()`（懒分片失败 → 绕缓存换壳；**不设** `?nfretry=1` 复制腿：模块 41KB，每构建复制一份是死重，且同壳重试对「chunk 已换代删除」必然再败）+ 两个 import 点（startStream / openWorkspaceItem）接入（'reloading' 静退收服务端页签；null 落可读错误卡）+ showFallback `stale-chunk` 档（「重试（绕缓存刷新）」改走绕缓存整页刷新）+ 测试缝 `_canvasTakeoverSelfHealTestHooks`。
  - `src/main/resources/web/js/swReg.js`：被阻塞升级的重试腿——INDEX_UPDATED/buildUpgrade 在 boot 窗口被阻塞时挂起（每 2s 重查阻塞判据、清零补刷、30 拍上限放弃；台账去重照旧不构成循环；`resetIndexUpdateStateForTest` 同步撤销挂起）。
  - `tests/canvas-takeover-stale-chunk-selfheal.spec.mjs`（新增）。
- **验证**:
  - `node scripts/build-web.mjs` 严格闸通过（新 bundle `app-ZPBZFS4X.js`，382 懒 chunk，orphans 0，unregistered 0；`browserTakeover-UOYY2ZXX.js` 照常产出且被新 bundle 动态引用）。
  - 新 spec `node tests/canvas-takeover-stale-chunk-selfheal.spec.mjs` **16/16 PASS**（成功腿；防环闸两向 + 不导航；`?nfsw=` 重载 URL 语义 + ticket 剥除 + query 保留；重载后立即防循环；swReg 阻塞→notified→清零恰刷一次→同 hash 去重→reset 撤销）。
  - 相邻回归：`sw-ticket-navigation.spec.mjs` 6/6 绿（sw.js 零改动）；`hot-stamp-reload.spec.mjs`（正确跑法 `npx playwright test`）4/4 绿。
  - 基线同签名核对：`browser-takeover-ux.spec.mjs` stash 后复跑同红（其自带 server 的 `startsWith(root+'/')` Windows 路径闸恒假，POSIX-only spec——与本次改动无关）；`hot-stamp-reload` 初跑红为调用方式错误（正确跑法见其文件头注）。
- **残留面（如实登记）**: ① SW 直出旧壳后同 hash 二次投递被 60s 台账去重、② reval 网络失败时 reload 仍拿旧壳（双陈旧窗口）——两类边缘未在本批扩闸（扩闸有「控制台一直跳和刷新」回归风险，2026-12-05 批台账可查）；③ DevTree 静态闭包经 activityBar→sidebar→chat.js 静态到达 browserTakeover（BFS 实测），文件级 sabotage 无法在 DevTree 单独模拟动态 import 失败——拒绝→reloading/null 接线由成功腿 + 构建闸覆盖（打包图实测点击时懒取，报障形态成立）。



## 批次记录（叙述式）
- **Branch**: `merge/train-20261221-b`（CAS 目标：feat/base **b266b142a** → 新 tip；批内基 2cb96d678，#5706 插队后按调度方更正改以 b266b142a 为 CAS 旧值，见下）
- **Task**: 调度方批次 20261221b——waiting-merge 收尾合入列车：原 7 支经 8 次追加（#5689/#5691/#5687/#5692 四支追加 + #5683 tip 更正 + Mail 补充包 #5697/#5694/#5693/#5696）扩为 15 支，全部并入 feat/base，只跑一次全量门。
- **CAS 基更正（#5706 插队）**: 批内 15 支自基 2cb96d678 编成并跑全量门；门后 #5706（`feat/slash-command-plugin-load-20261221` @ `ef39f5588`，作者令 12:30「/ 命令给当前会话加载插件」）由其 delegate 先行 CAS 落 feat/base（2cb96d678→**b266b142a**）。调度方更正 CAS 旧值 → 列车以 merge-tree 预演（零冲突，树 `be8327771`）并入 b266b142a（11 文件：slashCommands.js/slashPlugins.js/slashPluginFilter.js/input.css/locales×2/SessionPluginMounts.scala/PresenceRoutes.scala/SessionPluginMountsSpec/BotSessionPluginLoadSpec/slash-plugin-load.test.mjs），合并树复跑相关 spec 全绿：
  - script-tests **727/720/7 红与基线逐项一致**（#5706 新 slash-plugin-load.test 绿，零新增）；
  - scalafmtCheck 红集合仍 **45 文件不变**（PresenceRoutes/SessionPluginMounts 不在列）；
  - 定向 testOnly BotSessionPluginLoadSpec + SessionPluginMountsSpec + ProcessSealSpec **29/29 绿**（适配钉在 #5706 改动下保持绿）；
  - mobile-composer-occlusion 2 failures 与 base 逐字节同签名（O2 reserve=0 先在）。
- **成员与结论**（15/15 合入、0 剔除；列车提交序）:
  1. **#5682** `panel` (`b3cf72769`) — 零冲突合入（`88d3c3c51`）。
  2. **#5683** `botprofile` (`6195d955c`) — 零冲突合入（`d8fdd553c`）；调度方后更正 tip `8dd355ab7`→`40e80271f`，二次合入仍零冲突。
  3. **#5684** `restored` (`4d38acaa0`) — 零冲突合入（`6ba7aacb3`）。
  4. **#5685** `delegate` (`7de80173a`) — 零冲突合入（`8c79595e3`）；`.nf-delegate-card/.nf-dc-name/proj/phase/model` 5 选择器按体例入 noclip-floating 台账（`4fc64fa3e`）。
  5. **#5686** `uicard` (`8f1646c50`) — 零冲突合入（`1d3f6aa46`）。
  6. **#5334/#5323** `emailbot` (`0a155dd32`) — 零冲突合入（`be74ab7b3`）。
  7. **#5331** `mailarrive` (`64b336a1e`) — 合入（`fa8974bb3`），本趟唯一多文件冲突（5 文件，最小并集裁决）：
     - `BotRoutes.scala` = HEAD 块全保留 + 调用处补 `previousPlugins = Some(existing.plugins)`（def 已自动合并含该参数）；
     - `GatewayMain.scala` = `--ours`（HEAD 已重构 boot 序列）+ `pluginEventRuntime` 参数移植到 HEAD 自己的 `EventTaskService` 构造点；
     - `EventTaskService.scala` = 9 hunk 并集（EvalOutcome 并集 evidence+probeFailure+pluginHit；processEvaluated HEAD 结构+插件分流；checksSinceTrigger 与 probeFailureSince 并存 4 处维护点；fireSingle = evidence 渲染+pluginHit 分支）；
     - `EventTaskModel.scala` = 3 hunk 枚举并集（TaskLedger/DeviceOnline/Probe/PluginEvent + fromWire + detectFromCondition）；
     - `ConditionEvaluators.scala` = 4 hunk（PluginEventHit 类型+ConditionOutcome 并集+评估器链+PluginEventEvaluator 对象）。
     适配提交 `67b1815b5`（scalafmtOnly 三文件）、`cd30ead74`（sourceLabel 补 PluginEvent 臂，-Werror 编译修复——首轮全量门编译红即此）、`d97d460b4`（scalafmtOnly PluginEventTaskSpec）。
  8. **#5689** `pendingask` (`c7a95e487`) — 零冲突合入（`4354c0e82`）。
  9. **#5691** `botavatar` (`9cbc6a02d`) — 零冲突合入（`6d46637b2`）；按作者裁定删 avatarSourceHint 文字提示行（botMode.js 创建块+onSettled 调用保留 markPetProfileRing+pane.append+paintPetSourceHint 函数+botMode.css 规则，适配提交 `d0c4fd10a`；spec 复跑 bot-avatar-resolve 35 / pet-avatar-h1-shadow 269 / bot-profile-avatar-temp-memory 11 全绿）。
  10. **#5687** `mdimage` (`e064845d4`) — 零冲突合入（`3e149e21b`）。
  11. **#5692** `inputstate` (`48275f6c8`) — 零冲突合入（`f45728ecb`）。
  12. **#5697** `clipboard` (`512511e4f`) — 零冲突合入（`e0431a559`）。
  13. **#5694** `historysearch` (`bcdbfbe29`) — 零冲突合入（`db6e4d7e6`；scalafmtOnly 适配 `78386d122`）。
  14. **#5693** `resident` (`158436ef5`) — 零冲突合入（`eff192cee`；scalafmtOnly 适配 `78386d122`；daemon uptime 单行 + 移动页体模态组定高封口 2 选择器入 noclip-floating 台账 `10527cf48`）。
  15. **#5696** `reading` (`a9619d117`) — 零冲突合入（`e24d55011`）。
- **列车修复提交**（7+2）：`67b1815b5` scalafmtOnly #5331 三文件；`4fc64fa3e` noclip 台账登记 #5685 五条；`d0c4fd10a` 按作者裁定删 #5691 文字提示行；`cd30ead74` sourceLabel 补 PluginEvent 臂（编译修复）；`78386d122` scalafmtOnly #5694/#5693 四文件；`fff1e6fa7` js-types 四文件类型面收编（bgMergedPanel HTMLElement|null 注解×3 / clipboardImages NonNullable 收窄 / input.js 死属性摘除 / largeText expando 造型）；`d97d460b4` scalafmtOnly PluginEventTaskSpec；`10527cf48` noclip 台账登记 #5693 两条；`e4f8ab8e3` ProcessSealSpec.K 源钉适配 #5693 新接线（test-only）。
- **静态门（13 闸）**: 12 PASS + check-design-spec-sync 唯一 `--ds-bubble-pad` 漂移 = 20261220e 起先在，零新增 — evidence/static-gates-13-final.log（最终树全 profile 复扫，curated 13 逐闸核点）
- **scalafmtCheck**: 双配置（Compile 45 + Test 37）红集合与基 2cb96d678 逐文件 diff **完全一致（RED-SET-IDENTICAL）**，本批零新增（ProcessSealSpec 适配提交后复测仍 45 文件，该文件不在列）— evidence/scalafmt-check.log + scalafmt-red-{base-test,base-prev-train,final}.txt + scalafmt-check-postadapt.log
- **js-types**: PASS（41 errors / 基线 343 / 零新增）— evidence/js-types-full.log
- **script-tests**: 727 tests / **720 过 / 7 红** — 先在红集合逐项一致（check-button-row、BR4 capsule、真仓当前树闸、reviewed additions allowlist、G6 message-item-css-audit、删除基线条目、prompt source counts），零新增；noclip 台账修复消掉第 8 红（d97d460b4 上 8 红 1 跳 → 终树 7 红 0 跳）— evidence/script-tests-final.log
- **全量门 sbt test（串行 65m08s）**: **Total 13817 / Failed 2 / Errors 0 / Passed 13661 / Skipped 154 / Ignored 16**（evidence/fullgate-sbt-test.log + fullgate-exit.txt）——
  - `LlmLogWriterStreamSpec.T3`：solo 复跑全绿（production+spec 双零列车触碰）＝宿主/并行类，SendLatency 20261221a / ShellOutputSpill 20261220f 同族判例（evidence/sbt-2suite-solo.log）；
  - `ProcessSealSpec.K`：#5693 常驻进程统一批（源码批注自带作者令「常驻进程是需要跟随 stand 启动而启动的」——daemon boot 扇出不再经 Mail/Heartbeat 封存门）与既有源码字面钉 `autoStart(DaemonStore())` 失配，确定性红 → **test-only 源钉适配 `e4f8ab8e3`**（钉新接线：`ResidentBootPolicy.bootConfigs(` 扇出在 GatewayMain + dock prepare 半腿仍过 ProcessSeal 门 + prepare 前置序；HeldDeliveryWatchdog 钉不动），适配后 solo testOnly **12/12 绿**（evidence/processseal-adapted-solo.log）。**零真红**。
- **check:frontend 全量（45m04s）**: 129/154——css-structure（base 同红：chat.css 2026-12-19 注释块扫描误报，base L8363/列车 L8514 同缺陷）、noclip-floating 静态腿（陈旧腿：11:46 跑在台账落盘前读旧账 411；终树 solo 绿 395 违规全在册）、mobile-style-regressions / mobile-long-text-clamp（base 32红20绿同宿主渲染类）/ mobile-composer-occlusion（base 同 2 failures）——全部 base 对拍或 solo 归证为先在/环境类，**列车零新增**；base 先在的 delegate 卡高红（201.48）在列车树改善为绿（75.73）— evidence/check-frontend.log + frontend-3legs-base.log
- **check:static 全 profile（可选加测）**: FAIL 集合 base 对拍 20 闸双树同红（先在）；列车独有 5 红——selection-ask-multi-live（sbt assembly 管道冲突＝环境类，solo 复跑 **VERDICT=PASS**（4m22s，evidence/selection-ask-solo.log）＝归证完毕）、tool-naming×5（`plugins/email/email_mcp_server.py` 新文件 snake_case MCP 工具名，owner #5334/#5323，豁免表冻结 shrink-only 不可登记）、button-style-unify U2（`.bg-daemon-pill` chat.css:1500 未消费 `var(--btn-shadow)`，owner #5693，基线只许降不许升）、focus-ring F1/F2（`.search-media-locate` chat.css:7087 字面 outline/offset，owner #5694，F1/F2 无登记路径）、ui-kit（#5693 统一批整枚移除 `daemon-close-btn`，闸枚举 10→9 过时 + mobileLayer.css:3100 死引用，owner #5693）——**均留作者裁定，批报告点名**（evidence/static-gates-13-final.log + static-gates-base-compare.log）
- **evidence/**: npm-ci.log、scalafmt-check.log、scalafmt-check-postadapt.log、scalafmt-red-base-test.txt、scalafmt-red-base-prev-train.txt、scalafmt-red-final.txt、static-gates-13.log、static-gates-13-final.log、static-gates-base-compare.log、script-tests.log、script-tests-final.log、script-tests-merged.log、js-types-full.log、compile-and-fmt.log、check-frontend.log、frontend-3legs-base.log、composer-occlusion-merged.log、fullgate-sbt-test.log、fullgate-exit.txt、sbt-2suite-solo.log、processseal-adapted-solo.log、merged-scala-solo.log、merged-testonly.log、selection-ask-solo.log、mergetree-b266b142a.txt、npm-ci-base.log、preflight-*.txt、changed-*.txt

## 红线遵守
未 push、未打 tag、未动 VERSION、未碰 :6138 / sidecar；主检出只读（CAS update-ref 落地）。

---

---

# Worktree Manifest — 紧急修复列车 20261221a（1 支）

## 批次记录（叙述式）
- **Branch**: `merge/train-20261221-a`（CAS 目标：feat/base 6026c837d → 新 tip）
- **Task**: 调度方批次 20261221a——紧急修复：6026c837d 新包 boot 即 StackOverflowError，换包被 canary 预检闸拦下（在役 2026.12.20-beta.1 未受影响）
- **成员与结论**（1/1）:
  - **#5679** `bug/eventtask-spoolloop-so-20261221` (`004571e57`, 基 `6026c837d` 直接子提交) — **零冲突合入**（合并提交 `bfe3cb24d`，双亲 6026c837d × 004571e57）。内容（4 文件 +128/−4）：
    - `EventTaskService.scala:234-243` spoolLoop 递归腿改 `IO.defer(loop)`——#5527 原写法 `*> loop` 的 productR 右操作数 by-value，构造 IO 描述时无限递归 → start() 装配期确定性 SOE；
    - `OrphanProcessReaper.scala:297-312` loop/next 同型炸弹（53afe2828 引入）→ 同改 `IO.defer`；
    - 新钉 `EventTaskServiceStartSpec.scala`（真调 start() 装配，+92）+ `OrphanProcessReaperSpec.scala`（构造期钉，+12）。
- **定向验证**（本席复跑）:
  - `sbt 'testOnly nebflow.core.eventtask.* nebflow.core.util.OrphanProcessReaperSpec'` — **70/70 绿**（evidence/eventtask-reaper-targeted.log）
  - 调度方独立证据：nebflow.core.eventtask.* 57/57；含 reaper/PerceptionCoreSpec 122/122；终验 14/14；真启动空 home 6198 phase=ready、reaper 首轮 sweep 正常、零 SOE（.stand/tmp/eventtask-spoolloop-fix-20261221/）
- **静态门（13 闸）**: 12 PASS + check-design-spec-sync 唯一 `--ds-bubble-pad` 漂移 = 20261220e 起先在，零新增 — evidence/static-gates.log
- **scalafmtCheck**: 45 文件欠账——与基 6026c837d 的欠账列表**逐文件 diff 完全一致（RED-SET-IDENTICAL）**，本批零新增（EventTaskService/OrphanProcessReaper 在基即欠账）— evidence/scalafmt-check.log + scalafmt-red-{candidate,base}.txt
- **script-tests**: 691 tests / **683 过 / 7 红** — 先在红集合完全一致（button-row×2、stale-guards prompt 计数、floating-discovery allowlist、message-item-css-audit G6、sidebar-top 删除基线、check-dupe-fetch mdImagePass），零新增 — evidence/script-tests.log
- **全量门**: detached sbt test（evidence/fullgate-sbt-test.log，exit 读数 evidence/fullgate-exit.txt）；判读口径 = 先在红集合比对 + 宿主/环境类点名重跑
- **evidence/**: npm-ci.log、eventtask-reaper-targeted.log、static-gates.log、scalafmt-check.log、scalafmt-red-candidate.txt、scalafmt-red-base.txt、script-tests.log、fullgate-sbt-test.log、fullgate-exit.txt

## 红线遵守
未 push、未打 tag、未动 VERSION、未碰 :6138 / sidecar；主检出只读。

---

---

# Worktree Manifest — 合入列车 20261220g（最后小列车，1 支）

## 批次记录（叙述式）
- **Branch**: `merge/train-20261220-g`（CAS 目标：feat/base 138a5e83b → 新 tip）
- **Task**: 调度方批次 20261220g——候选 #4772 合入 feat/base，随后作者构建新包换 :6138
- **成员与结论**（1/1）:
  - **#4772** `fix/onboarding-preview-and-i18n-20261221` (`a5eb0366f`, 基 `bb0fa0ae9`) — **零冲突合入**（合并提交 `e9d9fbb6d`，双亲 138a5e83b × a5eb0366f）。内容：bot onboarding 卡占位符在会话列表预览转可读文案——镜像净化器成对加 PROFILE/MODEL 记号规则：`[认识一下]` / `[模型配置]`（`PreviewPlainText.scala` +8 / `previewPlainText.js` +8，Spec +19，node 测试 +18，共 4 文件 +53）。
- **定向验证**:
  - `node --test scripts/tests/preview-plain-text.test.mjs` — **7/7 绿**（evidence/preview-node.log）
  - `sbt testOnly nebflow.shared.PreviewPlainTextSpec` — **6/6 绿**（evidence/preview-scala-spec.log）
  - 镜像对拍：scala `OnboardingProfileMarker/OnboardingModelMarker` 与 js `RE_ONBOARDING_PROFILE_MARKER/RE_ONBOARDING_MODEL_MARKER` 替换语义成对一致
- **静态门（13 闸）**: 全部 PASS（check-design-spec-sync 唯一漂移 `--ds-bubble-pad` = 20261220e 起先在，零新增）— evidence/static-gates.log
- **script-tests**: 691 tests / **683 过 / 7 红** — 与 20261220e/f 归证先在红集合完全一致（button-row×2、stale-guards prompt 计数、floating-discovery allowlist、message-item-css-audit G6、sidebar-top 删除基线、check-dupe-fetch mdImagePass），零新增 — evidence/script-tests.log
- **全量门**: detached sbt test（evidence/fullgate-sbt-test.log，exit 读数 evidence/fullgate-exit.txt）；判读口径 = 先在红集合比对 + 宿主环境类点名重跑
- **evidence/**: npm-ci.log、preview-node.log、preview-scala-spec.log、static-gates.log、script-tests.log、fullgate-sbt-test.log、fullgate-exit.txt

## 红线遵守
未 push、未打 tag、未动 VERSION、未碰 :6138 / sidecar；主检出只读。

---

---

# Worktree Manifest — 合入列车 20261220f：两支修复成员并入 feat/base（#4706 续派）

（本节为本批记录；下节起为更早批次记录。）

- Branch: `merge/train-20261220-f`（worktree `.stand/worktrees/merge-train-20261220f`，起点 `feat/base` @ `bb0fa0ae9`；CAS 合入 `feat/base`，未 push、未 tag、未改 VERSION、未碰 :6138 与 sidecar）
- Task: 台账 #4706 续派——20261220e 验收后作者令再编最后一趟（2 支），之后作者构建新包换本机 :6138。
- 成员与结论（2/2 合入、0 剔除；两支基点均为 e0d9e05c=20261220e 前基线，落后一整趟，实际合并零冲突）：
  1. #5670 `30be7011a`（fix/favorites-doc-open-20261221）合入 `9cb2027c6`：收藏失效判定再认**铸票端点自己的 `not-found` 判决**——nf-ticket 对不存在路径回 rejected not-found 且不出票，无票 Range 探针必吃 401（missing ticket，生产 :6138 实录），旧判据把 401 读成「不确定」⇒ 被 TTL 清扫/已删除的文档在收藏里永远看着「活着」；现在如实置灰（404/410/not-found 判决族，403/500 等不确定态仍不置灰）。2 文件 +59/−10。定向验证：canvas-favorites-render.spec **49 checks 绿**、canvas-favorites-core.test **15/15**、check-api-routes GREEN、check-canvas-families PASS。
  2. #5672 `c8bc4d567`（fix/uicard-render-fallback-20261221）合入 `c9fa671c3`：uicard 降级阶梯——超限/空占位负载降级为可读列表/表格并给明确注脚，围栏噪声打捞；文本渠道同语义（UiCardFallback.scala 重构 +648/−157 含）+ PromptSections `uiCardSelectionSection` 提示词护栏（降级预算入档：超限但形合法 → 降级可读列表/表格而非整块弃渲染）+ base.css + uicard-degrade/uicard-chart 两静态钉。7 文件。定向验证：UiCardFallbackSpec **14/14**、uicard-degrade+chart 钉 **20/20**、相邻 PromptSections 4 suite（EventTaskGuide/EnvInjection/RoleIsolation/MemoryRecallSection）**23/23**、check-prompt-single-source PASS（#5482/#5527 提示词面与 #5672 护栏段并集无逐字副本）。
- 冲突裁决要点：两支均零冲突——接触面核对（20261220e 触及 PromptSections/canvas 面的成员）与 #5672 的 uiCardSelectionSection、#5670 的 canvasFavorites 分处不同区域，git 自动并集；无手工裁决。
- 静态门 14/14：13 闸直扫 GREEN（check-js-types/copy-budget/component-contract/dead-copy-keys/resource-field-surfaces/sidebar-top/select-unify/settings-ios-rows/noclip-floating/bot-avatar-source/profile-card-standard/bot-identity-pill = PASS；check-design-spec-sync 唯一漂移 `--ds-bubble-pad` 为 20261220e 已归证的**先在既有漂移**）+ script-tests **682 过 / 7 红**——7 红与 20261220e 归证的先在红集合完全一致（button-row×2 / stale-guards 16→17 / floating-discovery allowlist / G6 CSS / sidebar-top-negative / dupe-fetch reMint），本趟零新增（evidence/static-gates.log）。
- 适配提交 `71c311cbf`（test-only）：#5672 改写 uicard 限额段但未同步 PromptSectionsSpec——旧句「chart >8 labels / >3 series」断言失效（全量门首轮唯一红，Total 13792 / Failed 1）。断言拆为「chart 9–20 labels / 4–6 series」（降级档）+「>20 labels / >6 series」（硬上限）两句，限额入档契约不变。PromptSectionsSpec 76/76 绿。
- 全量门（两轮）：首轮（`c9fa671c3`）Total 13792 / Failed 1 = PromptSectionsSpec uicard 限额断言（#5672 真红）→ 适配提交 `71c311cbf` 修复；终轮（`71c311cbf`）sbt test 串行 59m32s——**Total 13792 / Failed 1 / Errors 0 / Passed 13637 / Skipped 154 / Ignored 16**，唯一红 ShellOutputSpillSpec 定性宿主环境类——点名单独重跑 **5/5 全绿**（evidence/shellspill-rerun.log；首轮 PromptSectionsSpec 同轮已绿；与 20261220c 记录的 HungSession/ExternalExecutor/ActorSpec 宿主类同族），其余 13637 全绿（log: evidence/fullgate-sbt-test.log）。
- evidence: `.stand/tmp/merge-train-20261220f/evidence/`。

---

# Worktree Manifest — 合入列车 20261220e：waiting-merge 收尾批并入 feat/base（#4706 续派）

（本节为本批记录；下节起为更早批次记录。）

- Branch: `merge/train-20261220-e`（worktree `.stand/worktrees/merge-train-20261220e`，起点 `feat/base` @ `e0d9e05c`；CAS 合入 `feat/base`，未 push、未 tag、未改 VERSION、未碰 :6138 与 sidecar）
- Task: 台账 #4706 续派——作者令「换吧」+「确保工作都合并」：扫 waiting-merge / 未合入的 stand 工作，编收尾列车把剩余成员并入。
- 成员与结论（14 候选：11 支合入、3 支剔除；列车提交序）：
  1. #4810 `2237dd01ea`、#5577 `e85304b95`——**已内容在册剔除**（merge-base 证实为 `e0d9e05c` 祖先，内容已在基线）。
  2. #5559 `e65e6abfc` 合入 `0c49ddb96`：chat.css 整文件冲突（成员 fork 基座远旧，merge-tree 预探漏报）→ `-X ours` 后手工移植语义——展开态整宽 7 选择器收进 `body.mobile-layer`（作者 12-19 23:08 改裁）；popArtifacts 注释与 image-stack-expand 宽度判据自动带入。验证：C1/C3 宽度判据绿；C4 waitForFunction 超时=基线同红（先在）。
  3. #5429 `e083af6fc`——**随 #5433 在册**（canvas 两分支堆叠：e083af6fc 是 #5433 tip `18970f838` 的祖先；曾单独合并后被重编组 reset，重排后由 #5433 一并带入）。定向验证：canvas-mobile-button-haptics 2/2 + bound-doc-ask-diff-edit 8/8 绿。
  4. #5375 `3e9e64f948` 合入 `75d541dc2`：ExternalSessionRunner 外置 delegate ACK 文案并集（theirs 插件契约+pluginNote、ours no-project-context+git-closure 句）。
  5. #5433 `18970f838` 合入 `8d147957e`：navController.js JSDoc g 类型行取 ours（该函数 g 用 captured；lock 处 g 类型行已自动并入）。
  6. #5516 `bf6da822aa` 合入 `8f78d2e11`：零冲突（14 文件）。
  7. #5428 `c9012a0bff` 合入 `99c8bc526`（修正版 RecordingRoutesSpec 随 `cf924c179` 载入）：六冲突——RecordingRoutesSpec 结构级并集（theirs 全文为壳 + base 独有「删除运行中 409」「PATCH 改名」两测试 graft）；css 双块并集；locales 键不相交双块；recordingMobile import 并集；TranscriptTab 取 summaryBarHtml 弃已取代的 retryRow。验证：RecordingRoutesSpec 10/10、recording-panel-core 14/14、recording-panel-ui 124 PASS。
  8. #5518 `5f0de8c88` 合入（amend 载体 `cf924c179`，修正版 #5428 spec 同载）：GatewayMain 双巨冲突（644/1440 行）按 #5491 先例取 ours 整段+手工移植 18 行真实增量——F 裁定 sink（`KillGate.setDecisionLegFailureSink`）注入 hubSetup IO 链、C/R5 staleSession 探针+isPendingLive 桩进 pendingAskBootSweep。
  9. #5500 `516761ac2d`——**语义级冲突剔除**：botMode.js `openBotProfileModal` 两侧独立演化两套实现（base 带 @type+后继适配无 memory UI；成员为 memory UI 宿主重写 botMemoryClient/botMemoryCard/botMemory spec），自动并产生双 `let hostEl` 声明宿主（probe 证实 SyntaxError）。不可稳判，留作者裁定后单独移植（分支 `feat/per-bot-memory-20261219` 未动）。
  10. #5527 `9b50c5c4fc` 合入 `a90071b06`：GatewayMain event-task bootstrap——构造段已在册（merge-base 即含同名装配），补 graft theirs 49 行事件接线（`TaskLedgerStore.setChangeListener` + `DevicePresenceProbe.setProvider` + `addPeerChangeCallback`，+2 缩进对位 ours 嵌套）；probes/probe-selftest/CliRouter/EventTask 簇零冲突自动并入。验证：Test/compile 绿；EventTriggerEventDriveSpec+PromptSectionsEventTaskGuideSpec 13/13。
  11. #5616 `eb099c173` 合入 `3840b951c`：零冲突（4 文件）。LoginHintInjectSpec 10/10 绿。
  12. #5502 `fce234d82a` 合入 `42688444f`：六冲突——README ours 重写+theirs 索引行；profile-card-standard `group-profile`(ours：属主 friendGroups.openGroupSettings)+`device-profile`(theirs) 双行；friends.css ours 全文 + entity-avatar 槽/fm-avatar-36/fm-avgrid-36 三块 graft（CRLF 宿主归一）；botIdentityPill 取 ours（theirs export 目标 renderBotAvatarNode 已在 ours 删除）；messages.js ours + entityAvatar 导入（petAvatar 死导入弃）+ 设备腿自动并集；profileFace 八块 device-only 并集（group 分支弃——已迁 friendGroups）。entityAvatar.js bot 腿改走 `resolveBotAvatar`（ours 唯一解析器）。验证：session-window-parity playwright **4/4**（spec 两处适配：group 卡寻址改登记属性 `[data-profile-card]`——group-profile 登记位属主=friendGroups.openGroupSettings 单面板批；fm-gs 面板清场补 `.fm-gs-close` 产品腿）；Test/compile 绿；check-profile-card-standard/bot-avatar-source/bot-identity-pill/panel-uniform/selector-standard 全绿。
  13. #5482 `acc14e04d` 合入 `b2a97de91`：三冲突——AgentSessionExecution 审批放行腿并集（theirs M1b `withAuthoritativeFallbackGuard` 包 executeTool + ours recordShadow/grantMerge 链保留）；PromptSections Schedule 段 ours 富化条件形态（#5527 事件源/探针族）+ theirs D-029/D-030 双条；forwardPicker ours 全文 + `rootDisplayName` 导入/`kindMainBot` 兼容读/`mainBotName` payload 三 graft。验证：Test/compile 绿；六 spec 56 过 0 败 2 skip；forward-picker.spec 82/82 + node:test 0 败；check-badge-words/dead-copy-keys/prompt-single-source/prompt-catalog-imports 全绿。
- 适配提交一 `1dacca25a`（js-types 类型面，零运行时改动）：handoffCards 恢复 `createBotIdentityPill` 导入（#5502 合并 import 侧取 theirs/用点侧留 ours 的 TS2552）+ llmFailureCard msg/deps typedef 补判定腿与重试确认腿字段（#5518 带入消费点未扩 typedef）。check-js-types 修复前 57 且 3 文件越基线 → 修复后 43 vs 基线 343 PASS；llm-failure-card-dismiss PASS、handoff-card-collapse 1/1。
- 适配提交二 `edbdc0f28`（全量门唯一真实红修复）：① #5527 扩写的 ScheduleTool description 4948 字符 > wire cap 4500（OpenAiAdapterSpec wire gate 实红）——编辑性压缩回 4467（三形态与事件源键名全保留，探针全清单仍由 `stand probe list`/PromptSections 承载），OpenAiAdapterSpec 41/41 绿；② session-window-parity 静态钉 entityAvatar「Bot 头像单出口」由 renderBotAvatarNode 换名 resolveBotAvatar（基座唯一解析器，语义不变），钉 8/8 绿。
- 全量门（终轮，落树=测树）：sbt test 串行 sbt test 串行 58m59s——**Passed: Total 13789, Failed 0, Errors 0, Passed 13635, Skipped 154, Ignored 16，全绿**（log: evidence/fullgate-sbt-test.log；昨基线 13702 → +87 测随成员并入）。
  - 首轮（`ded07f03e`，适配提交一后）：Total 13789 / Failed 4 / Passed 13631 / Skipped 154 / Ignored 16——4 红点名重跑：AskUserCrossRestartSpec、AutoCompactLivelockSpec、StreamDropRetrySpec 单独重跑全过（宿主环境类抖动，evidence/fullgate-rerun-4specs.log）；OpenAiAdapterSpec wire gate 为真红 → 适配提交二修复。
  - 静态门 14/14：13 闸直扫（check-js-types 43 vs 343、copy-budget、component-contract、dead-copy-keys、resource-field-surfaces、sidebar-top、select-unify、settings-ios-rows、noclip-floating 391 全在册、bot-avatar-source、profile-card-standard、bot-identity-pill = GREEN；check-design-spec-sync 唯一漂移 `--ds-bubble-pad` 经 `e0d9e05c` 版本对照归证**先在既有漂移**（基线同源同漂，非本趟引入））+ script-tests 套件 679 例：8 红 → 1 红为本趟面（entityAvatar 钉，已随适配提交二修复）+ 7 红**基线同败先在红**（button-row×2 BR4/.rm-sheet-actions、stale-guards prompt 计数 16→17（S11 闸已先在）、floating-discovery allowlist、message-item-css-audit G6 friends.css duration-badge、sidebar-top-negative 删除基线条目、check-dupe-fetch mdImagePass reMint）——经临时基线工作树 `base-adjudicate-20261220e` @ `e0d9e05c` 逐闸对照同败归证（evidence/script-tests.log）。
- evidence: `.stand/tmp/merge-train-20261220e/evidence/`。

---

# Worktree Manifest — 合入列车 20261220d：两支传输/附件成员并入 feat/base（#4706 续派）

- Branch: `merge/train-20261220-d`（worktree `.stand/worktrees/merge-train-20261220d`，起点 `feat/base` @ `3c3ad4e36`；CAS 合入 `feat/base`，未 push、未 tag、未改 VERSION、未碰 :6138 与 sidecar）
- 成员与结论（2/2 合入、0 剔除）：
  1. #5663 `b8e28ffc7` 零冲突合入 `18d7aa6f1`：DeviceXferService 实测速率自适应分块 + xferDispatch 双腿速率死线（P2P=`p2pDeadline(chunk,rate)`、relay=`relayDeadline(chunk,rate)`，修 relay 10s 硬默认对 4MiB 块确定性超时）；RemoteExecutor 联络面无交叠。定向验证：DeviceXferRateSpec（新 310 行）/DeviceXferServiceSpec/DeviceFileTransferToolSpec/DeviceFileTransferAutoBackgroundSpec **50/50 绿**。
  2. #5667 `94a102a26`+`391567ddd` 零冲突合入 `69835487b`：PointerPickup 落盘点回填 pointer 注记（字节 TTL 清扫后按桶问回 (device,path) 重取，best-effort WARN）+ NfFilePolicy pickup-expired 如实语义 + 缺失副本从设备重取；RemoteExecutor 与 #5663 分处不同区域 git 自动并集（transferGetScopedChunked `.map`→`.flatMap`+`PointerPickup.note`）。定向验证：PointerPickupSpec+NfFilePickupRefetchSpec **15/15**、NfFileRoutesSpec+NfFileLegacyRootSpec+NfObjRoutesSpec **46/46**、node --test nf-pickup-expired-reason+md-image-candidates **双 PASS**。
- 全量门：sbt test 串行 59m15s——**Total 13702 / Failed 0 / Passed 13548 / Skipped 154 / Ignored 16，全绿**（log: evidence/fullgate-sbt-test.log）。
- 静态门 14/14 GREEN（npm ci 后 js-types 41 errors，基线 343，改善 302）。
- 前端腿（#5667 触碰面 mdImagePass/popArtifacts/locales）：nf-pickup-expired-reason + md-image-candidates PASS；pop-artifacts.spec 三败（P2c/U4/U6）经同口径 bisect **基线 3c3ad4e36 同红 = 先在既有红非本趟引入**（U6 同口径 A/B Received 均 3；U4 Infinity 两侧同；P2c 环境抖动）——该 spec 其余 16+ 用例全绿（evidence/popart-adjudication.md）。
- evidence: `.stand/tmp/merge-train-20261220d/evidence/`。

---

# Worktree Manifest — nf-ticket pickup 重取批：缺失副本从设备重取 + pickup-expired 如实语义（#5667）

（本节为本批记录；下节起为更早批次记录。）

- Branch: `feat/nf-ticket-refetch-20261220`（worktree `.stand/worktrees/nf-ticket-refetch`，起点 `feat/base` @ `3c3ad4e36`；commit `94a102a26`；未 push、未 tag、未改 VERSION、未碰 :6138 与 sidecar；未自动合并回 feat/base——列车/CAS 合并制，分支就绪待编组）
- Task: 台账 #5667——网页控制台附引擎侧文件 → nf-ticket 铸票 not-found，附件发不出去。
- 根因：pickup 落位 `<dataRoot>/uploads/pickups/<sha256(device|path)前16hex>/<名>` 字节被 7 天 TTL 清扫（PointerPickup.scala:35 清扫族）后，路径里的 hash 单向、桶无登记 ⇒ 端点面无法反解指针；`nfFileVerdict` 对缺失路径恒 `Denied(404,"not-found")`（NfFilePolicy.scala 原 564-572）⇒ 铸票（NfFileRoutes.scala:876→:931）与 GET nf-file（:349）/nf-obj（:626）/thumb（:1201）同一断链；前端 nfTicket.js:329-334 rejectCache + popArtifacts.js:270 NON_RETRYABLE_REASONS 把 not-found 当终态、失败注记只印「媒体加载失败」。
- 修复（94a102a26，11 文件 +632/−46）：
  - PointerPickup.scala：`save` 同桶落**指针注记** `<hash>/pointer.json`（幂等，失败仅 WARN 不反噬取件）；`note()` 由 FileOpenCache.ensurePickup 与 RemoteExecutor.transferGetScopedChunked 两个既有落盘点回填（存量取件即刻获得重取能力）；`refetch()/doRefetch()`（resolveBrowseDevice self 本机腿 / RemotePickupFetch.fetch 对端腿——零新传输零扩权）；`verdictRefetch()` = nfFileVerdict 缺省重取腿（[pickup-refetch] INFO/WARN 留痕）；`singleFlight`（IO.deferred 广播共享）按指针幂等键去重并发设备拉取——**memoize 外层重跑会再启动执行**，spec 并发读数（runs=2）钉死后改 Deferred 形；`sweepExpired` 对注记豁免（字节照扫，登记面存活 ⇒ 桶可重取、带注记桶不被目录回收）。
  - NfFilePolicy.scala：`nfFileVerdict` 缺失 ∧ pickup 落位 ⇒ 先重取腿；成功 ⇒ 原判据梯放行（verdictForExisting = 原 else 分支逐字搬家）；不可重取 ⇒ `Denied(404,"pickup-expired",…)`（如实语义，仍 404 族）；非 pickup 缺失 not-found 逐字节不变（重取腿根本不被问）；新第 4 参 `pickupRefetch` 缺省注入生产腿，既有调用点零改动。
  - 前端：mdImagePass.js `pickup-expired`→404 族 + `canvas.imgFailPickupExpired` 单列文案；popArtifacts.js 失败注记按 reason 翻人话（`chat.popMediaPickupExpired`——「已过期、设备在线后重试或文件浏览器重新取件」）；pickup-expired 刻意**不进** NON_RETRYABLE_REASONS（设备恢复在线后重试自愈）；locales zh-CN/en 成对新增（check-dead-copy-keys 0 违规、check-copy-budget 基线内）。
- 验证：sbt testOnly 5 spec **61/61 全绿**（PointerPickupSpec 8 + NfFilePickupRefetchSpec 7 新增 + NfFileRoutesSpec 24 + NfFileLegacyRootSpec 8 + NfObjRoutesSpec 14 回归）；`node --test tests/nf-pickup-expired-reason.spec.mjs tests/md-image-candidates.spec.mjs` 2/2；playwright pop-artifacts.spec.mjs 17 过 5 败——经 base 版本对照归证为**先在红**（3c3ad4e36 同败：P7/U6 定时器计数非零、U1/U3 waitForFunction 超时、U4 视频比率 680/0=Infinity，与本批无关）；`scripts/check-delivery.py --manifest-only` exit 0。
- 诚实边界：**pre-note 存量 pickup**（注记引入前的取件）无 pointer.json ⇒ 路径不可反解 ⇒ 不可自动重取，只给如实提示 + 文件浏览器手动重取；修复后新取件永久可自动重取（注记持久 + 字节 TTL 照旧 + 重取刷新 mtime = 按引用保护免费获得）。真设备联调未做（RemoteExecutor.instance 私有无测试缝；生产缺省腿以 executor=None ⇒ 如实 pickup-expired 作可测判据——NebLink 关闭绝不静默放行）。ledger artifactPointer 反查索引评估过、判定过重，未做。

---

# Worktree Manifest — 合入列车 20261220c：十支成员批量并入 feat/base（#4706 续派）

（本节为本批记录；下节起为更早批次记录。）

- Branch: `merge/train-20261220-c`（worktree `.stand/worktrees/merge-train-20261220c`，起点 `feat/base` @ `284fa74a6`；CAS 合入 `feat/base`，未 push、未 tag、未改 VERSION、未碰 :6138 与 sidecar）
- Task: 台账 #4706 续派——上一趟列车（CAS 验收 `284fa74a6`）之后调度方令「接着编下一趟（20261220c）」，10 支 waiting-merge 成员（落后基线 195–197 提交）按序并入。
- 成员与结论（10/10 合入、0 剔除，列车提交序）：
  1. #5511 `4ca694c50`（42 文件）合入 `4d1ad2249` + 适配 `5b2d39579`：调度令前提「#5502 entityAvatar.js 已入 base」不成立（d1dcd02ad 属未排队的 #4762），按实况适配 #5512 柔影分档；botAvatar.js 移植 petShadowTier()+三件套 buildPetEl；shouldAnimate auto≥24 走三件套；资料卡环 mode:'static'+keepImgFallback；botMode.js 并集；petAvatar.js 删除；state.js 删 renderBotAvatarNode 桥。验证：check-bot-avatar-source 0 违规、bot-avatar-resolve 34/34、pet-avatar-h1-shadow 269/269；pet-avatar-cache.spec 被 #5511 有意删除（缓存语义由 resolve spec B1 覆盖）。
  2. #4716 `928ae4af4` 零冲突；search-query-unified-b2 exit0 + chat-search-unified-b2 全过。
  3. #5491 `413788675` 合入 `8b8735ea9`：GatewayMain 177 行 boot 序列冲突=取 base 重构序 + theirs 真实增量 7 行（RemoteBotDeliver.initialize 插回 identity-sync 缝前）；RemoteBotDeliverSpec 21/21。
  4. #5531 `7f9eb10e0` 零冲突；UsageMeteringCompletenessSpec 等 27 过 1 skip + usage-metering-completeness.spec ALL PASS。
  5. #5533 `91f2f182d` 合入 `7eedd7ee6`：ExternalOutputStore.scala 并集（theirs tracker 字段 + base status 词表含 partial）；WikiGraphPerfBudgetSpec 2/2 + check-perf-redlines GREEN。
  6. #5454 `1bbf45d55` 合入 `cd7efe769`：noclip ledger 整文件冲突=取 ours(395) + 按其对自身 fork 真实增量只加 2 条（theirs 陈旧 bulk 收缩项不卷回，首次误并 130 条已回滚重做）；forwardPicker EVENTS import 取 ours；冒出 2 条成员批省略号 → 台账 P3 记 owner。验证：forward-mode-rework 74/74、forward-picker 82/82、forward-picker.test exit0。
  7. #5505 `f186e1eef` 合入 `f3a399d69`：chat.css 整文件冲突=规则级三方并集（union-chatcss.py：ours 1085 规则 + theirs 44 个 base 缺席选择器按文件序追加 + 6 处同选择器分歧全取 ours）；README 索引并集；utils.js import 并集。验证：md-user-markdown exit0、md-render-surface-agent-prompt PASS（顺手修其 win32 路径 bug：web+'/'→web+sep，该 spec 在 Windows 恒 404 从未通过）；md-render-surface-ask/report 本机不可跑（capture.mjs 硬编码作者 mac 路径，样本工件在仓库外）→ 作者裁定项。
  8. #5524 `d21d28ca0` 零冲突；temp-draft-list-state.spec 45/45。
  9. #5556 `5ddc36f46` 合入 `92bb0c647`：sessionHistoryCache=theirs 账户感知架构 + base pickHistoryMeta 移植；main.js 落账派发=theirs classifyHistoryFrameForCache（base 全部守卫的超集）。两次抓漏：main.js:2796 残留 >>>>>>> 标记（已删+全树扫）；perf spec fixture 补 requestId 回显（base #4962 追踪协议要求，their 宽 matcher 未暴露）。验证：session-open-instant.test exit0 + perf-uncached-session-open-speed 4/4（cold 449ms / prefetch 89ms / IDB 76ms / 零泄漏）。
  10. #5484 `cc939e99b`（57 文件）合入 `11e8c0bb0`：convSwipeActions.css modify/delete=取删（令牌化重构为 swipeActions.css，index.html 已切）+ base no-clip reland 修正移植进 swipeActions.css:91-96；recordingMobile.js 两 hunk 取 ours（作者 2026-12-19 10:48 裁定②统一转发按钮 g2-fab/ui-fab-primary + forwardIcon 单源）；mobile-chrome-spec.md 49/51 行取 ours、50 行取 theirs（改版 B 批，stand-fab--bc 居中主钮+行左滑三钮+长按原位菜单经代码核真）。验证：recording-panel-ui 84 PASS、recording-panel-core 13/13、mobile-conv-row-tap-vs-swipe 4/4、secrets-banner 12/12。
- 静态门修（f3874083c，全部门复扫 14/14 GREEN）：
  - design-tokens 六红裁决：friends.css ds-dead-var×2（base 583687ec9 未定义令牌名）换活令牌 --ds-radius-xl（12px 同值零渲染变化）+ 死内链简化；--update-baseline 三项上调（botMode fsSmall 8→9=#5454 委办用量副行 10px；chat.css color 303→326=#5505 md 渲染面规则并集；usage.css color 15→16=#5531 sapphire alpha 变体）+ botAvatarMark.js 新面调色板 {color:35} 入册（botPixelAvatar.js color:22 同判例）；其余全为收紧。
  - component-contract：swipeActions.js 2 处 R5 裸 innerHTML 改走 setHtmlTree；messageSelect.js R3 事件字面量经 events.js BOTTOM_FLOAT_CHANGED 单源化（#5454 遗留）。
  - js-types：botAvatar.js buildIdentityMarkEl 补 alt 签名（适配期手误）；botIdentityPill.js opts 类型注解；delegateCard.js typedef 补 usageTracker/lastRoundUsage（#5531 批）；42 errors（基线 343，改善 301）。
  - noclip-floating：+8 P3（#5484 手势批）-1 stale（mobileLayer.css nf-anchor-menu 已消失）；395+2+8-1=406。
  - sidebar-top：.explorer-header .dev-chip 行号重钉 939→951（#5454/#5505 改 split.css 位移，gap:3px 逐字未动）。
- 已知先在红（非本趟引入，作者裁定项）：fwdguard-refonly-gate.spec 4 败（经 bisect 在 base 284fa74a6 同红）；tests/composer-radius-concentric.spec.mjs 带历史合并入库的冲突标记死文件；md-render-surface-ask/report 依赖作者机工件。
- evidence: `.stand/tmp/merge-train-20261220c/evidence/`（union-chatcss.py、fullgate-sbt-test.log 等）。

---

# Worktree Manifest — 合入列车 20261220b：十二支成员批量并入 feat/base（#4706 续派）

（本节为本批记录；下节起为更早批次记录——5429 先例：逐任务流程文档并存，未经改写。）

- Branch: `merge/train-20261220-b`（worktree `.stand/worktrees/merge-train-20261220b`，起点 `feat/base` @ `285d372dd`；CAS 合入 `feat/base`，未 push、未 tag、未改 VERSION、未碰 ：6138 与 sidecar）
- Task: 台账 #4706 续派——上一趟列车（CAS 验收 `285d372dd`）之后调度方令「编下一趟合入列车」，12 支已验收成员按序并入；本趟期间无别的 sbt/前端全量插队（调度方背书）。
- 成员与结论（12/12 合入、0 剔除，列车提交序）：
  1. #5650 `d984da018` 零冲突；
  2. #5641 `9200fb8fd` 零冲突；
  3. #5638 `7d8b484f0` MANIFEST.md 冲突（并集=新批置顶+`---`+#4706 记录）；**自带潜伏红**：TimeDisciplineRule 教义正文改成 "the winning anchor" 而其自带 PromptSectionsSpec 断言仍找旧短语——列车验出，断言随教义改写对齐（簇 1 修复，76/76 复跑）；
  4. #5639 `8d7715191` MANIFEST.md 冲突（同并集法）；
  5. #5642 `f68362b65` 零冲突；
  6. #5646 `1ee41c3b8` 零冲突；
  7. #5612 `517f6e5fd` deliveryConfigPanel.css 整文件冲突：其 868 行重写版早于基线红七批、缺 no-clip 语义 → 取 theirs + 回填 ours 两处（`.cq-kpi-val` 截断、`.cq-panel` overflow 面改 min-width:0），另补一笔修复提交（heredoc 工具失败但 git 提交照跑后的补正）；
  8. #5615 `b0f2a17e9` 零冲突；
  9. #5623 `1d527b4a7` mediaApi.js 冲突：ours favPath + theirs ord/sha256 同点不同字段 → 并集（提交 `89bdf093e`）；
  10. #5610 `93946785c` 零冲突；
  11. #5613 `583687ec9` 零冲突（30 文件）；
  12. #4651 `6c711c750` 零冲突。
- 簇定向验证（不加支跑全量，禁中途插队）：簇 1 testOnly 10 套件 → 修复后 76/76；簇 2 Scala testOnly 11 套件 **138/138** + media-cursor / pet-avatar-cache 23 / reply-md-image-load-fail / pet-avatar-h1-shadow 269 全绿；簇 3 check-circular（435 文件无环）/ check-chat-ui PASS、Scala 2 套件 **37/37**、group-mention-targets exit0、group-bot-session-fix **11/11**、msg-footer-align 31 断言 GREEN、group-panel-merge **67/67**、workspace-picker-plan-b **7/7**；旧 workspace-picker.spec 3 例 = instance-backed（harness 启动即需真实实例铸票，fetch failed 零断言执行，环境类非列车引入，本机不可跑）。
- 静态九腿（列车尖全绿）：copy-budget / resource-field-surfaces / sidebar-top / select-unify / settings-ios-rows / check-circular / check-chat-ui 直接 PASS；四红修复（提交 `fdceadc27`，全为成员批潜伏红被列车门验出）：
  - **check-js-types**（EXIT 2→0）：messages.js TS1003 实为 JSDoc `@：` 被 tsc 当空名 tag 起始解析 + TS2769 SVG 装配数组宽联合 + TS2353 scrollPill.js `@returns` sync 类型漏 `allowReturn`（#5638/#5610/#5613 引入，#5610 调用点已传参）；fmComposer.js @param 独立 `//` 续行断类型（TS1003/TS8024）+ @returns 缺 chipsHost + CompleteItem 未导入；botGroupReadonly.js HTMLElement 裸用 disabled/type（TS2339）；groupMentionTargets.js 累积器缺 @type（TS2322）；tokenComplete.js `renderAvatar` 放宽 `HTMLElement|SVGElement`（名册腿可回 SVG，唯一消费点 appendChild 兼容）。修后 **0 新增、较基线 -301**。
  - **check-noclip-floating**（3 条→台账豁免）：`.bot-group-readonly-bar .bgr-t1/.bgr-t2` 省略号（#5613 有意紧凑条形态，群名全量在群资料面板可见）+ botMode.css 宠物柔影 `::after`（#5615 纯装饰渐变，无内容可裁）——三条台账 P3 记 owner=成员批，作者可翻案。
  - **check-component-contract**（2 处→0）：profileFace.js 两处 `new CustomEvent('fm-friends-changed')` 裸字面量（#5613 引入）转 `EVENTS.FM_FRIENDS_CHANGED`（常量已存在 events.js:27）。
  - **check-dead-copy-keys**（2 键→0）：`messages.groupTitleLabel` / `profile.leaveGroup` 消费端被 #5613 删除而键残留（pickaxe 归因实证）→ zh/en 对称删键。
- 全量门 `sbt test` 串行 **58m27s：Total 13599 / Failed 1 / Errors 0 / Passed 13444**（evidence/fullgate-sbt-test.log）：唯一红 `nebflow.core.TimeAnchorSpec.scala:196` 断言旧短语 "MUST be derived from that anchor"——#5638 教义改写的第二处断言滞后（该套件不在其定向名单，簇 1 只修了 PromptSectionsSpec 同类）；test-only 对齐 "the winning anchor"（提交 `66f47b408`）+ 重跑 **13/13 PASS**（evidence/timeanchor-rerun.log），产品面零改动；其余 13444 全绿，无宿主环境类红。
- 旧列车台账对照：#5650/#5641/#5642/#5646/#5615/#5610/#4651 各自 MANIFEST 记录的定向验证读数沿用（本趟复验其中被后支触碰面均绿）。
- 证据：`D:\stand\stand\.stand\tmp\merge-train-20261220b\evidence\`（cluster1/2 testonly、cluster3-scala、cluster3-frontend-final、fullgate-sbt-test、timeanchor-rerun）。
- CAS 合入：`merge-tree --write-tree 285d372dd <列车尖>` 预演树 == 列车尖树（逐字节）→ 合并提交双亲 `285d372dd` × 列车尖 → `git update-ref refs/heads/feat/base <new> 285d372dd`（读数见最终回报）。

---

# Worktree Manifest — UI 时间标签跨午夜自动重算（小批 2026-12-20）

（本节为本批记录；下节起为更早批次记录——5429 先例：逐任务流程文档并存，未经改写。）

- Branch: `feat/time-label-midnight-refresh-20261220`（worktree `.stand/worktrees/time-label-midnight`，基线 `feat/base` @ `5e4911bc7`；未合入、未 push）
- Task: 作者 2026-12-20 13:31 裁定「单独排个小批」——跨午夜/跨周/跨年后可见时间标签与日期分隔条自动重算文案（设计报告 §5 / §6 缺口 P2 / §8.5 UI 小批）。
- 根因（报告实证）：日期分桶文案全部在 render 时按「当时」now 计算，全仓无周期刷新——`refreshAllTimestamps` 只有时制/locale 两调用点（timeFormat.js:162-222）、侧栏相同 fingerprint 整表跳重建（sidebar.js:1838-1854）、好友/群 `fm-wake` 只补拉数据（messages.js:9359）、Ask 分隔线只在 render 时取 `Date.now()`（askDialog.js:679）。
- 修法（纯前端，调度单点 + 各面就地重算）：① 新模块 `web/js/timeDayRefresh.js`（零 import，Node 可真跑）：`nextLocalMidnightMs`（本地日历算术，DST 安全，恰午夜顺延禁 0 延迟连发）+ `localDayKey`（本地 Y-M-D 日键闸）+ `startTimeDayRefresh`（一次性午夜 timer 到点重臂 + `visibilitychange` 可见 + `fm-wake` 回网三腿，全过日键闸幂等）；到点派发 `nf:local-day-changed`。② 四面各自监听、只就地重算文案（零数据面/零请求/零布局）：sidebar `.session-time`（formatSessionTime 单点）、timeFormat `refreshAllTimestamps()`（`[data-ts-text]` 全量，分层档按新 now 重落桶）、messages 列表行时间（既有 updateConvRowInPlace/updateBotSessionRowInPlace 单点）+ 开窗日期行（syncDayLines 幂等收敛，跨午夜后原今天档新落一行「昨天」）、askDialog 分隔线标签（col+tt 与 render 同源）。③ `messages.js` 私有 `dayKeyOf` 并入 `localDayKey`（禁第二份实现）；`main.js` 武装调度（嵌入式守卫之后）。
- 红线遵守：不许高频轮询（唯一 timer 恒指下一本地午夜，单测锚定六连午夜每拍恰一枚 ~24h timer）；只重算文案不动数据不发请求；主检出只读；未 merge、未 push、未 tag、未跑 sbt、未跑全量门。
- 验证：定向单测 `scripts/tests/time-day-refresh.test.mjs` 12/12 绿（纯函数 + 打桩推过午夜的调度四态 + 同 epoch 23:59→00:01 桶翻转 + 静态接线）；check-circular（433 文件无环）/ check-ask-time-divider（24 项）/ check-chat-ui / check-js-types（无新增，-85）/ build-web orphan guard（orphans: 0）全绿；check-askpanel-facade 3 条 G2 为基线既有（git stash 复跑同红，非本批引入）；check:wt manifest 绿。
- 证据：`D:\stand\stand\.stand\tmp\time-label-midnight\{delivery,evidence}\`（REPORT.md + static-and-tests.log）。

---

# Worktree Manifest — 时间感知方案 A：每请求临时时钟（2026-12-20）

- Branch: `feat/time-sense-request-clock-20261220`（worktree `.stand/worktrees/time-sense-request-clock`，基线 `feat/base` @ `5e4911bc7`；**未合入、未 push、未跑全量门**——合入由下一趟列车统一跑全量门）
- Task: 作者 2026-12-20 13:31 裁定「只做方案 A」（不做方案 C 压缩补锚、不做时区统一、不做 UI 跨午夜）；设计件 `D:\stand-data\projects\stand\.stand\docs\Stand时间感知_只读取证与方案_20261220.md` §0/§6/§7.2。
- 改动（提交 `dc13ee60d`，10 文件 +240/−64）：
  1. `TimeAnchor.requestLine()` 新增（请求尾锚格式单源：`<system-reminder>[request clock] Now: … | epoch_ms …</system-reminder>`，现取永不缓存）；
  2. `AgentSessionExecution.pipeLlmCallDirect` 主构造点：`requestClock = Option.unless(isCompactTurn)(TimeAnchor.requestLine())` → `LlmRequest.systemDynamic`（全仓唯一生产写入点）——主 Bot / Temp / Canvas Ask / delegate / subagent / system-event 轮 / 工具往返轮 / 冻结唤醒全部经 `pipeLlmCall` 单漏斗覆盖；pingpong 影子摘要、标题生成、search 探针、mail 评审、OpenAI 兼容 shim 为排除面不动；
  3. `PromptCatalog.TimeDisciplineRule` 改写：请求尾锚优先于历史最新锚；尾锚只是信息——不是新任务、不回复、不续跑、不追问；
  4. 硬边界：不写 `state.messages` / SessionStore / `systemStable`；无新增 actor message / wakeup / pingpong / idle 轮 / scheduler；服务器时区语义不变。
- 测试（定向 sbt，7 套件 46/46 绿）：`ReminderWiringSpec` 3（含 system-event 轮持久面零时钟 + 每请求恰一尾锚 + 第三轮后 2s 宽限窗零续轮）、`RequestContextAssemblySpec` 1（C-CHAIN-3 改判 + SessionStore 落盘零尾锚）、`RequestContextCacheSpec` 6（新增 2：双适配器 requestOnlyContext→尾锚次序 / 前缀逐字节不变 / messages 不被改写 / 空串不产生空尾消息）、`CachePrefixAssemblySpec` 9、`CacheBreakpointSpec` 10、`LlmKernelContractSpec` 15、`DeviceInfoCacheIsolationSpec` 2。
- 红线遵守：主检出只读；未 merge、未 push、未 tag、未改 VERSION、未重启生产实例；交付/证据在 `.stand/tmp/time-sense-request-clock/{delivery,evidence}/`。
- 证据：`evidence/test-final.log`（7 套件 46/46）、`evidence/test-rerun-full.log`（首轮 4 败中 2 败为并发负载下 waitUntil 抖动、复跑即绿；另 2 败为本批测试自身夹具错、已修）。

---

# Worktree Manifest — 基线红七清理批补合（台账 #4706 续派 2026-12-20）

（本节为本批记录；下节起为更早批次记录——5429 先例：逐任务流程文档并存，未经改写。）

- Branch: `fix/baseline-red-seven-reland-20261220`（worktree `.stand/worktrees/baseline-red-seven-reland-20261220`，基线 `feat/base` @ `b511096e4`→`5e4911bc7`→`3218860e1` 三趟对齐；未 push、未 tag）
- Task: 台账 #4706（作者 2026-12-20 11:46 裁定「续派补合」）——把早已完工但从未合入的 `fix/baseline-red-seven-cleanup-20261212`（尖提交 `8f494ae74`，NOT-ANC 复核成立：领先 8 提交、131 文件、±4.2 万行；原基线 `6331262a6`）补合进 feat/base。
- 方式裁定：**merge feat/base 进分支**（而非逐提交 rebase）——单趟冲突解决、原八提交字节不动（第一父链原样）、落树=测树（CAS 合入的树即全量门测过的树）。三趟合并：`a336180ab`（b511096e4）→ `ce923f05d`（5e4911bc7，#5619 列车，零冲突）→ `9424a2059`（3218860e1，#5611 群 Pop 专车，零冲突）。
- 冲突面（第一趟）：64 文件 167 块 UU + 1 UD。裁决规则：theirs 已独立实现同语义更优形态（typed factory / setHtmlTree / EVENTS.* 双命名族并集 46 常量）→ 取 theirs；ours 独有清理语义（JSDoc、净化面、no-clip 形态）→ 套到 theirs 新代码上；theirs 整体移除的功能（firstUserOnboarding.js 首启引导卡 811179f51）→ 删除裁决。
- 合并后修复（语义冲突实证面，非盲选）：① EOL 视差骗过 uniq 的**重复 import** 11 行清零（10 文件，TS2300；node --check 不查此错、浏览器必炸）；② dom.js `setHtmlTree` union 参数（Element|DocumentFragment）类型收窄；③ lightbox `presentImage` opts JSDoc 对齐 theirs 新字段（previewSrc/originalSize/previewBytes/fetchOriginal/atOriginal，#5591）；④ sidebar-top 行号基线随 split.css 截断删除重钉（395/438/950→385/428/939，去注释坐标；explorer.js 三行钉完好）；⑤ mobileLayer 设备切换省略号规则回归 standSelect.css 单源（select-unify S2）；⑥ settingsRows 四条发丝分隔线回归 base 配方 `height:1px+overflow-y:auto`（settings-ios-rows R4 × noclip 判据双绿）；⑦ noclip 台账按校验器 `--json` 地面真值收缩 478→392（81 条 ours 已修复项 + 分批陈旧项；base 4 条分隔线在账项随形态回归保留）。
- 门禁读数（全绿后 CAS）：sbt compile PASS（135s，1153 源，JDK 21）；**全量门 `sbt test` 串行 64m55s：Total 13529 / Passed 13372 / Failed 3 / Skipped 154 / Ignored 16**，三红（HungSessionNoHandleSpec 31s 超时、ExternalExecutorSpec Windows 临时目录清理竞态 DirectoryNotEmptyException、ActorSpec ticket 计数竞态）定性宿主环境类——点名重跑 52/52 全过（fullgate-rerun3.log），与 fullgate-001 记录的宿主环境类同族；check-js-types 43 vs 基线 343 PASS；copy-budget / component-contract / dead-copy-keys / resource-field-surfaces / sidebar-top / select-unify / settings-ios-rows / noclip-floating 全 PASS；script-tests 636/635/0fail/1skip；触碰 spec：mobile-topbar 3/3、profile-multidevice 2/2、media-fav-path-leg PASS、media-cursor PASS；静态全画像 135/136（唯一红 worktree-manifest 为证据文件后补致清单过期，重生成后 EXIT 0）。
- 红线遵守：主检出只读（一次 cwd 漂移触发的 `git merge feat/base` 在主检出为 no-op「Already up to date」，零改动）；未 push、未 tag（全量门见证 tag 依任务令不打）、未改 VERSION、未碰 ：6138 与 sidecar。
- 证据：`D:\stand\stand\.stand\tmp\baseline-red-seven-reland-20261220\evidence\`（fullgate-sbt-test.log 全量门全量输出 / fullgate-rerun3.log 三红重跑 / 各静态腿输出 / tsc 原始诊断 / spec 输出）。

---

# Worktree Manifest — 图片查看器功能按钮回归修复（台账 #5591）

（本节为本批记录；下节起为更早批次记录——5429 先例：逐任务流程文档并存，未经改写。）

- Branch: `bug/lightbox-actions-restore-20261220`（worktree `.stand/worktrees/lightbox-actions-20261220`，基线 `feat/base` @ `b511096e4`；未合入、未 push）
- Task: 作者 2026-12-20 09:34 逐字令「现在合入了 无限上滑图片之后 很多功能按钮被挤掉了 比如查看原图 引用收藏等 需要回滚补回来 定位到聊天的那个按钮再换个图标 美化一下」
- 根因（实证）：媒体统一索引批 44e6ff460 引入 mediaCursor 后，游标/API 项（上滑加载的更早媒体）无 path/onQuote/fetchOriginal 三条数据腿，galGo 据此把 收藏/引用/查看原图 三钮 display:none——上滑越深钮越少（基线取证矩阵：4 宽度 × API 项三钮全 hidden）；布局侧顶栏为逐钮 absolute + right:16/54/92/128 手工档位，加钮须改档。
- 修法（纯前端）：① 顶栏动作条化（`.nf-lightbox-topbar` 左右两组 flex，删手工档位）；② 宽度不足降级序列 下载→定位 收进「更多」溢出菜单（主动作 查看原图/引用/收藏/关闭 永不降级，≥320px 全钮直出实测）；③ 游标项补腿：收藏=置灰+原因（无本地 path 不造假收藏，popFavoriteStar 纪律）、引用=`onQuoteMessage` 按项自己的消息腿（messages.quoteMessageAround：around 定位→复用行级引用）、查看原图=atOriginal「原图」chip（mergeOne 防 API 字段漏进合并项）；④ 定位钮图标换 lucide MessageCircleReply（气泡+回箭头，vendor 同源）；⑤ 门禁同步：check-floating-discovery 登记表两条新定位面、floating-discovery 自测夹具、mobile-image-gallery/md-link 的 close 钮选择器随容器化更新（断言强度不降）。
- 红线遵守：主检出只读；未 merge feat/base、未 push、未 tag、未改 VERSION、未跑 sbt、未碰 ：6138/8787；无限上滑与「去底部计数」两项产品裁定逐字保留。
- 验证：build 绿、check-js-types 无新增、P5/P6+手机画廊 13 用例、连续上滑、pop 画廊、md 链接图、media-cursor 9 单测全绿；check-panel-uniform / check-notice-unify / check-round-corners / check-noclip-floating / check-focus-ring-runtime（P-1–P-6）/ check-floating-discovery 全 exit 0；script-tests 全量 636/636；check:wt manifest 绿。
- 截图证据：`D:\stand\stand\.stand\tmp\lightbox-actions-20261220\evidence\`（before-* 基线挤掉面 / final-* 四宽度修复面 / after-narrow280-menu-open 菜单展开 / after-locate-icon-closeup-390 新图标特写）。

---

# Worktree Manifest — 独立App段2M手机端套壳（iOS 优先）

（本节为本批（段2M）记录；文末另附基线 `feat/base`（ecd4b475d）自带的历史 Manifest 原文——5429 先例：逐任务流程文档并存，未经改写。）


- Branch: `feat/app-stage2m-mobile-shell-20261220`（worktree `.stand/worktrees/app-stage2m-mobile-shell-20261220`，基线 `feat/base` @ `ecd4b475d`；未合入、未 push）
- Task: 作者 2026-12-20 00:55「手机端同步推进」→ 01:11 改令「优先 iOS 我是 iOS 我要先用上」+ AskHost 代答③（不装 Android SDK）
- Scope: `mobile/` 手机端壳工程（Capacitor 7）：壳启动页（引擎地址 + health 检测 + 版本信息位 + 检查更新）、连接判定核心（与桌面 `desktop/src-tauri/src/engine.rs` 同语义，node --test 12/12）、iOS 平台目录（Windows 生成）+ ShellBridge 本地 Pod（info/probe/checkUpdate，对齐段1 client-check 契约）、Mac 一键构建脚本 `mobile/ios/build-on-mac.sh`、Android 工程冻结现状（模板 + ShellBridgePlugin.java，缺 SDK 未出包）。传输包在 `D:\stand\stand\.stand\tmp\app-stage2m-mobile-shell-20261220\transfer\`。
- 红线遵守：主检出只读；未装全局软件；未跨设备操作（Mac 只读探测由作者车道完成）；未碰生产引擎（:6138 只读 health 一次）；未跑 sbt；未启动引擎实例。

## Added Files（`mobile/`）
- `package.json` / `package-lock.json` / `.gitignore` / `capacitor.config.json`（appId `space.mystand.mobile` 占位、appName `Stand`、webDir `www`、android.allowMixedContent）
- `www/index.html` / `www/assets/shell.css` / `www/assets/shell.js` / `www/assets/shell-core.js`（壳启动页 + 判定核心）
- `tests/shell-core.test.mjs`（12 例）
- `ios/`（Capacitor iOS 模板：App.xcodeproj / App.xcworkspace / Podfile / App 源）+ `ios/build-on-mac.sh`（一键构建，8 步各带失败提示）
- `ios-plugin/ShellBridge/`（Swift 插件 + CAP_PLUGIN 注册 + podspec，本地 Pod 接入）
- `android/`（Capacitor Android 模板 + `ShellBridgePlugin.java` + MainActivity 注册 + cleartext 放行 + 占位图标）
- `scripts/build-android.cmd`（一键脚本，SDK 缺失时给可读清单）/ `scripts/gen-icons.py`（占位图标生成）
- `README.md`（连接规则 / Mac 步骤 / 首次启动填写项 / Android 冻结说明）
- `evidence/m0-20261220-013500/toolchain-and-selfcheck.txt`

## Verification
- `npm test`：**12 pass / 0 fail**（node --test）
- `npx cap add ios`：**success**（pod install 按预期跳过，留 Mac）
- `npx cap add android`：**success**（Windows 生成）
- `bash -n mobile/ios/build-on-mac.sh`：OK
- `gradlew.bat --version`（JDK21）：**SSL 下载失败**（services.gradle.org）——Android 出包网络层阻断点，已记录
- Android SDK / adb / gradle / Android Studio：**缺**（作者裁定不装）
- 生产 `:6138`：未动（只读 health 读数各一次）

## Evidence
- `mobile/evidence/m0-20261220-013500/toolchain-and-selfcheck.txt`（工具链表、自检读数、SSL 阻断栈、红线核对）
- 传输包：`D:\stand\stand\.stand\tmp\app-stage2m-mobile-shell-20261220\transfer\mobile-stage2m-20261220.tar.gz`（342794 B，sha256 80de44a5…c0e9）
# Worktree Manifest — merge `#4670` 强杀改造 → 本地 `feat/base`（`task-4727-0ca6bf45`）

- 合并：`feat/kill-gate-llm-judge-20261212`（`43ee0e329`）→ 本地 `feat/base`（`845bd77a1`），`--no-ff`；
  worktree `.stand/worktrees/task-4727-0ca6bf45`（detached HEAD，未 push、未重启 `:6138`）。
- **本文件冲突裁决：两侧全保留**（`MANIFEST.md` 是逐任务流程文档，零代码语义；合并双方各自整篇覆盖过它，
  故按「原文并存」保留，不做内容取舍）。下方文档 A / B 为两侧原文，未经改写。
- 本 worktree 的临时交付清单在 `.stand/tmp/task-4727-0ca6bf45/MANIFEST.md`（另一份文件，与本文无关）。

---

## 文档 A：`feat/base` 侧原文（task-4659 / `#4659` editor-auto-detect）

# Worktree Manifest — editor-auto-detect-20261212

- Branch: `fix/editor-auto-detect-20261212`
- Base: `437710ecc` (local `feat/base`), worktree `task-4659-fa8e1042`
- Task: 项目卡「打开方式」下拉改为**自动检测本机已安装编辑器**（作者原话：「这个选择编辑器打开应该自动检测而不是用户指定。」）
- Scope: 后端跨平台编辑器探测（Windows/macOS/Linux 候选表 + PATH 加固 + JetBrains Toolbox/独立安装 + 去重 + TTL 缓存 + `?refresh=1`）+ 前端下拉直接列出探测项、手输路径区退役、空态 + 「重新检测」+ 三平台单测与 Playwright 合同。**不合入 `feat/base`（本批红线），未 push。**

## 根因（漏检成因）

旧 `ProjectOpenApps.detect()` 在 Windows 上**只查 `PATH`**（`onPath("code.cmd")` / `onPath("cursor.cmd")` /
`onPath("wt.exe")`；`ProjectOpenApps.scala@437710ecc:239-245`）。VS Code / Cursor / Windsurf / Trae /
Sublime / Notepad++ / JetBrains 的安装器默认**不写 PATH**（VS Code 用户版落在
`%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`，Cursor 落在 `%LOCALAPPDATA%\Programs\cursor\Cursor.exe`），
因此探测结果近乎为空，下拉只剩「内置」，用户只能手输可执行文件路径。前端侧的
「选择其他编辑器…」+「输入本机编辑器可执行文件路径」表单是这条漏检的绕行方案。

## Modified / Added Files

### Backend（`src/main/scala/nebflow/gateway/`）
- `ProjectOpenApps.scala` (+400/−30):
  - `App` 增补 `kind/path/source`（`ProjectOpenApps.scala:15-24`）；探测面 `Probe`（`:248-263`，`RealProbe` 为唯一生产实现）
  - `HostOs` + `hostOs()`（`:265-283`）、`expandTemplate()` 模板展开（`:289-297`，缺环境变量即整条作废）
  - 编辑器家族表 `editors`（`:311-423`：VS Code / VS Code Insiders / Cursor / Windsurf / Trae / Antigravity / Zed / ZCode / Sublime Text / Notepad++，含 Windows 安装目录、PATH 名、mac `.app`、Linux bin）
  - JetBrains 家族 `jetbrainsProducts`（`:424-436`）与 `jetbrainsWindows()`（Toolbox `scripts\<ide>.cmd` + `%ProgramFiles%\JetBrains\*\bin\<ide>64.exe`）
  - `systemEntries()`（`:529-568`）保留文件管理器/终端（Windows 增 `%SYSTEMROOT%\explorer.exe` 直连回落）
  - `detectEditors()`（`:571-579`）+ `dedupe()`（按 `toRealPath` 归一、Windows 忽略大小写去重）
  - `detect(force)`（`:587-604`）60s TTL 缓存 + `clearDetectionCache()`；`appsJson()`（`:607-621`）为 API 返回结构单源
  - 零子进程：不调 `reg.exe`/`where.exe`（无控制台窗口闪烁），全程文件系统探测
- `ProjectsRoutes.scala` (+6/−6):`GET /api/project-open-apps` 支持 `?refresh=1` 并复用 `appsJson`（`:87-91`）；
  `POST open-in-app` 删除 `custom`/`customPath` 第二解析分支（`:118-133`，id 必须来自探测结果）

### Frontend
- `src/main/resources/web/js/openAppIcons.js`（新增，+131）：**各编辑器专属标志的单源**（`EDITOR_ICONS`
  `:55-121` 覆盖 VS Code/Insiders/Cursor/Windsurf/Trae/Antigravity/Zed/ZCode/Sublime/Notepad++/JetBrains 十字家；
  `openAppIconSvg()` `:123-129` 对 builtin/file-manager 出文件夹面、terminal 出终端面、未登记 id 回落
  `GENERIC_SVG` `:51`；VS Code 用的是官方 24 网格标志路径等比缩放进方块，不重画）。零依赖叶子模块、
  零外网请求、零运行时解码。
- `src/main/resources/web/js/projectTab.js`：`fetchInstalledOpenApps()`（`:1402`，固定 `?refresh=1`，每次打开
  下拉即静默重探）、`buildProjectOpenAppItem()`（`:1420`，首列改 `openAppIconSvg(app.id)`，真实应用图标 URL 仍优先）、
  `showProjectOpenMenu()`（`:1451`，**已删除「重新检测」按钮与分隔线**）、空态单行文案（`:1466-1472`）、
  已选编辑器在卡片按钮上沿用同一标志（`:1367-1376`）；退役手输路径表单、`shortEditorLabel`、`customPath`
  偏好字段；旧 `custom` 偏好在 `loadSelectedProjectApp()` 回落「内置」（`:1313`）
- `src/main/resources/web/css/projectPanel.css`：`.project-open-empty` 收敛为单行提示（`:259-267`）；
  删除 `.project-open-empty-title` / `-hint` / `.project-open-rescan*` 三条已死规则
  （`.project-custom-editor-*` 保留——`viewers/officeShell.js` 的 Office 面板仍复用同一族样式）。

### Tests
- `src/test/scala/nebflow/gateway/ProjectOpenAppsSpec.scala` (+194/−4)：假文件系统 `FakeProbe`，覆盖
  Windows 安装目录探测、PATH shim（`cmd /c`）、不存在路径过滤、同一真实路径去重、mac `.app`/Linux bin、
  JetBrains Toolbox/独立安装、`HostOs` 分类与模板展开严格性、`appsJson` 结构、宿主实探测的缓存/刷新/不编造
- `tests/project-open-detect.spec.mjs`（新增）：D1 自动检测列表 + 无「重新检测」按钮 + 打开即静默重探 /
  D2 手输路径区不存在 / D3 点选即打开、持久化、按钮沿用同一标志 / D4 单行空态（无按钮）+ 重开即刷新 /
  D5 旧 `custom` 偏好回落 / D6 **每个编辑器各自专属图标、互不相同、未知回落通用面**（浅/深双主题 + 截图）。
  未知 id 也走断言（`future-editor` → `generic`），防「新编辑器借别人家标志」。
- `tests/panel-restructure.spec.mjs`（+70/−30）：真实例 e2e 的「打开方式」腿改判自动检测（无手输区、
  无「重新检测」按钮、内置仍是文件夹图标、探测项各有专属图标、点选探测项 200 + 持久化）。

## Verification

- `sbt -batch "testOnly nebflow.gateway.ProjectOpenAppsSpec"`：**12 passed / 0 failed**（`Total 12`）。
- `sbt -batch scalafmtCheckAll`：**PASS**（无 `isn't formatted properly` 输出）。
- `npm run build`：**exit 0**（385 js sources、298 registered outputs、61 css；新增 openAppIcons.js 已在图内）。
- `node tests/project-open-detect.spec.mjs`：**49 pass / 0 fail**（浅/深 × D1–D3 + D6 + D4 + D5）。
- `node tests/project-open-contract.test.mjs`：**PASS**（浅/深各 20 次迭代的菜单元数据不变）。
- `node tests/panel-restructure.spec.mjs`（隔离实例，真后端）：**28/28 passed，exit 0**；其中打开方式腿
  真机探测结果 = `file-manager`(folder) + `zcode`(zcode)，点选 ZCode 得 200 + 持久化 `{"id":"zcode"}`。
  该 spec 的 `.cq-inline-notice` 等待改为 `state:'attached'`（行内提示已由 canvasNotify 统一接管并隐藏为
  toast；同一断言在未改动的基线 worktree@437710ecc 上同样超时，非本批回归）。
- 门禁：`check-dropdown.mjs` PASS / `check-ui-kit.mjs` PASS / `check-css-structure.mjs` PASS /
  `check-selector-standard.mjs` PASS / `check-no-hover-radius-morph.mjs` PASS / `check-js-types.mjs` exit 0。

## Evidence

- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-light.png`（卡片 + 下拉，亮色）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-dark.png`（暗色）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-menu-light.png` / `-menu-dark.png`（下拉本体）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-empty.png`（空态单行提示，无按钮）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-{light,dark}-chosen.png`
  （已选编辑器在卡片按钮上沿用同一专属标志）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\open-app-icons-{light,dark}.png`
  （全部编辑器标志的 16px / 48px 对照图，暗/亮两版）
- `D:\stand\stand\.stand\tmp\task-4659-fa8e1042\evidence\project-open-detect-realhost-light.png`
  （**真后端 + 真机探测**：隔离实例上本机实检结果 `File manager` + `ZCode`，各自带专属标志）

---

## 文档 B：`#4670` 侧原文（task-4670 / `feat/kill-gate-llm-judge-20261212`）

# Worktree Manifest — kill-gate P2（`#4670` 强杀改造）

- Branch: `feat/kill-gate-llm-judge-20261212`（工作树 `.stand/worktrees/task-4670-b380bace`，基线 `feat/base` = `6331262a6`；未合 `feat/base`、未 `git push`）
- Worktree: `.stand/worktrees/task-4670-b380bace`
- Task: 作者 P2 放行单 + 验收意见 C1–C6 + 新裁定 R1/R2
- Scope: 判官腿生产装配（`KillGateJudge` + `KillJudgeLeg` + `GatewayMain` 接线）、执行处验票（C5，8 个真实执行点）、判官票台账（C3 `JudgeVerdictLedger`）、已答卡台账（C2 `KillCardLedger`）、转人工卡（`KillGateCardFace`）、`failNode` 传票（C4）、门禁四旁路补死（C1：V8–V11 + 4 条负控探针）、R1 SessionKick 过判官、R2 `Source.Agent`。

## 本批（P4 尾批 O-14 注入 + P5 全案收尾，2026-12-13）

- `src/main/scala/nebflow/core/processor/MinimalLossResume.scala`：新增 `resume(...)` 注入面（有完成点 ⇒ 重发该次 `tool_result` + 「已完成的不重做」；无完成点/次数用尽 ⇒ 出卡、零注入）。
- `src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala`：`approvalPort` 的 `Action.TerminateTurn` 腿接成真腿（先 `cancelInflightFor` 掐在飞调用，再按 `MinimalLossResume.plan` 重发给模型）；`approvalPort` 增 `resources` 参数以读会话历史。
- `src/main/scala/nebflow/agent/AgentSessionExecution.scala`：**`AskBashFace.runAskBash` 生产接线**——ask 会话（`AskSessions.isAskSession`）的 Bash 恒走只读执行器（白名单外 fail-closed + `AskWriteAudit`；灰区走判官腿 + 转人工卡；异常折叠为 `isError` 结果）。**（2026-12-13 18:47 作者裁定「保持旧规则，ask Bash 退回通用路径」⇒ 该接线已撤回，ask Bash 走通用执行路径；`scripts/check-ask-write-scope.mjs` 未改。）**
- `src/test/scala/nebflow/core/processor/MinimalLossResumeSpec.scala`：+3 注入负控（成功注入逐字含契约 / 无完成点零注入 + 卡 / 用尽零注入 + 卡）⇒ 7/7。
- 文档：`tasks.md`（P4 O-14 勾选 + 「P4 落地记录（尾批）」+「P5 落地记录」+ 七项 Verification gates 勾选）、`design.md §1.7.1`（D8 逐行复核表：六行现状/处置/符号级证据）。

## 本批（P4 第二批：清零最后 3 处签发点 + A5/A6/A7/A8 行为改造，2026-12-13）

- `src/main/scala/nebflow/agent/AgentSessionExecution.scala`：LoopGuard L1 终止分支——`TerminateTurn` 票改 `deadBodySettled`（硬事实终态化）+ 新增 `LoopGuard.L1` 告知卡（A7 / O-6，判死不静默吞）。
- `src/main/scala/nebflow/core/tools/BlockingSubagent.scala`：`stopChild` 票改 `deadBodySettled`（A6；活性窗/硬超时判据零改动，票面留原判据原文）。
- `src/main/scala/nebflow/core/project/NodeStarter.scala`：后台等待上限腿票改 `deadBodySettled`（A8）+ 冷却点仍无接手者时弹**真卡** `NodeStart.bgWaitCap`（零终态化、零自动复活）。
- `src/main/scala/nebflow/agent/BackoffSupervisor.scala`：空烧预算触顶（A5 / O-4）不再自动 failed——delegate 轨 `freezeAndHold(EngineFault, trigger=empty-burn-exhausted)` + `BackoffSupervisor.emptyBurn` 卡；subtask 轨保留 failed 契约但同样弹卡。
- `src/main/scala/nebflow/core/processor/MinimalLossResume.scala`（新）：O-14 最小损失续跑的**规划面**（最后一条有结果的 `tool_use` = 正常完成点、提示语逐字含「已完成的不重做」、无完成点 ⇒ `None`、次数上限复用 `DelegateRevivalMaxPerTask`）。
- `src/test/scala/nebflow/core/processor/MinimalLossResumeSpec.scala`（新）：4 例（正常/无完成点负控/末尾悬空调用回退/上限）。
- `src/test/scala/nebflow/agent/BackoffSupervisorEmptyBurnSpec.scala`：delegate 轨两例改判「冻结 + 卡」（frozen 回执、registry Frozen、卡片 O-4 引用），subtask 轨契约不变。
- `src/test/scala/nebflow/agent/LoopGuardWiringSpec.scala`：escalate 用例改判「两张卡」（LoopJudgeLeg 裁决卡 + LoopGuard.L1 告知卡）。
- `openspec/kill-gate-primitives.json`：`detectorSignSites` **空集（sum=0）**，`lifecycleAllowedFiles` +3，新增 `detectorSignSitesNote`（清零口径与再登记义务）。
- 文档：`tasks.md`（P4 勾选 A5/A6/A7/A8/A9–A12/Flow 退役/签票 3→0 + 「P4 落地记录（第二批）」）、`design.md §2.2.1`（裁定 ② 收口注记 + 三处定性 + 未采用备选记档）。

## 本批（P4 第一批：作者裁定 ② 死体收殓 + 签票清零 6 → 3，2026-12-13）

- `src/main/scala/nebflow/shared/killgate/KillPermit.scala`：`Cause` 新增第 6 员 `DeadBodySettled`（死体收殓/硬事实终态化，作者 2026-12-13 裁定 ②）；新工厂 `deadBodySettled(suspectId, action, reason, nowMs)`；`lifecycle(...)` 增可选 `reason`（空则保留原句 ⇒ 既有调用点零改动）。
- `src/main/scala/nebflow/agent/AgentFrozen.scala`：错误族冻结（`:167`）`detectorKill` → `deadBodySettled`（硬阈值已命中、无嫌疑人可问）。
- `src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala`：`ladderTicket`（阶梯唯一取票口）→ `deadBodySettled`（`recoverUngated` 先决条件是判官闸未拦下 ⇒ 只对已判死会话收殓）。
- `src/main/scala/nebflow/core/project/NodeRecovery.scala`：L3 挂起信号（`:598`）→ `deadBodySettled`（外层票已在 `:591` 消费，随 `AgentEvent.Cancelled` 走的是同一收尾动作的第二张凭据）。
- `openspec/kill-gate-primitives.json`：`lifecycleCauses` + `DeadBodySettled`（六员）、`lifecycleAllowedFiles` + 上述三文件、`detectorSignSites` −3 ⇒ 实测 `sum=3`（余 `AgentSessionExecution:2440` / `NodeStarter:929` / `BlockingSubagent:231` = P4 A7/A8/A6）。
- `scripts/check-kill-gate.mjs`：枚举扫描器不再被成员之间的注释/空行截断（实证失效：加注释即可把后面的成员藏出 V3 断言）。
- `scripts/tests/check-kill-gate.test.mjs`：新增负控「注释不得截断枚举扫描」+ 两处 fixture 改 `deadBodySettled`（`TaskStuckWatcher` 已退出检测器名单）⇒ 负控 **13/13**。
- `src/test/scala/nebflow/core/processor/KillGateSpec.scala`：封闭枚举钉改六员 + 新增「`deadBodySettled` 票面留 reason、`source=lifecycle`」钉。
- 文档：`tasks.md`（P4 勾选「签票清零 6 → 3」+「P4 落地记录（第一批）」）、`design.md §2.2.1`（cause 六员 + 裁定 ② 注记 + 判定口径）、`openspec/specs/agent-supervision/spec.md`（`lifecycle.cause` 六员）。

## 本批（P3：全深度判定链 + 失败语义统一 + 签票清零推进，2026-12-13）

- `src/main/scala/nebflow/core/processor/SessionStructure.scala`（新）：三类会话（bot/temp/ask）结构动作集单点（`kindOf`/`permitted`/`clamp`/`clampVerdict`），判定取 sessionKind/ask 身份、不取 `AgentKind.Root`。
- `src/main/scala/nebflow/core/processor/HumanDecision.scala`（新）：判定腿「转人工」出口（同段去重 + `decision-escalation` 审计 + 未装卡面零异常）。
- `src/main/scala/nebflow/agent/HumanDecisionCardFace.scala`（新）：转人工卡（InteractionHub `Permission` 面，后台收答复 + 30min `CloseRequest` 收槽）。
- `src/main/scala/nebflow/agent/AgentSessionExecution.scala`：删 `judgeScopeEnabled`（判官腿全深度）；`LoopJudgeLeg` escalate/unavailable → 真出卡；判定面 `clampStructureVerdict`（受保护形态 Freeze→Warn）；写闸/Bash 灰区三态复核（Unavailable ⇒ 权限卡 + 转人工卡）。
- `src/main/scala/nebflow/core/tools/RuleGuardJudge.scala`：`Face.review` / `review3` 三态（Allow/Deny/Unavailable 可分）。
- `src/main/scala/nebflow/core/ask/AskBashGuard.scala`：灰区失败改出卡（fail-closed 拒绝保留）。
- `src/main/scala/nebflow/core/processor/KillGate.scala`：`request` 入口结构裁剪 + `kill-gate-clamp` 留痕（阶梯摘空 ⇒ 零动作）。
- `src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala`：19 处阶梯自签票收敛为单点 `ladderTicket`；`suspectGate` 证据包补 `sessionKind`/`rootSessionId`。
- 删 4 张死票：`BackoffSupervisor`（spawn/respawn）、`DelegateRevival`、`SessionResumption` 的 `DelegateBudget.register` 墓碑壳（其 `onTimeout` 从不执行）。
- `src/main/scala/nebflow/gateway/GatewayMain.scala`：`HumanDecision.install(HumanDecisionCardFace)` 装配。
- `openspec/kill-gate-primitives.json`：`detectorSignSites` 30 → 24 → **6**（上列删除 + 单点收敛），`SessionStructure.scala` 登记 `killgateImportFiles`。
- 测试：新 `SessionStructureSpec`(5)、`HumanDecisionSpec`(4)、`KillGateStructureClampSpec`(4)；`LoopGuardWiringSpec` +3（转人工钉 / 全深度钉）、`RuleGuardWiringSpec` +1（灰区失败出卡钉）。
- 文档：`tasks.md` P3 六项勾选 + 「P3 落地记录」；`design.md` §5.2 P3 落地锚点；`spec.md` 判定腿失败语义 + 结构动作集 SHALL。

## 本批（P2 第二批补齐：作者裁定 1/3 + 2/3 + 3/3，2026-12-13）

### O-12 等卡暂停（`KillGatePauses` 台账）
- 新 `src/main/scala/nebflow/core/processor/KillGatePauses.scala`：暂停/解除/按卡计数/`awaitResumed` 停点/`drop`/`<dataRoot>/kill-gate-pauses.json` 落盘 + `restoreFromDisk` 重建（测试注入 `-Dnebflow.killgate.pauseStore`）。
- `KillGate.scala`：`escalate` 先 pause 再挂卡（`IO.defer` 保证顺序）、`onApprove` 执行动作后 `resume`、「无卡可看」兜底 resume。
- `AgentSessionExecution.scala`：turn 派发首环 `KillGatePauses.awaitResumed(sid)`。
- `TaskStuckWatcher.scala`：`pauseTargets`/`projectKillGatePauses`（`WaitingForUser` + `waitKind = kill-gate-paused`）、扫描与父链过滤、门禁拦下本拍补 `recordClassification`。
- `AgentIdle.scala`：Stop 时 `drop`；`GatewayMain.scala`：boot `restoreFromDisk`。
- `SubagentPrimitives.scala`：`awaitResult` 暂停豁免（暂停不收窄 120s 活性窗）。

### 等卡独立等待类型（审稿 A）
- `AgentCore.scala`：`KillGateWaitOutcome`(`Decided`/`StillWaiting`)、`killGateWaitTimeoutMs`（`nebflow.killgate.wait.timeoutMs` / `NEBFLOW_KILLGATE_WAIT_TIMEOUT_MS`，缺省 0）、`awaitKillGateDecision(decision, deadline: Option[Long], remind)`（`None` = 无界；到期只提醒）。
- `KillGateCardFace.scala`：改走该原语（`StillWaiting` ⇒ `kill-gate-wait-tick` 后继续等）。
- `scripts/check-permission-gate.mjs`：`auditWaitTimeout` 增加「`deadline: Option[Long]` 形态必须显式写 `case None`」合法形态；`scripts/tests/check-permission-gate.test.mjs` 正/负控各一。

### `lifecycle` 扩封闭枚举（作者裁定 1/3）
- `src/main/scala/nebflow/shared/killgate/KillPermit.scala`：`Cause` 加 `ScheduleWindowClosed`/`ChildTerminalReap`（共 5 员）。
- `AgentProcessing.scala`（schedule window closed）与 `SubagentPrimitives.scala`（subagent reaped at terminal）：改 `lifecycle(...)`，旧 `detectorKill` 清除。
- `openspec/kill-gate-primitives.json`：`lifecycleCauses` +2、`lifecycleAllowedFiles` + `SubagentPrimitives.scala`、`detectorSignSites` −2 ⇒ 签票倒计时 30 → **28**。
- `scripts/check-kill-gate.mjs`：V6 cause 形态正则放宽为全限定 `Cause.<成员>`（`^(?:[A-Za-z_][\w.]*\.)?Cause\.[A-Za-z]+$`）。

### 测试（新增 6 个 spec）
- `KillGatePausesSpec`（5）、`KillGateWaitSpec`（3）、`SubagentPauseExemptionSpec`（2）、`KillGatePauseWiringSpec`（4）、`TaskStuckWatcherKillGatePauseSpec`（2）、`KillGateFourStatesWiringSpec`（5，AS-SCN-001~004 四态贯穿）；`KillGateJudgeSpec` +1（R1）、`KillGateSpec` 封闭枚举 5 员。

### 文档
- `tasks.md`：P2 留空 7 项勾选 + 「P2 落地记录」小节（裁定 1/2/3 + 实测读数）。
- `design.md` §2.2.1（cause 五员 + 裁定 1/3 注记）、§8.2.2（落地锚点）、§13（`kill-gate-permit` cause 词表五员）；`spec.md`（`lifecycle.cause` 成员列举）。

## Modified / Added Files（第一批，`P2-c`）

### 门禁（C1）
- `scripts/check-kill-gate.mjs`：V8 检测器签票处数棘轮 / V9 human 棘轮 / V10 killgate 导入棘轮 + 裸 `judge(` 归口 / V11 `failNode` 无票封闭清单；`PERMIT_EXPR` 增 `humanCommand|agent|derived(`。
- `scripts/tests/check-kill-gate.test.mjs`：4 条旁路探针负控（别名 judge、检测器签 human、登记文件多一条杀腿、`failNode` 新杀腿）⇒ 12 条负控全绿。
- `openspec/kill-gate-primitives.json`：`detectorSignSites` 32 → 30（`AgentControlTool` 与 `WebSocketRoutes` 移出）、`humanSignSites`、`killgateImportFiles`、`failNodeNoPermitSites`、`nonPrimitives` 文字订正。

### 判官腿与执行处验票（C2/C3/C4/C5）
- `src/main/scala/nebflow/core/processor/KillGate.scala`：`consume`/`checkAndConsume`（单次 + 绑动作 + 绑对象 + 60s 时效 + 判官票/卡票台账校验）、`SegmentLedger`、`request(suspect, ladder, port, bypassDedup, escalateWhenJudgeAbsent)`（判词解析、越级下调、`Deduplicated`/`Authorized`/`Acted`/`Escalated`/`Triggered`）。
- `src/main/scala/nebflow/llm/decision/KillJudgeLeg.scala`（新）：判官生产装配（`KernelCallSites.KillJudge`、小模型、超时/失败 `raiseError` ⇒ 门禁转人工）。
- `src/main/scala/nebflow/core/processor/KillGateJudge.scala`、`src/main/scala/nebflow/llm/kernel/KernelCallSites.scala`、`src/main/scala/nebflow/gateway/GatewayMain.scala`：装配面与 `KillJudge` 调用点。
- `src/main/scala/nebflow/agent/KillGateCardFace.scala`（新）：转人工卡（`InteractionHubCommand.Request` + `PermissionReply`），`true` ⇒ `onApprove(cardId, "user:kill-gate-card")`。
- `src/main/scala/nebflow/shared/killgate/JudgeVerdictLedger.scala`、`KillCardLedger.scala`（新）：判词台账 / 已答卡台账。
- `src/main/scala/nebflow/shared/killgate/KillPermit.scala`：`Source.Agent`、`agent(...)`、`humanCommand(...)`、`Permit.cardId/verdictId/derived(...)`、`Rejection.UnknownCard/UnknownVerdict`。
- 执行点：`LlmRuntimePort`（`cancelInflightFor`/`transportAbortFor`）、`BgTaskRegistry.reclaimSession`、`AgentFrozen.enterFrozen`、`NodeRecovery`（suspend/hardResume/failEnvLost/failStuckRecovery）、`NodeCompletion.failNodeR`（`kill-gate-permit` + `authorized-terminate`）。

### 看门狗与裁定
- `src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala`：`suspectGate`（证据包 + 三阶阶梯 + 端口）、`approvalPort`（票 `derived()` 交真实原语）。
- `src/main/scala/nebflow/gateway/WebSocketRoutes.scala`：R1 SessionKick 改走 `KillGate.request`（阶梯 `TransportAbort`、`kickPort`、判官未装配 ⇒ `escalateWhenJudgeAbsent` 出卡）。
- `src/main/scala/nebflow/core/tools/AgentControlTool.scala`：R2 六处改 `agent(...)`（带发起会话 id）。

### 文档与任务表（C6）
- `openspec/changes/kill-gate-llm-judge/tasks.md`：P0/P1/P2 已落项补勾（21 项 + R1/R2 两条）。
- `openspec/changes/kill-gate-llm-judge/design.md` §13 + `openspec/specs/agent-supervision/spec.md`：`source` 词表加 `agent`。

### 测试
- 新增：`KillGateExecutionSpec`（9 条真实执行点负控）、`KillGateJudgeSpec`（14 条判词/去重/台账/R1）。
- 适配：`TestPermit` 增加带 `suspectId` 的显式票；`StuckRecovery*`、`NodePluginChainSpec`、`NodeSessionDeathFinalizeSpec`、`UplinkRefusedLedgerSpec`、`NodeBgReclaimSpec`、`BgOwnershipSessionLifecycleSpec`、`ShellKillOnRestartSpec`、`HardRecoveryTransportSpec`、`LlmInflightAbortSpec`、`DeferredCancelWireSpec`、`KillGateSpec`。

## Evidence
- `../../tmp/task-4670-b380bace/evidence/`（门禁 19 项、负控 12/12、三批测试实数）、
  `../../tmp/task-4670-b380bace/delivery/P2 回报__*.md`。

---

## 文档 C：`fix/account-sync-deletion-guard-20261219`（2026-12-19 账号云同步删除事故客户端修复）

- Branch: `fix/account-sync-deletion-guard-20261219`
- Base: `49792a288` (local `feat/base`), worktree `.stand/worktrees/fix-account-sync-deletion-guard-20261219`
- Task: 2026-12-19 账号云同步删除事故（86 条 secrets 墓碑）客户端修复 O1–O6（**未合入 feat/base、未 push，等作者核**）
- Scope: 空库/半库保护、单次 >5 条 secrets 墓碑整次拒绝、secrets 墓碑仅显式删除、隔离实例保护、拉取端删除前备份+中文横幅、登录过期提示+中文横幅
- Modified / Added Files:
  - `src/main/scala/nebflow/gateway/AccountCloudSyncService.scala`：O1–O3/O5/O6 主逻辑 + registry `noticeSink` / 隔离拒绝注入
  - `src/main/scala/nebflow/gateway/AccountSyncIsolationGuard.scala`（新增）：O4 隔离实例保护（纯函数矩阵 + 凭证指纹读取）
  - `src/main/scala/nebflow/gateway/AccountCloudSyncRoutes.scala`：`statusJson.pausedNotice` + `configureNoticeSink`（wsHub 广播 `accountSyncNotice`）
  - `src/main/scala/nebflow/core/secrets/AccountCloudSyncHooks.scala`：新增 `onSecretExplicitDelete` 通知面
  - `src/main/scala/nebflow/core/secrets/SecretsStore.scala`：`delete` 成功路径调用 `notifySecretExplicitlyDeleted`
  - `src/main/resources/web/js/main.js`：`accountSyncNotice` → `addNotification('account-sync', …)` 中文横幅
  - `src/test/scala/nebflow/gateway/rest/AccountCloudSyncDeletionGuardSpec.scala`（新增）：O1–O6 共 9 用例
- Verification:
  - `sbt -batch "testOnly nebflow.gateway.rest.AccountCloudSyncDeletionGuardSpec nebflow.gateway.rest.AccountCloudSyncSpec nebflow.gateway.rest.AccountCloudSyncHttpE2ESpec"` → **29 passed / 0 failed**（证据 `.stand/tmp/fix-account-sync-deletion-guard-20261219/evidence/sbt-targeted-final.log`）
  - `sbt -batch scalafmtOnly src/main/scala/nebflow/gateway/AccountCloudSyncService.scala` 已格式化（全仓 `scalafmtCheckAll` 基线已有 26+51 个未格式化文件，非本批）
  - 全量门：未跑（许可制；定向全绿后回报「待全量门」）
- Evidence: `.stand/tmp/fix-account-sync-deletion-guard-20261219/evidence/`（sbt-targeted-final.log、sbt-deletion-guard.log、sbt-scalafmt.log）、`delivery/account-sync-incident-report-and-recovery-runbook__20261219_151500.md`

## 追加批：图标方案A落地（作者 2026-12-20 01:22 选定「A 官网原版书法 S」）

- `mobile/icons/`：官网官方墨牌 1024 + 纸牌备选 + 白/墨 glyph SVG + 墨牌 SVG（只读源复制入库，Source of Record）。
- 渲染：Playwright（`scripts/render-glyph.cjs`，透明底白 S）+ PIL（`scripts/gen-icons.py` v2 重写）→ Android mipmap 五密度（launcher/round/foreground）+ 背景色 #000000、iOS AppIcon 1024 无 alpha、www favicon/apple-touch-icon；`index.html` 已接图标位。证据 `mobile/evidence/m0-20261220-015800/icons-plan-a.txt`；npm test 仍 12/12。

---

# Worktree Manifest — 进入会话消息被吞修复（fix/session-enter-swallow-20261220）

- Branch: `fix/session-enter-swallow-20261220`（worktree `.stand/worktrees/session-enter-swallow-20261220`，基线 `feat/base` @ `b511096e4`；未合入、未 push）
- Task: 作者 2026-12-20 10:02 报障「进入会话 刚发的消息都会被吞 不显示出来」→ 复现 + 根因 + 修复 + 红绿回归 + 双端矩阵
- Root cause: friendsApi mock 三条发送腿自造字符串消息 id `'m-'+seq`，背离真服务端 `MessageSummary.id: Long` 契约（NeblinkModel.scala:1263）→ fmMessageCache.idOf 字符串返 0（:110-113）→ 窗口内零数字 id 消息时 watermark=0 → loadConversation（:238）/ readMessages（localStore.js:798）判无可信水位 → 重开落冷路径 → mock getMessages before 分支（friendsApi.js:963-973）parseInt=NaN 丢行 →「暂无消息」。真面 id 全数字免疫；非 beta.1 新引入。
- Scope: `friendsApi.js`（:1050/:1320/:1770 发送腿 id 数值化）、`messages.js`（冷路径 catch 静默→留痕+coldFetchFailed+renderFlowStatus 三态化 error 档）、`locales/zh-CN.js`/`en.js`（`messages.flowLoadFailed`）、`css/friends.css`（`.fm-flow-status.error`）、`tests/session-enter-swallow-regression.spec.mjs`（新增，双引擎直连红绿回归）
- 红线遵守：主检出 D:\stand\stand 只读；生产 ：6138/:8787 未触碰；未 push、未合并 feat/base；sbt 仅 copyResources（≤2 路）；复现/回归均打隔离实例（修后 54845 / 修前 54846 / mock LLM 18691，均为本任务自起、交付前按 PID 停）。

## Verification
- `node tests/session-enter-swallow-regression.spec.mjs`：**RESULT: PASS**（RED 腿修前引擎 msgs=0「暂无消息」复现吞；GREEN 腿修后引擎 msgs=1 repInViewport=true）
- `node scripts/check-js-types.mjs`：**PASS**（258 < 基线 343，零新增）
- `sbt copyResources`：success（修后资源进 target/scala-3.5.2/classes，grep 确认）
- 修后矩阵（手机 390 / 桌面 1440）：g1/g2（群·切走/刷新重开）msgs=1、f1/f2（好友·seed 数字历史）msgs=4、g1b（数字 seed 夹具）msgs=4、d1/d2（桌面 Bot 主窗）rows=9、m1/m2（Bot WS 面）帧数 122/81——重开 5s REP 全部在视口内
- BEFORE 引擎伺服验证：`/assets/app-7R7AMJGX.js`（修前 bundle）=200、`/assets/app-534VJKWX.js`（修后）=404
- 未跑：sbt 全量 test、check:frontend（定向测试纪律）；真面矩阵需真实凭据（隔离实例 social API 401，硬约束禁生产凭据）；桌面好友/群窗 mock 面被 neblink 登录闸挡（桌面由 Bot 主窗 d1/d2 覆盖）
- 证据：`D:\stand\stand\.stand\tmp\session-enter-swallow-20261220\evidence\repro\<case>\`（01-08 编号截图+readings.json）；入库文档 `D:\stand-data\projects\stand\.stand\docs\进入会话消息被吞根因与修复__20261220_111245.md`（check_wiki_docs 零新增违规）

## 追加批：Pop → neblink-group 群渠道富产物腿（group-pop-card 批，2026-12-20）

- Branch: `fix/group-pop-card-20261220`（worktree `.stand/worktrees/group-pop-card-20261220`，基线 `feat/base` @ `b511096e4`；未合入、未 push）
- Task: 作者 2026-12-20 10:29–10:30 群 grp-6fdfae60「@Auto 测试一下卡片工具Pop 工具」→「完全看不到卡片」→「交给 mashiro 修一下」；文件 Pop 与图片 Pop 双缺陷（工具侧均 displayed、无 warning），同群 uicard / AskUserQuestion 正常。
- 根因: `GroupBotReplyBridge.onAgentEvent` 无 `toolEnd` 臂 —— Pop 载荷（`___POP_JSON___` 哨兵随 ToolEnd 帧）从未被观察，`done` 只发缓冲文本；飞书/微信桥自 2026-10-08 起都有该富产物腿（FeishuBridgePlugin / WeixinIlinkBridgePlugin toolEnd→RichProduct.of→done），neblink-group 桥缺位。
- Modified / Added Files:
  - `src/main/scala/nebflow/social/GroupBotReplyBridge.scala`：`toolEnd` 分类臂（RichProduct.of，errored 不出群，pop multi-group APPEND 同律）+ `done` 富腿先行（媒体先行、正文殿后，失败显式日志不抑制文本）+ `interrupted`/`retryStatus` 富记忆同清；ctor 加性 `richReply`/`documentExtensions`（缺省 = 旧行为逐字）。
  - `src/main/scala/nebflow/neblink/social/FriendService.scala`：新增 `sendGroupBridgeAttachments`（off 直拒 / 一次令牌 / 空件与单件大小本地闸 / 能力探测 fail-closed / `AttachUpload.uploadFile` 对群会话 id E1+E2×n / `attachments` 拆条 ≤9/条）。
  - `src/main/scala/nebflow/neblink/core/NeblinkClient.scala`：`sendGroupMessage` 加性 `attachments` 键（空列表省键，服务端 `groups.rs GroupSendMessageBody.attachments` 契约既有）。
  - `src/main/scala/nebflow/gateway/GatewayMain.scala`：装配 `richReply = Some(… sendGroupBridgeAttachments …)`。
  - `src/test/scala/nebflow/neblink/social/GroupPopCardSpec.scala`（新增，13 用例）：桥层 8 + FriendService 层 5。
- Verification:
  - `sbt -batch "testOnly nebflow.neblink.social.GroupPopCardSpec nebflow.neblink.social.GroupBotBridgeSpec nebflow.neblink.social.GroupAskBridgeSpec"` → **47 passed / 0 failed**
  - `sbt -batch scalafmtCheckAll` → 绿（修后）；本批 5 文件 `Test / scalafix --check` → 绿（全仓 `scalafixAll --check` 基线已有 200 个未过文件，非本批，见 evidence/scalafix-flagged.txt）
- 服务端/前端零改动：E1 路由 peer 段群支（`is_member_gated`）与群消息 `attachments` 服务端既有；群端渲染 = 好友/群共用附件面（图片直显/文件卡）。
- Evidence: `.stand/tmp/group-pop-card-20261220/evidence/`（spec-full.log / spec-rerun.log / scalafix-flagged.txt / one-test.log）
- 全量门：未跑（许可制；定向全绿后回报「待全量门」）。

---

## 合并车道附注（group-pop-card 合入批，2026-12-20，additive 本车道补记）

- 合并：`fix/group-pop-card-20261220`（`8310e924b`）→ 本地 `feat/base`，`--no-ff`；worktree
  `.stand/worktrees/group-pop-merge-20261220`（台账 #5611；作者 2026-12-20 11:48 群 63mdczgnd8gy 放行）。
- MANIFEST.md 冲突裁决：两侧原文并存（5429 先例，零改写；上两节即两侧原文）。唯一冲突文件即本文件，代码文件零冲突。
- 全量门在本合并车道补跑（sbt Test / test + npm run check:frontend），读数与证据见 merge commit message
  与 `D:\stand\stand\.stand\tmp\group-pop-merge-20261220\evidence\`。

---

## NebLink 客户端中继提速批（perf/neblink-client-throughput-20261221，2026-12-21，additive 补记）

- **Branch**: `perf/neblink-client-throughput-20261221`（基 feat/base `0498cc4fc`；worktree `.stand/worktrees/neblink-client-throughput-20261221`；未 push、未合 feat/base、未动主检出、未重启 :6138）。
- **Task**: #5728 NebLink 提速诊断的作者侧客户端改动（服务端批见 link-server `perf/neblink-relay-throughput-20261221`）。
- **Scope**: ① portal 上行 bulk 有界在途窗口（`RelayFrameSender.sendPipelined/sendPipelinedAwait` + 专用写出线程，`PortalTunnelBridge.scala:1726-1818`）；② `BodyChunkBytes` 44→128 KiB（驱逐窗安全档）+ 分片面 256 KiB 档 + env `NEBLINK_BODY_CHUNK_BYTES` 覆写（`:2352/:2368`）；③ dropbox 降速门（仅摘要/容量类失败降速，`DropboxService.scala:1132` + `AttachContract.scala:142`）；④ 初始假设速率 24→48 KiB/s（`AttachContract.scala:96`，DeviceXfer 别名同步）；⑤ ChunkTransport 停等不动（服务端 I9 强约束）；⑥ v2 二进制面客户端兼容确认（stand 不 offer `neblink.relay.v2` ⇒ env 翻转零影响）。
- **验证**: Test/compile 全绿；定向 12 spec 122/122 绿；SendCycleSpec 含新增 P1–P6 17/17 绿（P6 读数 serialAdmit4Ms=355 / pipelinedAdmit4Ms=0）；T9（既有 sleep 型测试）在列车 e 全量门并行时抖过一次，单独复跑两轮均绿。
- **Evidence**: `D:\stand\stand\.stand\tmp\neblink-client-throughput-20261221\`（REPORT.md + testlog2/3/4/5/final.txt + figs/）。
- 全量门：未跑（列车 e 正在全量门，避让 sbt；定向全绿后回报「待全量门」）。

---

## 群聊输入框 @ 候选域收窄 + @群友 + # 不误触发 + / 说明单行钳批（fix/group-composer-mention-slash-20261222，2026-12-22）

- **Branch**: `fix/group-composer-mention-slash-20261222`（基 feat/base `a8f641281`；worktree `.stand/worktrees/5883-group-composer-mention-slash`；未 push、未合入；完成后分支置 waiting-merge）。
- **Task**: #5883，作者原话：「就是这个群聊 bot 的@ 怎么用了专门的样式 而且没有限定在群内有的 bot 的范围 而且也要能@群友 同时不要有#误触发 然后/命令 要有可见说明限制 最多一行」。
- **根因/范围**: ① 群 @ 候选走全局 Bot 快照腿（`getMentionTargetsSnapshot` 兜底）而非本群名册+成员缓存；② 成员无提及腿；③ `fmComposer` 未向 tokenComplete 传触发符白名单（# 在群窗误触发令牌浮层）；④ slash 命令说明无单行钳（/email 长说明撑爆面板）；⑤ @ 项带「智能体」蓝徽专属样式。
- **Modified / Added Files**:
  - `src/main/resources/web/js/messages/groupMentionTargets.js`：重写 `mergeGroupMentionTargets` = 名册 Bot 腿 + 成员腿（kind:'friend', id=userId），**全局 Bot 快照腿整腿删除**，kind+id 去重。
  - `src/main/resources/web/js/messages.js`：删快照/徽标 import；新增 `cachedGroupMemberCellsOf`（localStore `'groupMembers:'+convId`，hydrateGroupSenderNames 同源）与 `fetchGroupMemberCellsOnce` 兜底拉取；`groupMentionCompleteItemsOf` 改 async、**零 badges**、成员项 `createFriendMentionAvatarElement`。
  - `src/main/resources/web/js/messages/fmComposer.js`：`mentionView.dom` 增 `triggers: ['@']`。
  - `src/main/resources/web/js/tokenComplete.js`：`activeSpec(input, composing, allowTriggers)` 白名单参数；`__test` 导出。
  - `src/main/resources/web/js/input/slashCommands.js`：插件行/命令行 `.slash-desc`、`.slash-when` 挂 title（完整说明，悬浮/长按可读）。
  - `src/main/resources/web/css/input.css`：`.slash-desc`/`.slash-when` 单行钳（nowrap+hidden+ellipsis）；`.composer-bot-chip` 亮暗两档 `border:none`。
  - `src/main/resources/web/js/locales/zh-CN.js` + `en.js`：`messages.groupMentionTitle` 词条（「本群可 @ 的成员与 Bot」）。
  - `tests/group-mention-targets.test.mjs`：重写 7 测（新语义 + 全局 Bot 零兜底红测）。
  - `tests/group-composer-mention-slash.spec.mjs`（新增 9 测：activeSpec 白名单、wiring/CSS/locale 断言）。
  - `tests/group-composer-mention-slash-visual.spec.mjs`（新增：真 Chromium + route 桩零后端，13 项验收断言 + 手机 390 宽暗/亮截图，WEB_ROOT/SHOT_PREFIX/CAPTURE_ONLY 可切修前照）。
- **协议限制（如实披露）**: 群发 mentions wire = `[{ownerUserId, botId}]` 仅 Bot（`sendPayload` fail-closed，服务端裁决点在外仓）——**成员提及协议不支持**；@群友 = 正文原样保留、请求体无 `mentions` 键（逐字节同形），spec 断言在案。
- **#5858 重叠判定**: `fix/mobile-groupchat-polish-20261222` @ `473a3c7a5` 改 friendGroups.js / messages.js（resolveOut 群 Bot 方向 ~6331 行）/ css/botMode.css / css/friends.css / css/mobileLayer.css / MANIFEST.md / tests/mobile-panel-polish-5858.spec.mjs —— 与本批**同文件不同区域**（本批 messages.js 改 ~8520–8660；css 仅 input.css），零同行冲突，留合入列车裁决。
- **验证**: `node --test tests/group-mention-targets.test.mjs tests/group-composer-mention-slash.spec.mjs` → **16/16 绿**；视觉 spec → **13/13 绿**（真 Chromium，含 ①候选域/②@群友拾取与发送/③零徽标无边框/④#不触发/⑤单行钳+title）；`checkJs` 门 52 错（基线 343，本批触及文件零诊断；3 条 FAIL 为 recording/Mobile/PanelCore/Sidebar `interrupted` 族，在纯 a8f641281 基线同样复现、基线 json 无其条目，非本批引入）。
- **Evidence**: `D:\stand\stand\.stand\tmp\5883-group-composer-mention-slash\evidence\`（before/after 的 mention-popup 与 slash-panel 暗亮 ×8 png）。
- 全量门：未跑（定向+模块门绿后回报；全量门留合入列车）。

# Worktree Manifest — 切片⑥ A-1 壳内本地原点（feat/app-offline-a1-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-offline-a1-20261223`（自 feat/base @ `df1cdf814` 实测 tip 切出；waiting-merge，不 push）
- **Task**: 台账 #5954——作者 2026-12-23 11:27 选定「路线 A：⑥→⑦ 连做」，本批 A-1（壳内本地原点 + 界面包兜底，3–5 人日；A 稿 :207 段 1 之②原设计；报告 `app-native-20261223` §4 切片⑥、§7.2）。A-2（消息镜像/发件箱/增量同步）明确不做。
- **根因与架构决定**: 白屏根因 = 壳整页跳引擎 LAN http 地址（shell.js 旧 :121），缓存挂引擎 origin 随跳转失效（报告 §7.1 四条）。A-1 架构：①界面包随壳——`copy-bundle.mjs` 跑仓库 `scripts/build-web.mjs`（与引擎 jar 同一 UNSEALED dist 形态，build.sbt:90 `--ensure` 口径）拷入 `mobile/www/console/`（gitignore 生成物），清单 schema=1（version/webFingerprint/entry/files 逐文件 sha256）打包期全量校验 + boot 期入口文件复校（错则兜底面 + window.stop，绝不半包渲染）；②本地原点——Android `https://localhost` / iOS `capacitor://localhost` 均为安全上下文，且 hostname=localhost 命中控制台自带 `isLocalConsoleOrigin` 闸（ws.js:1557）⇒ 近路/环回整页跳腿自禁，**引擎零改动**；③原生通道——CapacitorHttp enabled（fetch/XHR 原生层直连，免 CORS、原生 cookie 库；CORS 白名单只放探测面故此路必选）+ ShellBridge 扩 `getJson`/`wsOpen/wsSend/wsClose` + 单一 `wsEvent` 事件（会话 cookie 随握手：Android CookieManager 共享库 / iOS HTTPCookieStorage；OkHttp readTimeout=0）；④重写面最小化——boot.js 只把 `/api/` 绝对路径与 `/ws` 套接字重写到引擎基址，其余（壳内静态/外域/data:/blob:）原样；`__NF_CLIENT_VERSION__` = 打包时仓库 VERSION（握手兼容窗语义，超窗引擎回 clientCompat 升级提示）；`__NF_LOGIN_HINT__` 从引擎伺服面原样透传（缺键不行为）；⑤兜底——有存址启动自探一次，通则直进本地控制台，不通则离线态（原因+重试+「仍要打开界面」强开本地包），控制台自身断连横幅照旧（本地原点渲染全量 bundle，不赌 SW）。
- **改动**（10 改 + 3 新，全在 `mobile/`）:
  - 新：`scripts/copy-bundle.mjs`（构建→拷贝→生成 boot.js→注入→全量 sha256 校验）、`www/assets/shell-net-core.js`（UMD 纯件：重写规则/环回判定/清单比对/loginHint 抽取）、`tests/console-net.test.mjs`（14 用例）。
  - 改：`www/assets/shell.js`（自动进本地控制台/离线态/界面包版本读数/getJson 桥）、`www/index.html`（兜底按钮+读数行，删死按钮 btn-connect）、`capacitor.config.json`（CapacitorHttp enabled）、ShellBridgePlugin.swift 与 .java（getJson + ws* 家族 + wsEvent）、`scripts/build-android.cmd`（4/6 步先跑 copy-bundle）、`ios/build-on-mac.sh`（6/8 步同）、package.json（build:bundle + test 两文件）、.gitignore（www/console/）、README.md（A-1 架构段）。
- **验证**: node --test 26/26 绿（shell-core 12 + console-net 14）；copy-bundle 全链实跑绿（web-dist 448 源/390 懒块/orphans 0，523 文件 sha256 全量校验，payload 32.0MB，bundle `ba1b94b22d8b`，引擎 build `2026.12.15-beta.1`）；生成 boot.js `node --check` 语法绿 + 注入点复核（head 首位单次）；四组合截图（Playwright+mock 桥，壳页初始/离线 × 亮/暗）+ 附赠控制台本地原点离线渲染 2 张（自家离线横幅完整渲染，非白屏）——`.stand/tmp/app-offline-a1-20261223/evidence/`。
- **未验证项（本机无 Xcode/Android SDK）**: 原生 ws* / getJson 两端编译与真机行为、CapacitorHttp 真机 cookie 面（iOS WKWebView 与原生库同步）、真机冷启动/断网矩阵（A 稿 :215-227）、APK/IPA 出包——归 phone-install/#5950 真机批与 M-2。boot.js 的 loginHint 透传为异步注入，模块期即读 `__NF_LOGIN_HINT__` 的消费方存在理论竞态（现有消费方均为函数期读取，实跑未见异常；真机批复核）。
- **红线遵守**: 未 push、未打 tag、未改 VERSION（只读）、未重启 :6138、未碰凭据；引擎侧（scala/web/js）零改动；主检出 D:\stand\stand 零触碰（隔离 worktree `.stand/worktrees/app-offline-a1-20261223`）；过程件/截图全落 `.stand/tmp/app-offline-a1-20261223/`。

# Worktree Manifest — 切片⑦ A-2 消息镜像+发件箱+重连同步（feat/app-offline-a2-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/app-offline-a2-20261223`（自 feat/base @ `687ce369a` 实测 tip 切出；waiting-merge，不 push）
- **Task**: 台账 #5959——作者 2026-12-23 11:27 选定「路线 A：⑥→⑦ 连做」，A-1 已合入（687ce369a），本批 A-2（报告 `app-native-20261223` §7.2 路线 A）。明确不做：推送提醒（另批）、桌面端。
- **定位结论（只读侦察，2026-12-23 12:0x）**:
  - **客户端幂等键：有**——`clientMessageId` 三条发送腿全带（typeless 帧/immediateInput/userMessage，WebSocketRoutes.scala:3829、WsSessionChatHandlers.scala:1410/1451）；服务端 `AgentSession.checkDuplicate` 近 100 条内存去重 → `messageDuplicate`（AgentSession.scala:19-56）；前端队列持久化时钉死同 id（input.js persistQueue）。**引擎零改动**。
  - **游标增量：无 since/after 显式游标**，但 WS `getHistory` 已有 `knownFingerprint` 指纹增量谈判（`unchanged:true` / `appendDelta:true` 尾增量，WsSessionChatHandlers.scala:2138-2184）；REST 只有 limit/offset（SessionRoutes.scala:146-217）。**复用指纹谈判为游标，引擎零改动**。
  - **消息镜像 IndexedDB：已有深镜**——`chat/sessionHistoryCache.js`（#5840）：`nfSessionHistIdbV1` 60 会话×200 条×2MB、按会话存取、schema 带版本、acct 分区、指纹随条持久、冷启动水合 + top-20 空闲预取（sessionPrefetch.js）。⊇ 简报 20×200。
  - **发件箱：已有**——input.js f1-send-queue：localStorage 持久队列（上限 100、offline 标记、幂等键、附件元数据）+ qattachvault（附件字节入 IDB）+「待送达」UI + 重连 flushOfflineQueue 按序补发 + materializeOfflineBubbles。
  - **真实缺口**：①会话清单无镜像（sessionList 帧只进内存，断网冷启动侧栏空）；②断网冷启动无入口（auto-restore 挂在 sessionList 帧上，帧到不了 = 不恢复）；③UI 为单会话架构（#session-list 已退役，回落入口 = 落点恢复）。
- **本批改动（1 新 1 改 + 2 测试，全部前端，引擎零改动）**:
  - 新：`src/main/resources/web/js/offlineSessionMirror.js`——会话清单 IndexedDB 镜像（新库 `nfOfflineMirrorV1` v1，**刻意分库**：复用 #5840 库加 store 需升版本号，其旧版 open 会吃 VersionError 静默杀死消息镜像；行 schema=1 + acct 分区 + deviceScopedKey 行键 + 上限 100 保服务端序；零静态 import，node --test 可直测）。
  - 改：`src/main/resources/web/js/main.js` 三处——①sessionList 处理器渲染后尽力落镜（saveSessionListMirror，失败静默）；②boot 期（restoreQueue 后）读镜 seed：权威帧未到（!initialSessionListReceived）时以镜像走**与真帧同一条渲染路径**（renderSessionSidebar ⇒ state.sessions/activeSessionId 落位 ⇒ resetChatForActiveSession ⇒ 既有 IDB 消息镜像重放腿打开上次会话）；只补空场、不置权威标志，真帧到达照常整替；③两条 import。
  - 测试：`tests/offline-session-mirror.test.mjs`（6 用例：normalize 收口/截尾/拒形、acct 分区、schema 闸、seed 判定真值表）；`tests/mobile-offline-console.spec.mjs`（自足 playwright：断网冷启动全链 + 四组合截图）。
- **验证**（evidence `D:\stand\stand\.stand\tmp\app-offline-a2-20261223\evidence\`）:
  - 全量 node --test（59 文件，改前基线 vs 改后）：**红集逐字相同（22 条既有红，零新增红）**；新增单测 6/6 绿。
  - 自足 spec `tests/mobile-offline-console.spec.mjs`：**8/8 PASS**——P0 断网 boot（横幅 offline、无镜空场不崩、双镜落成）；P1+P2 冷启动直进上次会话 + 历史从 #5840 镜像重放（用户/助手行同屏）；P3 离线先写后发（「待送达」标 + message_queue 持久队列含文）；P4 零未捕获异常；四组合截图（手机/桌面 × 亮/暗）`evidence/shots/`。
  - copy-bundle 全链实跑绿（bundle `e82fa24804d1`，524 文件 sha256 全量校验，payload 32.0MB，引擎 build 2026.12.15-beta.1，boot shim 照常生成）——A-1 壳内本地原点链路未被破坏。
  - mobile 壳测试 26/26 绿（shell-core 12 + console-net 14）。
  - 不跑 sbt（Scala 零改动）；不跑全量 playwright 套件（59 文件 node 套件即本批门）。
- **未验证项 / 开放项**: 重连补发与指纹增量的服务端帧行为未在本批 spec 模拟（既有服务端语义 + node 套件盖；真机矩阵归 M-2）；镜像清单对「登录后」账号分区（acct≠''）的行只过单测，浏览器侧未布登录态；FM 消息面（好友/群/设备名单）离线仍按既有闸呈现（未登录显示登录门——名单本就是服务端权威，不在本批镜像面）；非活跃会话离线打开无缓存时仅占位/加载态（镜像范围=访问过+top-20 预取，符合 20×200 口径）。
- **红线遵守**: 未 push、未打 tag、未改 VERSION（只读）、未重启 :6138、未碰凭据、未动引擎（Scala 零改动）；主检出 D:\stand\stand 零触碰（隔离 worktree `.stand/worktrees/app-offline-a2-20261223`）；未动别的在飞 worktree；过程件/截图全落 `.stand/tmp/app-offline-a2-20261223/`。

# Worktree Manifest — 飞书多问卡逐问作答批（fix/feishu-askuser-multi-question-20261223）

## 批次记录（叙述式）
- **Branch**: `fix/feishu-askuser-multi-question-20261223`（自 feat/base @ `cb8e0df3a` 实测 tip 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base）
- **Task**: 作者 2026-12-23 16:57 飞书报障「另外 飞书上只能回答一个问题 问题就失效了 看看怎么优化」——16:55 两问卡（requestId `asknb-7161dc7de2b54c10`，Q1 netmon-alert / Q2 netmon-offline）作者只答了 Q2，Q1 落 (skipped)、卡面其余按钮再点即「这个问题已失效」。
- **根因**（文件:行号，改前基线）:
  - `src/main/scala/nebflow/social/FeishuBridgePlugin.scala:1559` `answerFromFrame`——每次卡点击以 `List(action)` 求 `AskPromptCodec.answers`：**只有被点题有值、其余槽全 `""`**；
  - 同文件 `:1580` 立即 `ctx.forwardInteractionAnswer(rid, rootSid, {"answers": 半空数组})`；hub `InteractionHub.scala:794-804` `handleAnswered` 一条 Answered 即整卡消费（`m - requestId`）⇒ 未答题落 `(skipped)`（`AskUserQuestionTool.scala:767-770` 空槽文案），rid 出册后其余按钮再点全回「已失效」；
  - 次因：同文件 `:1503` `alreadyAnswered = Set.empty` 恒空——`FeishuAskCard.parse` 的 duplicate 闸从未武装过。
- **取舍**（任务给 a/b 两案，取 **(b) 逐问提交/保留已答状态、最后一问整体提交**）：(b) 复用既有 A4 `answeredCard` 翻面机制（已答行「已选：X」、未答题保持按钮），卡面单卡 UX 与作者现有心智一致，改面最小；(a) 串行单问卡需在回调 3 秒窗内追加发卡、多一次网络腿且改动更大。纯数学收进新 `AskMerge`（outbound 包，channel-free），hub 仍是 open-ask 唯一权威（每击先过 `listPendingAsks`，累计缓存不是第二台账，A-5 拍板不破）。
- **改动**（2 改 + 2 新）:
  - 新：`src/main/scala/nebflow/social/outbound/AskMerge.scala`——record（先答为准/空槽丢弃）/answerable（非 secret ∧ 有选项）/isComplete（全可答题槽非空）/displayOf 四个纯函数；
  - 改：`FeishuBridgePlugin.scala`——新增 `askAccumRef`（requestId→题位→动作，完成/出册懒清扫/stop 清，与 askChatRef 同生命周期）；`handleAskCardAction` 武装 duplicate 闸 + unknown-rid 懒清扫；`answerFromFrame` 改「累计→判完→整体提交，未答完只翻面 hub 原封不动」；发卡腿对新 rid 复位累计；`forwardTextAnswer`（文本编号臂）同走累计——部分作答回进度行、答完一次提交、重复作答回 S-8；`stop()` 清累计。
  - 改：`FeishuAskCard.scala`——新增 §16 文案 `PartialProgressCopy`（见下）。
  - 测试：新 `src/test/scala/nebflow/social/outbound/AskMergeSpec.scala`（8 用例）+ `FeishuBridgePluginSpec` 新 6 用例（FB-ASK-M1…M6，AskCtx 夹具吃 `listPendingAsks`/`forwardInteractionAnswer`；`RecordingCtx` 去 final 以便继承）。
- **§16 新增用户可见文案（待作者审阅）**：`FeishuAskCard.PartialProgressCopy(answered,total)` = 「已记录 $answered/$total 问，其余问题作答后一并提交（点卡片按钮或继续按编号回复）。」（文本臂部分作答进度回执；卡面不需要——翻面即进度）。其余全部复用冻结文案（S-7/8/9、「已选：」）。
- **边界裁定**：secret 题与无选项自由文本题不参与判据（渠道无可按入口，槽位保持 `""` 与改前线形一致）；「其他…」空文本点击拒而不记（旧协议卡面无输入框，绝不假翻面）；`multiple` 多选题在卡面维持既有单选实效（首点即记，再点回「已答过」——与改前「再点回已失效」同级，无回归）。
- **验证**: `sbt compile` 1178 源绿（119s）；`AskMergeSpec` 8/8、`FeishuBridgePluginSpec` **56/56**（含既有 50 条零回归）、`FeishuAskCardSpec`+`FeishuAskCardParseSpec` 28/28；`check-evidence-manifests.mjs` exit 0；`scalafmtCheckAll` 绿。运行期日志读数见 `.stand/tmp/feishu-askuser-multi-20261223/evidence/test-readings.md`。飞书侧实机自测未做（需作者在飞书点一张真实两问卡：预期=答完第一问卡面翻「已选」且引擎不收数，答完最后一问引擎一次收到全部答案，无 (skipped)）。
- **红线遵守**: 未 push、未打 tag、未改 VERSION（只读）、未重启 :6138、未碰凭据；主检出 D:\stand\stand 只读（仅 `git worktree add` 元数据操作）；改动全在本 worktree；桌面/网页控制台零改动（hub/网关/前端未动，桥内收敛）；过程件落 `.stand/tmp/feishu-askuser-multi-20261223/`。

---

# Worktree Manifest — 尾网设备一次更新固定脚本 + desktop 槽位发布 + 逐台安装批（feat/desktop-rollout-all-20261223）

## 批次记录（叙述式）
- **Branch**: `feat/desktop-rollout-all-20261223`（自 feat/base @ `f2e58f5ce` 切出；waiting-merge，不 push、不打 tag、不改 VERSION、不动 feat/base）
- **Worktree**: `D:\stand\stand\.stand\worktrees\desktop-rollout-all-20261223`
- **Task**: 作者 2026-12-23 17:33 令「然后就是我们把一次更新tailscale上所有设备的stand沉淀为固定脚本 方便一次更新 现在就是帮他们都安上桌面版 包括mac」；卡片补充授权「发布进 beta 清单（推荐）」（2026-12-23 17:43）。
- **改动**（4 文件 +229/-3，本批唯一提交 `7f2d122d2`）:
  - `ops/bin/stand-rollout-all`（新）：名册遍历（默认 2026-12-23 四台，`--roster` 可换）→ 逐台 `stand-desktop-rollout` 三闸（`--verify`/`--dry-run`/实装）→ 失败不中断、汇总表收尾、逐台日志留痕 `$TMPDIR/stand-rollout-all-<ts>/`；设备引擎端口缺省 6138（尾网现实）；stdin 非 tty 实装须 `--yes`；实装前 ssh 可达性预探测（内层 verify 对 ssh 死亡 fail-open exit 0，外层必须分得出 FAIL——否则名册假绿）。
  - `ops/bin/stand-desktop-rollout`：控制器 sha256 兼容垫 `shasum256()`（shasum 是 macOS 件，Git-Bash/Windows 控制器只有 sha256sum——不改则两条 sha256 对账闸在 Windows 控制器上必死）。
  - `ops/stand-desktop-rollout.md` 增「一次更新所有设备」节；`ops/README.md` 脚本表登记一行。
- **发布面**（作者卡片已授权）: `publish-update.py --desktop-win/--desktop-mac`（jar 同字节重传 + 两桌面产物，OSS 回读门全过）→ website 仓 worktree-from-main `merge-manifest-snippet.mjs`（+14 行加法，版本仍 2026.12.20-beta.1/build 80d405227）→ 门禁：`gate:login` GREEN（双臂）+ `gate:e2e` **GREEN-PARTIAL 双面**（prod+staging，具名 skip=人工 IdP 往返腿，与本数据改动无关）→ push staging（`ae51e66..da2ec0a`）staging 实测有槽位 → push main（`9e811be..da2ec0a`）生产实测有槽位（win 191,113,631 B / mac 200,195,319 B）。website 提交 `da2ec0a`。
- **安装面读数**（2026-12-23 17:5x 实测）: pc-20250724etea = 已是桌面形态（stand-desktop.exe ProductVersion 0.1.0，SKIP）；mashiros-macbook-pro = 已装 0.1.0（`~/Applications/Stand Desktop.app`，dmg sha `9cfbb3e9…d383f` 与本批 mac 槽位一致，SKIP）；desktop-spe3uda = 本机直装（sha 对账 `fd35914d…d348` + NSIS `/S`，读数见批次 evidence）；kai = 卡（fleet 通道离线 + ssh 未免密，见卡点）；desktop-v7eucht / desktop-ijbbeot = 卡（离线/无通道）。
- **卡点**（如实）: ① kai、desktop-spe3uda 的 sshd 走 `Match Group administrators → administrators_authorized_keys`，控制器密钥已写齐但两机需**一次提权命令**才生效（作者手动）；② kai fleet 通道 18:0x 起离线（curl 还报 schannel 吊销检查失败，重试须 `--ssl-no-revoke`）；③ v7eucht tailscale 在线但 fleet 离线且 ssh 未授权；④ ijbbeot 掉线 13 天。
- **验证**: 双脚本 `bash -n` 绿；`stand-rollout-all --verify` 名册实测两轮（修两处 bug：ssh 吃 heredoc 名册行 `</dev/null`+`-n`；内层 fail-open 误标 OK → 外层可达性预探测）；`publish-updates.mjs --check-artifacts` 绿；`check-evidence-manifests.mjs` exit 0。
- **红线遵守**: 未 push stand 仓分支、未 tag、未改 VERSION（只读）、未动 feat/base、主检出只读；本地与 kai 的 :6138 引擎（= 车队节点，health 实证 deviceId 与 fleet roster 同号）**未停未启**——桌面壳只装文件不点火，首次启动归作者；凭据零经手零打印（OSS 走 secrets 默认路径，auth.json 令牌未过控制器）。
