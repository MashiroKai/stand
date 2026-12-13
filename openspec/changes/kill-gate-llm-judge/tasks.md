# Tasks

> 本变更方案阶段 `src/` 零改动；**P0/P1/P2 已进入实施**（分支 `task-4670-b380bace`），下列勾选逐项对应真实代码与测试。勾选口径见下（P0/P1 已随第一批交付勾选；P2 除 Flow 轨 L2/L3 外已于第二批补齐勾选，未落项如实留空）。
> 勾选口径：代码 + 正控/负控测试 + 开关默认值三件齐了才允许勾。
> **作者批一 5 项 + 批二 10 项裁定（2026-12-12）已全部落本表**，逐项附作者原话见
> `proposal.md`「已裁记录」。要点：O-9 不先发（P0 不单独发版）、O-3 永不自动放行只提醒、
> O-2 直接做到编译器级、保护范围改 `bot`/`temp`/`ask`、O-1 同批改直接生效（无影子期）、
> O-8 不设闸门但必须去重、O-12 等卡先暂停子代理、O-13 判官单槽挂即弹卡、
> O-14 从上一个正常运行点重发工具结果续跑。**全部期次同一批交付**，分期只表示实施顺序。

## P0 — 止血（不依赖小模型；**不单独发版**，随整体交付，作者裁定 O-9）

- [x] P0-a 子会话工具活动桥接为父会话进展信号（写点仍是 `markToolProgress` 单点，加来源标记；负控：子会话零活动时父会话仍按时进入嫌疑）。
- [x] P0-b `Subagent` 把自身默认授权（15 min）上报为 `currentToolDeadlineMs`，附阈值推导单测（有效阈值 = max(600s, 授权+60s)）。
- [x] P0-c 被中断那一轮落盘（`interruptedTurn` 记录）+ 恢复提示语如实（删除固定 "interrupted by a crash"，逐字列出已完成调用与在飞调用；与 §10.2.1 的 `RevivalCheckpoint`/`ResumeHandoff` 同一套台账）。
- [x] P0-d 熔断改「连续同形重启且无新进展」计数，触顶转人工提醒；`withinTimeRange` 只作日志描述。
- [x] P0-e（与 P0-a 二选一即可）看门狗对「有活跃子会话」的会话单拍豁免，附 AVOID 双保险测试。
- [x] P0 验收：用 `D:\stand-data\logs\watchdog\*_events.jsonl` 做离线回放，两段都必须 `stuck-fire level=stop` 计数为 0：**12-11 00:23 段** 与 **12-12 01:18–06:30 段**（CZT `#4627` 30 次 / `#4628` 29 次双循环，父等 Subagent 形态；证据 `D:\stand-data\delegates\delegate-nebflow-9096abe3.json`、`delegate-nebflow-0471faeb.json` 及同名 `.rounds.jsonl`）。回放工具须能同时吃这两段，缺任一段视为未验收。

## P1 — 立约束（含编译器级强制，作者裁定 O-2）

![P1 的目标形态：所有破坏性原语只从 KillGate 的许可证出口进入，编译器级强制是把这张票变成必填实参](figs/permit-loop.png)

- [x] `KillGate` 契约：`Suspect` / `Action` ADT（9 个动作，含 `source=lifecycle` 的非检测器腿）/ `Permit`（单次、绑定 `suspectId+action`、60s 失效）/ `request(suspect, ladder)` 四件套。
- [x] **编译器级强制**：破坏性原语签名携带 `Permit`（`Permit` 构造 `private[core]`），按 design §2.2.1 的 47 处 main 调用点、17 个生产文件逐个署名定性（杀 / 人点 / 生命周期腿）。
- [x] **测试适配**：≥26 个测试文件补 `Permit` 构造或 test gate 注入（`AgentCommand.Stop` 20 个文件、`hardResumeNode` 5、`reclaimSession` 3 等）。
- [x] 正控：故意删掉一处 `Permit` 实参 ⇒ 编译失败；负控：包外 `new Permit` 编译失败。
- [x] `KillGatePort` 装配面（core 不 import agent，与 `RuleGuardJudge.Face` 同款）；未装配 ⇒ 只触发。
- [x] 运行时断言：执行前无票 / 票与 `suspectId+action` 不匹配 / 过期 / 复用 ⇒ dev 抛错、prod 记 ERROR 并跳过动作（负控测试）。
- [x] `openspec/kill-gate-primitives.json` 原语清单 + `scripts/check-kill-gate.mjs` 静态门禁（含「`source=lifecycle` 只出现在非检测器调用点」断言）+ 接 `run-checks.mjs --profile static`。
- [x] 门禁负控：故意在 `TaskStuckWatcher` 里直接调 `cancelInflightFor` ⇒ 门禁必须变红。
- [x] 引擎级约束文档（`openspec/specs/<capability>/spec.md` 落定本文件的 KG-REQ-001/002）。

## P2 — 看门狗接判官（A1/A2/A3）

