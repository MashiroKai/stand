# Stand Desktop（Tauri 2 桌面宿主）

把 Stand 引擎（JVM / `stand-assembly-*.jar`）收进一个桌面壳里：壳启动时决定「附着到已在跑的引擎」还是「自己拉起引擎子进程」，用一次性的 ticket URL 打开控制台，并常驻系统托盘。B1 阶段只做宿主壳本身；安装包（NSIS）、整包更新、卸载器归 B2。

## 目录

```
desktop/
  package.json              # 仅声明 @tauri-apps/cli；未接入根 package.json 脚本
  ui/index.html             # 启动失败时的本地兜底页（frontendDist）
  src-tauri/
    Cargo.toml / build.rs
    tauri.conf.json         # productName "Stand Desktop"，identifier space.mystand.desktop，bundle targets ["nsis"]
    capabilities/default.json
    icons/
    src/
      main.rs               # 入口：决策→窗/托盘/日志/退出
      config.rs             # 数据根与端口解析（含单测）
      engine.rs             # 健康探测 / Attach·Launch·Refuse 判定 / 子进程拉起与停止（含单测）
      http.rs               # loopback HTTP（GET/POST，ureq）
      auth.rs               # ticket URL 获取、URL 脱敏（含单测）
  evidence/                 # 取证（B1 见 evidence/b1-20261219-235144/）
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
- 单测：`cd desktop/src-tauri && cargo test`（12 项：数据根/端口优先级、Attach/Launch/Refuse 判定、health 解析、ticket/脱敏）。

### 引擎二进制解析顺序

| 项 | 顺序 |
|---|---|
| jar | 环境变量 `STAND_DESKTOP_JAR` → `<exe 同目录>/engine/stand-assembly-*.jar`（取文件名最新） |
| java | 环境变量 `STAND_DESKTOP_JAVA` → `<exe 同目录>/runtime/bin/java.exe` → PATH 上的 `java` |

安装布局（B2 的 NSIS 包按此排布）：`Stand Desktop.exe` + `runtime/bin/java.exe` + `engine/stand-assembly-*.jar` 同目录。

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

## 窗口与托盘

- 关闭窗口（X）不会退出：隐藏到托盘，壳与引擎继续跑。
- 托盘图标：左键点击 = 显示主窗口；右键菜单五项：
  - `Show Stand`：显示并聚焦窗口
  - `Hide window`：隐藏窗口
  - `Open data folder`：在资源管理器打开数据根
  - `Open logs folder`：在资源管理器打开 `<数据根>/logs`
  - `Quit Stand`：壳先向自己拉起的引擎发 `POST /api/shutdown`（带本数据根令牌）请求排空退出，最多等 15s，超时则 kill 子进程，然后壳退出；若是 Attach 模式则不动别人的引擎，只退出壳
- 启动失败时窗口加载本地 `ui/index.html` 并显示失败原因。

## 证据（B1，`evidence/b1-20261219-235144/`）

隔离环境：数据根 `D:/stand/stand/.stand/worktrees/app-stage2-desktop-host-20261219/.stand/tmp/desktop-home`，端口 `6181`，引擎 `stand-assembly-2026.12.15-beta.1.jar`（未重新打 jar），全程未登录、未配对。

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

## 已知现象与限制（B2 之前）

- **安装包未做**：本机未装 NSIS / WiX，未安装任何全局软件；`tauri.conf.json` 已声明 `bundle.targets = ["nsis"]`，实际打包、安装、卸载保留数据留给 B2。
- **整包更新**（壳 + runtime + jar 一起更新）未做，留 B2。
- **Attach 路径**只过了单测（`engine::tests::same_home_attaches` 等），未在真机做「先起引擎再开壳附着」的端到端验收；`--home` 指向标准根 `~/.stand` 的真机验收也未做（红线：只用隔离数据根）。
- **防火墙提示**：引擎 JVM 首次监听会触发 Windows 安全中心询问（`neblink-server`），本次点「取消」，不影响回环访问。
- **WebView2 剪贴板权限提示**：`Show Stand` 后控制台页面可能弹出「查看复制到剪贴板的文本和图像」提示；本次选择「阻止」并继续，未修改页面权限。
- **Quit 退出时序**：壳在点 `Quit Stand` 时先请求引擎 `/api/shutdown`（引擎日志确认收到并开始 CoordinatedShutdown），但子进程在 15s 宽限期内没有退出完成（日志仍持续出现 sidecar supervisor 周期行，未见优雅退出完成行），最终在 15s 边界被壳停止（约 15s 后壳与引擎 PID 均消失、端口释放）；`.pid` 文件留在数据根（36940），下次启动因端口无健康响应会走 Launch，不受影响。「引擎优雅退出耗时」建议在 B2 复核（加宽宽限期或排查引擎退出阻塞）。
- 托盘 watcher 的自动重启只用单测与代码走读覆盖，未做真机 kill 引擎验收。
