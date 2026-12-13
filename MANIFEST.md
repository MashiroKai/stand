# Worktree Manifest — kill-gate P2（`#4670` 强杀改造）

- Branch: `feat/kill-gate-llm-judge-20261212`（工作树 `.stand/worktrees/task-4670-b380bace`，基线 `feat/base` = `6331262a6`；未合 `feat/base`、未 `git push`）
- Worktree: `.stand/worktrees/task-4670-b380bace`
- Task: 作者 P2 放行单 + 验收意见 C1–C6 + 新裁定 R1/R2
- Scope: 判官腿生产装配（`KillGateJudge` + `KillJudgeLeg` + `GatewayMain` 接线）、执行处验票（C5，8 个真实执行点）、判官票台账（C3 `JudgeVerdictLedger`）、已答卡台账（C2 `KillCardLedger`）、转人工卡（`KillGateCardFace`）、`failNode` 传票（C4）、门禁四旁路补死（C1：V8–V11 + 4 条负控探针）、R1 SessionKick 过判官、R2 `Source.Agent`。

## 本批（P4 尾批 O-14 注入 + P5 全案收尾，2026-12-13）

- `src/main/scala/nebflow/core/processor/MinimalLossResume.scala`：新增 `resume(...)` 注入面（有完成点 ⇒ 重发该次 `tool_result` + 「已完成的不重做」；无完成点/次数用尽 ⇒ 出卡、零注入）。
- `src/main/scala/nebflow/core/processor/TaskStuckWatcher.scala`：`approvalPort` 的 `Action.TerminateTurn` 腿接成真腿（先 `cancelInflightFor` 掐在飞调用，再按 `MinimalLossResume.plan` 重发给模型）；`approvalPort` 增 `resources` 参数以读会话历史。
- `src/main/scala/nebflow/agent/AgentSessionExecution.scala`：**`AskBashFace.runAskBash` 生产接线**——ask 会话（`AskSessions.isAskSession`）的 Bash 恒走只读执行器（白名单外 fail-closed + `AskWriteAudit`；灰区走判官腿 + 转人工卡；异常折叠为 `isError` 结果）。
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