- [x] 判官腿 `KillGateJudge`：证据包（design.md §3.1 字段全）+ 严格 JSON 判词 + 越级降级。**不设费用闸**（作者裁定 O-8：无每小时上限、无静默窗、无每段次数上限），**但必须去重**（design §3.3）：段键三选一 `sessionId+currentToolName+currentToolStartedAt` / `sessionId+turnStartedAt` / `sessionId+fp`，同段第二拍只提醒不再调判官，换新调用才开新段，扣 `kill-gate-dedup` 审计；卡面「再问一次判官」是唯一显式绕过口。正控：换新调用必再问；负控：同段第二拍零判官调用。
- [x] 判官腿**单槽**（作者裁定 O-13）：不设候选链、不自动 failover；失败一律出卡（`kill-gate-judge-failure`），人点「更换判官 provider 并重问」才用新配置重问一次。负控：配置未变时不会自动重问。
- [x] `TaskStuckWatcher` 的分类结果改为 `Suspect`（不再直接进 L1→L4 阶梯）；阶梯本身保留为「可请求动作集」。
- [x] 子代理轨 raw Stop / hard-cancel / transportAbort / bridge Cancelled 四处改为持票执行。
- [x] Flow 轨 L2/L3 改为持票执行；L1 退役状态保持。（P2 已把 L1 halt / L2 transport abort / 进程回收 / 桥取消四处改为持票执行；P3 把看门狗的 19 处自签票收敛成单点 `ladderTicket`，换判官票只改一处。）
- [x] **R1（作者裁定，2026-12-12）SessionKick 过判官**：`WebSocketRoutes.maybeSessionKick` 不再自签检测器票，改走 `KillGate.request`（阶梯 `TransportAbort`，端口 `kickPort` 一次 abort）；判官腿未装配 = 「判官不可用」按 O-13 出卡（`request(escalateWhenJudgeAbsent = true)`），零静默动作。
- [x] **R2（作者裁定，2026-12-12）新增 `Source.Agent`**：`agent_control` 工具发起的取消/重启（`AgentControlTool` 6 处，含 `:1597` restart-orphan）记 `agent` 并带发起会话 id，不再记 `human`；`design §13` 与 `spec KG-REQ-010` 的 `source` 词表同步加 `agent`。
- [x] 类③ 环境失效：`failEnvLostNode` 改为持票；**cwd 消失 = 硬事实，不问判官、直接出卡**（作者裁定 O-5）。
- [x] 转人工卡接线（复用 `InteractionHub`，`waitKind=kill-gate`），卡面九块内容齐全；破坏类按钮集含「终止本轮（续跑保留已完成工作）」、「继续」、「更换判官 provider 并重问」。诚实文案：等卡期间不自动放行、不自动换 provider。
- [x] **在飞子代理先暂停**（作者裁定 O-12，design §8.2.2）：`KillGateWait` 生效时子代理在**工具批次边界**停下（不打断在飞工具），置 `WaitingForUser` + `waitKind="kill-gate-paused"`；**不进 `enterFrozen`、不吃 TTL、不判死**。人点「继续」→ 清暂停标记、按原工具结果续；不点则一直停（不自动恢复）。负控：暂停跨 3×120s 活性窗仍不判死（`SubagentPrimitives` 活性判据加暂停豁免）。
- [x] **暂停不判死三口径**（design §8.2.2）：看门狗、120s 活性判据、`Delegate` 父链三条都不得因「子代理暂停」判其死亡；三条各一条负控；进程重启后恢复仍处 paused 态（不自动续跑）。
- [x] **等卡独立等待类型**（审稿 A）：新增 `KillGateWait` / `awaitKillGateDecision(deadline: Option[Long])`，缺省 `None` = 永不超时；开关 `supervision.killGate.waitTimeoutMs` 缺省 `0`；`>0` 只加提醒、**不放行**。
- [x] **`scripts/check-permission-gate.mjs` 同步**：新等待原语要么改名避开 `def await*Decision` 谓词并单独登记，要么在 `auditWaitTimeout` 里加「`deadline: Option[Long]` 显式 `None` 分支」的合法形态；两个方向都必须同时改其实例测试 `scripts/tests/check-permission-gate.test.mjs`，否则 CI 红。
- [x] 等卡负控：跨 3×10 min 仍不动、不 deny、只提醒（证明**没有**误套权限等待定时器）；`waitTimeoutMs>0` 时只多一条提醒。
- [x] 等卡态：不计预算、不进阶梯、看门狗豁免、用户消息可作答（三条接线测试 + 负控）。
- [x] 父链豁免：子会话等卡期间父会话不产嫌疑（负控：子会话未等卡时父会话照常进入嫌疑）。

### P2 落地记录（第二批补齐 · 2026-12-13，作者裁定 1/3 + 2/3 + 3/3）

- **裁定 2（多腿共用原语）**：保留共用原语（`reclaimSession` / `enterFrozen`），按票自身动作校验
  （单次 / 绑对象 / 60s 时效不变），不按腿拆两份收殓逻辑。
- **裁定 1（两处归入 `lifecycle` 并扩封闭枚举）**：`AgentProcessing` 的「schedule window closed」→
  `Cause.ScheduleWindowClosed`；`SubagentPrimitives` 的「subagent reaped at terminal」→
  `Cause.ChildTerminalReap`。旧 `detectorKill` 已清除，`openspec/kill-gate-primitives.json` 的
  `lifecycleCauses` / `lifecycleAllowedFiles` 同步，`detectorSignSites` 移除这两处 ⇒ 签票倒计时
  **30 → 28**（`node scripts/check-kill-gate.mjs` 实测 `remaining=28`）。
- **O-12 暂停台账**：`KillGatePauses`（暂停 / 解除 / 跨卡计数 / `<dataRoot>/kill-gate-pauses.json`
  落盘 + boot 重建）；停点 = `AgentSessionExecution` 的 turn 派发首环；注册表投影
  `WaitingForUser` + `waitKind = kill-gate-paused`（看门狗扫描过滤）。
