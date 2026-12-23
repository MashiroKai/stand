# Stand Desktop（Tauri 2 桌面宿主）

把 Stand 引擎（JVM / `stand-assembly-*.jar`）收进一个桌面壳里：壳启动时决定「附着到已在跑的引擎」还是「自己拉起引擎子进程」，用一次性的 ticket URL 打开控制台，并常驻系统托盘。B1 做了宿主壳本身；B2 补上 NSIS 安装包（自带 jlink runtime + 引擎 jar）、本机静默安装/卸载验收与 60s 退出宽限；B2b 把全部桌面图标换成方案 A「官网原版书法 S」墨牌并重打安装包；B2-补 交付「更换引擎包（本地 jar）」；B3-① 交付「检查更新（官网清单）」清单来源引擎换包。整包更新（壳 + runtime + jar 一起更新）仍未做（等官网清单桌面槽位上生产后再接）。

## 目录

```
desktop/
  package.json              # 仅声明 @tauri-apps/cli；未接入根 package.json 脚本
  package-lock.json         # 锁定打包用的 @tauri-apps/cli 版本
  packaging/                # 换包链路脚本与文档（build-desktop-installer / swap-engine-jar / rollback-engine-jar / README）
  ui/index.html             # 启动失败时的本地兜底页（frontendDist）
  src-tauri/
    Cargo.toml / build.rs
    tauri.conf.json         # productName "Stand Desktop"，identifier space.mystand.desktop，bundle targets ["nsis"]，resources bundle/engine→engine、bundle/runtime→runtime，nsis.installMode=currentUser，nsis.installerIcon/uninstallerIcon=icons/icon.ico
    capabilities/default.json
    icons/
    src/
      main.rs               # 入口：决策→窗/托盘/日志/退出；--swap-jar 启动换包；托盘「更换引擎包（本地 jar）」
      config.rs             # 数据根与端口解析 + --swap-jar/--expect-sha256 解析（含单测）
      engine.rs             # 健康探测 / Attach·Launch·Refuse 判定 / 子进程拉起与停止 / STOP_GRACE / 残留 .pid 清理（含单测）
      swap.rs               # 更换引擎包（本地 jar）：sha256 校验→暂存→备份→原子切换→回滚（含单测）
      update.rs             # 检查更新（官网清单）：清单拉取/解析/版本序/下载校验/verdict（含单测）
      http.rs               # loopback HTTP（GET/POST，ureq）
      auth.rs               # ticket URL 获取与重试、URL 脱敏（含单测）
    bundle/                 # 打包暂存（不入库，见 .gitignore）：bundle/engine/stand-assembly-*.jar + bundle/runtime/（jlink 产物）
  evidence/                 # 取证（B1 见 evidence/b1-20261219-235144/；B2 见 evidence/b2-20261220-0137/；B2b 见 evidence/b2b-icon-20261220-0216/；换包批次见 D:\stand\stand\.stand\tmp\desktop-app-swap-20261221\）
```

## 怎么跑（开发 / 验收）

前置：Rust 工具链（`cargo`）、WebView2 Runtime、JDK 21（或任意可用的 `java`）、一个已构建好的引擎 jar（仓库根 `target/scala-3.5.2/stand-assembly-*.jar`，本壳不负责构建 jar）。

```bash
# 1) 构建（产物 desktop/src-tauri/target/debug/stand-desktop.exe）
cd desktop/src-tauri
cargo build

# 2) 运行（示例：隔离数据根 + 隔离端口，避免碰到正在跑的实例）
cd ..
STAND_DESKTOP_JAVA="C:/Program Files/Eclipse Adoptium/jdk-21.0.13.10002-hotspot/bin/java.exe" \
STAND_DESKTOP_JAR="D:/stand/stand/target/scala-3.5.2/stand-assembly-2026.12.15-beta.1.jar" \
./src-tauri/target/debug/stand-desktop.exe --home "<隔离数据根>" --port 6181
```

- 也可以 `npm install && npm run tauri dev`（需要 Node）；B1 的取证走的是上面的 `cargo build` + 直接运行 exe。
- 日志：`<数据根>/logs/desktop-shell.log`（壳）与 `<数据根>/logs/desktop-engine.log`（引擎 stdout/stderr）。
- 单测：`cd desktop/src-tauri && cargo test`（41 项：数据根/端口优先级、Attach/Launch/Refuse 判定、health 解析、ticket/脱敏、残留 `.pid` 清理、换包/更新校验、同设备单实例锁与 focus 通道）。

### 引擎二进制解析顺序

| 项 | 顺序 |
|---|---|
| jar | 环境变量 `STAND_DESKTOP_JAR` → `<exe 同目录>/engine/stand-assembly-*.jar`（取文件名最新） |
| java | 环境变量 `STAND_DESKTOP_JAVA` → `<exe 同目录>/runtime/bin/java.exe` → PATH 上的 `java` |

安装布局就是按此排布：`Stand Desktop\stand-desktop.exe` + `runtime\bin\java.exe` + `engine\stand-assembly-*.jar` 同目录。

## 打包（NSIS，B2）

产出一个自带运行时的 NSIS 安装包（`installMode=currentUser`，不需要管理员权限）：

