# Tasks — graceful-restart-resume

## 设计批（本分支，2026-12-14）

- [x] 9.19 考据：`949ce9159` 树内 `HotRestart` 八步编排 / `WebSocketRoutes` 触发面 / `TurnStateStore` / `ProjectCrashRecovery` 逐项定行；`DelegateRevival|RootSessionRevival|ResumeHandoff|RevivalCheckpoint` 在 9.19 树内 0 命中（反证：续跑腿是 2026-10-22 之后才有的）
- [x] 现状清点 23 项（`design.md` §2），逐项 file:line + REUSE / MODIFY / MISSING
- [x] 六种会话形态的边界语义（`design.md` §3，图 `figs/session-forms-boundary.png`）
- [x] 状态机 8 态 + 2 分支（`design.md` §4，图 `figs/restart-state-machine.png`），每态进入条件 / 责任方 / 超时 / 失败分支
- [x] 「不中断」四条机械判据（`design.md` §5）
- [x] 后台 / 远程 / MCP / 定时处置表（`design.md` §6）
- [x] 调用方统一表 6 行（`design.md` §7，图 `figs/callers-unify.png`）
- [x] 与在飞更新流程批的接口冻结：`GracefulRestart.request(Intent)` + `RestartReceipt`（`design.md` §8）
- [x] 三端文案：删词清单 + 三面新句（`design.md` §9）
- [x] 规范增量 6 需求 / 12 场景（`specs/graceful-restart-resume/spec.md`，`GRR-REQ-001..006` / `GRR-SCN-001..012`）
- [x] `trace.json` 12 条映射，实现锚指向现存文件（设计批不新建测试文件）
- [x] 作者裁定 5 项（`design.md` §13 已裁定表，2026-12-14 23:53 作者逐项选推荐）——已回写本稿

## 实现批 B1 — 统一门与回执（本分支）

- [x] `core/hotrestart/GracefulRestart.scala`：`Intent`（Manual / Update / Template）、`RestartReceipt`、`request` 门（受理 / 幂等合并回同 id / 冷却窗）
- [x] `HotRestart` 的 mode 选择改为由 `Intent` 派生；`WaitIdle` 仅 `Intent.Manual` 的显式 opt-in 可达
- [x] 六调用方改道：`WsSystemHandlers`（restart + update 两处）、`NeblinkRoutes`、`NeblinkRelayTunnel`、`UpdateTypes` 默认 mode、`UpdateOrchestrator.modeToken`、`cli/RestartCommand`
- [x] 测试 `GracefulRestartEntrySpec`：「GRR-1 六个调用方改道同一门：mode 由 Intent 派生，任何调用方不得自带 WaitIdle 时长」「GRR-2 在途重启合并返回同一 restartId 并接上同一 outcome 信号」「GRR-13 三端文案零命中 wait for running work / up to 5 minutes / up to 300 seconds」
- [x] 既有回归：`HotRestartSpec`、`HotUpdate*` 全绿

## 实现批 B2 — 边界让出（已落地，2026-12-15）

- [x] park 信号广播 + 执行器边界自查（`AgentProcessing` 的 `ToolsComplete` 之后、下一轮派发之前）
- [x] 确认面复用 `ResumeHandoff.plan` / `RootSessionRevival.inFlightPlan`，不写第二份悬挂判定（判据单点 `ResumeHandoff.inFlightPlan`；parked 判据 = 会话回报 ∧ 编排器复读转录确认，见 design §13 B2 偏离 1）
- [x] `parkWindowMs`（默认 3000，硬上限 10000，prop `stand.restart.parkWindowMs`）与 B 分支：到期照走，`unparked` 记账
- [x] park 全部完成（或窗口到期）的那一刻才关准入（比今天的 `RestartNow` 更紧；窗口期内不关；中止腿恢复）
- [x] flow 节点不参与 park（负控：`AgentRegistryPort.parkCandidates` 过滤 `kind != Flow`）
- [x] 测试 `RestartParkWindowSpec`：「GRR-4 边界让出后 inFlightPlan 判为干净即计 parked」「GRR-5 parkWindow 到期照走：切换完成且 unparked 列名」「GRR-6 到期路径不复位准入、不产生 HandoverFailure」「GRR-flownode 节点不在 park 名单内、重启后由 boot sweep 按 interrupted 认领」
- [x] 追加用例：表驱动守恒（`parked ∪ unparked` = 候选全集，无漏无重）、`parkWindowMs` 属性（缺省/覆盖/硬上限/非法值）、GRR-6b（中止腿把已 park 的会话放回去继续）
- [x] 文案：确认面 park 承诺句 + `quiesce` 帧新文案（帧名不变）；locale 零新增键（无前端消费）
- [x] 活体（隔离实例：`java` 直启、独立 home、端口 47901、stub 模型）：`scripts/e2e-park-window.mjs` — 15 项断言全过（`parked`/`unparked` 分账、守恒、中止腿零停机且已 park 会话被放回继续、park 段发起→回执延迟读数）
- [x] 顺带修复（单独提交 `4162c2384`）：`RemoteUpdateActionStagedJarSpec`「交接临时件用后即删」只读本件自己的产物（不再整树遍历 tmp）
- [x] **缺口（交 B4，设计 §13 B2 偏离 9）**：unparked → 重启后通报的跨进程传递（parked 会话的 boot 续跑腿已在 B3 落地）——**B4 完成**：不新增盘上文件，扩既有 `shutdown-marker.json`（`parked/unparked` 列表，旧标记缺键解码为 Nil）；写点 = `HotRestart.begin` 让渡 [8]（中止腿不写）；后继在 `consumeShutdownMarker` 之前 `peekShutdownMarker` 只读取名单（见 §13 B4 偏离 5）