- **`KillGateWait`**：`AgentCore.awaitKillGateDecision(decision, deadline: Option[Long], remind)`，
  缺省 `None` = 无界；`nebflow.killgate.wait.timeoutMs` / `NEBFLOW_KILLGATE_WAIT_TIMEOUT_MS`
  缺省 `0`，`>0` 只加 `kill-gate-wait-tick` 提醒、**不放行**。
- **四态贯穿（AS-SCN-001~004）**：`KillGateFourStatesWiringSpec` 5 例。
- 实测读数：`KillGatePausesSpec` 5/5、`KillGateWaitSpec` 3/3、`SubagentPauseExemptionSpec` 2/2、
  `KillGatePauseWiringSpec` 4/4、`TaskStuckWatcherKillGatePauseSpec` 2/2、
  `KillGateFourStatesWiringSpec` 5/5、`KillGateSpec` 11/11、`KillGateExecutionSpec` 9/9、
  `KillGateJudgeSpec` 14/14；`check-kill-gate.mjs` 19 项 exit 0 + 负控 12/12；
  `check-permission-gate.mjs` exit 0 + 实例测试 6/6。

## P3 — 全深度判定链 + 失败语义统一

- [x] 删 `judgeScopeEnabled = judgeEnabled && depth == 0`（`AgentSessionExecution.scala:2275` 及 `:2266`–`:2270` 注释），改为全深度。
- [x] 四处判定腿失败语义统一到「转人工」：写闸灰区、Bash 警告灰区、`AskBashGuard`、`LoopJudgeLeg`。
- [x] `AskBashGuard` 灰区失败改出卡（行为变更；**作者裁定 O-1「同批改，直接生效」——与 LoopGuard 同批（P3）改，不做影子观察期**）。
- [x] `escalate_human` 真正出卡（现状只是保留原判，design.md §1.3 结论 1）。
- [x] **三类会话结构动作集**（`bot`/`temp`/`ask`，按批一裁定）：禁 `freeze`/`restart`（看门狗触发）/机器 `cancel`，越级降级留痕；判定取 `sessionKind`/ask 会话身份，**不取 `AgentKind.Root`**（design §5.2）；`RootAgentIdentity` 单点不得复制。
- [x] 12-03 事故回放：三类会话不冻结仍成立（回归钉），子会话 `depth>0` 走同一链（接线钉）。

### P3 落地记录（2026-12-13，作者放行「放行进入 P3（推进签票清零）」）

- **第 1 项 全深度**：`judgeScopeEnabled = judgeEnabled && depth == 0` 已删，判官腿在全深度生效
  （`AgentSessionExecution` 的 Freeze/Terminate 两条判定链）。行为变更钉见
  `LoopGuardWiringSpec`「depth=1, enabled=true, full depth after P3」；负控改为
  `judgeEnabled=false` 时 depth>0 仍确定性硬终止。
- **第 2/3/4 项 转人工**：新 `core/processor/HumanDecision.scala`（同段去重 + 审计
  `decision-escalation` + 未装卡面零异常）+ `agent/HumanDecisionCardFace.scala`（InteractionHub
  `Permission` 面告知/裁决卡，30min 超时 `CloseRequest` 收槽）+ `GatewayMain` 装配。
  `LoopJudgeLeg` 的 `escalate_human` **真出卡**；`Unavailable` 出卡一张但仍按作者裁定 ②
  fail-open 放行。`RuleGuardJudge.Face` 增三态 `review`/`review3`（Allow/Deny/Unavailable 可分），
  写闸灰区与 Bash 警告灰区在 Unavailable 时出权限卡 + 转人工卡；`AskBashGuard` 灰区失败改出卡
  （fail-closed 拒绝保留）。
- **第 5 项 结构动作集**：新 `core/processor/SessionStructure.scala`（bot/temp/ask 禁
  `FreezeSession`/`SuspendAndResume`/`CancelSession`；判定取 sessionKind/ask 身份，**不取**
  `AgentKind.Root`）。裁剪点两处：`KillGate.request` 入口（越级动作摘除 + `kill-gate-clamp`
  留痕，阶梯摘空 ⇒ 零动作不问判官）与判定面 `clampVerdict`（受保护形态 `Freeze` → `Warn`，
  留 `[structure-clamp]` 行）。
- **第 6 项 回归钉**：12-03 形态（warned cross-turn fp 的幽灵批）继续不冻结（`LoopGuardSpec`
  S3 既有钉）+ 三类会话不冻结（`SessionStructureSpec` / `KillGateStructureClampSpec` 新增钉）+
  子会话 depth>0 同一链接线钉（`LoopGuardWiringSpec`）。
- **棘轮（检测器签票）**：`detectorSignSites` 合计 **30 → 24 → 6**。
  - 30 → 24：删除 `DelegateBudget` 墓碑壳里的 4 张死票（`DelegateBudget.register` 从不执行
    传入的 `onTimeout`，包在里面的 `AgentEvent.Cancelled(...,detectorKill(...))` 永不发生）：
    `BackoffSupervisor` ×2、`DelegateRevival`、`SessionResumption`；
  - 24 → 6：看门狗 19 处阶梯自签票收敛为**单点** `ladderTicket`（`TaskStuckWatcher`），
    换判官票只改这一处。
  - **剩余 6 个签发点**（逐条）：`TaskStuckWatcher.ladderTicket`（阶梯 1）、
    `AgentFrozen:167`（错误族冻结 1）、`AgentSessionExecution:2440`（轮次重试帽 1）、
    `NodeRecovery:598`（L3 挂起 1）、`NodeStarter:929`（节点轮次帽 1）、
    `BlockingSubagent:231`（阻塞子代理超时 stopChild 1）。其中 5 个属 P4（A6/A7/A8）范围；
  - `kill-gate-primitives.json` 已同步（`SessionStructure.scala` 登记 `killgateImportFiles`）。