> **fresh checkout 注意（B3-① 起）**：`src-tauri/bundle/{engine,runtime}` 已以 `.gitkeep` 占位入库（`.gitignore` 只放行占位文件），否则 tauri-build 校验 `resource path bundle\engine doesn't exist` 会让 fresh worktree 的 `cargo build` 直接失败（B2 加 resources 后引入的回归，本批修复）。打包时按下面步骤暂存真实 jar/runtime，占位文件一并入库无副作用。

```bash
# 1) 暂存运行时（jlink，JDK 21；模块表见下）
jlink --add-modules java.base,java.desktop,java.logging,java.management,java.naming,java.net.http,java.sql,jdk.crypto.ec,jdk.unsupported \
      --strip-debug --no-man-pages --no-header-files --compress zip-6 \
      --output desktop/src-tauri/bundle/runtime
# 2) 暂存引擎 jar（从本机 stand 数据根只读复制，保持原文件名）
mkdir -p desktop/src-tauri/bundle/engine
cp "/c/Users/admin/AppData/Local/stand/stand-assembly-2026.12.18-beta.4.jar" desktop/src-tauri/bundle/engine/
# 3) 构建
cd desktop && TAURI_BUNDLER_TOOLS_GITHUB_MIRROR="https://gh-proxy.com" npm run tauri build
```

- **运行时模块表**：`packaging/jlink-modules.txt` 是 [FROZEN 2026-09-06] 冻结文件，**不改它**；桌面打包在冻结清单之上**额外加 `java.sql`**。原因：beta.4 引擎若缺 `java.sql`，每 ~10s 抛 `NoClassDefFoundError: java/sql/Connection`（DelegateTtlSweep → DelegateIndex）并 exit 1，壳 watcher 无限重启。加了 `java.sql` 后，staged 冒烟 25s 与安装版连续运行 6m32s 均 0 次该错误。
- **resources 映射**（`tauri.conf.json`）：`bundle/engine → engine`、`bundle/runtime → runtime`，安装后与 exe 同目录。`bundle/engine/desktop-install.marker`（随包入库，`.gitignore` 白名单放行）随 resources 一并装到 `engine\` 下：引擎按自身 jar 同目录识别该标记判「应用安装形态」，拒收脚本式远端/应用内更新（D-2，2026-12-23，守卫见引擎 `RemoteUpdateAction.installFormRefusalFor` 与 `UpdateCoordinator` 早期闸）；暂存真实 jar 的 `mkdir -p` + `cp` 步骤不会动它。
- **构建环境**：Tauri CLI 把 NSIS 工具下载到用户目录 `C:\Users\admin\AppData\Local\tauri\`（不装全局软件、无 UAC）；`TAURI_BUNDLER_TOOLS_GITHUB_MIRROR` 只影响工具下载源。
- **产物**（不入库：`desktop/src-tauri/bundle/` 与 `target/` 已 gitignore，只在证据里记路径/大小/哈希）：

| 项 | 值 |
|---|---|
| 路径 | `desktop/src-tauri/target/release/bundle/nsis/Stand Desktop_0.1.0_x64-setup.exe` |
| 大小 | 187,863,108 字节（179.16 MiB） |
| SHA256 | `5c45ff6b714745b6d9c4e38a4187964420f116aa20104541c2a4d3cdef4ca746` |

（上表为 B2b 换图标后的最终包。B2 首次打包产物 187,853,461 字节 / SHA256 `25aa81d1…e55e30` 已被此包取代；B2b 安装实测见 `evidence/b2b-icon-20261220-0216/`：169 文件 / 231,139,737 字节，`stand-desktop.exe` 9,655,296、`uninstall.exe` 88,211。）

- `__TAURI_BUNDLE_TYPE` 环境变量警告出现在给 exe 打 bundle 类型信息时，无害，构建 exit 0。
- 包内布局（安装后 169 文件 / 231,137,177 字节）：`stand-desktop.exe`（9,658,368）+ `uninstall.exe`（82,579）+ `engine\stand-assembly-2026.12.18-beta.4.jar`（170,714,042）+ `runtime\`（jlink 镜像，含 `java.sql@21.0.13.1`）。jar 源文件 SHA256 `18ad62fc…2264fad`（只读复制，未改）。

## 安装 / 卸载（B2 实测）

- **安装**：双击或 `Stand Desktop_0.1.0_x64-setup.exe /S` 静默安装（本机实测 exit 0、无 UAC）。`installMode=currentUser` → 装到 `%LOCALAPPDATA%\Stand Desktop`；写开始菜单 `Stand Desktop.lnk`（用户 Programs）；写卸载项 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Stand Desktop`（DisplayName=Stand Desktop, DisplayVersion=0.1.0, Publisher=mystand）。
- **卸载**：开始菜单/应用列表的卸载项或 `"%LOCALAPPDATA%\Stand Desktop\uninstall.exe" /S`（本机实测 exit 0）。卸载删除安装目录、开始菜单快捷方式、HKCU 卸载项；**数据保留**——静默卸载不会删 `%LOCALAPPDATA%\space.mystand.desktop`（NSIS 删除数据需勾选删除数据复选框），更不会触碰 `--home` 指定的隔离数据根。
- **安装版验收（B2）**：用隔离数据根运行（`--home <worktree>/.stand/tmp/desktop-home-b2 --port 6182`），壳日志确认引擎由安装目录的 `runtime\bin\java.exe` + `engine\stand-assembly-2026.12.18-beta.4.jar` 拉起（`engine ready pid=8120 version=Some("2026.12.18-beta.4")`），窗口显示已认证控制台，全程未碰生产 `:6138`（PID 60916）与 `~/.stand`。卸载后隔离数据根 280 文件 / 3,459,860 字节原样保留。
- **B2b 卸载实测注意**：本构建的 `uninstall.exe /S` 仍会弹出 NSIS 确认对话框（含「Delete the application data」复选框，默认不勾选，见 `14-uninstaller-dialog.png`）——不是完全静默；点 `Uninstall` 后才真正卸载（exit 0 只代表启动器返回）。不勾选时只删安装目录、开始菜单快捷方式、HKCU 卸载项，`%LOCALAPPDATA%\space.mystand.desktop`（WebView2 缓存）与 `--home` 隔离数据根保留。

