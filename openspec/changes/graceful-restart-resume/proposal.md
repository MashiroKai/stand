# Proposal — graceful-restart-resume（重启不等任务：工具边界让出 → 重启 → 直接续跑）

作者原令（2026-12-14 22:06，网页控制台，逐字）：

> 重启不等待任务结束，而是直接参考我们9.19版本的nebflow。在工具执行边界停住，然后重启之后优雅的不中断直接续跑。（这里需要立设计调研批和实现批）

## 1. 用户问题

重启 stand 时，引擎要先等正在跑的工作结束才肯走：更新链路默认 `RestartMode.WaitIdle(300_000)`（`src/main/scala/nebflow/core/hotupdate/UpdateTypes.scala:44`），界面重启命令另有一套 600 秒默认（`src/main/scala/nebflow/gateway/WsSystemHandlers.scala:80`）。超时就取消本次重启（`src/main/scala/nebflow/core/hotrestart/HotRestart.scala:259-273`）。作者的体感是「重启被任务拖住」，明确否掉这套。

第二层问题是同一件事的另一半：真正"直接重启"的那条腿（`RestartMode.RestartNow`，2026-12-01 落地，`HotRestart.scala:1104-1120`）**被后台任务硬拦**——只要有一个等待型或 persistent 型 bg 任务在跑就拒绝重启（`HotRestart.scala:227-238`）。所以「不等任务」这条路今天也不通。

## 2. 本批要达成的行为

1. **重启不被任何在飞工作拖住**：调用方发出重启后，最多让出边界 3 秒（可配，硬上限 10 秒），然后无条件切换；不再有 300 秒/600 秒的等待窗，也不再有"超时取消重启"。
2. **在飞会话在工具执行边界停住**：当前这次工具调用的结果落盘后不再发起下一轮 LLM 调用，落盘确认后让出。这是"不丢工具结果"的机械保证。
3. **重启后自动续跑**：每个在飞会话由既有恢复腿接回，转录末条仍是工具边界的 `tool_result`（无感续跑），并额外带一行"本会话经历过一次重启"的事实说明，避免重复已完成步骤。
4. **后台任务、远程设备任务、定时任务不再阻塞重启**：改为记账式处置（谁被杀、谁在重启后仍可查、谁断了输出腿），重启后如实通报，不再静默丢。
5. **调用方统一**：应用内更新、`stand restart --hot`、网页远程重启、P2P 远程更新、中继隧道、热更换模板全部走同一个门与同一张回执。
6. **三端文案统一**：确认框、进度、重启后回来的一句话里不再出现「等任务结束」「最多 5 分钟」。

## 3. 范围

本批（设计批）只产出规范与设计，不改产品代码：

- `openspec/changes/graceful-restart-resume/{proposal,design,tasks}.md`
- `openspec/changes/graceful-restart-resume/specs/graceful-restart-resume/spec.md`
- `openspec/changes/graceful-restart-resume/trace.json`
- 设计图 `openspec/changes/graceful-restart-resume/figs/*.png`

实现由后续四个独立可绿的批完成（见 `design.md` §10 与 `tasks.md`）。

## 4. 非目标

- 不做「重启后自动拉起 persistent 后台服务」（作者未要求；本批只要求如实记账 + 通报）。
- 不做 MCP 子进程状态跨进程迁移（随进程 stop，重启后按配置重连，现状即正确）。
- 不改 9.19 之前的历史分支，不动 `archive/*`。
- 不改 `VERSION`、branch-policy、发布线。
- 不改 flow 节点的崩溃恢复判据（`ProjectCrashRecovery` 的 interrupted 语义原样复用）。

## 5. 与在飞更新流程批的接口

在飞的更新流程批正在落 `UpdateCoordinator.prepare/confirm/later/state`。本批规定：`confirm` 之后的重启腿**不再自己选 mode**，改为调用本机制的入口 `GracefulRestart.request(Intent.Update(...))` 并接收 `RestartReceipt`；入口与回执字段见 `design.md` §8。本批不实现该入口，只冻结它的形状。