## 实现批 B3 — 续跑全覆盖 + 一行事实

- [x] `ResumeHandoff` 载荷加 `restartNote`（恰一行 `Δ engine restart (cause: <wire>, at: <ISO_OFFSET_DATE_TIME>) — …`，领跑锚 `Δ`；**偏离 1**：排在回放 `tool_result` **之后**、用户续跑消息之前——Anthropic 的 `tool_result` 块序硬约束，作者可逐条核 `design.md` §13 B3 偏离 1）
- [x] `RevivalCheckpoint` 从 delegate 独享扩到 root / ask 续跑腿（`readCount`/`bump`/`factsLine`，复用既有盘上文件、不新增状态文件；temp 会话排除）
- [x] bot 会话留人工（验收补 A）：`sessionKind="bot"` 两类形态（悬挂尾 / 干净边界尾）都不进自动续跑集（无出站去重 ⇒ 按作者裁定「宁可少续，不可重发」）；其悬挂调用照常 recovered-after-crash 收尾；`lastBootCounts.manualBotSessions` 记「留人工 N 个 bot 会话」读数供 B4 通报；用例 `ResumeCoverageSpec` GRR-8 / GRR-8e
- [ ] **后续缺口（不在本变更内）**：bot 出站 outbox / 幂等键——core 现无该持久面；补齐后可按幂等键重开 bot 自动续跑（本轮按作者裁定留人工）
- [x] ask 会话跟随宿主 root 恢复（`AskGatewayServices.instance.registry.all`，排除 temp）；待答卡片重新激活复用既有 `AskHostTools.recoverPending`（boot 腿已挂，未新增第二份）
- [x] 阻塞型 Subagent 自动复活（验收补 B）：资格闸 `DelegateRevival.eligibility` 一字不改；`BlockingSubagent` spawn 写 DelegateRegistry 座位记录（reap 摘除）；`SubAgentStartupRecovery.sweepLegacy` 扩候选集（有可续转录的阻塞子会话走既有 delegate 复活腿）；父悬挂 `Subagent` 调用分流（子复活 ⇒ 保持等待；不可续 ⇒ recovered-after-crash 收尾，`RootSessionRevival.Deps.waitingSubagentCalls`）；用例 `BlockingSubagentRevivalSpec` B0/B1/B2 + `BlockingSubagentEndToEndSpec` 座位记录例
- [x] 收尾腿 + 同步门控（**偏离 7**）：`RootSessionRevival.settleUnresumable`（未配对 `tool_use` ∧ 不在续跑集 ⇒ `SubagentCrashRecovery.terminateDanglingToolCalls` 配 recovered-after-crash 落盘并立刻刷盘）先于续跑派发；`GatewayMain.wireRootResume` 改同步 await，早于 `RestartRecoveryNotice`（否则通报腿的会话 spawn 回退会把悬挂尾部整条丢掉）
- [x] 边界尾续跑（**偏离 2、3**）：末轮 `user(tool_results)` 的未收尾回合仅热重启后继 boot（`SuccessorContext.isDefined` 门控）按 `boundaryResumePlan` 续推、零注入文本；parked/unparked 名单不跨进程——unparked 但盘上停更早于干净边界的普通长工具会话会被后继 boot 一并续跑（已知不可区分，见 §13 B3 偏离 3）
- [x] 测试 `ResumeCoverageSpec`（新文件）：GRR-7（root 续跑注入 = 回放 `tool_result` + 恰一行重启事实含原因与时刻）、GRR-8（续跑后未配对 `tool_use` 计数为 0 且断点读数进上下文）、GRR-8b/8c/8d/8e（边界尾续跑 / 非后继 boot 不续边界尾 / settle 收尾腿 / bot 留人工）
- [x] 既有回归：`RootSessionRevival` R1-R7、`ManualRevivalSpec` MR7/MR8 全绿
- [x] 活体（jar 形态：本分支 `sbt -batch assembly` 的 jar、隔离 home、两个空闲端口、stub 模型，真热重启到新实例）：`scripts/e2e-hotrestart-b3.mjs` — 场景重启 A（工具边界让出，parked）自动接回并继续（下一轮模型请求带工具结果、上下文 `noteOccurrences=1` 重启事实行 + 断点读数行）、B（长工具调用里，unparked）recovered-after-crash 如实收尾（两条悬挂调用各一条）、boot 后全会话未配对 `tool_use` == 0；「发起 → 新实例 bind」采样 ≥5 次读数见验收仪表与交付说明