## 更换引擎包（本地 jar，B2-补交付）

「以后换新包 = 桌面版内直接换引擎 jar」，取代手工换包。两个入口同一套代码路径（`swap.rs`）：

- **托盘菜单**「更换引擎包（本地 jar）…」：文件选择器选 jar → 有 `<jar>.sha256` sidecar 则强校验（错则拒装、引擎不动）；没有则弹确认框展示算出的哈希（设计 §五口径：不假装校验过）→ 后台执行：停自有引擎（优雅 60s）→ 备份旧包到 `engine\backup\<旧包名>.prev-<时间戳>`（带 `.sha256`，保 3 份）→ 暂存副本复验哈希后原子换入 → 重启引擎 → `/api/health` 读新版本 → 窗口自动重载、tooltip 更新。壳全程不退出。
- **脚本化** `--swap-jar <jar>`（可加 `--expect-sha256 <hex>`）：摘要必须有（sidecar 或 `--expect-sha256` 二选一，缺则拒装）。壳启动时先校验（校验不过引擎分毫不动），再停自有引擎、换包，然后正常拉起新 jar。对应脚本 `packaging/swap-engine-jar.ps1`（自动停壳→带参重启→health 校验）与 `packaging/rollback-engine-jar.ps1`（取最新备份按 sidecar 校验后原路换回）。

拒装/失败行为：sha256 不符 → `swap: rejected` 落日志、旧版继续服务；新 jar 起不来（`wait_ready` 120s）→ 自动回滚最新备份并重启，旧版继续服务；附着模式（引擎归别的壳管）、`STAND_DESKTOP_JAR` 开发覆盖、exe 旁无安装布局 `engine\`、端口被别的数据根占用 → 拒绝换包。换包只写安装目录（`engine\`、`engine\backup\`），数据根零接触。完整链路与命令见 `packaging/README.md`；隔离验收证据见本批 evidence 目录。

## 检查更新（官网清单，B3-①）

托盘「检查更新（官网清单）…」：读统一发布清单（stable = `https://mystand.space/updates/manifest.json`，beta 同构 `manifest-beta.json`），比 `artifacts.jar.version` 与运行中引擎版本；有新版时确认后下载（强制清单 `sha256` + `sizeBytes` 校验，下载件落系统临时目录用后即删），再走与「更换引擎包」同一套链路（停自有引擎 → 备份 → 原子换入 → 重启 → `/api/health` 验版本，失败自动回滚上一版）。verdict 六种：`up-to-date` / `update-available` / `no-downgrade`（清单版本低于当前引擎不降级）/ `manifest-unavailable`（只报一行，引擎不动）/ `manifest-incomplete`（缺 version 或 artifacts.jar.url/sha256）/ `unknown-current`（引擎版本未知不猜）。

- **通道**：环境变量 `STAND_DESKTOP_CHANNEL=stable|beta` 显式指定；否则当前引擎版本带 `-beta` 后缀 → beta 清单，否则 stable。
- **清单地址覆盖**（镜像引擎 `VersionCheck.manifestUrl` 的解析顺序）：`STAND_DESKTOP_MANIFEST_BETA_URL`（beta 专用）> `STAND_DESKTOP_MANIFEST_URL`（专用）> `STAND_DESKTOP_MANIFEST_BASE_URL`（前缀 + `/manifest[-beta].json`）> 默认 `https://mystand.space/updates/…`。
- **版本序**：与引擎 `VersionCheck.compareVersions` 逐条同构（点分数字、缺段补 0、pre-release 排在裸发布之前、两个 pre 按字典序）。已知冻结语义形态：同日 beta.N ≥ 10 会排得比 beta.9 旧（字典序），次日日期段自然解决；壳侧不另造排序（禁第二套）。
- **安全性质**：确认弹窗前全程只读；附着模式（引擎归另一壳实例）与 `STAND_DESKTOP_JAR` 开发覆盖下发现新版也不换；换包只写安装目录，数据根零接触。
- **测试**：`update.rs` 单测 10 组（版本序对拍、URL 解析、清单容错、六种 verdict 的 mock HTTP 服务器、下载 size-mismatch / 空 body / sha 复验）；`cargo test` 33/33 绿。

## 图标（B2b，方案 A 墨牌书法 S）

