# #5247 — 智能体卡死且无裁决卡挂出时 watcher 零动作 → 自动重启并通知

作者裁定（2026-12-17 23:06）：「自动重启并通知（推荐）——判定卡死后先销毁卡住的工具子进程树，
再从检查点续跑；沿用现有重启预算（5 分钟内最多 2 次），超限转冻结并通知你一次。」

## What

- 新增纯判据件 `nebflow/core/processor/StuckAutoRestart.scala`：进展证据三态
  （`Progressing` / `NoProgress` / `Inconclusive`）、预算判词（`WindowMs=5min` / `MaxRestarts=2`，
  `AlreadyFrozen` / `Restart(n)` / `Freeze(n)`）、自动重启资格（受监督 Delegate）。
- `TaskStuckWatcher`：`suspectGate` 细分为 `Skip` / `Proceed` / `NoCard(segmentKey)`；判官
  `escalate_human` 但卡从未挂出（`Escalated("")` 或无挂卡的同段去重）走
  `handleNoCardEscalation`：有挂起裁决卡 / pending ask ⇒ 继续等人；有新鲜进展信号 ⇒ 零动作；
  无进度传感器的工具（Grep 等）⇒ 仅通知一次；Bash 无进展 ⇒ 预算内 `AgentControlTool.restartByWatchdog`
  自动重启（同一 Stop(TerminateTurn) 入口，既有 Stop handler 销毁卡住的工具子进程树），超预算 ⇒
  回收进程树 + `DelegateFreeze.park(trigger="stuck-auto-restart-exhausted")` 冻结（非 failed）并通知一次。
- `KillGate.SegmentLedger` 记「真正挂出过卡」的段（`markCard/cardOf`），区分「卡已挂出」与「无卡可看」。
- 新增端口 `AgentRuntimePort.hasPendingAdjudicationCard`（装配读 `PendingAskLedger`）。
- 前端：`ws.js` 把 `stuckAutoNotice` 纳入终态帧型；`main.js` 渲染聊天列通知卡 + toast；后台代理
  面板（`bgAgentPopup` / `flowAgentPopup` / `main/bgAgents`）新增 `frozen` / `inconclusive` /
  `cannot-restart` 标签；中英 locale 新增 6 键（`manage.stuckFrozen/stuckInconclusive/stuckCannotRestart`、
  `stuckNotice.frozenText/inconclusiveText/cannotRestartText`）。
- 测试：`StuckAutoRestartSpec`（10 用例：纯判据 + 9 场景，含持续输出长任务误杀防护）与
  `StuckAutoRestartE2ESpec`（2 e2e：真实挂死子进程回收 + 检查点续跑；超预算冻结单发通知）。

## Why

- 根因：`suspectGate` 对 `Escalated("")` / 同段 `Deduplicated` 一律跳过；卡面未挂出时既无裁决卡
  也无任何动作，任务每 30s 空转被判 stuck 却永远不前进（诊断 `agent-stall-20261217`）。
- 误杀防护是硬要求：只用既有正信号 `lastProgressSignalAt`（Bash 活动桥 stdout 增长 / CPU 增量采样
  与授权联动窗），不读 `processActivityMs`、不改工具层；有进展的合法长任务（sbt 构建 / 下载 / 持续
  输出）⇒ `ClassFalsePositive` + 三态判据双保险，永不动；无传感器工具拿不准 ⇒ 只通知不重启。
- 有裁决卡 / pending ask 时仍由人推进：绝不越过人工裁决自动重启。
- 超限由 watcher 先冻结而非再发 Stop：避免撞 `BackoffSupervisor` 自身形态熔断造成双通知；冻结
  保留会话与工作区，父回执 / `delegateFrozen` / `taskStuck(frozen)` / `stuckAutoNotice(frozen)` /
  结构化事件按 `frozenAt` 抢占去重，只通知一次。

## Impact

- 受监督 Delegate（有 `parentRef`）在无卡转人工且确认无进展时自动恢复运行；根代理 / Flow / 无父
  引用的会话行为不变（`isAutoRestartEligible` 仅放行受监督 Delegate）。
- 新增 watchdog 事件类型：`stuck-auto-restart`、`stuck-auto-frozen`、`stuck-auto-inconclusive`、
  `stuck-auto-restart-refused`；WS 新帧 `stuckAutoNotice`，`taskStuck.action` 新增
  `restart` / `frozen` / `inconclusive` / `cannot-restart`。
- 预算与冻结状态为进程内内存态（与 `stopCounts` / `ledger` 同族，宿主重启即丢，设计接受）。
- 新增 2 个 spec 文件 11 用例；相关既有 203 用例回归全绿（1 ignored）。
- 不新增依赖、不迁移数据、不改 `D:\stand-data`；需重启网关生效。