## 实现批 B4 — 后台 / 远程处置 + 通报

- [x] 删 F5 硬拦（`HotRestart.scala` `RestartNow` 臂 + `begin(settle=false)` 两处）→ 改记账处置（提交 `fc74f7d9a`；`HealthRoutes` 409 fail-closed 不在点名面保持不动）；被截断任务在续跑会话上以 `ResumeHandoff.bgTerminatedByRestartLine`（「该任务因重启终止，结果丢失；如需继续请重新发起。」）终态告知，不以 `Δ` 领跑（不破坏「恰一行重启事实」）；用例 `HotRestartRestartNowSpec` EN1 + `ResumeCoverageSpec` GRR-8g
- [x] 切换前写 `bg-tasks-inflight.json`（复用 `BgTaskRegistry.writeInFlightSnapshot` → `RestartNotice.writeBgTasksInFlight`，fail-soft；写点 = `begin` 的 `flushPersistentSurfaces` 后、`writeIntent` 前）；快照字段扩 `deviceName/outputPath/origin/ownerMode/ownerName`（旧 8 字段快照照读）
- [x] 远端 `kind=remote` 任务按 `jobId + deviceName` 重挂输出腿；对端已结束标 broken（新增只读动作 `BgStatus`/`BgStatusAction` 经 `NeblinkRoutes`/`NeblinkRelayTunnel` 分发，绝不取消；`alive=true` 重新登记进 `tasks` 恢复输出腿，`alive=false` 标 `broken`，不可达/无应答保守标 `interrupted-by-restart`）。**B4 收尾已补齐（提交 `60c3d117a`）**：重挂行沿用新发起远端任务那条腿起等待/轮询 fiber（`RemoteExecutor.reattachRemoteBackground`：BgStatus 轮询→对端结束经既有日志分片腿收全输出→`remoteTerminalLeg`/`notifyRemoteBgResultOwned` 落终态+通知；等待上限走契约 3），`reattachPending` 保护保证首次探活完成前/整个等待腿生命周期内 `BgTaskLiveness`/`BgTaskReaper` 不回收；boot 处置腿移到 `RemoteExecutor.initialize` 之后（`wireSessionEnsurer` 之后、`wireRootResume`/启动通报之前，修「恒 Left ⇒ 永不重挂」缺陷）；用例 GRR-12c/d/e/f（见 §13 B4 偏离 9）
- [x] 面板态 `interrupted-by-restart`（及 `broken`）：终态展示行不进 `tasks`（不污染 waitingTasks/restartBlockers），经 `activeTasksJson` 同行下发；前端 `BG_TERMINAL_STATUSES` 纳入两态、`BG_STATUS_VISUAL` 表加两行（复用既有色调零新色值）、`bgTaskRowState`/statusLabel/输出卡/工作条/同族聚合接线、locale 尾部成块追加 `bg.interruptedByRestart`/`bg.broken`（提交 `c44690b67`）
- [x] 通报补「接回 N / 截断 M」+「留人工 N 个 bot 会话」读数（`RestartRecoveryNotice.ResumeReadout`；每 owner 根会话恰一条；读数 = boot 全局口径，见 §13 B4 偏离 6）
- [x] 缺口③ parked/unparked 名单跨进程传递（不新增文件，扩 `shutdown-marker.json`；写点 = `HotRestart.begin` 让渡 [8]，后继 `peekShutdownMarker` 只读；后继 boot 上不在 parked 名单的干净边界尾续跑必带截断事实行并计入截断数）；用例 `ResumeCoverageSpec` GRR-8f + `RestartNoticeSpec`
- [x] 缺口⑩ 既有竞态单独提交（`6c970a29c`）：`SuccessorGate.archiveIntent(dataRoot, expectedGeneration)` 按 generation 只归档自己消费过的 intent（盘上新一代/不可解码 ⇒ 保留并记录；`None` 保持旧无条件语义向后兼容）；`GatewayMain` 传 `Some(ctx.generation)`；回归 `HotRestartSpec` gap10（gen1 迟到归档不卷走 gen2、`SuccessorContext.load` 成功、gen2 自归档成功、损坏文件保守保留）。选此而非改 C1：不动 fail-closed 中止语义，只消根因（见 §13 B4 偏离 7）
- [x] 测试 `BgDispositionAcrossRestartSpec`：「GRR-11 等待型 bg 任务在跑时重启被受理，且任务写入 bg-tasks-inflight.json」「GRR-12 remote bg 任务按 jobId+device 重挂接输出，对端已结束则标 broken」「GRR-14 重启后每 owner 根会话恰一条通报，含原因、时间、接回数、截断数」（另 GRR-12b `BgStatus` 只读；B4 收尾追加 GRR-12c 重挂→对端仍活→跟到结束→终态+输出完整、GRR-12d 重挂→对端中途结束→终态、GRR-12e 重挂行探活窗口内不被 Liveness/Reaper 回收、GRR-12f boot 接线顺序；通报纯文本与「判定依据」去重用例在 `RestartRecoveryNoticeSpec`）
- [x] 活体（jar 形态）：有等待型后台任务跑时重启被受理并入账（S3 / S7）；面板态与通报亮暗实拍各一张（`b4-panel-{light,dark}.png` / `b4-notice-{light,dark}.png`）；bind 后连拍 5 次重启全成功（S17 5/5，不等 `handover complete`）；parked 续跑零截断行（S8）/ unparked 带截断行续跑（S9）/ bot 留人工（S14）各一例；bind 耗时 n=6：min 8415ms / median 11412ms / p95 11551ms（`scripts/e2e-hotrestart-b4.mjs` + `scripts/shot-hotrestart-b4.cjs`，run4 46 PASS / 0 FAIL / exit 0）