品牌规矩：单色墨/纸，不用绿蓝。作者 2026-12-20 01:22 选定方案 A「官网原版书法 S」，替换掉原来的占位蓝紫方块图标。方案文档：`D:\stand-data\projects\stand\.stand\docs\独立App图标方案__20261220_010847.md`。

- **源图**：官方墨牌 1024 PNG（圆角透明通道），`app-icon-ink-1024.png` 33,670 字节，SHA256 `9b96ac02a23351e4affd09aec9fa61a7e82f1be30a308c298051f1c1837f40ce`（只读复制，源文件未改）。
- **生成**：`cd desktop && npm run tauri icon <源图>`（exit 0）→ 覆盖/生成 `src-tauri/icons/` 全套：`icon.ico`、`icon.icns`、`icon.png`、`32x32.png`、`64x64.png`、`128x128.png`、`128x128@2x.png`、`Square30/44/71/89/107/142/150/284/310Logo.png`、`StoreLogo.png`。
- **小尺寸目检**：16px 仍可辨（墨底白笔锋 S）、32px 清晰，无需另做纯 glyph 小尺寸版（`28-sizes-strip.png` / `29-gen-32-16-check.png`）。
- **五处覆盖机制**：
  - 安装程序 / 卸载程序自身图标：`tauri.conf.json` 的 `bundle.windows.nsis.installerIcon` 与 `uninstallerIcon` 设为 `icons/icon.ico`（不设则 NSIS 用它自带图标）。
  - 窗口左上角：exe 内嵌 Windows 图标资源（`build.rs` 增加 `cargo:rerun-if-changed=icons`，否则换图标后 cargo 不重嵌资源）。
  - 快捷方式 / 开始菜单：同 exe 内嵌图标。
  - 任务栏 / 托盘：托盘复用 `app.default_window_icon()`，无独立托盘资源；任务栏用 exe 图标。
- **任务栏图标缓存现象**：Explorer 按 exe 路径缓存任务栏按钮图标。同一路径重装成新图标后，旧进程/旧路径仍显示占位蓝紫方块（`15-taskbar-old-cached-zoom.png`）；把安装目录复制到新路径启动，任务栏按钮立刻是墨牌白 S（`16/17` 对照）；重启 `explorer.exe` 后再启动规范路径实例，任务栏按钮也变为墨牌白 S（`06/07`）。属 Windows 图标缓存，不是打包缺陷。
- **B2b 验收**（隔离数据根 `desktop-home-b2b` + 端口 `6182`，`:6138` PID 60916 与 `~/.stand` 未碰）：开始菜单/快捷方式、任务栏、窗口左上角、托盘 flyout 与右键菜单、安装程序/卸载程序/安装目录 exe 五处均为墨牌白书法 S，卸载与清理核验通过（无残留进程、`:6182` 无监听、无 `.pid` 残留）。

## 数据根与端口

数据根优先级（与引擎单点解析一致，见 `src/config.rs`）：

`--home <dir>` > `STAND_HOME` > `NEBFLOW_HOME` > `%USERPROFILE%\.stand`（即 `~/.stand`）

端口优先级：

`--port <n>` > `NEBFLOW_GATEWAY_PORT` > 默认 `6138`

参数同时接受 `--home=...` / `--port=...` 写法；未知参数忽略（WebView2 运行时会追加自己的参数）。

标准数据根就是 `~/.stand`（不传 `--home`、不设 `STAND_HOME`/`NEBFLOW_HOME` 时的默认值）。**开发与验收一律用隔离数据根 + 6180–6199 端口**，不要指向生产根，也不要占 6138。

### 启动决策（单引擎规则）

壳先探测端口上有没有健康的引擎（`GET /api/health`，属主证明用 loopback 的 `GET /api/shutdown` 返回的 `pid` 与本数据根 `.pid` 比对），再决定：

| 端口状态 | 动作 |
|---|---|
| 无健康响应 | **Launch**：用自己的数据根拉起 `java -jar <jar> start --home <home> --port <port> --no-browser --foreground`，等待 `/api/health` ready（最多 120s），再取 ticket URL |
| 已有 `stand` 引擎就绪，且 `pid` == 本数据根 `.pid` | **Attach**：不再起第二个引擎，直接取 ticket URL 打开 |
| 已有其它产品 / 未就绪 / 别的数据根的引擎 / pid 无法证明 | **Refuse**：不杀、不碰，窗口显示失败原因（提示换 `--port`） |

启动后控制台地址形如 `http://127.0.0.1:<port>?<ticket>`；日志里的 URL 始终脱敏为 `?<redacted>`，不落 ticket。引擎子进程意外退出时壳会退避重启（前 3 次 1s，之后 30s）并用新 ticket 重载窗口（`main.rs` 的 watcher；B1 未做真机故障注入验收）。

**ticket 重试（B2 修复）**：`/api/health` 报 ready 后引擎还要 ~13s 才 `gateway warmup complete (phase=ready)`；这期间 `POST /api/auth/console-ticket` 返回 503 `{"error":"gateway warming up","phase":"warming","retryAfterSec":1}`。旧代码 8 次 × 500ms（~3.5s）就放弃，窗口直接显示原始 JSON 错误。现改为每 1s 重试一次：Launch 30 次（~30s）、Attach 15 次（~15s）；安装版实测拿到 `auth=ticket`，窗口显示已认证控制台。

