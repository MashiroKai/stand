# 真机验收矩阵（B-5 · A 稿《桌面端与手机端客户端_技术路线与分阶段》:215-227）

> A 稿口径：「每台目标设备都要过同一张验收矩阵」。本表 = 路线 B 原生 App（`space.mystand.native`）
> 对 8 项场景的落点与本批（B-5）执行读数。**本批无实体 iPhone 在编**——能跑的腿在
> iPhone 16 Pro 模拟器（iOS 18.1 sim runtime，Xcode 27.3）跑全并留证；需要实体
> iPhone / 证书的腿逐条登记（不静默），设备到位后按「真机腿」列补跑。
>
> 编排脚本：`native/ios/scripts/device-matrix.sh`（sim 腿）；重签循环：
> `native/ios/scripts/resign-loop.sh`。证据目录见本表后「本批证据清单」。

## 8 项矩阵（原生 App 逐项落点）

> 本批实测轮：`scripts/device-matrix.sh` 三轮迭代收口（第 1 轮暴露 bash 3.2 空数组炸腿 + log 工具参数回显假阳性；第 2 轮暴露 M7 种子被通知授权弹框挂住；第 3 轮全绿收口；第 4 轮 = 最终代码态复跑）。以下读数取**最终轮**（evidence 同目录 `device-matrix-readings.json` + 截图 + 日志）。

| # | 验收场景（A 稿原口径） | 原生落点 | 本批执行 | 读数 / 证据 | 真机腿（设备到位补跑） |
|---|---|---|---|---|---|
| 1 | 冷启动直接进界面（本地源，不依赖隧道） | 启动即读本地 SQLite 镜像先渲染（B5BOOT 行打在引擎刷新**之前**）；无凭据/不可达 = 显式离线态 | ✅ sim 腿 ×4 轮 | PERF_SEED=150 镜像、无凭据、全新容器冷启动：spawn→B5BOOT 上限读数 **1775 / 1416 / 1429 ms**（三轮，轮询粒度 1s）+ 截图 `b5-m1-m2-cold-boot-safearea.png` | 真机冷启动毫秒级读数（xctrace/App launch 基线），预期 sim 读数的同量级复核 |
| 2 | 全屏与安全区（无地址栏，刘海/手势条不遮挡） | 原生 SwiftUI：无地址栏概念；系统安全区由布局自动避让 | ✅ sim 腿 | 灵动岛机型（iPhone 16 Pro）全屏截图目检（标题/工具栏/状态胶囊均在安全区内） | 刘海真机 + 横竖屏 + 键盘弹起遮挡复核（人工目检） |
| 3 | 手势（滚动、长按、缩放、下拉刷新、返回手势） | 滚动 = LazyVStack + ScrollPerfProbe（B-3）；下拉刷新 = `.refreshable`（B-1）；返回扫/长按 = NavigationStack/List 系统语义 | ✅ sim（滚动）/ 📋 登记（其余） | 5000 行镜像滚动探针：**avgFPS 52.8、422 帧、卡顿 17（4.0%）、最长帧 174.22ms、足迹 43,570KB**（`scroll-perf-detail-e2e-perf-seed.json`；预算线内，同 B-3 口径） | 真机逐手势人工过（下拉刷新触发引擎拉取、列表长按、详情返回扫） |
| 4 | 本地留存（重载后已读位置、展开状态、草稿恢复） | 草稿 = DraftStore（UserDefaults，按会话键，64KiB 护栏）**本批落地**；已读位置/展开状态未做跨重载持久（原生默认收口态，登记） | ✅ sim（草稿） | 种子落种 → 终止 → 重启同会话：真日志行 **`B5DRAFT restored session=e2e-draft-seed len=33`** + `b5-m4-draft-restore.png`（输入框含原草稿） | 真机重载复核（弱网/来电中断后回 App 的草稿仍在） |
| 5 | 看过的媒体离线再看（断网打开已浏览图片与文件） | AttachmentCache 磁盘缓存 + 离线磁盘直读（B-3，单测盖：`AttachmentCacheTests`） | ⛔ not-run（登记） | **缺带附件沙盒会话源**：引擎媒体上传腿未建，sim 造不出真附件消息——单测盖缓存离线读路径 | 真机拍摄/收附件 → 浏览 → 断网（飞行模式）重开图片 |
| 6 | 断线重连不整页重载 | 原生无「整页重载」概念；断线 = WS 通道断 + 发件箱留本地，重连按序补发（B-2，幂等键防重） | ⚠️ sim 腿受 Apple 层限制；✅ 引擎侧 wire E2E 复证 | sim 内 App WS 连引擎**静默失败**（B-3 起登记的 Apple 层限制，LIVE_SEED 正为此设）→ sim 腿 FAIL 如实留读数；**引擎侧真值**：`e2e/b2-outbox-reconnect.mjs` 复跑 **7/7 ALL PASS**——L3 断线队列按序补发 `queuedCount=3, allLandedExactlyOnce=true, orderOk=true` + L2 幂等重发 `messageDuplicate` 收据（附引擎侧发现：warm-window 去重边界跨 actor 重启不恢复，reported not fixed，非本批范围） | 真机飞行模式开→关的原地重连（不杀 App），UI 状态保持复核 |
| 7 | 检查更新（版本提示、失败回退） | UpdateChecker 读统一发布清单 `artifacts.ios.app` 槽位（本批落地，publish-update.py `--ios-app`）；**缺槽位显式降级不猜**（同桌面 rollout 政策语义）；本端不下载不安装——安装走重签循环 | ✅ sim 腿双态 | 本地清单夹具：有槽 → 真日志行 **`B5UPDATE available slot=0.2.0 sizeBytes=12345678`** + 状态胶囊截图；无槽 → **`B5UPDATE noIOSlot current=0.1.0`**；不可达 → 状态行「检查更新失败」（单测盖全路径，URLProtocol 桩 7 用例） | 真机对生产清单 URL 的在线腿（清单有真 IPA 后） |
| 8 | 设备列表出现「手机端」与纯客户端，且不可当作控制台入口 | 引擎设备模型面（段 1 ③④）——**引擎零改动红线内不触** | ⛔ not-run（登记） | — | 引擎设备模型落地后：原生 App 连接在设备列表呈现为手机端/纯客户端 + 不可作控制台入口 |

