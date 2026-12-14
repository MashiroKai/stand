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
- [ ] **缺口（交 B3/B4，设计 §13 B2 偏离 9）**：unparked → 重启后通报的跨进程传递；parked 会话的 boot 续跑腿

## 实现批 B3 — 续跑全覆盖 + 一行事实

- [ ] `ResumeHandoff` 载荷加 `restartNote`（排在回放 `tool_result` 之前，恰一行）
- [ ] `RevivalCheckpoint` 从 delegate 独享扩到 root / bot / ask / 阻塞 Subagent 全部续跑腿
- [ ] bot 会话续跑腿 + 出站去重（无去重则留人工）
- [ ] ask 会话跟随宿主 root 恢复；待答卡片重新激活
- [ ] 阻塞型 Subagent：按「子会话是否有可续转录」分流，不再一律留人工
- [ ] 测试 `ResumeCoverageSpec`：「GRR-7 root 续跑注入 = 回放 tool_result + 恰好一行重启事实（含原因与时间）」「GRR-8 全形态续跑后未配对 tool_use 计数为 0 且断点读数进上下文」
- [ ] 既有回归：`RootSessionRevival` R1-R7、`ManualRevivalSpec` MR7/MR8 全绿

## 实现批 B4 — 后台 / 远程处置 + 通报

- [ ] 删 F5 硬拦（`HotRestart.scala:227-238`）→ 改记账处置
- [ ] 切换前写 `bg-tasks-inflight.json`（复用 `BgTaskRegistry` → `RestartNotice.writeBgTasksInFlight`）
- [ ] 远端 `kind=remote` 任务按 `jobId + deviceName` 重挂输出腿；对端已结束标 broken
- [ ] 面板态 `interrupted-by-restart`；通报补「接回 N / 截断 M」读数
- [ ] 测试 `BgDispositionAcrossRestartSpec`：「GRR-11 等待型 bg 任务在跑时重启被受理，且任务写入 bg-tasks-inflight.json」「GRR-12 remote bg 任务按 jobId+device 重挂接输出，对端已结束则标 broken」「GRR-14 重启后每 owner 根会话恰一条通报，含原因、时间、接回数、截断数」

## 验收仪表（每批都要读）

- [ ] boot 后全会话「未配对 `tool_use` 数 == 0」
- [x] `receipt.parked ∪ receipt.unparked` == 重启前在飞会话全集（`RestartParkWindowSpec` 表驱动例；无漏无重逐行断言）
- [ ] 发起 → 新实例 bind 的 p95 ≤ 12 秒（B2 未取得：隔离实例是 classpath 直启、无 jar ⇒ 后继 spawn 必失败，走中止腿；落点读数与原因见交付说明）

## Not in this branch

product 代码改动 · 实现批 B1–B4 · persistent 后台服务重启后自动拉起 · MCP 子进程状态迁移 · `VERSION` / branch-policy / 发布线改动