## 窗口与托盘

- 关闭窗口（X）不会退出：隐藏到托盘，壳与引擎继续跑。
- 托盘图标：左键点击 = 显示主窗口；右键菜单六项：
  - `Show Stand`：显示并聚焦窗口
  - `Hide window`：隐藏窗口
  - `Open data folder`：在资源管理器打开数据根
  - `Open logs folder`：在资源管理器打开 `<数据根>/logs`
  - `更换引擎包（本地 jar）…`：选一个 `stand-assembly-*.jar` 换入（见下节）；附着模式/开发覆盖/无安装布局时置灰
  - `Quit Stand`：壳先向自己拉起的引擎发 `POST /api/shutdown`（带本数据根令牌）请求排空退出，最多等 **60s**（`STOP_GRACE`），超时则 kill 子进程并清理残留 `.pid`，然后壳退出；若是 Attach 模式则不动别人的引擎，只退出壳
- 托盘 tooltip 显示双版本：`Stand Desktop v<壳版本> · engine <引擎版本>`（引擎起后由 `/api/health` 读得）。
- 启动失败时窗口加载本地 `ui/index.html` 并显示失败原因。
- B2 在安装版（隔离数据根 + 6182）上实测：菜单五项齐全（tooltip「Stand Desktop」）；`Hide window` 后窗口消失、壳与引擎存活、`:6182` 仍在监听；`Show Stand` 后窗口恢复并显示控制台；`Quit Stand` 优雅退出，详见下节。`Open data folder` / `Open logs folder` 两项当晚只确认了菜单存在，未点击。

## 退出宽限与退出耗时（B2）

B1 的 15s 宽限在真实窗口场景下不够：点 `Quit Stand` 时引擎 15s 内没退完，壳在 15s 边界强杀子进程，残留 `.pid`。B2 实测与结论：

| 场景 | `/api/shutdown`（202）→ 进程退出 | 备注 |
|---|---|---|
| 无控制台 UI 连接（脚本直启引擎，`ws=0/1024`） | 0.64s / 1.08s；安装版引擎 1.03s | 排水几乎立即结束 |
| **有控制台 UI 连接（安装版 + 窗口打开，`ws=1/1024`）** | **30,869ms**（壳侧 `graceful exit`；点击→java 消失 31,106ms，壳全退 31,349ms） | 排水等满 Ember 的 30s |

根因（源码依据）：`/api/shutdown` 只 complete `gatewayShutdown` Deferred（`HealthRoutes.scala:102-108,206`）；`GatewayMain.scala:4059-4075` 的 `use` 体结束 → 释放 Ember 服务器资源 → 优雅停止按 `ConnGuardConfig.ShutdownTimeout = 30.seconds`（`connguard.scala:113`，由 `GatewayMain.scala:4030` 注入）等待在开连接；控制台的 WebSocket 一直开着，于是等满 ~30.1s（这 30s 内引擎仍在正常应答 HTTP），之后才进入 `.guarantee` 收尾链（`GatewayMain.scala:4076-4098`：`shutting down...` → daemon 停 / LLM 中止 / ts logout / MCP 停 / bridge 停 / release backend）。

结论与修复：
- `STOP_GRACE = 60s`（`engine.rs`）对齐引擎自身的 `ShutdownWatchdog` 总预算 60s（`ShutdownWatchdog.scala:27-30`：Ember 连接排水 30s + `.guarantee` 收尾链 20s + zoneB 取消 5s）：够用、有界，15s 则必然在排水阶段强杀并跳过收尾链。
- 退出后清理：`stop_child` 在子进程收尸后调用 `clear_stale_pid(home, pid)`——仅当 `.pid` 内容仍等于该子进程 pid 时才删 `.pid`，`.pid.meta` 的 `pid` 字段也匹配才连带删；绝不碰别的引擎的 pid 文件（单测 `clear_stale_pid_only_removes_own_pid`，`cargo test` 13 passed）。实测优雅退出后引擎已自删 `.pid`/`.pid.meta`，无残留。
- 可选后续（引擎侧，不在本阶段）：排水时主动关闭/忽略控制台 WebSocket，以省掉常见场景的 30s 等待。

## 证据

### B2b 图标方案 A（`evidence/b2b-icon-20261220-0216/`）

隔离环境：数据根 `<worktree>/.stand/tmp/desktop-home-b2b`，端口 `6182`，安装版；全程未动生产 `:6138`（PID 60916）与 `~/.stand`。新包：`Stand Desktop_0.1.0_x64-setup.exe` 187,863,108 字节（179.16 MiB），SHA256 `5c45ff6b714745b6d9c4e38a4187964420f116aa20104541c2a4d3cdef4ca746`。