图例：✅ 本批已跑有读数；📋 登记待真机人工腿；⚠️ sim 层受限（登记如上）；⛔ not-run（缺前置，登记如上）。

## B-4 收尾并入本批的三腿

| 腿 | 本批执行 | 登记 |
|---|---|---|
| Instruments 真机内存腿 | `scripts/` 提供 xctrace 调用口径（见下）；B-4 的 MemoryProbe（phys_footprint 三时点）已可真机直跑 | ⛔ 需实体 iPhone——真机到位后：`xcrun xctrace record --template 'Allocations' --device <UDID> --launch space.mystand.native`，对照 B-4 sim 读数（boot 18MB → settled 47MB） |
| BGTask 真机触发腿 | sim 侧：`B4BG registered` 注册行读数已采（触发拉起 simctl 不可脚本化） | ⛔ 需实体 iPhone——真机后台挂起 → 系统拉起（earliest=+1200s 节流），日志看 `B4BG ran pulled=N` |
| 推送证书面立项 | **立项记录**：免费个人签名（裁定④）无 APNs entitlement，推送（`aps-environment`）需付费 Apple Developer Program（$99/年）+ App ID 配置 + 证书/密钥链。在付费账号到位前，推送面保持「本地通知先行」（B-4 已落），远程推送整面挂起 | 立项待作者裁定：①开付费账号（解锁推送+真机 7 天免除——付费签名 1 年）；②或维持免费签名 + 本地通知面 |

## 免费签名 7 天重签循环（裁定④）

- 脚本：`native/ios/scripts/resign-loop.sh`（`cycle` 全循环 / `status` 到期看板 / `rollback` 回滚 / `build-only` 无签名编译腿）。
- 语义：上一枚**安装成功**的档案永远保留（`.sign-archive/GOOD` 指针）；`cycle` 四腿（build→archive→install→标 GOOD）任一失败不动 GOOD，随时 `rollback` 重装上一可用档案；覆盖安装不清本地数据。
- 7 天纪律：`status` 剩余 <2 天即跑 `cycle`；设备上的 App 被判过期后 `cycle` 重装即续命。
- **本批实测（Mac Mashiros-MacBook-Pro，2026-12-23 19:52-19:56）**：
  - `build-only`：**exit=0**（无签名设备编译腿通，产物 `.sign-dd/Build/Products/Debug-iphoneos/StandKitApp.app`）；
  - `status`（无 GOOD 态）：看板正常输出（设备/GOOD/到期三行）；合成档案 + `STANDKIT_PROFILE_PLAIN=1` 测试钩子：GOOD 指针、版本、**到期 2026-12-30（剩余约 6 天）** 解析腿全通；
  - `cycle`（实跑）：签名腿 fail-fast——钥匙串有有效身份 **`Apple Development: kaimashiro@qq.com (KAJ4782HNH)`**（Team ID 自动探测成功），但 **Xcode 无该 Team 的账号会话**（`No Account for Team "KAJ4782HNH"`）→ 描述文件无法生成 → 脚本按设计中止：**无归档、GOOD 未动**、文案指路修复动作；
  - **设备面新发现**：`xcrun devicectl list devices` 列出**实体 iPhone 13 Pro**（UDID `00008110-000E64313A20401E`，State=**unavailable**——已配对、当前未连接/未解锁）。
- **一次性前置登记（GUI 动作，无法脚本代办）**：①Xcode → Settings → Accounts 登录 Apple ID（kaimashiro@qq.com，Team KAJ4782HNH）——账号会话在位后 `-allowProvisioningUpdates` 即可无人值守生成描述文件；②实体 iPhone 13 Pro 连接并解锁（信任对已建立）。两步就位后 `./resign-loop.sh cycle` 即完成全循环，7 天重签即投入日常。

## 发布清单 `artifacts.ios.app` 槽位

- 发射端：`scripts/publish-update.py --ios-app stand-native-<ver>.ipa` → schema=1 加法扩展 `artifacts.ios.app {url, sha256, sizeBytes, version, channel}`（同 OSS 回读门、无旗标逐字节兼容旧形；测试 `tests/publish-update-snippet.test.py` 10 组断言）。
- 消费端：App 内 UpdateChecker（Core，URLProtocol 桩单测）+ 列表工具栏「检查更新」菜单。
- **实际 IPA 发布（上传 OSS + 合清单 + 部署官网）= 另批派工**（需签名产物 + 发布授权，本批只落槽位机制与消费端）。

## 本批证据清单（`<tmp>/app-native-b5-20261223/evidence/`）

- `device-matrix-readings.json`（逐腿 JSON 读数）+ `xcodebuild-sim.log`
- 截图：`b5-m1-m2-cold-boot-safearea.png` / `b5-m4-draft-seeded.png` / `b5-m4-draft-restore.png` / `b5-m7-update-available.png` / `b5-m6-*.png`（凭据腿）
- `scroll-perf-*.json`（M3 滚动读数，同 B-3 口径）
- Mac `swift test` / 三腿 xcodebuild 读数 → Finish 回执