## 验收仪表（每批都要读）

- [x] boot 后全会话「未配对 `tool_use` 数 == 0」（B3 活体 e2e S15/S19：A=0 B=0，连跑 5 次重启后仍 0；`ResumeCoverageSpec` GRR-8/GRR-8d）
- [x] `receipt.parked ∪ receipt.unparked` == 重启前在飞会话全集（`RestartParkWindowSpec` 表驱动例；无漏无重逐行断言）
- [x] 发起 → 新实例 bind 的 p95 ≤ 12 秒（B3 活体 jar 形态 e2e 取得，n=5：min 8387ms / median 8482ms / p95 11236ms；第 1 次样本含 3s park 窗口 + 5s 交接健康窗，后 4 次空闲重启 8387–8621ms）
- [x] B4 后台/远程处置与通报（B4 活体 jar 形态 e2e run4，46 PASS / 0 FAIL / exit 0）：等待型 bg 任务在跑时重启被受理并入账（S3/S7，`bg-tasks-inflight.json` 含 jobId）；boot 面板终态行 `interrupted-by-restart`（亮暗实拍断言 `.bg-row-sr`=「已因重启中断」、`data-tone=cancelled`、`.bg-task-ended`）；通报每 owner 根会话恰一条（S11–S13，含原因/时间/接回 2 / 截断 1 / 留人工 1 + 被截断 jobId）；parked 续跑零截断行（S8）/ unparked 边界尾续跑带截断行（S9）/ bot 留人工不续跑（S14）；bind 后连拍 5 次重启 5/5 成功（S17）；bind 采样 n=6：min 8415ms / median 11412ms / p95 11551ms（S18）

## Not in this branch

product 代码改动 · 实现批 B1–B4 · persistent 后台服务重启后自动拉起 · MCP 子进程状态迁移 · `VERSION` / branch-policy / 发布线改动