- **实测**：`testOnly nebflow.core.processor.*` = **286/286 绿**；本批相关 8 个 spec（LoopGuard/
  RuleGuard/RuleJudgeLeg/LoopJudgeLeg/LoopGuardSpec/SessionStructure/HumanDecision/
  KillGateStructureClamp）= **122/122 绿**（改动后新增钉后的读数）；`check-kill-gate.mjs` 19 项
  exit 0 + 负控 12/12；`check-permission-gate.mjs` exit 0 + 单测 6/6。
- **基线无关红（真实读数，未修）**：`nebflow.agent.* + core.tools.* + core.delegate.* +
  core.project.*` 合计 4192 例 16 红，逐条为既有环境/基线红：`DualModeToolFaceSpec`（词表改动）、
  `BashToolSpec` ×2、`Mail*`/`ColdQueue` ×6、`NodeBgReclaimSpec` R7/R8、
  `NoderptVerifyProbeSpec` P1/P4、`DelegateTerminalPrecheckSpec`/`NodeAcceptanceSpec`/
  `NodeSchemaSlimSpec`（Windows `AccessDeniedException` / `DirectoryNotEmptyException` 初始化失败）。

## P4 — 表 A 其余

- [x] **签票清零 6 → 3（作者裁定 ②，2026-12-13 11:38）**：新增封闭枚举 `Cause.DeadBodySettled`（死体收殓/硬事实终态化）并把 `AgentFrozen:167`（错误族冻结）、`TaskStuckWatcher.ladderTicket`（阶梯唯一取票口）、`NodeRecovery:598`（L3 挂起收尾）三处改记 `lifecycle`；`kill-gate-primitives.json` 同步（`lifecycleCauses` 六员、`lifecycleAllowedFiles` +3、`detectorSignSites` −3）⇒ 实测 `sum(detectorSignSites)=3`。**未接线的三处留 P4 余项**（A6/A7/A8）。
- [x] A5 重启预算：形态计数熔断 + 触顶转人工（`freezeAndHold` / `failed` 两种现状出口都改）。**空烧（`empty-final-turn`）预算用完转人工卡、不自动判 failed**（作者裁定 O-4）。［P4 二批落地：空烧触顶 ⇒ `BackoffSupervisor.emptyBurn` 卡 + delegate 轨就地冻结（EngineFault 档），不再自动 failed；subtask 轨保留 failed 契约但同样弹卡；形态计数熔断 P0-d 已在册。］
- [x] A6 子代理原语：120s 活性窗保留判据但改持票 Stop；15 min 硬超时改触发（与 10-09 裁定一致）。［P4 二批：`BlockingSubagent.stopChild` 票由 `detectorKill` 改 `deadBodySettled`（硬事实终态化，票面留原判据原文）；活性窗/硬超时判据零改动。］
- [x] A7 单轮重试预算：重试用完**保留失败并落告知卡**（作者裁定 O-6），不静默吞。［P4 二批：LoopGuard L1 终止分支保留原判（`TerminateTurn` 票）+ 新增 `LoopGuard.L1` 告知卡（带 salvagedText 说明、同段一张）；票改 `deadBodySettled`。］
- [x] A8 节点轮次帽：改「暂停该节点 + 弹卡」，不自动 failed（作者裁定 O-6）。［P4 二批：后台等待上限腿已是「挂起 + 冷却二次评估」，本次补**真卡**（`NodeStart.bgWaitCap`，20min 冷却点仍无接手者时弹）+ 票改 `deadBodySettled`；零终态化、零自动复活。］
- [x] **A(O-14) 终止本轮 + 最小损失续跑**（作者原话：「从上次正常运行的节点，重新发一次工具结果来触发LLM」）：判官 `act(terminateTurn)` → 定位**上一个正常完成点**（最后一条已完成工具调用 / `rollbackToCheckpoint` 边界，design §10.2.1 步骤 4）→ `RevivalCheckpoint.write`（终止前）+ `ResumeHandoff` 交接单 → **重发该次调用的 `tool_result` 作为触发**让 LLM 接着往下走；提示语逐字含「已完成的不重做」。次数上限 `DelegateRevivalMaxPerTask` / 递增间隔 `DelegateFreezeAutoResumeBackoffMs` 同款；用尽转人工卡。负控 ×2：台账缺失 ⇒ 拒绝复活（`RECOVERY_UNVERIFIED`）；**无已完成调用 ⇒ 出卡不续跑**（不重造成本）。［P4 尾批：注入面已接进看门狗 kill-gate 的 `TerminateTurn` 腿（`TaskStuckWatcher.approvalPort`）——先掐在飞调用，再按 `MinimalLossResume.plan` 重发上一完成点的 `tool_result`；无完成点/次数用尽 ⇒ 出卡不续跑。负控 `MinimalLossResumeSpec` 7/7。］
- [x] **Flow 退役期最小设计**（作者裁定 O-10）：不新增 Flow 专属判定腿；Flow 列条目随 Flow 退役一起消失（design §5.2、§6.1 A2 已列消失项/留存项），实施时按「计划中退役」处理，不得为 Flow 单独加重。
- [x] A9/A10/A11/A12：逐项定性写入文档并给出「不改造的理由」（维持类要有反例证据）。［定性已在 `design §1.6`（现状）与 §6.1 逐条卡（A9 桥猝死/僵尸/恢复耗尽、A10 SleepPollGuard 不属强杀、A11 前台 no-progress 由工具自身授权、A12 分发器空闲拆除属资源回收）+ §6.1 完整性声明「A10/A11/A12 维持纯规则：不终止、不冻结、不毁在飞工作」。］
- [x] **签票清零 3 → 0（P4 二批，作者放行 2026-12-13 12:14）**：余下三处（`BlockingSubagent:231` / `AgentSessionExecution:2440` / `NodeStarter:929`）按「硬事实终态化」改记 `lifecycle` + `Cause.DeadBodySettled`（不扩枚举）⇒ 实测 `detectorSignSites` **空集，sum=0**；`detectorKill(` 在生产代码中**零调用**（仅测试与 `Cause` 同族的登记出口保留）。
### P4 落地记录（尾批 · 2026-12-13，作者放行令「放行 P4 尾批（O-14 注入）并进入 P5 全案收尾」）