| 文件 | 内容 |
|---|---|
| `01-startmenu-lnk-row-zoom.png` / `02-startmenu-lnk-icon-zoom.png` / `03-startmenu-programs.png` / `04-startmenu-lnk-extracted.ico` | 开始菜单/快捷方式：墨底白书法 S + 快捷方式箭头（含从 `.lnk` 提取的 ico） |
| `06-taskbar-icon-zoom.png` / `07-window-taskbar-tray-full.png` | 任务栏按钮放大：墨黑底白书法 S（重启 Explorer 后规范路径实例）；全屏 |
| `05-window-titlebar-icon-zoom.png` | 窗口标题栏左上角：墨牌白 S + 「Stand Desktop」 |
| `08-tray-flyout.png` / `10-tray-flyout-icon-zoom.png` | 托盘 flyout 首枚图标为墨牌白 S |
| `09-tray-menu-all-five-places.png` | 综合图：窗口标题栏墨 S、任务栏按钮墨 S、托盘 flyout 墨 S、托盘右键菜单（Show Stand / Hide window / Open data folder / Open logs folder / Quit Stand） |
| `11-explorer-exe-icons.png` / `13-installed-exe-icon-zoom.png` | 安装目录 exe（应用）资源管理器显示墨牌白 S |
| `12-installer-icon-extract.png` | 从新包安装程序 exe 与 `stand-desktop.exe` 提取的 32×32：均墨牌白 S |
| `14-uninstaller-dialog.png` | 卸载确认框：右上角安装程序墨 S；「Delete the application data」未勾选 |
| `15` / `16` / `17` | 任务栏图标缓存对照：旧缓存蓝紫（15）、副本路径新 exe 立即墨 S（16/17） |
| `18-final-clean.png` | 卸载清理后桌面 |
| `19-pre-install.txt` / `20-post-install.txt` / `21-cleanup.txt` | 安装前基线 / 安装后（lnk、HKCU 卸载项、安装目录 True）/ 卸载清理核验（安装目录、lnk、卸载项均无；无残留进程；`:6182` 无监听；无 `.pid` 残留；`:6138` 60916 与 `:8787` 未动） |
| `22-installer.txt` | 新包路径/大小/SHA256、源图哈希、图标生成命令、构建命令、包布局、验收与任务栏缓存说明 |
| `23-cargo-test.log` / `24-tauri-build.log` / `25-tauri-icon.log` | `cargo test`（13 passed）/ `tauri build` 结尾（exit 0）/ `tauri icon` 日志 |
| `26a-shell-log-copy-path.txt` / `26b-shell-log-canonical.txt` / `27-state-after-quit.txt` | 副本路径与规范路径两次安装版运行的壳日志（engine ready pid=47040；graceful exit 30,854ms）/ 退出后状态 |
| `28-sizes-strip.png` / `29-gen-32-16-check.png` | 生成图标各尺寸条带与 32/16 放大目检 |

### B2（`evidence/b2-20261220-0137/`）

隔离环境：数据根 `<worktree>/.stand/tmp/desktop-home-b2`，端口 `6182`，安装版（`%LOCALAPPDATA%\Stand Desktop` 下的 exe + 自带 runtime + 自带 jar），全程未动生产 `:6138`（PID 60916）与 `~/.stand`。

| 文件 | 内容 |
|---|---|
| `01-firewall-prompt.png` | 首次监听触发 Windows 安全中心弹窗（OpenJDK Platform binary / Eclipse Adoptium），已点「取消」 |
| `02-defect-warming-json.png` | 修复 ticket 重试前的缺陷现场：窗口显示原始 503 JSON `{"error":"gateway warming up",…}` |
| `03-window-console-authenticated.png` / `03b-taskbar-tray-icon-zoom.png` | 修复后：安装版窗口显示已认证控制台 UI；任务栏托盘 Stand 图标 |
| `04-tray-flyout.png` / `04b-tray-flyout-zoom.png` | 任务栏托盘溢出 flyout，Stand 紫色 S 在 6 个图标中 |
| `05-tray-menu.png` / `05b-tray-menu-zoom.png` | 右键菜单五项 + tooltip「Stand Desktop」 |
| `06-after-hide.png` / `07-tray-flyout-after-hide-zoom.png` | 点 `Hide window` 后窗口消失、托盘图标仍在 |
| `08-after-show.png` | 点 `Show Stand` 后窗口恢复，显示控制台 UI |
| `09-tray-menu-before-quit-zoom.png` | Quit 前菜单 |
| `10-after-quit.png` | 点 `Quit Stand` 后：无 Stand 窗口、无托盘图标 |
| `11-after-uninstall.png` | 卸载后桌面 |
| `pre-install.txt` / `post-install.txt` / `post-uninstall.txt` | 安装前基线 / 安装后（开始菜单 lnk、HKCU 卸载项、安装目录 True）/ 卸载后（三项均清除，与基线一致；`:6138` PID 60916 全程未动） |
| `install-files.txt` | 安装目录清单：169 文件 / 231,137,177 字节 |
| `data-retained.txt` | 卸载结果 + 隔离数据根保留（280 文件 / 3,459,860 字节）+ 生产 `:6138` health 200 |
| `cleanup-after-quit.txt` | Quit 后核验：壳/引擎进程已无、`:6182` 无监听、`:6138` 60916 未动且 health 200、无 `.pid` 残留、`~/.stand` 未改 |
| `shell-log.txt` | 整份 `desktop-shell.log`（11 行：Launch→ready→`auth=ticket`→quit，含 `graceful exit, 30869ms; grace=60s`） |
| `engine-log-tail.txt` | 引擎日志：版本行 `stand 2026.12.18-beta.4`、`gateway warmup complete`、关闭时间线（door→202→CoordinatedShutdown→30s 排水→shutting down→bridge stopped）、`NoClassDefFoundError` 计数 0 |
| `installer.txt` | 安装包路径/大小/SHA256、构建命令、resources 映射、jar 源哈希、jlink 命令与模块清单（含 `java.sql`） |
| `measure-shutdown.txt` | 退出耗时双场景测量 + 源码依据 + 结论（60s 必要且够用） |
| `tray-verify.txt` | 托盘五项、Hide/Show/Quit 实测记录与坐标 |
| `smoke-runtime.txt` | staged runtime+jar 冒烟（25s 无 NoClassDefFoundError、1.08s 退出、.pid 清理） |
| `cargo-test.log` / `tauri-build.log` | `cargo test`（13 passed）与 `tauri build` 结尾 |

