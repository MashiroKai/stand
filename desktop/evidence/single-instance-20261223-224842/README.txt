# 同设备单实例（接管）实测记录 — 台账 #6021

- 日期：2026-12-23 22:48–22:50 (+08:00)
- 机器：DESKTOP-SPE3UDA（Windows 11）
- 分支：`feat/desktop-single-instance-20261223`（自 feat/base `84d4ce1b7` 切出，worktree 检出）
- 被测件：`desktop/src-tauri/target/debug/stand-desktop.exe`（cargo build dev，本批源码）
- 隔离面：数据根 `<repo>/.stand/tmp/desktop-si-20261223/home-{a,b}`，端口 6181/6182；
  全程未碰生产 `:6138`、`~/.stand` 与已安装生产壳（PID 28132，`%LOCALAPPDATA%\Stand Desktop`）。

## cargo test（先于实测）

`desktop/src-tauri cargo test`：**41 passed / 0 failed**（既有 36 + 本批新增 5：
lock_is_exclusive_and_released_on_drop / same_root_different_spellings_share_one_lock /
focus_port_round_trip_and_garbage_tolerance / signal_focus_activates_owner_once /
stale_port_file_is_retried_until_fresh_owner_appears）。
注：首轮曾发现测试自身缺陷（对守护线程 `join()` 永久阻塞）与重试窗过紧两处，已修，属测试件修正非产品代码返工。

## 腿 A2 — 同设备双开 → 接管退出（PASS）

前置：P1（PID 8716）`--home home-a --port 6181` + `STAND_DESKTOP_JAR=…stand-assembly-2026.12.15-beta.1.jar`
→ primary 锁 + focus 监听（127.0.0.1:50165）→ decision=Launch → 引擎 pid=16252 ready（6181）。
P2 同 `--home home-a --port 6181` 直接前台运行：

- `P2_exit=0 elapsed=58ms`（在任何窗口/托盘/引擎动作之前退出，exit 0）
- P2 日志（home-a/logs/desktop-shell.log）：
  - `single-instance: takeover — another shell instance already owns this data root; focusing its window and exiting`
  - `single-instance: existing instance activated (show sent)`
- P1 侧：信号先于窗口建成到达（P1 正处 ticket 铸造重试链）→ 走 pending 路径：
  - `single-instance: takeover signal before window setup — focus deferred to setup`
  - 随后 `single-instance: deferred takeover focus applied` + `tray icon built`
- 进程清单复核：stand-desktop 仅剩 P1（8716）+ 生产壳（28132），P2 已不在。

## 腿 B — 跨设备（不同数据根）两窗并存（PASS）

P3（PID 19600）`--home home-b --port 6182`（无 jar，走启动失败窗形态）：

- P3 拿到自己的锁：`single-instance: primary for this data root` + `focus listener ready on 127.0.0.1:55759`
- `window built: Stand Desktop — no engine jar found …` + `tray icon built`，进程持续存活
- 复核：8716（home-a，控制台）与 19600（home-b）并立，互不拦截、互不焦点抢占

## 腿 C — 锁被持有时 `--swap-jar` 拒绝腿（PASS）

P4 `--home home-a --port 6181 --swap-jar <dummy.jar> --expect-sha256 deadbeef`：

- `P4_exit=0 elapsed=87ms`；日志：
  - `single-instance: another shell instance owns this data root; --swap-jar refused (stop the shell first — packaging/swap-engine-jar.ps1 does this automatically)`
  - `single-instance: takeover — …` / `existing instance activated (show sent)`
- P1 侧（此时窗口已存在）走直接激活路径：`single-instance: takeover signal served — existing window activated`
- 语义：换包链在被单实例闸拦下时**显式留痕并指路**，不会静默空转
  （文档化正路：`packaging/swap-engine-jar.ps1` 本就先停壳再带 `--swap-jar` 重启）。

## 激活反馈路径覆盖

两条路径均有实证：① setup 前到达 → pending → 窗口建成即补激活（腿 A2）；
② setup 后到达 → focus 线程直接 show/unminimize/set_focus（腿 C）。

## NOT-RUN 登记表

| 腿 | 状态 | 原因 |
|---|---|---|
| 截图取证（接管后窗口前台视觉帧） | NOT-RUN | 本会话 `desktop_list_windows` / `desktop_screenshot` 均报「requires a trusted execution identity; access denied」（工具身份闸），无法出图；以退出码、双端日志、进程清单、窗口标题清单作证据 |
| 安装版（NSIS `%LOCALAPPDATA%`）双开实测 | NOT-RUN | 生产壳（PID 28132）正在服务作者，不可对其双开干扰；接管闸在 `main()` 最前、与安装/调试形态无关，debug exe 实测即同一代码路径 |
| 跨设备全真腿（home-b 亦起真引擎，两台引擎并存） | NOT-RUN | 本机内存双 JVM 无必要：腿 B 已证壳层互不拦截；引擎侧多根并存由既有 engine::decide/Refuse 与引擎自身单实例闸负责（不在本批改动面） |

## 清理

实测后：taskkill /T 精确 PID（8716/19600 及其引擎子进程）→ 复核 6181/6182 无监听、
无残留 java、生产壳 28132 未动 → 隔离数据根整目录删除（`.pid` 等临时态随目录消失）。