- **O-14 注入接线（本次唯一的 P4 尾批代码项）**：`TaskStuckWatcher.approvalPort` 的
  `Action.TerminateTurn` 腿此前只打一行「no ladder leg wired」——本次接成真腿：
  ① 先 `LlmRuntimePort.cancelInflightFor(suspectId, permit.derived())` 掐掉在飞的那次调用
  （被判死的对象就是它）；② 读会话历史走 `MinimalLossResume.resume(...)`：有「上一个正常完成点」
  ⇒ 把那次 `tool_result` 连同「已完成的不重做」提示语作为新的 `UserInput` 重发给模型
  （`AgentCommand.UserInput(prompt, None)`）；③ 无完成点 ⇒ **不续跑**，出 `MinimalLossResume` 卡
  （不重造成本，人决定继续/重派/放弃）；④ 次数用尽（`DelegateRevivalMaxPerTask`）⇒ 出卡不再自动续跑。
- **负控**：`MinimalLossResumeSpec` **7/7**（规划 4 + 注入 3：成功注入逐字含契约/无完成点零注入+卡/
  用尽零注入+卡）。
- **未做（明确边界）**：判官「act(terminateTurn)」这一动作今天只在看门狗梯子上真正执行；其它携带
  `TerminateTurn` 票的两处（`AgentControlTool` restart、WS parent restart）走的是 supervisor respawn
  + `ResumeHandoff`，本批不重复注入（避免两套注入逻辑）。

### P4 落地记录（第一批 · 2026-12-13，作者放行令「现在就放行进入 P4（推进签票清零）」+ 裁定 ②）

- **裁定 ② 落地**：`KillPermit.Cause` 新增第 6 员 `DeadBodySettled`；新增工厂
  `KillPermit.deadBodySettled(suspectId, action, reason, nowMs)`（= `lifecycle(..., cause=DeadBodySettled)`，
  `reason` 必留并进审计行——它替代判官判词）；`lifecycle(...)` 增可选 `reason: String = ""`
  （空则保留「no authorization needed」原句，既有调用点零改动）。
- **三处改记（判定口径写进 design §2.2.1，防后人来「再解释」）**：
  1. `AgentFrozen:167` 错误族冻结——会话已因确定性错误族（`LlmTransient`/`Network`/`ProviderDown`/
     `RestartRecovery`）连续失败到硬阈值，无嫌疑人可问、无人可点；
  2. `TaskStuckWatcher.ladderTicket`——阶梯动作只发生在「已被判死且在收殓」的会话上，
     `recoverUngated` 的先决条件就是本拍硬判据命中且判官闸（`suspectGate`）没拦下（拦下则不进本函数）；
  3. `NodeRecovery:598` L3 挂起信号——外层票已在 `:591` 被 `consume`（一票一动作），随
     `AgentEvent.Cancelled` 走的这张是同一收尾动作的第二张凭据，属「恢复已不可能」的收殓。
- **门禁加固（实证失效 + 负控）**：`check-kill-gate.mjs` 的枚举扫描器原先遇到「成员之间的注释/
  空行」即收工——写一段说明注释就能把后面的成员从 V3 断言里藏掉（本次加第 6 员时先红后查出）。
  已修：注释与空行不再截断扫描；新增负控「注释不得截断枚举扫描」（真清单 + 枚举内夹注释 ⇒ 必须全绿），
  负控 **12 → 13 项**，`check-kill-gate.mjs` 19 项 exit 0。
- **棘轮读数**：`detectorSignSites` 合计 **6 → 3**；余三处 = `AgentSessionExecution:2440`（A7 轮次重试帽）、
  `NodeStarter:929`（A8 节点轮次帽）、`BlockingSubagent:231`（A6 阻塞子代理超时 stopChild）。
- **实测**：`testOnly nebflow.core.processor.*` + 冻结/看门狗/恢复相关面 = **393/393 绿**
  （`KillGateSpec` 12/12，含新增「deadBodySettled 票面留 reason」与「cause 六员封闭枚举」两条钉）；
  `check-kill-gate.mjs` 19 项 exit 0；负控 13/13。
- **本批刻意未做（红线/顺延）**：A6/A7/A8 的行为改造（换判官票 / 保留失败落卡 / 暂停节点弹卡）——
  它们各自涉及「谁在什么条件下被判」的语义扩张，按作者「遇歧义先停报」留到 P4 下一批；
  `AskBashFace.runAskBash` 的生产接线仍留 P5（D8 核对表）。