### B1（`evidence/b1-20261219-235144/`）

隔离环境：数据根 `<worktree>/.stand/tmp/desktop-home`，端口 `6181`，引擎 `stand-assembly-2026.12.15-beta.1.jar`（未重新打 jar），全程未登录、未配对。

| 文件 | 内容 |
|---|---|
| `01-window.png` | 首次启动：窗口加载控制台 UI + Windows 防火墙询问弹窗（已「取消」/未放行） |
| `02-desktop-ready.png` | 取消防火墙弹窗后：窗口就绪，控制台插件页（34 技能 · 0 MCP），任务栏可见 Stand 托盘图标 |
| `03-tray-flyout.png` / `03b-tray-flyout-crop.png` | 托盘溢出 flyout 打开，Stand 图标在其中 |
| `04-tray-menu.png` / `04b-tray-menu-crop.png` | 右键托盘图标：上下文菜单五项 |
| `04c-tray-menu-tooltip.png` / `04d-tray-menu-tooltip-crop.png` | 再次打开菜单，tooltip「Stand Desktop」 |
| `05-after-hide.png` | 点 `Hide window` 后窗口消失，托盘图标仍在（壳 PID 65524 / 引擎 PID 36940 均存活） |
| `06-show-stand-webview-prompt.png` / `06b-webview-prompt-crop.png` | 点 `Show Stand` 后窗口恢复；左上叠 WebView2 剪贴板权限提示（`http://127.0.0.1:6181 想要 查看复制到剪贴板的文本和图像`），本次点「阻止」、未授权 |
| `07-show-stand-clean.png` / `07b-show-stand-crop.png` | 关闭提示后的干净窗口：标题「Stand Desktop」+ 完整控制台插件页 |
| `08-before-quit-tray-menu.png` | Quit 前的托盘菜单 |
| `09-after-quit.png` | 点 `Quit Stand` 后：无 Stand 窗口、无托盘图标，仅剩背景窗口 |
| `engine-health.json` | 引擎就绪时 `GET /api/health` 的响应 |
| `shell-log.txt` | `<数据根>/logs/desktop-shell.log`（Launch → ready → ticket(redacted) → quit） |
| `engine-log-tail.txt` | `desktop-engine.log` 末尾 30 行（含 `shutdown door: drain/exit requested by authorized loopback owner`） |
| `cargo-build.log` / `cargo-test.log` | `cargo build` 结尾（0 warning）与 `cargo test` 结果（12 passed） |
| `cleanup-verify.txt` | 退出后核验：壳/引擎进程已无，`:6181` 无监听，生产 `:6138`（PID 60916）未动，quit 日志行 |

## 切换控制台（本地直面）= 门户交接（2026-12-23 修复批）

桌面壳的控制台开在本引擎自伺服面（`http://127.0.0.1:<port>?<ticket>`）。引擎不是中继、无法按 WS `?device=` 作用域路由到对端（引擎侧只有一条 `logDeviceScopeUpgrade` WARN，`WebSocketRoutes.scala`），本引擎帧又被前端来源守卫永久拒绝 ⇒ 在壳里就地切对端曾永远停在加载态（作者 2026-12-23 Mac 报障，daemon.out 四条 WARN 实锤）。

修复（`deviceSwitch.js`）：本地直连源（`isLocalConsoleOrigin()`：`http:` 源 / 环回主机）上切**在线对端** ⇒ 不就地改写作用域，改导航 `<portalUrl>?device=<peerId>`（门户铸一次性票 → 目标设备控制台，即手机登录先行链的既有入口）；切回**本机**（恢复路径）与中继面（网页控制台）就地切换零回归，近路探测照旧把本机控制台跳回本地直连面——本地快速通道（文件零隧道）不回退。设计文档：vault `桌面壳切换控制台根因与多开方案__20261223_183500.md`。

## 多开：托盘「新建控制台窗口（多开）」（2026-12-23）

托盘右键新增菜单项：同引擎附着开一个副控制台窗口（标签 `console-<n>`、标题 `Stand · Console <n>`），窗口加载**全新**一次性 ticket URL（票据一次性，主窗口那张已消费）。副窗口不挂 watcher（引擎死活由主窗口 watcher 管）、关闭即销毁、托盘不增项。副窗口内切对端走上面的门户交接 ⇒「主窗口 = 本机 + 副窗口 = 对端」同时控制不同设备。

