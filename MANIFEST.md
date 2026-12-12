# Worktree Manifest — kill-gate P2（`#4670` 强杀改造）

- Branch: `task-4670-b380bace`（本地工作分支，基线 `feat/base` = `6331262a6`）
- Worktree: `.stand/worktrees/task-4670-b380bace`
- Task: 作者 P2 放行单 + 验收意见 C1–C6 + 新裁定 R1/R2
- Scope: 判官腿生产装配（`KillGateJudge` + `KillJudgeLeg` + `GatewayMain` 接线）、执行处验票（C5，8 个真实执行点）、判官票台账（C3 `JudgeVerdictLedger`）、已答卡台账（C2 `KillCardLedger`）、转人工卡（`KillGateCardFace`）、`failNode` 传票（C4）、门禁四旁路补死（C1：V8–V11 + 4 条负控探针）、R1 SessionKick 过判官、R2 `Source.Agent`。

## Modified / Added Files（本批，`P2-c`）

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