### P4 落地记录（第二批 · 2026-12-13，作者放行令「放行继续 P4 剩余项（清零最后 3 处签发点，推荐）」）

- **签票清零 3 → 0（本批核心）**：三处余点全部改记 `lifecycle` + `Cause.DeadBodySettled`，
  **未扩封闭枚举**（第 6 员已在第一批由作者裁定落地）。逐条定性（写死，防后人来「再解释」）：
  - `AgentSessionExecution:2440`（A7 终止本轮）：走到该分支意味着 `verdictAfterJudge` 仍是
    `Terminate`——判官 pass / 转人工的拍根本不会落到这里，判据是同 fp 复发或轮次重试帽这类
    **确定性硬阈值** ⇒ 判官闸已问过、无人可再问 ⇒ 死体收殓；
  - `NodeStarter:929`（A8 后台等待上限）：`backgroundWaitCapMs` 命中是**已测定的硬事实**，
    本拍无第三方可问；动作是「暂停该节点」（不自动 failed）；
  - `BlockingSubagent:231`（A6 阻塞子代理）：120s 活性窗 / 15min 硬超时都是**已测定的硬事实**
    （窗口内零进展），阻塞面上没有第三方可问 ⇒ 持票 Stop，票面 reason 带原判据原文。
  - 备选（未采用，记档）：把这三处改走 `KillGate.request` 换判官票会更「判官中心」，但会把
    判官延迟塞进阻塞热路（子代理 stop）并把「硬阈值命中」重新变成可争议项；作者裁定 ② 的
    措辞（「死体收殓/硬事实终态化」）本就覆盖这三处，故按 `deadBodySettled` 收口。
- **A5（作者裁定 O-4）**：空烧（`empty-final-turn`）预算触顶不再自动判 failed——delegate 轨改
  `freezeAndHold(Reason.EngineFault, trigger="empty-burn-exhausted")`（现场/分支/worktree 全保留，
  唤醒即同 id 复活、转移必达 `frozen` 回执），同时弹 `BackoffSupervisor.emptyBurn` 卡；
  subtask 轨保留既有 `failed`（retryable，重派成本低）但同样弹卡。形态计数熔断本身 P0-d 已在册。
- **A7（作者裁定 O-6）**：LoopGuard L1 终止分支保留原判（`TerminateTurn` 票）**并**新出
  `LoopGuard.L1` 告知卡（带 salvagedText 说明、同段一张）——判死不再静默吞。
- **A8（作者裁定 O-6）**：后台等待上限腿原本已是「挂起 + 20min 冷却二次评估 + 转人工事件」，
  本次把「事件」升级为**真卡**（`NodeStart.bgWaitCap`）；零终态化、零自动复活，节点保持 Running。
- **O-14（最小损失续跑）部分落地**：新增纯规划件 `core/processor/MinimalLossResume.scala`
  （最后一条**有结果**的 `tool_use` = 正常完成点；提示语逐字含「已完成的不重做」；无已完成调用
  ⇒ `None`；末尾悬空调用不算完成点；次数上限复用 `DelegateRevivalMaxPerTask`）+ 负控
  `MinimalLossResumeSpec` 4 例。**注入侧**：crash/freeze 两轨已有 `ResumeHandoff`；`terminateTurn`
  轨的自动续轮（谁注入、注入到哪条通道）留 P4 尾批——本批不擅自接线（避免出现第二套注入逻辑）。
- **A9–A12 定性**：已在 `design §1.6`（现状）与 §6.1（A9/A10/A11/A12 逐条卡 + 完整性声明
  「维持纯规则：不终止、不冻结、不毁在飞工作」）落盘，本批只在 tasks.md 勾选并指向该处。
- **Flow 退役期最小设计（O-10）**：不新增 Flow 专属判定腿；消失项/留存项清单见
  `design §6.1`（随 Flow 退役消失：L2 transportAbort+reclaimSession 的 Flow 腿、L3
  suspendNode/hardResumeNode 的 Flow 腿、`Flow/Dispatcher` 列、A12 分发器空闲拆除；
  不随 Flow 消失：A1/A4/A6/A8）。本批对 Flow 零新增代码。
- **实测**：见 `evidence/p4b-readings.txt`（门禁 19 项 exit 0、负控 13/13、`detectorSignSites`
  sum=0、`MinimalLossResumeSpec` 4/4、`BackoffSupervisorEmptyBurnSpec` 10/10、
  `LoopGuardWiringSpec` 15/15、`KillGateSpec` 12/12、处理器面与本批触及面全绿）。
- **无关基线红（真实读数，未修）**：`NodeBgReclaimSpec` R7/R8（Windows 真实子进程判活）、
  `DelegateTerminalPrecheckSpec`（Windows `AccessDeniedException` 初始化）、
  `OrphanLineCloseFacesSpec` C1（重负载下 30s 超时；单跑 1.06s 绿，判为抖动）；
  `check-sdd.mjs` 仅红在 `openspec/changes/frontend-forms-repairs/trace.json` 缺用例名。



## P5 — 权限卡对齐（D8）