方案取舍：多**窗口**胜过多**实例**——两份壳要两份数据根/端口（Attach/Refuse 单实例规则互相挡路），内存托盘双倍；壳内多 WebView 标签 = 自造窗口管理，不做。未做（登记）：设备行「在新窗口打开」直达腿、副窗口托盘聚合。

## 同设备单实例（接管）（2026-12-23）

作者 2026-12-23 22:08 裁定：桌面壳必须「同设备单实例」——第二个壳进程指向同一设备（同一数据根）时不得并排成第二窗，必须**接管**：激活既有实例的窗口（可见反馈），第二进程随即退出；「多实例」指可以同时开**不同设备**的控制台（不受此闸影响）。

- **判键 = 数据根**（`--home`/`STAND_HOME`/… 解析结果，canonicalize 归一拼写）：NebLink 设备身份（deviceId + 凭证）落在数据根下（`<dataRoot>/neblink/device.json`），同根 = 同设备。这与引擎侧「单机单引擎规则」（设计件 `桌面应用自带引擎_模型修订与段2重估` §四）同源同键，也是 #5401（同机多实例复用同一设备身份互踢死循环）在壳侧的硬闸：一壳一根 ⇒ 一引擎，不给共享设备身份留口。
- **机制**（std-only，零新依赖，`src/single_instance.rs`）：进程对 `<home>/desktop-shell.lock` 取 OS 咨询锁持有至进程生命周期（进程死亡锁自动释放，文件永不删除——崩溃安全）；属主随即绑 `127.0.0.1:0` 回环 focus 监听并把端口写进 `<home>/desktop-shell.focus`。
- **接管**：第二进程 `try_lock` 失败 → 读端口文件 → 发 `show` → 属主激活主窗口（show/unminimize/set_focus；信号先于窗口建成则记 pending、setup 建窗后补激活）→ 第二进程在任何引擎附着/拉起、任何窗口/托盘建立之前 `exit(0)`。日志（双端）落在 `<home>/logs/desktop-shell.log` 的 `single-instance:` 行。
- **跨设备不拦**：不同 `--home`（多租户分槽）各持各的锁文件，并存如常（实测：home-a/6181 控制台 + home-b/6182 失败窗并立）；托盘「新建控制台窗口（多开）」是同进程多窗，与进程锁零交集。
- **`--swap-jar` 与锁并存**：锁被持有时 `--swap-jar` 拒绝执行并显式留痕（`stop the shell first — packaging/swap-engine-jar.ps1 does this automatically`）后接管退出——不会静默空转让脚本误报成功；文档化正路本就是先停壳再带参重启。
- **单测**：`cargo test` 41/41（本批新增 5 项：锁排他性与 drop 释放、同根异拼写归一、focus 端口读写与垃圾容错、信号激活 owner、陈旧端口文件重试窗）。
- **实测**（debug exe，隔离根/端口）：同根双开 P2 `exit=0` 58ms 退出 + 双端接管日志 + P1 窗口激活；跨根并存两窗并立；`--swap-jar` 锁被持有 87ms 拒绝。证据：`evidence/single-instance-20261223-224842/`。截图类取证 NOT-RUN（本会话桌面工具身份闸拒访），以退出码/双端日志/进程清单作证据。

## 已知现象与限制

- **整包更新**（壳 + runtime + jar 一起更新）未做，等段 1 版本同步合入后再接；本批补齐的是设计 §五的「本地包」换 jar 路径，发布清单 stable/beta 来源仍未做。
- **换包（B2-补）边界**：附着模式不换包（菜单置灰）。引擎侧「应用安装形态守卫」已随 D-2 落引擎（`InstallLayout.isDesktopAppInstall` + `RemoteUpdateAction.installFormRefusalFor` + `UpdateCoordinator` 早期闸，2026-12-23）：新装的引擎带 `desktop-install.marker` 即拒收脚本式远端/应用内更新；对**已装的旧应用引擎**（jar 内无守卫）从控制台发远端更新仍会换掉壳托管的包——生产 :6138 在换上带守卫的 jar 之前不要对其发远端更新。
- **Attach 路径**只过了单测（`engine::tests::same_home_attaches` 等），未在真机做「先起引擎再开壳附着」的端到端验收；`--home` 指向标准根 `~/.stand` 的真机验收也未做（红线：只用隔离数据根）。
- **托盘 watcher 的自动重启**只用单测与代码走读覆盖，未做真机 kill 引擎验收。
- **`Open data folder` / `Open logs folder`** 菜单项在 B2 只确认存在，未点击验收。
- **防火墙提示**：引擎 JVM 首次监听会触发 Windows 安全中心询问（B2 安装版显示 `OpenJDK Platform binary` / Eclipse Adoptium），两次验收均点「取消」，不影响回环访问。
- **WebView2 剪贴板权限提示**：`Show Stand` 后控制台页面可能弹出「查看复制到剪贴板的文本和图像」提示；B1 选择「阻止」并继续，未修改页面权限。
- **退出 30s 现象（已解释，非缺陷）**：有控制台 UI 连接时引擎排水等满 Ember `ShutdownTimeout=30s`；壳宽限已放宽到 60s，优雅退出耗时 30.9s（无 UI 时 0.64–1.08s）。引擎侧可后续优化，不在本阶段。
- **`__TAURI_BUNDLE_TYPE` 警告**：打包时 Tauri CLI 打印，无害，exit 0。