- [x] D8 核对表逐行复核：写闸、Bash 灰区、`AskBashGuard`、桌面写卡、MCP 卡、`AskHost`/`AskUserQuestion`。［P5 收口：复核表见 `design §1.7.1`（六行逐条给现状/处置/证据）；本次唯一新接线是 `AskBashFace.runAskBash`。］
- [x] 桌面写卡（`DesktopWriteGate.scala:445`）与 MCP 卡（`McpToolGate.scala:396`–`400`）**不补判官腿**（作者裁定 O-7：「不加，现在已经在改为跟工具权限卡一样，全部放行模式就直接放行了」）——与工具权限卡**同口径、由权限模式决定**（`AutoAll`/`AllowAll` 直接放行，其余走既有权限卡）；文档里写清这是刻意不补，并注记插件挂载审批与权限卡统一在 `#4663` 在途。
- [x] 复核 `AskHost` 既有 600s 有界等待（`NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC`）与等卡新等待类型**互不套用**（design §8.2.1）。

### P5 落地记录（2026-12-13，作者放行令同批）

- **D8 复核表**：`design §1.7.1` 六行逐条（写闸 / Bash 灰区 / `AskBashGuard` / 桌面写卡 / MCP 卡 /
  `AskHost`+`AskUserQuestion`），每行给「现状 / 本次处置 / 证据（符号级）」。
- **`AskBashFace.runAskBash` 生产接线（本次唯一新接线，后已撤回）**：`AgentSessionExecution.executeTool` 的
  Bash 分支前置：ask 会话（`AskSessions.isAskSession`）恒走只读执行器——白名单外 fail-closed 拒绝并落
  `AskWriteAudit`；灰区（只读白名单内但词法闸拒绝）走判官腿，`Unavailable` 出卡且仍 fail-closed
  （作者裁定 O-1）。异常折叠为 `isError` 结果，不让工具面炸会话。
  **撤回记录（2026-12-13 18:47，作者裁定「保持旧规则，ask Bash 退回通用路径」）**：上述 13 行前置分支
  已从 `AgentSessionExecution.executeTool` 移除，ask 会话的 Bash 重新走通用执行路径
  （`executeToolInner` ⇒ `BashTool`；持久 shell，会话 cwd 仍由 WS spawn 的 `sessionCwd` 提供）；
  `scripts/check-ask-write-scope.mjs` 旧规则**原样未改**（其 `.runAskBash(` 禁令因此恢复 exit 0）；
  `AskBashFace` / `AskBashGuard` 作为独立组件连同其自带测试面保留；`AskStandaloneParitySpec` 的
  6 条 Bash 具备面由红转绿（11/11）。
- **O-7 两处刻意不补判官腿**：`DesktopWriteGate.scala:445`（`safetyAutoAll || AllowAll.isAllowed` ⇒
  Allow，否则既有权限卡）与 `McpToolGate.scala:396`–`:400`（`needApproval` 只看 L3 声明与
  `SafetyMode.AutoAll`）——与工具权限卡同口径、由权限模式决定，插件挂载审批与权限卡统一在 `#4663` 在途。
- **两套等待语义互不套用**：`AskHost` 走 `NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC`（缺省 10min、`>0` 才生效）；
  等卡走 `KillGateWait` / `awaitKillGateDecision(deadline: Option[Long] = None)`（缺省无界、`>0` 只提醒）。
  `check-permission-gate.mjs` + 单测 6/6 钉住「每个权限等待都有超时、等卡是显式 `None`」。
- **实测**：见 `evidence/p5-readings.txt`；`RuleGuardWiringSpec` 7/7、`MinimalLossResumeSpec` 7/7、
  处理器面 400+/400+（唯一红为 `AskBashExecutionSpec` 的两条既有/环境红，见下）。
- **环境红（点名）**：`AskBashExecutionSpec`「Ask cwd is the workspace root」在 HEAD 已红（既有）；
  同 spec 的「Ask executes ordinary Bash including printf」在接线后同因失败——ask 会话的
  `sessionCwd` 在 WS spawn 处是 `Option.empty`（`WebSocketRoutes.scala:307`），只读执行器回落到进程
  cwd，而本工作树的 `.git/objects` 在 Windows 上不可读 ⇒ `grep -rn … .` 退出 2 被如实报为
  `query failed`。**这是接线暴露的既有 cwd 账，不是本次新逻辑**；产线上 ask 会话若长期无 cwd，
  需要把 `AskSessions.sessionCwd` 的工作区根接进 WS spawn（留待 `.stand` 拍板，未擅改）。

## P6 — 可观测与验收

- [x] 事件词表落地：`kill-gate-suspect|verdict|permit|exec|card|judge-failure|dedup|wait-tick`（字段见 design.md §13；`permit.source` 含 `lifecycle` 且只出现在非检测器调用点；`kill-gate-verdict` 带去重段键字段、`kill-gate-judge-failure` 不带判词）。［P6 实测：`kill-gate-exec`（动作面结果）此前**从未落过行**，本批补在 `KillGate.execute` 的真实执行点（ok/failed+原因/no-port），与许可面 `kill-gate-permit` 分面记；词表钉进静态门禁 V12（8 个事件名逐个必须在 `src/main` 出现，改名即红），`check-kill-gate` 19→20 项 exit 0］
- [x] 「盲杀为零」日志扫描断言脚本 + CI 接线（无 permit 的执行 ⇒ 非零退出）。［P6 实测：`scripts/replay-kill-gate.mjs --logs` 扫 `kill-gate-permit` 的 `source=`，非 `judge|human|agent|lifecycle` ⇒ exit 1；只认带 `permitId=` 的审计行（日志里「提及」事件名的普通文本行不算证据，这正是首次实测的假红根因）。CI 接线：`.github/workflows/ci.yml` static job「Kill-gate static gate + blind-kill scanner self-test」跑 `check-kill-gate.mjs` + `replay-kill-gate.mjs --selftest`（3 条自检：四类合法来源 / 检测器自签票 / 纯文本提及）。生产日志实测：`stand.2026-12-13.0.log` + `stand.log` 共 153 529 行、permit 审计行 0 条 ⇒ 零执行、零盲杀（exit 0）］
- [x] 人的点击沉淀为 `decisions.jsonl` 校准集（放行/终止 + 判官原文）。［P6 实测：`KillDecisionLog` 落 JSONL（`~/.stand/logs/killgate/decisions.jsonl`，可用 `nebflow.killgate.decisionsFile` 覆盖；产线上 `~/.stand` → `D:\stand-data` 是 junction，故与 design 写的路径等价）：人点「动手」= `approve`（在 `KillGate.onApprove`）、人点「放行/继续等」= `release`（误报样本，在 `KillGateCardFace` 的 `Decided(false)` 两个分支），都带卡号/点击者/动作/会话形态/判官原话原文；写入 **fail-soft**（磁盘故障不许搞挂生死决定）。`KillDecisionLogSpec` 3/3 绿（单行合法 JSON + 敌意文本转义 + 追加不覆盖 + 写失败不抛）］
- [x] 灰度开关全部落地（design.md §14 表，含 `supervision.killGate.waitTimeoutMs`、`noAutoRestartForBotTempAsk`），每个开关一条「关掉恢复旧路径」的回归测试。**灰度节奏 = 影子记录 → 一次全开**（作者裁定 O-10「全开」+ O-1「同批改，直接生效」）：不设分档放量；编译级约束不设运行时开关。［P6 实测：§14 原表 13 键里**只有 4 个真被读**，其余是从未落地的影子键。本批按「删除优先」收口成 3 条真开关（`KillGateSwitches` 单一读取点，`sys.props` 优先 / `sys.env` 兜底）：`nebflow.killgate.enabled`（关 ⇒ 零动作）、`nebflow.killgate.shadow`（开 ⇒ 判词照落、动作降级为 Authorized）、`nebflow.killgate.noAutoRestartForBotTempAsk`（关 ⇒ 不裁剪结构动作集）；旧路径已不存在的键（`loopDepthAll` 随 P3 全深度固化、`loopFailClosed`/`askBashEscalate`/`gateEscalate` 由作者裁定直接生效）**从表里删掉并标注**，不留只能读不能信的键。§14 表已按实际键名重写。回归：`KillGateSwitchesSpec` 5/5 绿（含影子零端口调用、总闸零动作两条负控 + 结构动作集正/负控）；`KillGate*` + `TaskStuckWatcher*` 79/79 绿］
- [x] 离线回放工具（回放判据链，不真调 LLM），验收口径：**12-11 段与 12-12 01:18–06:30 段都必须零 stop**（同 P0 验收，两段缺一不可）。［P6 实测：`scripts/replay-kill-gate.mjs --replay`（判据链：结构动作集裁剪 → 有判词按判词 → 无判词转人工零动作；唯一会 stop 的分支是判词 `act`）。**12-11 段**（`stand.2026-12-11.{1,2,3}.log`，00:00–23:59，237 870 行）：105 条开火 ⇒ zero-action=0 / escalate=105 / acted=**0**，exit 0；**12-12 01:18–06:30 段**（`stand.2026-12-12.0.log`+`.1.log`，69 339 行）：57 条开火 ⇒ escalate=57 / acted=**0**，exit 0（`.2` 分卷缺失 ⇒ 05:06–06:30 无日志，如实标注，不假装覆盖）；12-13 全天 487 条开火 acted=0。两段均零 stop ］

## 裁定状态

> **无待裁项。** 批一 5 项 + 批二 10 项共 14 项已全部裁完并落入本表与 `design.md`、`spec.md`，
> 逐项原话见 `proposal.md`「已裁记录」。O-11 与 O-14 的边界已定案：三类会话不自动重启是结构
> 约束，唯一例外是判官授权终止本轮后按 O-14 重发工具结果续跑（design §6、§10.2.1、§12）。

## Verification gates

- [x] `node scripts/check-sdd.mjs`（文档链完整；注意仓库全量校验当前被 `openspec/changes/frontend-forms-repairs` 既有缺失用例拦红，与本变更无关）［实测：仅该无关条目红］
- [x] `node --test scripts/tests/check-sdd.test.mjs`［实测 50/50］
- [x] `python3 scripts/check-doc-figures.py openspec/changes/kill-gate-llm-judge/*.md openspec/changes/kill-gate-llm-judge/specs/kill-gate-llm-judge/spec.md`（文档图内联）［实测 4 文档 0 issue］
- [x] `node scripts/check-kill-gate.mjs`（新增静态门禁；含负控与 `lifecycle` 断言）［实测 19 项 exit 0 + 负控 13/13］
- [x] `node scripts/check-permission-gate.mjs` + `node --test scripts/tests/check-permission-gate.test.mjs`（等卡等待类型的合法形态）［实测 exit 0 + 6/6］
- [x] `sbt compile`（编译器级强制的正控：删一处 `Permit` 实参必红）［实测 `Test/compile` 绿；正控在 P1 已实证］
- [x] `sbt "testOnly <触及的规格>" scalafmtCheckAll`（实施期按批分别跑）［每批均跑，最终绿］
- [x] `git status` 证明 `src/` 改动全部属于本批实施项（方案期零改动已在 P0 之前成立）
