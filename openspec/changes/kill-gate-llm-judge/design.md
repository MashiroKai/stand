# Design — 强杀许可证化（引擎只触发、小模型判、失败转人工弹卡）

> 本文件是**方案文档**，不含实现。所有行号读数取自本变更分支变基后的 base
> 提交 `437710ecc`（`feat/base` 尖端，2026-12-12 逐符号复核并更新）；任务书里
> 的行号取自 `effc5a89d`（`dev/main`），两处在 `AgentSessionExecution.scala` 上
> 差异很大，故本文一律**按符号名复核并要求以符号名为准**，行号只作定位辅助。
> 事故统计与时间戳沿用任务书 §2（`D:\stand-data\logs\watchdog\*_events.jsonl`）。
>
> **作者裁定批一（2026-12-12）已落本文**：O-9 不先发（§11、§11.1、§15.1）、
> O-3 永不自动放行只提醒（§8.2、§9.1、§9.3）、O-2 直接做到编译器级（§2.2）、
> 保护范围去「主会话」语义改按 `bot`/`temp`/`ask` 三类（§5.2、§6、§12）、
> O-14 允许终止本轮但走最小进度损失续跑（§10.2.1）。审稿三项（等卡不得套 10
> 分钟定时器、两处笔误、变基复核）见 §8.2 末、§6、§15。

## 0. 术语（全文统一，避免歧义）

| 词 | 定义 |
|---|---|
| **触发（trigger）** | 检测器产出一条「嫌疑 + 证据包」，**零副作用**。允许：写内存计数、写审计日志、广播 UI 帧。 |
| **判（verdict）** | 小模型或人给出的明确判词。小模型判词是 `pass` / `act`（带动作）/ `escalate_human`；人的判词是一次点击。 |
| **许可证（permit）** | 执行破坏性动作前必须持有的一枚票据：`Permit(source=judge, verdictId, action)` 或 `Permit(source=human, clickId, action)`。没有票据 ⇒ 引擎只能 trigger，不能 act。 |
| **破坏性动作（destructive）** | 终止（terminate/cancel）、冻结（freeze）、硬恢复（hard-recover：transport abort、进程组 reclaim、suspend+resume、重启）、终态化（failed/cancelled 落库）。**不包含**：提醒（注入 system-reminder）、广播、写审计、UI 帧、把会话挂进等卡态。 |
| **失败（judge failure）** | 小模型没给出可用判词的五种形态：超时、等不到判词（限流/供应商不可用；**单槽无候选链**，O-13）、回文坏（解析失败）、调用异常、回 `undecided`（拿不准）。 |
| **转人工（escalate_human）** | 会话进入 `AwaitingHuman` 等待态并生成一张决策卡，等人点击。它不是冻结（见 §8）。 |

**唯一底层规矩（作者 2026-12-12 原话的工程化表述）**：
> 引擎里任何破坏性动作，执行前必须持有许可证；许可证只来自两个地方——小模型的明确判词，或人的明确点击。纯规则只能 trigger。小模型判不出来（任意失败形态）就转人工，人来之前**零动作**。

## 1. 现状核实（逐符号、逐行号）

### 1.1 看门狗：从「判」到「杀」全程无判定（表 A A1/A2/A3）

| 事实 | 位置（本 base） |
|---|---|
| 扫描周期 30s，阈值默认 600s | `Defaults.scala:1004`（`StuckThresholdMs`）、`:1008`（`StuckWatcherIntervalSec=30`） |
| 判据序纯函数：类④ provider-hang / 类② 假阳性 / 类③ 环境失效 / 类① 真卡死 | `TaskStuckWatcher.scala:306 classify`（分支 `:340`/`:348`/`:363`/`:381`/`:395`） |
| 有效工具相位阈值 = `max(默认600s, 声明+60s宽限)`；未声明 ⇒ 600s | `TaskStuckWatcher.scala:2644 ToolStuckJudgment.effectiveToolPhaseMs`、`Defaults.scala:1421`（`ToolPhaseStuckMs`）、`:1449`（`ToolDeadlineSlackMs`） |
| 豁免：`AskHost` 等答复、`Bash(bgwait)` 等后台作业、`WaitingForUser` 状态 | `TaskStuckWatcher.scala:418 waitingForAskHost`、`:426 waitingForBgWait`、扫描过滤 `:811`–`:813` |
| `Subagent` 在飞**不在**豁免名单内 | 同上三行（唯一三处过滤） |
| 类② 假阳性 ⇒ 本拍零动作（只留痕） | `:1399` |
| 类③ 环境失效 ⇒ **不判官、直接终态化**（`NodeRecovery.failEnvLostNode`，`NodeRecovery.scala:733`；60s 静默即触发） | `:1415`、`EnvLostGraceMs=60s` `:190` |
| Mail 激活的 Root（有父会话）⇒ 只广播 `attention`，永不 Stop | `:1443` |
| Flow 节点：L1 已退役（零动作，`recordFire("L1")` 仅留痕）/ L2 `transportAbort`（transport abort + **reclaimSession 进程组 kill**）/ L3 `suspendNode` + `hardResumeNode` / L4 广播 failed | `:1460` 起，`:1579`（L1 退役）、`:1593`（L2）、`:1611`（L3）、`:1660`（L4）；reclaim 护栏 `:1731` |
| 子代理/Delegate 轨（`parentRef` 存在）：每拍发 **raw Stop**；`StopAttempts=2` 拍后 **hard-cancel 在飞 LLM**；`StopAttempts+1` 拍后 `transportAbortFor` + `reclaimSession`；`StopAttempts+2` 拍后经桥 `Cancelled` 终态 | `:1672` 起、`StopAttempts` 常量 `:79`、hard-cancel `:1695`、transport `:1710`、bridgeCancelled `:1538` |
| 恢复预算/退避/冷却/互斥点 2 的闸门（零动作出口，`gateActions`） | `:1305 gateActions`、`recoveryGate:684`、`loopDetectedAfterRecovery:669`、`Defaults`: `StuckRecoveryMaxPerGen=1` `:2017`、`MaxPerChain=2` `:2028`、`Cooldown=1200s` `:2055`、退避 30/120/600s `:2038` |
| 预算耗尽出口 = `reportExhausted` → `NodeRecovery.failStuckRecovery`（`NodeRecovery.scala:793`）→ 节点 failed | `:2553 reportExhausted`、`:1338` 调用点 |

**结论（D1 口径）**：这条路**一次判定都没有**。类① 真卡死 → 600s 拍 → L2 进程组 kill → L3 suspend+resume → L4 failed；子代理轨 → raw Stop → hard-cancel → 终态。`Subagent` 无声明超时的形态恰好落在「600s 默认授权 + 30s 拍」＝ 12-11 事故里 615–628s 开火的位置。

### 1.2 重启预算与恢复提示语（A5 / 问题 8、9）

| 事实 | 位置（本 base） |
|---|---|
| 熔断预算 = `maxRestarts=2` **且窗口 `withinTimeRange=5.minutes`** | `BackoffSupervisor.scala:179`–`:180`；计数口径 `:1346`（`restartHistory.filter(now - t < withinTimeRange)`）、`:1350`–`:1356` |
| 预算耗尽：Delegate 轨 **`freezeAndHold`（就地冻结，Actor 保持 active，等父会话/人介入）**；非 Delegate 轨 `failed` | `:1355`–`:1374`、`freezeAndHold:1414` |
| 空烧重试预算耗尽 ⇒ 显式 failed（`empty-final-turn`） | `:1169`–`:1185` |
| 恢复提示语写死「interrupted by a crash」 | `nudgeText`（`respawnBody` 内，`"[system] Your previous turn was interrupted by a crash."`） |
| 被掐那一轮不落盘：respawn 重放持久化消息、`kept/dropped` 计数 | 恢复链 `respawnBody` → `childSpawnFn(system, messages)`；消息来源 `resources.sessionStore`（同函数下方） |

**为什么对不上真实周期**：事故周期 10 到 11 分钟（判死 600s + 拍相位 + 退避 + 回合重建），`withinTimeRange=5min` 的窗外每次都把旧重启挤出计数 ⇒ 永远 `recentRestarts.length=0..1 < 2`，熔断器**结构上不可达**，于是「无进展重启」可以无限重复（13 次 `#13/2`）。

### 1.3 LoopGuard 与小模型判官（A4 / 表 B）：判词存在，但「转人工」是假的

| 事实 | 位置（本 base） |
|---|---|
| 判官只在 `depth == 0` 装配：`judgeScopeEnabled = judgeEnabled && depth == 0` | `AgentSessionExecution.scala:2275`（注释 `:2266`–`:2270` 明说 depth>0 走确定性硬阈值） |
| Freeze/Terminate 命中后先问 `LoopJudgeLeg`；`EscalateVerdict` ⇒ **保留原判**（即仍 Freeze/Terminate），其余一律降级为 `Warn` | `:2289`–`:2363`；`:2345`（Freeze + Escalate ⇒ Freeze）、`:2358`（Terminate + Escalate ⇒ Terminate） |
| `Unavailable`（超时/链耗尽/回文坏/异常）⇒ 与 `Pass` 同路，降级 `Warn` 放行（fail-open） | `LoopJudgeLeg.scala:134 judge`（四类失败全部折叠 `Unavailable`）、`:152`/`:158`/`:167` |
| Freeze 的执行 = `ToolsComplete(freezeAfter=...)` ⇒ `AgentProcessing.scala:1257`（`tc.freezeAfter match`）起 `enterFrozen(Loop)`（调用点 `AgentProcessing.scala:2507`），TTL `LoopGuard.Config.freezeTtlMs` 默认 30 分钟到期自动续跑 | `AgentSessionExecution.scala:2392`、`AgentProcessing.scala:1257`/`:2507`、`LoopGuard.scala:152` |
| Terminate 的执行 = `AgentCommand.LlmFailed(LoopDetectedError)` ⇒ 本轮失败；有 supervisor 的子会话走 crash 恢复（= 重启） | `AgentSessionExecution.scala:2407`–`:2408`（构造）、`:2417` 起（回滚腿） |
| 判官配置：`supervision.loopGuard.judgeEnabled`（默认 true）／`judgeTimeoutMs`（默认 15s）／`rootFreezeExempt`（默认 true）／`freezeTtlMs`（默认 30min） | `LoopGuard.scala:145`/`:152`/`:158`/`:160`、读取 `:215`–`:233` |
| 判官调用点：`KernelCallSites.LoopJudge`，`CandidateSource.SmallLlmModel`，`retrySameCandidateOnTransportError=false` | `KernelCallSites.scala:138`、`LoopJudgeLeg.scala:134`–`:147` |

**三个硬结论**：
1. **`escalate_human` 从来没有弹过卡**。它只是「保留原判」，Root 上再被 `downgradeForRoot` 降成 Warn（`LoopGuard.scala:687`），子会话上则真的冻结/终止。所以「转人工」这条路**只有名字，没有实体**。
2. **`Unavailable` = 放行**。这符合 12-03 裁定②（`bot`/`temp`/`ask` fail-open，原表述「主会话 fail-open」），但**不合 12-12 新规矩**：小模型判不出来时必须转人工。
3. **`depth > 0` 完全不问判官**。子会话与 Delegate 是 12-03 代裁 Q2=A 的另一半（「子会话走确定性硬阈值、fail-closed」），与「永远不系统强杀」直接冲突 ⇒ 本方案推翻这半边（D4）。

### 1.4 子代理原语与单轮重试（A6/A7）

| 事实 | 位置（本 base） |
|---|---|
| `Subagent` 硬超时 15 分钟；活性窗 120s 内零帧 ⇒ 判子死 ⇒ **Stop 子会话** + 结构化失败 `subagent-never-started` | `SubagentPrimitives.scala`（`val Timeout = 15.minutes`、`startBudget`、`awaitResult` 段一/段二注释） |
| 子代理超时**不**向看门狗申报 `currentToolDeadlineMs`（未声明 `timeout` 入参 ⇒ 有效相位仍 600s） | `TaskStuckWatcher.scala:2644` + `AgentRecord.currentToolDeadlineMs` 唯一写入点 = 工具入参 `Defaults.declaredToolTimeoutMs`（`AgentSessionExecution.scala:2132`） |
| 单轮 LLM 重试预算 `MaxTurnLlmCalls=4`，超 ⇒ `TurnBudgetExceeded`（Permanent，本轮失败） | `fallback.scala:104`（`MaxTurnLlmCalls`）、`:110` 文档 |

**定性**：A6 的 15 分钟与作者 2026-10-09「从来不加超时限制」冲突；但 120s 活性窗不同——它是「等不到活性事实」的对端死亡判定（哲学 #692），方案里**保留判据但不直接动手**（改走许可证，见 §6）。

### 1.5 Loop 节点轮次帽（A8）

| 事实 | 位置（本 base） |
|---|---|
| `roundNum > maxRounds` ⇒ `failNode("loop reached maxRounds=… without passing verification")` | `NodeLoopRunner.scala:413`（`loopRound` 内） |

**定性**：它的语义不是「卡死」而是「verify 连续 K 轮不过」——一个**内容判定**，不是活性判定。按 D1 它仍是**未持许可证的终态化**，应改成「触发 → 判官/人 → 终态」，但判官可判的空间很小（verify 已给出理由清单），故方案推荐：**K 轮帽改「转人工卡 + 暂停该节点」，不自动 failed**（作者裁定 O-6：「轮次帽弹卡；重试用完保留失败并落告知卡」，已写死）。

### 1.6 其余表 A 项的现状（A9–A12）

| 编号 | 现状 | 位置 |
|---|---|---|
| A9 僵尸/死会话节点 | **09-23 已降档**：只写事件 + 广播，不写终态，节点保持 Running（killruling #19） | `NodeEngine.scala:441 settleStaleRunningNodes` 与其 err 文案 `:481` |
| A9 孤儿链 | 父会话有取消墓碑/归档 ⇒ 子会话 `cancel`（默认）或只报告 | `ChildOrphanWatch.scala`（判据与处置 `:12`–`:27`，动作开关 `nebflow.session.orphan.action`） |
| A10 SleepPollGuard | 第 3 次前台长 `sleep` **拒绝该条命令**（不杀会话），冷却 30min | `SleepPollGuard.scala:28` 起（`CooldownMs`、`Config`、`Verdict`） |
| A11 前台 no-progress ceiling 600s / 前台 300s 转后台 | 工具自身授权，**不杀会话**，只看单条命令 | `BashTool`（`touchProcessActivity` 写进展信号；`Defaults` 项）——定性维持，不在改造面 |
| A12 分发器空闲拆除 4 小时 | 资源回收，09-23 已裁 | `Defaults.scala:750 DispatcherIdleWindowMs`（现读 prop，`<=0` 关） |

### 1.7 权限卡现状盘点（D8 核对表的现状列）

| 卡/门 | 现状判定链 | 小模型失败时 | 判定 |
|---|---|---|---|
| AGENTS.md / 受保护文件写（透明形态） | 结构化 `RequireCard` ⇒ `PermissionDecision.Ask` **直接出卡** | 不适用（不问小模型） | 合规（红线直接出卡） |
| AGENTS.md 写（Bash 不透明形态） | `RuleGuardJudge.writeGateAmbiguous` ⇒ `RuleJudgeLeg`；allow 免卡 + 审计，deny/失败保留卡 | 保留卡，交人 | 合规 |
| `BashTool` 警告级五条 git 规则 | `bashWarningGreyZoneDecision`（`AgentSessionExecution.scala:2888` 定义，调用 `:2875`）⇒ `RuleJudgeLeg` | 保留 `Ask` 卡 | 合规 |
| `AskBashGuard` 词法误拒 | `AskBashGuard.scala` 灰区 ⇒ `RuleJudgeLeg` | **直接 refused（人看不到）** | **不合**，应转人工 |
| LoopGuard 循环 | `LoopJudgeLeg`（`AgentSessionExecution.scala:2289`） | **降级放行（fail-open）** | **不合**，应转人工 |
| 桌面写动词最高审卡 | `DesktopWriteGate.preCardDecision`（`AgentSessionExecution.scala:2989`）+ `PermissionDecision.Ask`；**权限模式 `auto-all` 且非 L3 ⇒ 直接放行**（`DesktopWriteGate.scala:445`：`safetyAutoAll \|\| AllowAll` ⇒ `Allow`） | 不适用（无小模型腿） | **按 O-7 裁定：不补判官腿**；与工具权限卡同口径，由权限模式决定（`auto-all` 即直接放行） |
| MCP 工具审批卡 | `McpToolGate` + `AskMcp(outcome)`（`:2851`）；`needApproval = L3 ? true : declared==auto ? false : mode != AutoAll`（`McpToolGate.scala:396`–`:400`） | 不适用 | **按 O-7 裁定：不补判官腿**；同上，由权限模式决定 |
| `AskHost` / `AskUserQuestion`（人在环提问） | `InteractionHub` 全局单点，任何 agent 直发（无 relay 链，注释 `AgentSessionExecution.scala:3086`–`:3093`），卡在 Nebula 窗口渲染，按 `requestId` 路由答复；等待期 `WaitingForUser`（看门狗豁免）；**有界等待 600s**（`NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC`，`AgentCore.scala:137`–`:141` `permissionWaitTimeoutMs`，等待原语 `awaitPermissionDecisionBounded`，调用点 `AgentSessionExecution.scala:3124`），到期 fail-closed deny | — | **这就是转人工卡的现成地基**（§7 直接复用）；但**它的 10 分钟定时器不得套到等卡上**（§8.2.1、审稿 A） |
| 升级确认卡（permission upgrade） | `askPermission` 帧带 `safetyMode` 与升级项 | — | 与本次无关 |

#### 1.7.1 D8 逐行复核（P5 收口 · 2026-12-13，逐条给「现状 / 本次处置 / 证据」）

| # | 权限面 | 现状与本次处置 | 证据（符号） |
| --- | --- | --- | --- |
| 1 | 写闸（`AgentInstructionWriteGate`） | 小模型判官腿 + 灰区失败转人工卡（**P3 已落地，本次仅复核**）：Allow 豁免提问、Deny/超时保持 Ask、`Unavailable` ⇒ 权限卡 + 转人工卡 | `RuleGuardJudge.Face.review/review3`；`RuleGuardWiringSpec` 7/7 |
| 2 | Bash 警告级灰区（`BashTool` level-1 git 等） | 同上（P3 已落地）：红线段不过判官，灰区 Allow 豁免 / Deny 保持 Ask | 同上 |
| 3 | `AskBashGuard`（ask 会话只读 Bash） | **原拟接线，已按作者裁定撤回**：`AskBashFace.runAskBash` 此前只有壳、无生产调用方；P5 曾把它接进 `AgentSessionExecution.executeTool` 的 Bash 前置分支；**2026-12-13 18:47 作者裁定「保持旧规则，ask Bash 退回通用路径」⇒ 该接线已撤回**（ask 会话的 Bash 走通用执行路径；`AskBashFace` 仅作独立组件与其自带测试面保留，`scripts/check-ask-write-scope.mjs` 旧规则原样不动；2026-12-17 #5159 第一阶段 `766ffd4e2` 已删除 `AskBashGuard`/`AskBashExecutor`/`AskBashFace` 文件本体，ask Bash 落到通用 `BashTool`） | `AgentSessionExecution.executeTool`；`RuleGuardWiringSpec`（灰区 allow/deny/不可用三态） |
| 4 | 桌面写卡（`DesktopWriteGate`） | **刻意不补判官腿**（作者裁定 O-7）：与工具权限卡同口径、由权限模式决定——`safetyAutoAll \|\| AllowAll.isAllowed(sessionId)` ⇒ 直接 Allow，否则 Ask（既有权限卡）。插件挂载审批与权限卡统一在 `#4663` 在途 | `DesktopWriteGate.scala:445`（`passOrAsk`） |
| 5 | MCP 卡（`McpToolGate`） | 同上（O-7）：`needApproval = L3 ? true : declared==auto ? false : mode==AutoAll ? false : true`——判据全在声明/模式上，无判官腿 | `McpToolGate.scala:396`–`:400` |
| 6 | `AskHost` / `AskUserQuestion` | 既有 **600s 有界等待**（`NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC`，`>0` 才生效）**与等卡新等待类型互不套用**：`KillGateWait` 走 `awaitKillGateDecision(deadline: Option[Long] = None)`（缺省无界、`>0` 只提醒不放行），由 `check-permission-gate.mjs` 断言「每个权限等待都有超时、等卡无 deadline 是显式 `None`」 | `AgentCore.scala:128/145`；`AgentSessionExecution.scala:70`；`scripts/check-permission-gate.mjs` + 单测 6/6 |

**P5 的判读**：D8 六行里 1/2 是 P3 落地的判官腿，3 是本次唯一新接线，4/5 是**刻意不补**（O-7，证据落到符号级），
6 是「两套等待语义必须互不套用」的复核（由静态门禁 + 单测钉住）。第 4/5 行的「同口径」不是口号：
两处的闸都是 `safetyAutoAll` / `AllowAll` / `SafetyMode.AutoAll` 直接放行，判官腿不参与。

**D8 的结论**：作者记忆里的「小模型判、失败弹卡」已经在**两处**做成（AGENTS.md 不透明写、Bash 警告灰区），`AskBashGuard` 与 LoopGuard 两处**不合**，其余确认卡没有小模型腿。卡面基础设施（`InteractionHub`）已经能接受任何会话的卡并送到根窗口，**不需要新建传输链**——这是本方案能小的关键事实。

## 2. 许可证架构（D1 / D2 / 问题 1）

### 2.1 单点设计

新增 core 侧模块（建议路径 `src/main/scala/nebflow/core/processor/KillGate.scala`，本方案不改代码，只定契约）：

| 组件 | 职责 | 明确不做 |
|---|---|---|
| `KillGate.Suspect` | 嫌疑 + 证据包（§3.1 字段表） | 不做任何判断 |
| `KillGate.Action`（ADT） | 破坏性动作枚举：`StopChild`、`CancelInflight`、`TransportAbort`、`ReclaimProcesses`、`SuspendAndResume`、`FreezeSession`、`TerminateTurn`、`TerminalizeNode`、`CancelSession` | 不自己实现动作 |
| `KillGate.Permit` | `JudgePermit(verdictId, action, reason, model)` ／ `HumanPermit(cardId, action, clickedBy)`；**单次使用、绑定 suspectId+action、签发后 60s 内失效** | 不可转让、不可复用到第二个动作 |
| `KillGate.request(suspect, ladder)` | 唯一入口：构造证据包 → 问判官 → 校验判词合法性（动作是否在该会话类别允许集内）→ 执行**恰好一个**动作，或转人工，或放行 | 不重试动作，不隐式升级 |
| `KillGatePort` | 执行端口（core 不 import agent，与 `RuleGuardJudge.Face` 同款装配纪律）：装入原语实现（Stop、cancelInflight、transportAbort、reclaim、suspend+resume、freeze、LlmFailed、node 终态） | 端口未装配 ⇒ 只能 trigger（fail-safe 零动作） |

**为什么单点必须在这一层**：现有的破坏性原语分散在 4 个模块（`TaskStuckWatcher`、`AgentSessionExecution`、`SubagentPrimitives`、`NodeLoopRunner`/`NodeEngine`），共 9 个动作。既然作者要「统一统计」，就把「谁能动手」收成一个人——**所有检测器降级为 `Suspect` 生产者**（D2）。

### 2.2 防新增旁路：编译器级强制为主锁（作者裁定 O-2）

**作者裁定（2026-12-12 批一）：「直接做到编译器级」** —— 原语签名必须显式携带
`Permit` 才能编译通过。原文「不做编译器级」的取舍**反转**，理由与代价如下表实算。

四层防线，编译器级是第一层也是主锁（其余三层是它的补充，**不可移除**）：

| 层 | 做法 | 能挡住什么 | 成本 |
|---|---|---|---|
| **L-1 编译器级（主锁，必做）** | 破坏性原语签名改为 `def stopChild(child: ActorRef, permit: KillPermit.Permit, reason: String)` 一类形态；票据词表落 `nebflow.shared.killgate.KillPermit`（**P1 实测修正**：第一号调用点是 `AgentCommand.Stop`（`actor` 层），而层序是 `shared` < `actor` < `core`，故 `private[core]` 在 Scala 上不成立——构造器改为 `private[killgate]`，签发口只剩四个工厂 `judge`/`human`/`lifecycle`/`detector`，且 `judge(` 只准出现在 `KillGate.scala`，由 L-3 门禁断言） | **编译期**挡住「忘了取票」：新增调用点不传 `Permit` ⇒ 编译失败 | 见下「调用点清单 + 工期评估」 |
| L-2 原语清单 | `openspec/kill-gate-primitives.json` 列出**唯一允许的破坏性原语符号**（9 个 ADT 名 + 其 Scala 实现符号），文件受 SDD 覆盖 | 新增「另一种杀法」（**新写一个私有 kill 方法**）时必须在清单里登记并写理由——编译器管不到这一面 | 一行 JSON |
| L-3 静态门禁 | 新增 `scripts/check-kill-gate.mjs`（仓内 `check-*.mjs` 已是惯例，接 `run-checks.mjs --profile static`）：扫 `src/main/scala/**`，凡调用清单内原语而其文件不在 `allowedCallers`（只允许 `KillGate.scala` 与端口实现）⇒ 失败；同时断言每个原语在 `KillGate.Action` 里有对应 case，且 `source=lifecycle` 只出现在非检测器调用点 | 绕过 KillGate 直接把票转发、或在 watcher 里新写 `cancelInflightFor` | 一个脚本 + 80 行 |
| L-4 运行时断言 | `KillGate.execute` 内：动作执行前必须持非空 `Permit`，且 `permit.suspectId/action` 与本次动作**逐字匹配**、未过期、未使用过，否则抛（dev 期直接失败，prod 期记 ERROR 并跳过动作） | 「票是这张票，但不是给这件事的」——**编译器原理上无法校验**的绑定面 | 1 个模式匹配 |

**为什么三层补充不能删（逐条理由，作者裁定「保留作补充」）**：

1. 编译器只能强制「**已登记**原语的调用点必须持票」，挡不住新写一条私有 kill 路径（L-2/L-3 管这一面）；
2. 编译器证明不了票的**绑定与时效**（单次使用、绑定 `suspectId + action`、签发 60s 失效），那是运行时语义（L-4）；
3. 端口未装配时的 fail-safe（只 trigger 不 act）本身就是运行时形态（L-4）；
4. `scripts/check-permission-gate.mjs` 已确立仓内「不变式用源码扫描守」的先例，删掉 L-2/L-3 等于把这条先例在 kill 面丢掉。

#### 2.2.1 编译器级强制会被牵动的调用点（`437710ecc` 实测）

> 读数方法：`grep -rn` 逐符号计数；「调用点」= 真正发送/调用表达式（不含注释、类型定义、case 匹配）。

| # | 原语（`KillGate.Action` 对应项） | main 调用点 | 落点文件 | 测试文件（需改签名/构造票） |
|---|---|---|---|---|
| 1 | `AgentCommand.Stop`（`StopChild`/`CancelSession`） | 22 处命中，**14 处真实发送** | `BackoffSupervisor`(3)、`ProjectActor`(4)、`TaskStuckWatcher`(2)、`FlowDagExecutor`(2)、`AgentControlTool`(2)、`SessionChildCascade`、`SubagentCrashRecovery`、`ChildOrphanWatch`、`NodeStarter`、`BlockingSubagent`、`SubagentPrimitives`、`WebSocketRoutes`、`WsSessionChatHandlers` | **20** |
| 2 | `cancelInflightFor`（`CancelInflight`） | 3 | `TaskStuckWatcher`、端口定义 `LlmRuntimePort`/`llm.interface` | 1 |
| 3 | `transportAbortFor`（`TransportAbort`） | 5 | `TaskStuckWatcher`、`WebSocketRoutes`、端口定义 ×2 | 1 |
| 4 | `reclaimSession`（`ReclaimProcesses`） | 8 | `TaskStuckWatcher`(3)、`AgentActor`、`FlowDagExecutor`、`NodeCanceller`、`NodeStarter`、`BgTaskRegistry` | 3 |
| 5 | `enterFrozen`（`FreezeSession`） | 8 | `AgentActor:2153`、`AgentFrozen:156`、`AgentProcessing:2507` 等 | 0（经 agent 行为间接覆盖） |
| 6 | `AgentCommand.LlmFailed`（`TerminateTurn`） | 5 处构造，其中**只有 1 处**是循环判死（`AgentSessionExecution.scala:2407`），其余 4 处是供应商失败腿（非杀） | `AgentSessionExecution` | 0 |
| 7 | `failEnvLostNode` / `failStuckRecovery`（`TerminalizeNode`） | 3 + 1 | `TaskStuckWatcher`(3)、`AgentControlTool`(1)、`NodeRecovery`(定义) | 0 / 1 |
| 8 | `suspendNode` / `hardResumeNode`（`SuspendAndResume`） | 2 / 1 | `TaskStuckWatcher`(2/1)、`NodeRecovery`(定义) | 0 / 5 |
| 9 | `bridgeCancelled`（`CancelSession`） | 1 | `TaskStuckWatcher:1538` | 0 |
| 10 | `failNode`（`TerminalizeNode` 的节点腿，**多数不是杀**） | 17 | `NodeLoopRunner`、`NodeRecovery`、`NodeEngine`、`FlowDagExecutor` 等 | 0（须逐个定性：只给「卡死/轮次帽/恢复耗尽」那几条加 `Permit`） |

**合计**：main 侧需改签名的真实调用点 **47 处**（含 `failNode` 17 处需逐个定性，其中约 5 处属杀），跨 **17 个生产文件**；测试侧 **≥26 个文件**需补 `Permit` 构造或注入 test gate。

**必须一并给的合法出口（否则编译器级会逼出假票）**：47 处里有相当一部分**不是检测器的杀**，而是生命周期收尾或人点动作——会话被删除、父会被删、dispatcher 收工、用户点「取消」、MCP/写卡拒绝。它们由 `KillGate` 提供两条显式入口：`Permit.human(clickId, action)`（人点）与 `Permit.lifecycle(action, cause)`（生命周期收尾，审计 `source=lifecycle`）。**`lifecycle` 只允许出现在非检测器调用点**（检测器 = 看门狗 / LoopGuard / 子代理原语 / 节点帽 / 预算器），这条由 L-3 静态门禁断言。

**`lifecycle.cause` 是封闭枚举，不是自由文本（2026-12-12 作者裁定，写死；2026-12-13 裁定 1/3 扩至五员；2026-12-13 裁定 ② 扩至六员）**：

```scala
// nebflow.shared.killgate.KillPermit.Cause —— 封闭枚举，仅六个成员，别处不许新增、不许写字符串
enum Cause:
  case SessionDeleted          // 会话被删除
  case ParentSessionDeleted    // 父会话被删除（级联拆除）
  case DispatcherTurnFinished  // 分发器收工（本 turn 正常结束后的收尾）
  case ScheduleWindowClosed    // 调度窗关闭（AgentProcessing 的 turn 派发收尾，2026-12-13 作者裁定 1/3）
  case ChildTerminalReap       // 子代理在终局被收殓（SubagentPrimitives 的 reap 收尾，2026-12-13 作者裁定 1/3）
  case DeadBodySettled         // 死体收殓 / 硬事实终态化（无嫌疑人可问的确定性收尾，2026-12-13 作者裁定 ②）
```

> **2026-12-13 作者裁定 1/3（扩枚举）**：`AgentProcessing` 的「schedule window closed」与
> `SubagentPrimitives` 的「subagent reaped at terminal」两处此前记 `detectorKill` 是错记——
> 它们**不是检测器的杀**，而是终局收尾（检测器已判完、会话已终局）。两处改记 `lifecycle` 并各扩一个
> `cause` 成员，旧 `detectorKill` 调用清除；`openspec/kill-gate-primitives.json` 的
> `lifecycleCauses` / `lifecycleAllowedFiles` 同步，`detectorSignSites` 移出这两个文件 ⇒
> 签票倒计时 **30 → 28**。

> **2026-12-13 作者裁定 ②（再扩枚举 · P4 起点）**：`AgentFrozen:167`（错误族冻结）、
> `TaskStuckWatcher.ladderTicket`（阶梯动作的唯一取票口）、`NodeRecovery` 的 L3 挂起收尾三处，
> 既不是判官的嫌疑判定（`judge`），也不是人点的（`human`），而是**对象已死或确定性硬事实已成立
> 之后没有嫌疑人可问的收尾**——作者批复原文：「剩余 6 个签票点里有 2~3 处属「死体收殓/硬事实
> 终态化」（`AgentFrozen:167`、`ladderTic…→ 同意新增 Cause.DeadBodySettled 归入 lifecycle（推荐）」。
> 三处改记 `lifecycle` + `Cause.DeadBodySettled`，票面 `reason` 保留（它替代判官判词），
> `openspec/kill-gate-primitives.json` 的 `lifecycleCauses` / `lifecycleAllowedFiles` 同步、
> `detectorSignSites` 移出这三个文件 ⇒ 签票倒计时 **6 → 3**（余 `AgentSessionExecution:2440` /
> `NodeStarter:929` / `BlockingSubagent:231`，即 P4 的 A7 / A8 / A6 三腿）。
> 判断口径（写死，防后人来「再解释」）：只有当「本拍判官闸已经不在问、或要问的对象已经终局/
> 硬阈值已命中」时才能记 `DeadBodySettled`；一旦还**有人可问**（判官可装配、卡可弹）就必须走
> `judge` / `human`，不许拿死体收殓当免责条款。

> **2026-12-13 裁定 ② 的收口（P4 二批，作者放行 12:14）**：余下三处签发点
> （`AgentSessionExecution:2440` 终止本轮 / `NodeStarter:929` 后台等待上限 / `BlockingSubagent:231`
> 阻塞子代理超时）同属「硬事实终态化」——判据是已测定的确定性阈值（同 fp 复发、轮次重试帽、
> 等待上限、活性窗零进展），**本拍无人可问**。三处一并改记 `lifecycle` + `DeadBodySettled`，
> 不扩枚举 ⇒ 签票倒计时 **3 → 0**（`detectorSignSites` 空集，生产侧 `detectorKill(` 零调用）。
> 未采用的备选记档：把三处改走 `KillGate.request` 换判官票，代价是把判官延迟塞进阻塞热路、
> 并把「硬阈值命中」重新变成可争议项；`DeadBodySettled` 的边界仍然是「还有人可问就必须问」，
> 缺陷在于「阈值本身可争议」时该走判官——那属于判据设计（表 A 触发证据），不是票源。

三条配套铁律：

1. **`cause` 形参类型就是这个枚举**（`def lifecycle(action: Action, cause: Cause): Permit`），传字符串编译不过——枚举封闭性由编译器管，不需要运行期校验；
2. **「用户点取消」归 `human`，不归 `lifecycle`**：人点「终止会话」是有明确点击主体的动作，必须走 `Permit.human(clickId, CancelSession)` 并落 `clickId`；把它记成 `lifecycle` 会把「谁授权的」这一栏抹掉。`lifecycle` 只留给**没有授权人也无需授权**的收尾腿（删除/父删/收工）；
3. **静态门禁断言**（`scripts/check-kill-gate.mjs`，与 L-3 同一脚本）：① 每个 `lifecycle` 调用点的 `cause` 实参必须是 `Cause.<成员>` 形态（出现字符串字面量或其它类型 ⇒ 红）；② `Cause` 枚举的成员集合必须与 `openspec/kill-gate-primitives.json` 的 `lifecycleCauses` 逐字相等（多一个少一个都红）；③ `lifecycle` 调用点所在文件不得在检测器清单里。


#### 2.2.2 工期评估（相对 B 案）

| 工序 | 内容 | 估时 |
|---|---|---|
| 签名与端口 | `Permit`/`Action` ADT + 9 类原语签名 + `KillGatePort` 装配面 | 2–3 人日 |
| 调用点定性 | 47 个站点逐个判「这是杀吗 / 谁授权 / 是否生命周期腿」，含 `failNode` 17 处的非杀甄别 | 1–1.5 人日 |
| 测试适配 | ≥26 个测试文件补票构造或 test gate 注入 | 1–1.5 人日 |
| 门禁与负控 | `check-kill-gate.mjs`（含 `lifecycle` 来源断言）+ 故意旁路变红负控 | 0.5–1 人日 |
| **合计** | — | **5–7 人日** |

对比 B 案（静态门禁 + 运行时断言，`allowedCallers` 不动）约 **1 人日**：编译器级多花 4–6 人日，买到的是「**新写的杀法不传票就编译不过**」——这是作者裁定认可的代价。落地纪律：P1 期一次做完，**不留半强制中间态**（只给部分原语加 `Permit` 会让调用点同时存在两种形态，比不做更糟）；确实需要分批时按第 6/10 项（`LlmFailed`、`failNode` 的非杀区分）最后收尾。

### 2.3 触发-判定-执行-失败四件套（通用形态）

```mermaid
flowchart TD
  A["检测器（看门狗/LoopGuard/子代理原语/节点帽）"] -->|"Suspect + 证据包，零副作用"| B{"KillGate.request"}
  B --> C["判官（小模型，KernelCallSites.KillJudge）"]
  C -->|"pass"| D["放行：零动作、零人通知（只落 kill-gate-verdict 日志）；同一段内不再问（去重，O-8）"]
  C -->|"act(action)"| E{"动作在会话类别允许集内？"}
  E -->|"是"| F["签发 JudgePermit → 执行恰好一个动作"]
  E -->|"否（判官要求越级）"| G["降级到允许集内最接近的动作；越级再记录"]
  C -->|"escalate_human / 任意失败"| H["转人工：InteractionHub 出卡 + WaitingForUser(killGate)"]
  H -->|"人点击"| I["签发 HumanPermit → 执行或放行"]
  H -->|"人一直不来"| J["保持等待：不动作、不计预算、看门狗豁免、阶梯提醒"]
```

四件套的**执行顺序不可交换**（这是本方案的验收口径之一）：触发（无副作用）→ 判定（小模型）→ 许可证（票据）→ 执行（单动作）。任何一环缺失，KillGate 必须回到**零动作**（至多一条日志，不发通知）。

**`pass` 的输出口径（2026-12-12 作者裁定，写死）**：作者原话「判官过了 不需要通知人 只在需要人决策的地方通知，可以落log」。因此
`decision=pass` 的落地面是**零动作 + 零人通知**：

| 面 | `pass` 时做什么 |
|---|---|
| 动作（杀/冻结/重启/终态化） | **一个都不做** |
| 人可见通知（卡、提醒 system-reminder、弹出、桌面通知、面板徽标） | **一个都不发** |
| 审计日志 | 落一行 `kill-gate-verdict`（`suspectId`、`decision=pass`、`reason`、`model`、耗时、去重键）——这是 `pass` 的唯一痕迹 |
| 同一段后续命中 | 零动作、零通知，只落 `kill-gate-dedup`（判官不再被问）；**不进入提醒阶梯** |

人应当被通知的地方只有一处：**需要人做决策的卡态**（`escalate_human` 出的卡及其提醒阶梯，§7、§9）。
`pass` 把「这是正常等待」这个判断默默做完，不打扰人；判词里的 `reason` 留在日志里供事后校准。

## 3. 判官规格（D9 / 问题 2）

### 3.1 证据包字段（最小完整集，缺一项即不可判）

| 组 | 字段 | 取数口（现状可读面） |
|---|---|---|
| 身份 | `sessionId`、`kind`（Root/Bot/Temp/Delegate/Node/Flow/Dispatcher）、`depth`、`parentSessionId`、`rootSessionId`、`modelSlot` | `AgentRecord`（registry 已有 kind/depth 投影） |
| 任务 | `taskSummary`（最近用户指令 + 当前节点目标）、`turnStartMessageIdx`、`messageCount` | `state.messages`、`summarizeRecentTaskText`（已有，`LoopJudgeLeg` 现用） |
| 在飞 | `toolName`、`toolPhaseMs`、`toolDeclaredDeadlineMs`、`toolRemainingMs`、`inflightLlmCount` | `StuckAssessment` + `AgentRecord.currentToolDeadlineMs` + `LlmRuntimePort.inflightFor`（已有只读原语） |
| 进展 | `lastProgressSignalAgeMs`、`progressWindowMs`、`agentIdleMs` | `hasProgressSignal`/`effectiveProgressWindowMs`（已有） |
| 子活动 | `childActivity`（最近 10 分钟子会话工具调用数、最后一帧时刻、是否有子会话正在等人） | `agentRegistry` 按 `parentSessionId` 反查；**本方案的新桥接点**（§11 R1） |
| 后台 | `bgJobs`（在飞作业数、最近输出时刻、是否 persistent） | `BgTaskRegistry`（`activeAliveBgWaitSessions` 已用） |
| 轨迹 | `trace`（最近 N 轮浓缩：role/摘要/isError/时刻） | `condensedTrace`（已有，`LoopJudgeLeg`） |
| 历史 | `restartHistory`、`stopAttempts`、`priorVerdicts`（本 episode 判过几次、判了什么） | 新增内存账本（`TaskStuckWatcher` 的 `RecoveryLedger` 是同类先例，复用其形状） |
| 副作用 | `irreversibleSideEffectsInFocus`、`worktreeDirty`、`cwdAlive` | `irreversibleSideEffectsBetween`（已有）、`probeEnvLost`（已有） |
| 嫌疑 | `suspicion`（分类：真卡死/假阳性/环境失效/循环/预算触顶/活性缺失）、`requestedLadder`（按损失排序的候选动作） | 检测器填 |

**纪律**：证据包是**只读投影**，任何字段都不得反向成为新的判死不等式（沿用 09-12 方向 A 的红线）。

### 3.2 判词（严格单行 JSON）

```json
{"decision":"pass|act|escalate_human","action":"remind|inject|rewind|restart|freeze|terminate|cancel","reason":"<40 字以内>","ttlMs":0,"rewindToMessageIdx":0,"injectMessage":""}
```

- `act` 必须带 `action`，且必须是 `requestedLadder` 中的一项（判官无权创造新动作）。越级 ⇒ 取阶梯中不高于它的最近一项，并记 `judge-overreach` 审计行。
- `pass` 必须给 `reason`（用于「为什么这是正常等待」的可读回执，也用于人的校准）。
- `undecided`（拿不准）与解析失败等价 —— **都是转人工**（D3）。
- 回滚动作沿用现有护栏：不跨当前 turn 用户消息、最多 20 条、不跨已成功的不可逆副作用（`LoopJudgeLeg.validateRewind` 原样复用）。

### 3.3 去重规则与超时（作者裁定 O-8：**不设费用闸，去重必须有**）

作者原话：「不设置」。**不设**每小时调用上限、**不设**静默时间窗、**不设**每段询问次数
上限；「触顶转人工」的分支随之删除（原 `maxJudgeCallsPerHour` / `passQuietMs` /
`maxJudgesPerEpisode` 三个参数与 `judge-budget-exhausted` 事件全部删掉）。判官费用只
**记日志**（`judge-cost` 行，供人自己看），**不参与任何决策**。

但去重是**强制**的，否则看门狗 30s 一拍会每拍都问同一件事。去重写成显式规则
（不是闸门：它只决定「这一段还问不问」，不限制总量）：

| 形态 | 去重键（同一键 ⇒ 只问一次；该段已判 `pass` 之后零动作零通知） | 换新段的判据 | 取数口 |
|---|---|---|---|
| 在飞调用类（看门狗 A1/A2/A6） | `sessionId + currentToolName + currentToolStartedAt` | 换了新的工具调用（工具名变化或起始时刻变化）才算新的一段 | `AgentRecord.currentToolName` / `currentToolStartedAt`（`AgentState.scala` 既有字段） |
| 无在飞调用的空闲类 | `sessionId + turnStartedAt` | 新的一轮（`turnStartedAt` 变化）才算新的一段 | `AgentRecord.turnStartedAt` |
| 循环类（LoopGuard A4） | `sessionId + fp`（`LoopGuard.Verdict.Warn.key` 已是该指纹） | 指纹变化（不同形态的循环）才算新的一段 | `LoopGuard.scala:324`（`Warn(key=fp)`） |

去重的**行为约定**（写死）：

1. 同一键第二次命中 ⇒ **不再调判官、不再出第二张卡**；该段**若已有 `pass` 判词 ⇒ 连提醒都不发（零动作零通知，只落 `kill-gate-dedup`）**，该段若已有 `act`/`escalate` ⇒ 走提醒阶梯（与 §7.1「同一嫌疑只出一张卡」同一条账）；
2. 判官判 `pass` 之后同一键继续命中 ⇒ **零动作、零人通知**（只落日志），不重问；键换新 ⇒ 重新问一次（**不问历史、不看时长**）；
3. 去重只按「段」计，**不按时间**计：一段持续两小时也只问过一次；
4. 卡上「再问一次判官」按钮 = **显式绕过去重**（人去点才有第二次询问，不是配额）；
5. 去重命中落审计行 `kill-gate-dedup`（键、命中次数、本次是否只提醒、该段判词），供以后评估去重是否过粗。

| 参数 | 值 | 说明 |
|---|---|---|
| `killGate.judgeTimeoutMs` | 看门狗类 10_000；循环类 15_000（沿用现状）；门控类 5_000（沿用现状） | 不能比被替代的现状更慢：观感上「等判官」不能比「直接杀」更久 |
| `killGate.modelSlot` | 固定 `small-llm` 虚拟槽（`CandidateSource.SmallLlmModel`，`KernelCallSites.KillJudge`） | **单槽，无候选链**（O-13）：判官失败不自动换 provider |

### 3.4 判官自身不可用怎么办（问题 7，作者裁定 O-13）

作者原话：「对，挂了就弹卡让我确认更改provider」。**不自动找备胎**：判官只有一个槽
（`small-llm`），调用失败即转人工出卡；卡上提供「**更换判官 provider 并重问**」按钮，
**人确认之后**才换（换的是判官腿的 provider 配置，不动主模型），然后重问一次。

| 场景 | 处置 |
|---|---|
| 小模型与主模型同 provider 一起挂 | 判官**不自动**换 provider；出卡，卡上「更换判官 provider 并重问」由人确认（原「候选链」设计删除） |
| 限流（429） | 视为失败形态之一 ⇒ 转人工；**不设 provider 冷却**（去重已保证同一段只问一次，不会每拍吃 429） |
| 费用观测 | 记 `judge-cost` 行（调用数 + 估算费用）**只作日志**，不设上限、不触顶转人工（O-8） |
| 判官调用被打断（会话被取消） | 丢弃判词，不留半张票 |
| 更换 provider 后的重问 | 仍是「同一段」：问过一次换了 provider 再问 = 人显式要求的第二次询问，落 `kill-gate-verdict` 并标 `retryAfterProviderChange=true` |

## 4. 小模型失败语义统一（D3 / 验收 2）

**统一口径**：五种失败形态（超时、等不到判词含限流、回文坏、调用异常、回 `undecided`）**一律**走同一条出口 —— `escalate_human`。现状四处实现各自为政，逐条改成一条：

| 判定腿 | 现状失败语义 | 改造后 | 变化性质 |
|---|---|---|---|
| 写闸灰区（`AgentInstructionWriteGate` + `writeGateAmbiguous`） | 保留卡（人看得见） | 保留卡 + 卡上标注「小模型没说成，原因是 X」 | 仅卡面文案与审计字段，行为不变 |
| `Bash` 警告灰区（`bashWarningGreyZoneDecision`） | 保留 `Ask` 卡 | 同上 | 同上 |
| `AskBashGuard` 灰区（词法误拒） | **直接拒绝，人看不到** | 出「允许这条只读命令？」卡；人不可达/超时 ⇒ 维持拒绝并写明（门控类不允许无限等） | **行为变更** |
| `LoopJudgeLeg`（循环） | **放行 + 强提醒（fail-open）** | 出「疑似循环，你要怎么处理？」卡；`bot`/`temp`/`ask` 卡期间**照常跑**（三类不冻结，§5.2），子会话卡期间**挂住不杀** | **行为变更** |
| 新增：看门狗类（本方案新接线） | 今天不存在 | 出「会话可能卡死，你要怎么处理？」卡；卡期间**不杀、不重启** | 新增 |

**关键的语义区分（必须写进契约，否则会被读成「所有失败都停下」）**：

| 类别 | 「不作动作」的含义 | 人不可达时的收尾 |
|---|---|---|
| 破坏性动作（终止/冻结/重启/硬恢复） | 什么都不做，继续等 | **继续等**（阶梯提醒），永不自动动手 |
| 门控动作（写闸/词法闸/工具许可） | 维持确定性原判（拒绝或保留卡） | 维持原判 + 可读原因（人不可达不能让命令永远挂着） |

这一区分同时回答「`AskBashGuard` 失败转人工会不会把只读命令永远挂住」：不会——门控类有兜底判词，破坏类没有。

## 5. 全深度覆盖（D4 / 问题 3 / 推翻 Q2=A 的子会话半边）

### 5.1 推翻哪一半、保留哪一半

| `loop-guard-v2` 12-03 代裁 Q2 | 内容 | 本方案 |
|---|---|---|
| 前半：**Root 失败即放行（fail-open），永不冻结** | 受保护类别不因判官失败而停 | **保留但改写**：失败不再「放行」，而是「出卡 + 该会话照常跑」（比放行更接近作者原话，且效果等价：不停）；受保护类别按批一裁定改写为 `bot`/`temp`/`ask`（§5.2） |
| 后半：**子会话走确定性硬阈值 + fail-closed 终止** | depth>0 不问判官 | **推翻**：`depth > 0`（子会话、Delegate、Flow 节点）与 `bot`/`temp`/`ask` 走同一条判定链；区别只在**允许的动作集**（§6），不在「有没有判官」 |
| Q2 涉及的具体接线 `judgeScopeEnabled = judgeEnabled && depth == 0`（`AgentSessionExecution.scala:2275`） | — | 改为 `judgeEnabled`（全深度），并删掉那段「depth>0 严格维持确定性硬阈值」的注释（`:2266`–`:2270`） |
| Q1（回滚边界与不可逆副作用护栏） | Root 只在不跨副作用时可自动回滚 | **保留**，并**推广到全深度** |
| Q3（冻结 30 分钟 TTL / 用户消息可唤醒） | — | 保留给「真的冻结」；**转人工等卡不适用**（§8） |
| Q5（只覆盖三处灰区） | — | 扩展到四处 + 看门狗（表 A） |

### 5.2 覆盖矩阵（按现行会话分类：`bot` / `temp` / `ask` 为受保护三类）

**作者裁定（批一）**：保护范围按现行会话分类定义为 `bot`、`temp`、`ask` 三类，
**不再按「Root／主会话／Nebula」划分和命名**（作者原话：「现在已经在去主会话这个
语义了 就是bot temp ask」）。

**结构判定取哪个字段（2026-12-12 在 `437710ecc` 上逐符号核实）**：

| 分类 | 结构判定（唯一取数口） | 现状锚点 |
|---|---|---|
| `bot` | `SessionMeta.sessionKind` 等于 `bot`（`BotIdentityResolver.isBotSession`） | `BotIdentityResolver.scala:23`；会话层面投影 `AgentSessionExecution.toolExecutionIdentityRole`（`:4227`）落 `bot` |
| `temp` | `sessionKind` 等于 `temp`，或 agent 名 = `temp` | `BotIdentityResolver.scala:26`、`:35`；`AgentSessionExecution.scala:4239` |
| `ask` | 会话 id `ask:<hash>`（`AskSessions` 的会话唯一键）+ agent 名 `ask` / `ask-gitviz` | `AskSessions.scala:18`、`:205`；`AskGatewayServices.scala:76`；`AgentSessionExecution.scala:4240`（把它并入 `bot` 执行身份角色） |
| `delegate` / 子代理 / `flow` 节点 | `AgentKind`（现只剩 `Root`/`Flow`/`Delegate`/`External`）+ `depth` + `SubAgentTask.source`（`delegate`/`subagent`/`subtask`） | `AgentState.scala:36`（枚举）、`SubAgentTaskModels.scala:67`（source 值域） |
| `dispatcher`（分发器会话） | **`AgentRecord.isDispatcher == true`**（`SessionContext.isDispatcher` 的 registry 投影，`ProjectActor` spawn 点置位）——**唯一取数口**；不取 `sessionKind`、不取 `AgentKind` | `AgentState.scala:543`（字段定义「isDispatcher = 分发器会话标记（`ProjectActor` spawn 点置位）」）、`:1250`（`def isDispatcher` 投影）、`AgentCore.scala:52`（透传链：`AgentState/session.isDispatcher` ⟵ `ProjectActor` spawn） |

**明确不取 `AgentKind.Root` 作保护判据**（两条硬理由都在源码里）：

1. `AgentKind` 现在只有 `Root, Flow, Delegate, External` 四个值——`Bot`/`Temp` 早已不是 kind（`AgentState.scala:31`–`:37` 记明阶段 B5 删值），按 kind 划分**表达不出** bot/temp/ask；
2. `kind == AgentKind.Root` 的口径比「根会话」宽：standalone 的非 Nebula 根会话也置 `kind=Root`。`RootAgentIdentity` 注释逐字写明「**不采用** `AgentRecord.kind == AgentKind.Root` 与 `rootSessionId == sessionId`」（`RootAgentIdentity.scala:42`–`:45`），身份判据是 `name == "Nebula" && depth == 0`（`:47`–`:48`）。同理看门狗侧 `rec.kind == AgentKind.Root`（`TaskStuckWatcher.scala:1443`）只是「Mail 激活的 Root」这一条**豁免**分支，不是保护范围的分类器。

**与「去主会话」相关改动的对应关系**（本次不是造新词，而是跟上代码已走的这步）
：`RootAgentIdentity.isRootAgent` 已把「主会话」换成身份判据（名 + 深度）；`toolExecutionIdentityRole` 已把会话层面投影成 `root`/`temp`/`bot`/`subagent` 四类（`AgentSessionExecution.scala:4227`–`:4240`）；`AgentKind` 已删 `Bot`/`Temp` 值。因此本文的保护集合一律写 `bot`/`temp`/`ask`，**不再把「Root／主会话／Nebula 主会话」当保护主体**；`root`（Nebula 本体）作为 `bot` 侧既有身份判据保留在 `RootAgentIdentity` 单点，**不新增第二份实现**（该对象注释明令「禁第二份同表达式」）。

| 会话类别 | 有判官 | 允许动作 | 转人工卡送至 |
|---|---|---|---|
| `bot`（含 Nebula 本体、用户可见 bot；**不含分发器会话** —— 分发器是独立结构类，见下行） | 是 | 提醒 / 注入换策略 / 回滚重做 / **终止本轮**（O-14，走 §10.2.1 最小损失续跑）/ 出卡 | 该会话窗口（人就在看） |
| `temp` | 是 | 同上 | 该会话窗口 |
| `ask`（Canvas 文件问答 / GitViz） | 是 | 提醒 / 注入 / 回滚 / 终止本轮 / 出卡 | 该会话窗口 + 根窗口 |
| 三类的**结构铁律**（共同） | — | 结构性拒绝 `freeze`、`restart`（看门狗触发）、`cancel`（机器触发）；`cancel` 只接受人点（O-11 定案：批二已裁「三类会话不自动重启」，唯一例外是 O-14 续跑，**无待裁项**） | — |
| `delegate`（`delegate:` 内核） | 是 | 提醒 / 注入 / 回滚 / **冻结等我来** / 重启 / 取消 | 派发方窗口 + 根窗口 |
| 子代理（`Subagent` 工具派生的 node- 会话） | 是 | 提醒 / 注入 / 重启 / 取消（**父会话的等待不算卡死**，见 §8.4） | 根窗口（卡上标明来自哪个子会话） |
| Flow 节点 / **分发器会话（`isDispatcher`）** | 是 | 提醒 / 注入 / 重试本轮 / 挂起待人工 / 终态化（**随 Flow 退役消失，只做最小设计**，见 §6.1 A2 末） | 项目属主 + 根窗口 |

**P3 落地锚点（2026-12-13）**：结构动作集的实现单点 = `core/processor/SessionStructure.scala`
（`kindOf` / `permitted` / `clamp` / `clampVerdict`）。裁剪落在**两处**：① `KillGate.request`
入口（越级动作摘除 + `kill-gate-clamp` 留痕，阶梯摘空 ⇒ 零动作、不问判官）；② 判定面
`clampVerdict`（受保护形态 `Freeze` → `Warn` + `[structure-clamp]` 留痕）。**取数口径的
如实说明**：`ask` 走既有 `AskSessions.isAskSession` 单点；`temp` / `bot` 在 `core` 层只能取
**注册表投影**（`temp-` 前缀 / `AgentRecord.ownerBotId`）——会话元数据 `sessionKind` 的判定
留在 `agent` 层 `BotIdentityResolver` 单点（`core` 不读 `SessionStore`，避免把 IO 拖进纯判据）。
两个投影在现有 spawn 点上等价（bot/temp 会话都带 bot 归属或 temp 前缀），偏差在此写明。

**分发器会话只归一行（2026-12-12 消除 §5.2 两表冲突，结论写死）**：分发器会话的结构判定
**唯一取 `AgentRecord.isDispatcher`**（`AgentState.scala:543`、`:1250`；`ProjectActor` spawn 点置位，
`AgentCore.scala:52` 透传），动作集取上一行（`Dispatcher` 列）——**不再同时挂在 `bot` 行**。
两表冲突的原始形态是「`bot` 行写含分发器会话」而「`Flow 节点 / Dispatcher` 行另给一套动作集」，
即同一结构类被登记两次且动作集不同；现按「一处登记」消解：`bot` 行删去「分发器会话」，
`dispatcher` 在自己的行里给动作集。**判定字段不取 `sessionKind`**（分发器会话的 `sessionKind`
可能为空或别的值，`isDispatcher` 才是 spawn 点写入的身份），**不取 `AgentKind`**（`AgentKind`
只剩 `Root`/`Flow`/`Delegate`/`External`，表达不出分发器）。


![会话类别 × 动作集上限：bot/temp/ask 三类结构性拒绝机器触发的 freeze/restart/cancel，terminateTurn 按 O-14 允许](figs/session-class-matrix.png)

## 6. 判「确实有问题」后各类会话能做什么（D5 / 问题 3）

动作按损失从小到大，**判官只能在 `requestedLadder` 里选**，且受会话类别上限约束（类别按批一裁定取 `bot`/`temp`/`ask`，判定字段见 §5.2）：

| 动作 | 损失 | `bot` | `temp` | `ask` | Delegate | 子代理 | Flow/Dispatcher |
|---|---|---|---|---|---|---|---|
| `remind` 注入提醒 | 零 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `inject` 注入「换策略」指令 | 零（多耗一次上下文） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `rewind` 回滚本轮重做 | 中（丢本轮文本/工具结果，护栏见 §3.2） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `freeze` 冻结等我来 | 中（停住但不丢工作） | ❌（三类结构性拒绝） | ❌ | ❌ | ✅ | ✅ | ✅（挂起节点） |
| `restart` 重启/硬恢复 | 高（丢在飞轮次，落盘后重放） | ❌（除人手点） | ❌ | ❌ | ✅ | ✅ | ✅ |
| `terminate` 终止**本轮** | 中（本轮在飞调用作废，已完成工作按 §10.2.1 续跑保留） | ✅（**O-14 已裁：允许**，走最小损失续跑） | ✅ | ✅ | ✅ | ✅ | ✅ |
| `cancel` 取消会话 | 最高 | ❌（仅人点） | ❌（仅人点） | ❌（仅人点） | ✅ | ✅ | ✅ |

**三类保护铁律（`bot`/`temp`/`ask`）**：`rootFreezeExempt` 保留（`LoopGuard.scala:145`，语义仍是「Nebula 本体不冻结」，但它现在是 `bot` 类里的一个身份分支，不是保护范围的分类器）；KillGate 对这三类**结构性拒绝** `freeze`/`restart`（看门狗触发）/`cancel`（机器触发）——不是靠调用方自觉，而是 `Permit` 签发时就校验动作集。唯一允许的「打断」是 `terminateTurn`（O-14，本轮，续跑保留已完成工作）。

### 6.1 表 A 逐条改造卡（A1–A12，逐条给「触发证据 / 判官可判结果 / 每种结果做什么 / 失败转人工 / 测试设计」）

> 下表所有「现状锚点」都已按符号名在本 base 复核过（命令与读数见交付证据 `line-anchors`）。
> 「判官可判结果」只列该会话类别**允许**的动作（见 §6 表），越级由 KillGate 降级。

**A1 看门狗对 Delegate / 子代理**
- 触发证据：`classify` 判类① 真卡死（`:381`/`:395`）+ `parentRef` 存在（`:1672`）+ `stopCounts` 计数 + 工具相位/空闲读数。
- 判官可判结果：`pass` / `act(remind|inject|restart|freeze|cancel)` / `escalate_human`。
- 每种结果：`pass` ⇒ **零动作、零人通知**，只落 `kill-gate-verdict` 日志（同一段去重，不重问，O-8；§2.3）；`act(remind/inject)` ⇒ 注入后续跑；`act(restart)` ⇒ 落盘后重启一次，第 3 次同形转人工；`act(freeze)` ⇒ 冻结（现 `freezeAndHold` 语义，持票执行）；`act(cancel)` ⇒ 桥 `Cancelled` 终态；`escalate` ⇒ 出卡（§7）。
- 失败转人工：五种失败形态一律出卡，**不 Stop、不 hard-cancel**（现状 raw Stop + `cancelInflightFor` 改为持票）。
- 测试设计：三种 stub（pass / act / 全失败）接线测试；负控「stub 恒 pass ⇒ `stuck-fire` 计数为 0」；12-11 段离线回放零 stop。

**A2 看门狗对 Flow 节点 / 分发器**
- 触发证据：`classify` 类① + `kind == Flow` + `supervisorRef` 定义（`:1460`）+ `stopCounts`。
- 判官可判结果：`pass` / `act(remind|inject|restart)` / `act(freeze)`（挂起节点）/ `escalate_human`；L1 维持退役状态（零动作，`:1579`）。
- 每种结果：`act(restart)` ⇒ L2 `transportAbort`（transport abort + `reclaimSession`，护栏 `:1731` 保留）与 L3 `suspendNode`+`hardResumeNode`（`NodeRecovery.scala:571`/`845`）**持票**执行；`act(freeze)` ⇒ 只暂停该节点不终态化；`escalate` ⇒ 出卡给项目属主。
- 失败转人工：出卡，阶梯停在当前拍（不进 L4）。
- 测试设计：L1–L4 阶梯逐拍测试 + 持票断言（无票时四个原语零调用）+ 负控。
- **Flow 退役口径（O-10 裁定「flow 之类的都在准备删了」）**：不为将删的形态加重设计——本条**保留定性、只做最小改动**（持票执行 + 出卡），不新增 Flow 专属机制。**随 Flow 退役自然消失**的条目：① L2 `transportAbort`+`reclaimSession` 的 Flow 腿、② L3 `suspendNode`+`hardResumeNode` 的 Flow 腿、③ §5.2/§6 表里 `Flow/Dispatcher` 那一列、④ A12 分发器空闲拆除（`DispatcherIdleWindowMs`）。**不随 Flow 消失**的：A1（子代理/Delegate）、A4（LoopGuard 全深度）、A6（子代理原语）、A8（Loop 节点轮次帽，属项目节点而非 Flow DAG）。`feat/base` 上暂无 Flow 退役的 openspec 变更落盘，故以上按作者口述记为「计划中」。

**A3 工作目录消失（类③）**
- 触发证据：`cwdProbe` 返回 `Some(false)` + 静默 ≥ `EnvLostGraceMs`（`:190`/`:833`）。
- 判官可判结果：**不问判官**（O-5 推荐）：硬事实无判断空间。
- 每种结果：直接出卡，卡上默认按钮预选「标记该节点失败」（`NodeRecovery.failEnvLostNode`，`NodeRecovery.scala:733`，持 HumanPermit 执行）；人可改选「继续等（我修目录）」。
- 失败转人工：本就是转人工；人不可达 ⇒ 保持等待 + 提醒阶梯，**不再 60 秒直接终态**。
- 测试设计：`cwdProbe` 三态注入正负控；「卡未答 ⇒ 节点仍 Running」负控；「点了失败 ⇒ failed 且带明确错误文本」。

**A4 LoopGuard 对 depth > 0**
- 触发证据：`LoopGuard.evaluate` 产出 `Freeze`/`Terminate`（`LoopGuard.scala:327`/`:330`）+ `depth > 0`。
- 判官可判结果：`pass` / `act(rewind|inject|freeze|restart|cancel)` / `escalate_human`（`LoopJudgeLeg` 现有三种判词 + 扩 action 字段）。
- 每种结果：`pass` ⇒ `Warn` + reminder（现状）；`act(rewind)` ⇒ 走既有护栏回滚 + 注入（`validateRewind` 原样）；`act(freeze)` ⇒ 冻结（子会话允许，持票）；`escalate` ⇒ 卡，**卡期间不冻结不终止**（现状 `Escalate ⇒ 保留原判` 被替换）。
- 失败转人工：五种形态出卡（现状 fail-open 放行改掉）。
- 测试设计：12-03 事故回放（三类会话不冻结）；`depth>0` 与 `depth=0` 同一链的接线钉；负控「关闭全深度开关 ⇒ 恢复旧作用域」。

**A5 重启预算 / 空烧重试耗尽**
- 触发证据：`restartHistory` 同形重启计数（`:1346`）+ 重启后无新进展信号；空烧预算（`:1169`–`:1185`）。
- 判官可判结果：`act(restart|freeze|cancel)` / `escalate_human`。
- 每种结果：`act(restart)` ⇒ 显式清零同形计数再重启；`act(freeze)` ⇒ 冻结等人工；`escalate` ⇒ 卡（不再自动 `failed`，见 O-4）。
- 失败转人工：出卡，会话保持当前状态（不自动 `freezeAndHold`、不自动 failed）。
- 测试设计：形态计数纯函数单测（跨时间窗不再失算）+ 「第 3 次同形必出卡」接线测试 + 负控「有新进展 ⇒ 计数清零」。

**A6 子代理原语（120s 活性窗 / 15 min 硬超时）**
- 触发证据：`SubagentPrimitives.awaitResult` 段一超时（无首帧）；段二 15 min 到点（`SubagentPrimitives.scala:63`）。
- 判官可判结果：`pass`（还在启，再等）/ `act(cancel)`（判子死）/ `escalate_human`。
- 每种结果：`pass` ⇒ 延长一次活性窗（上限 2 次）；`act(cancel)` ⇒ Stop 子会话 + 结构化失败 `subagent-never-started`；`escalate` ⇒ 卡给父会话属主。
- 失败转人工：出卡；**不**因为「回答慢」而把子代理掐掉。
- 测试设计：虚拟时钟推进段一/段二；判官 stub 三态；负控「子会话有首帧 ⇒ 永不判子死」。

**A7 单轮重试预算（`MaxTurnLlmCalls=4`，`fallback.scala:104`）**
- 触发证据：一轮内 `TurnBudgetExceeded`。
- 判官可判结果：`act(restart)`（换候选再来一轮）/ `act(freeze|cancel)` / `escalate_human`。
- 每种结果：按 O-6 推荐 = **保留本轮失败**但**落一张卡**告知（人可以换模型再跑）。
- 失败转人工：出卡（卡不阻塞本轮失败结论，属「门控式兜底」）。
- 测试设计：预算耗尽路径测试 + 卡帧断言；负控「未触顶不落卡」。

**A8 Loop 节点轮次帽（`NodeLoopRunner.scala:413`）**
- 触发证据：`roundNum > maxRounds` 且 verify 连续 FAIL。
- 判官可判结果：`act(restart)`（再给 K 轮）/ `act(freeze)`（暂停等人工）/ `escalate_human`。
- 每种结果：`act(restart)` ⇒ 提高本轮帽再跑（记审计）；`act(freeze)` ⇒ 节点挂起不终态；`escalate` ⇒ 卡（按钮：再跑 K 轮 / 接受现有产出 / 终止节点）。
- 失败转人工：出卡，节点保持 Running（不自动 `failNode`）。
- 测试设计：`loopRound` 桩 + 「触帽不 failed」负控 + 卡按钮映射完整性断言。

**A9 桥猝死 / 僵尸节点 / 恢复耗尽**
- 触发证据：`settleStaleRunningNodes`（`NodeEngine.scala:441`，死会话 + 无在飞后台任务）、恢复闸门耗尽（`reportExhausted` → `NodeRecovery.failStuckRecovery`）。
- 判官可判结果：僵尸腿 = 维持「只提醒」（09-23 已裁，合规）；恢复耗尽腿 = `act(freeze)` / `escalate_human`。
- 每种结果：僵尸 ⇒ 只写 `dead-session-reaped` 事件 + 广播；恢复耗尽 ⇒ 持票终态化，或转人工。
- 失败转人工：出卡。
- 测试设计：僵尸腿回归钉（现状已绿，防回退）+ 恢复耗尽腿的正负控。

**A10 SleepPollGuard**（定性：不属强杀，维持）
- 触发证据：第 3 次前台长 `sleep`（`SleepPollGuard.scala`，冷却 30 min）。
- 判官可判结果：不需要（它**不杀会话**，只拒绝这一条命令；拒绝是零损失、可立即重试）。
- 每种结果：拒绝 + 文案说明（模型可改 `run_in_background`）。
- 失败转人工：不适用。
- 测试设计：回归钉（既有用例保持绿）+ 一条「拒绝不动会话状态」的断言。

**A11 前台 no-progress ceiling / 300s 自动转后台**（定性：工具自身授权，维持）
- 触发证据：单条前台命令 600s 无输出 / 300s 自动转后台。
- 判官可判结果：不需要（判死权归工具授权，2026-08-30 裁定）。
- 每种结果：转后台继续跑，不杀会话。
- 失败转人工：不适用。
- 测试设计：回归钉。

**A12 分发器空闲拆除（4 h）**（定性：资源回收，维持，补一次提醒）
- 触发证据：`DispatcherIdleWindowMs`（`Defaults.scala:750`）到点且任务到终态。
- 判官可判结果：不需要；但建议拆除前发一次 `attention` 提醒（廉价，可立即见）。
- 每种结果：拆除 → 记 `dispatcher-idle-expired`（`FlowMapEventLog`）。
- 失败转人工：不适用。
- 测试设计：回归钉 + 「拆除前有提醒行」断言。

**表 A 的完整性声明**：A1–A12 里 **A1、A2、A4、A5、A6、A8、A9（恢复耗尽腿）** 需要许可证；**A3** 直接转人工；**A7** 门控式兜底；**A10、A11、A12** 维持纯规则并写明理由（它们不终止、不冻结、不毁在飞工作）。

## 7. 转人工卡写全（D6 / 问题 4）

### 7.1 卡弹给谁、怎么冒泡

```mermaid
flowchart LR
  S["子会话/Delegate 的 KillGate"] --> H["InteractionHub（全局单点，已存在）"]
  H -->|"card 帧：sourceSession + rootSessionId + requestId"| W["根会话所在窗口（Nebula）"]
  H -->|"同一 requestId 的答复路由"| S
  W -->|"人点击"| H
  H -->|"HumanPermit"| S
```

- **不新建链**：`AgentSessionExecution.scala:3073`–`:3081` 已经注释确认「every agent (root or sub-agent) sends the request straight to the InteractionHub — no depth/parentRef relay chain」，卡在 Nebula 窗口渲染并按 `requestId` 路由答复。子会话的卡因此**天然冒泡到根窗口**，只需在卡面把来源说清（`sourceSession`/`sourceAgent` 已在 `PendingRequest` 里）。
- **额外可见性**：给根会话注入一条**不打断**的 system-reminder（`<system-reminder>子会话 X 在等你决定（reason）…</system-reminder>`），并在根窗口的面板行上打 `等待你决定` 徽标（复用 `delegateFrozen` 同款帧面）。
- **去重**：`suspectId` 为卡键，同一嫌疑只出一张卡；重复触发只更新卡上的「已等 N 分钟」。

### 7.2 卡面内容（必须齐全，否则人不该被要求决定）

| 区块 | 内容 |
|---|---|
| 谁 | 会话 id（可点击跳转）、类别/深度、父会话、任务一句话 |
| 为什么被怀疑 | 检测器分类 + 原始读数（在飞工具与已耗时、最后进展信号距今、重启/停止历史） |
| 小模型怎么说 | 判词原文（`pass/act/escalate`、`action`、`reason`）；**如果小模型没说成，写清是哪一种失败**（超时/链耗尽/回文坏/异常/拿不准）+ 原始回文头部 160 字 |
| 现在在跑什么 | 在飞工具、后台作业、子代理（还会跑多久、有没有自身授权） |
| 每个按钮的后果 | 一行一个按钮，写明「选它会发生什么、丢什么、不丢什么」 |
| 推荐 | 高亮一个默认按钮并给理由（可经判官意见预选） |
| 等多久了 | 首次出卡时刻 + 已等时长 + 已提醒次数 |

### 7.3 按钮集合

| 卡类型 | 按钮 |
|---|---|
| 看门狗/循环（破坏类） | `放行（继续跑）`、`再提醒一次`、`回滚本轮重做`、`终止本轮（续跑保留已完成工作，O-14）`、`重启它`、`冻结，等我来`、`终止会话`、`继续（恢复被暂停的子代理，O-12）`、`再问一次判官`（**显式绕过去重**，不是配额）、`更换判官 provider 并重问`（O-13）；`bot`/`temp`/`ask` 上 `重启它`/`冻结`/`终止会话` 只出现在人手点语境（机器触发被结构性拒绝） |
| 写闸/词法闸（门控类） | `允许这条命令`、`拒绝`、`允许并升级安全档`（仅写闸） |
| 节点帽（`maxRounds`） | `再跑 K 轮`、`接受现有产出`、`终止节点` |

按钮集合是**闭集**：卡上出现的每个按钮都必须在 `KillGate.Action` 里有映射（否则按钮点了没反应——验收 7.4）。

## 8. 等卡期间的状态（D7 / 问题 5）

### 8.1 状态怎么叫

- 复用现有 `AgentStatus.WaitingForUser`（`TaskStuckWatcher.scala:811` 已把它从卡死候选里排除，`AgentSessionExecution.scala:3080` 已经在等卡时 mark 它），并新增 `record.waitKind = "kill-gate"` 字段区分「答问题」与「决定生死」。
- **不新增 status 枚举**（Step 2 删繁：状态机语义完全相同，新增一个只会带来双写风险）。反向代价：UI 上「等你回答」与「等你决定」若不区分徽标，人可能忽略后者 ⇒ 必须在面板/卡面文案上区分（`kill-gate` 卡用醒目级）。

### 8.2 它不是什么

| 维度 | 明确口径 |
|---|---|
| 不是冻结 | 不走 `enterFrozen`、不发 `Frozen` 帧、不设 `resumeAt`、**不自动过期续跑**（这正是问题 6 问的那个「没人决定就放行」——本方案明确否定：卡态无 TTL 动作） |
| 不计卡死预算 | 命中即停在 gate 出口（复用 `RecoveryGate` 的「零动作 + 恰好一次上报」形状），不进 L1→L4 阶梯，不消耗 `StuckRecoveryMaxPerGen/Chain` |
| 不计循环预算 | LoopGuard 计数器在判官返回后不再推进（本轮不重跑，无新指纹） |
| 看门狗豁免 | `WaitingForUser` 已在扫描过滤里（`:811`），无需新判据 |
| 用户消息能进 | 复用既有邮箱语义：等卡期间用户消息照常入队，并可作为答复来源（用户直接说「继续跑」等同于点 `放行`） |
| 在飞子代理 | **先暂停，人点「继续」再恢复**（O-12，作者原话「先暂停，你点「继续」再恢复」）：等卡期间既不替人做决定（不杀），也不让它继续烧 token。停点、不判死、恢复口径见 §8.2.2 |

#### 8.2.1 等卡**不是**权限等待（审稿 A：绝不能误套 10 分钟定时器）

现状的权限/写卡/`AskHost` 等待是**有界**的：`AgentCore.permissionWaitTimeoutMs`
读 `NEBFLOW_PERMISSION_WAIT_TIMEOUT_SEC`（缺省 600s，`AgentCore.scala:137`–`:141`），
等待原语 `awaitPermissionDecisionBounded`（调用点 `AgentSessionExecution.scala:3124`，
`:3154` 是超时文案）到期**失败关闭 deny**；写类卡另有 120s 未决超时
（`DesktopWriteGate.ConfirmTimeoutMs`，`:3123`）。而且仓内有静态门禁把这条不变式钉死：
`scripts/check-permission-gate.mjs` 的 `auditWaitTimeout` 要求**每个 `def await*Decision`
内部必须出现 `.timeout`/`.timeoutTo`**，否则红。

**风险（审稿 A 原话）**：如果 kill-gate 的等卡直接复用 `WaitingForUser` 的等待原语，
那 10 分钟定时器到期就会把「等卡」判成 deny —— 等于**又变成没人决定就放行**，与
作者裁定 O-3 直接冲突。

**方案（必须是显式形态，不许依赖调用方自觉）**：

| 项 | 口径 |
|---|---|
| 独立等待类型 | 新增 `KillGateWait`（不是 `PermissionWait`）与其等待原语 `awaitKillGateDecision(deadline: Option[Long])`：`None` = **永不超时**（缺省），`Some(ms)` = 只有显式开启超时才生效 |
| 显式开关 | `supervision.killGate.waitTimeoutMs`，缺省 `0` = 永不超时；>0 才设截止，且到期行为是**再提醒一次**（不是放行、不是 deny） |
| 与权限等待物理隔离 | 不放宽 `permissionWaitTimeoutMs` 的 600s 缺省，也不让它参与 kill-gate 决策；两类等待各自写各自的审计行（`permission-wait-timeout` vs `kill-gate-wait-tick`） |
| 静态门禁同步 | `auditWaitTimeout` 的谓词是「`def await*Decision` 必须含 `.timeout`」⇒ 新原语要么**改名**避开该谓词并单独登记，要么在该谓词里加一条「`deadline: Option[Long]` 且显式 `None` 分支」的合法形态。**两者择一必须在 P2 落地时同时改门禁与其单测**，否则 CI 直接红 |
| 负控测试 | 「等卡跨 3 个 10 分钟周期仍不动、仍不 deny」+「把 `waitTimeoutMs` 设成 >0 时只多一条提醒、仍不放行」 |

#### 8.2.2 等卡期间暂停在飞子代理（O-12 落地口径）

作者原话：「先暂停，你点「继续」再恢复」。**暂停必须是最小损失形态**，否则它就是另一种强杀。

| 项 | 口径 | 依据 |
|---|---|---|
| **停在哪（最小损失）** | 以**工具批次边界**为停点：在飞的**工具调用先做完**（结果落盘、`markToolProgress` 已推进），之后**不再发起下一次 LLM 调用**；在飞的 **LLM 流不硬砍**（有 provider 超时兜底），等这一拍返回、消息落盘后停在 idle | `AgentProcessing.scala:1257` 的 `freezeAfter` 边界语义（批次完成后再停）；`markToolProgress` 单点既有 |
| **不是冻结** | 复用 `AgentStatus.WaitingForUser` + `waitKind="kill-gate-paused"`；**不走 `enterFrozen`**、无 `resumeAt`、无 TTL、**不自动续跑**（否则 30 min 冻结 TTL 又变成「没人决定就放行」） | §8.2、`LoopGuard.scala:152` |
| **暂停期间三方都不判死** | ① 子代理活性窗：`SubagentPrimitives.awaitResult` 的 120s 无帧判子死**必须加暂停豁免**（暂停是合法零帧，否则暂停两分钟就自己把子代理判死）；② 父会话看门狗：父等在 `Subagent` 上，按 §8.3 的 `waitingForChildKillGate` 算活性事实；③ 暂停中的子代理自身：`WaitingForUser` 已在扫描过滤里（`TaskStuckWatcher.scala:811`），且 LoopGuard 计数器不推进 | §8.2、§8.3、`TaskStuckWatcher.scala:811` |
| **恢复** | 卡上「继续」= 清掉**该卡证据包里列出的**那些子代理的暂停标记，下一拍从停点继续（不重跑已完成工具调用、不重发上下文）；同一会话被两张卡挂住时按卡计数，最后一份解除才真正恢复 | 卡/嫌疑粒度（§7.1 一嫌疑一卡） |
| **人在卡上选终止** | 直接按持票动作执行（`cancel`/`terminate`），**不需要先恢复**；暂停中的子代理被取消时按既有收殓链落终态 | §2.1 端口 |
| **卡面如实** | 显示「已暂停 N 分钟；停在：<工具名>（结果已成/仍在飞）」，让「继续」成为可判断的动作；同时写明暂停期间消耗不再增长 | §7.2 |
| **进程在暂停期间重启** | 卡本身在 `InteractionHub` 台账（§9.2），子代理按 boot 复活腿（`SubAgentStartupRecovery`）同 id 续跑，重建后**仍处于暂停态**直到人点 | `SubAgentStartupRecovery.scala:111`–`:135` |

**落地锚点（2026-12-13，P2 第二批）**：暂停台账 `KillGatePauses`（按卡计数 + `<dataRoot>/kill-gate-pauses.json`
落盘，boot 由 `GatewayMain` 重建）；停点 = `AgentSessionExecution` 的 turn 派发首环 `awaitResumed`；
暂停豁免 = `SubagentPrimitives.awaitResult`；注册表投影与扫描过滤 = `TaskStuckWatcher`
（`WaitingForUser` + `waitKind = kill-gate-paused`，父链同拍不产嫌疑）；解除出口 = 卡面「继续」/「动手」
经 `KillGate` 的 `onApprove` 与「无卡可看」兜底两条路径。

## 9. 人一直不来怎么办（问题 6）

> **本节的提醒阶梯只服务「需要人决策」的卡态**（`escalate_human` 出的卡）。**判官判 `pass` 不进本节**：
> `pass` 是「引擎自己判断完了、不需要人」的出口，只落 `kill-gate-verdict` 日志，零动作零人通知（§2.3，
> 作者 2026-12-12 裁定「判官过了 不需要通知人 只在需要人决策的地方通知，可以落log」）。
> 换言之：本节的每一行都以「已经有一张卡挂在那里」为前提；没有卡（`pass`）就没有本节。

### 9.1 推荐做法

**保持等待、不自动动手、按阶梯再提醒**。自动动作只允许一种：**提醒**（零损失）。这是**作者裁定（批一 O-3）写死的默认值**：等卡永不自动放行，只提醒——不是「推荐的默认值、可改」。

| 时刻 | 动作 | 渠道 |
|---|---|---|
| 出卡当下 | 卡帧 + 面板徽标 + 根会话 system-reminder | Nebula 窗口 |
| +10 min | 提醒 #1（卡置顶 + 桌面通知同款既有面） | 窗口 |
| +30 min | 提醒 #2 + 邮件/消息桥（若配了 Feishu/WeChat 桥） | 窗口 + 桥 |
| +1 h 及其后每 2 h | 提醒 #3、#4…（频次衰减，永不放弃） | 窗口 |
| 任何时候 | 人在窗口点任意按钮 ⇒ 立刻执行；或人直接对会话说话 ⇒ 等同 `放行` | — |

### 9.2 成本与风险（如实评估）

| 项 | 影响 | 量级评估 | 缓解 |
|---|---|---|---|
| 会话挂起 | 该会话的回合不结束，占一个 slot | 真实场景每天个位数 | 卡目录可一键处理；会话仍可被取消 |
| 父链可见性 | 父会话在等这个子会话时看似「无进展」 | **必须处理**（§8.3 父链豁免），否则又变成一次误判 | 父链豁免 + 看门狗 `Suspect` 里显示「在等人工」 |
| token | 等卡期间**零 LLM 调用**（不重跑、不问判官） | 比现状更省（现状是重启一次就重发整段上下文） | — |
| 内存账本 | 每次嫌疑一条记录（KB 级） | 可忽略，会话终局即回收 | 进程重启后不恢复（卡本身在 InteractionHub 台账里） |
| 人的注意力被消耗 | 提醒阶梯本身是噪声 | 与现状的 `stuck-fire` **589 次**（截至 12-12 12:45）相比是量级下降 | 提醒频次衰减；同一 suspectId 只提醒不重复出卡 |
| 错误卡永远挂着 | 会话停在上一个回合 | 需要「自动过期**只提醒**」而不能「自动过期**放行**」 | 见 9.3 |

### 9.3 明确回答「冻结 30 分钟自动过期续跑算不算没人决定就放行」

**算。** 现状 `escalate_human` 只是保留 `Freeze`，而 `Freeze` 有 `supervision.loopGuard.freezeTtlMs`（默认 30 min，`LoopGuard.scala:152`）到期自动 `CheckFreezeGate` 续跑（`AgentFrozen` 的 `resumeAt` 腿）。也就是：**没人来 ⇒ 30 分钟后自动当「没事」处理**，且这条路径**没有任何留痕说明「是超时放行的」**。

本方案的处理：

1. 「真的冻结」（判官或人明确选了 `freeze`，只可能发生在 Delegate/子代理/Flow 节点）**保留 TTL**（冻结是动作，TTL 是它的授权期限）；
2. 「等卡」**不设 TTL 动作**：到期只发提醒，不续跑、不杀、不判；也**不套用**权限等待的 10 分钟定时器（§8.2.1）；
3. **作者裁定（批一 O-3）：永不自动放行，只提醒**——已从「方案默认值」升级为**写死口径**，且实现上明令：卡态没有任何 TTL 出口；「真冻结」的 TTL 到期放行仍必须记 `auto-release` 审计行（含 TTL 值），绝不留白。

## 10. 熔断、落盘与恢复提示语（问题 8、9、10）

### 10.1 熔断器（问题 8）

现状结构不可达（§1.2）。改成按**形态**计数，而不是时间窗：

| 判据 | 建议值 | 动作 |
|---|---|---|
| 连续同形重启 | `restartFp` 相同（被掐原因 + 在飞工具名 + 判词类别哈希）且 `重启后无新进展信号`（`lastProgressSignalAt` 未推进） | 第 3 次 ⇒ **转人工卡**，不再自动重启（不再自动 `freezeAndHold`、不再 `failed`） |
| 跨重启累计 | 同一会话 `restartFp` 连续次数上限（默认 3） | 达上限 ⇒ 转人工；人点「重启它」= 显式清零重计 |
| 空烧（empty-final-turn） | 沿用 `:1169`–`:1185` 的预算，但触顶后**转人工**（现状是显式 failed） | 转人工（**作者裁定 O-4「弹卡交给你」**，不自动判 failed） |
| 时间窗 | 保留 `withinTimeRange` 仅作为日志描述，**不再作为计数窗口** | — |

### 10.2 被掐/被重启那一轮怎么落盘（问题 9）

| 要写什么 | 内容 |
|---|---|
| `interruptedTurn` 记录 | `turnStartMessageIdx`、本轮已完成的工具调用清单（含成功/失败）、在飞工具与已耗时、被掐原因（`watchdog-stop` / `judge-verdict` / `human-click` / `cancel` / `crash`）、许可证 id、时刻、拍次 |
| 落盘时机 | **动手之前**（KillGate 执行动作前先持久化），保证「哪怕进程立刻死也有账」 |
| 恢复提示语 | 逐字如实：`[system] Your previous turn was stopped by <来源> after <N>s: <原因原文>. Completed tool calls: …; the in-flight call was <tool> (<state>). Continue from here — do not re-dispatch what already finished.` 现状那句固定的 `interrupted by a crash` 必须删掉（`BackoffSupervisor.scala` 的 `nudgeText`） |
| 已派出的子代理 | 恢复提示里**显式列出**「上次派了 X（session id），被中断，未返回」——这是 12-11 循环的第 4 环（模型不知道上次派过） |

### 10.2.1 判官授权终止本轮之后：最小进度损失续跑（O-14，作者裁定批一）

**作者裁定**：「允许 但是要做好我们之前那种最小进度损失的重启设计」。仓内**已有**
这套设计，本方案不新造，只做接线与引用（下表全部在 `437710ecc` 上核实）：

| 既有件 | 做什么 | 出处 |
|---|---|---|
| `ResumeHandoff` | 断点交接单：停在工具调用中途时，模型收到的是**那次调用的 `tool_result`**（不是一条系统提示）；另有 `rollbackToCheckpoint`（回滚到最近可验证边界）与 `formatCheckpointRollbackNotice`（如实说明回滚了什么） | `src/main/scala/nebflow/core/ResumeHandoff.scala:63`（object）、`:630`（rollbackToCheckpoint）、`:650`（formatCheckpointRollbackNotice）、`:661`（recoverableAskHostOnly） |
| `RevivalCheckpoint` | **机器可读的「已完成到哪」台账**（`sessions/<id>/revival-checkpoint.json`：转录游标 + 已完成回合/工具回合 + 步骤摘要 + `describe`），复活后模型据此机械区分「已完成/待做」，**不重做已完成步骤的副作用** | `src/main/scala/nebflow/agent/RevivalCheckpoint.scala:42`、`:47`（FileName）、`:68`（describe）、`:116`（write，fail-soft） |
| `DelegateRevival` | 同 id 续跑的执行腿：先校验检查点（`RECOVERY_UNVERIFIED` 则拒绝复活），再写台账、注入交接单，nudge 文案逐字含「从冻结点继续，**已完成的不重做**，别从头重规划」 | `src/main/scala/nebflow/agent/DelegateRevival.scala:386`–`:440`（`:392` nudge 口径、`:425` 台账交付、`:580` 唤醒横幅） |
| `DelegateWakeLeg` | 唤醒唯一腿：先投 `wakeBanner`（冻结点 + 原因 + 「已完成的不重做」），再 `onWoken` 清冻结槽；幂等键 `frozen-wake:<delegateId>:<frozenSince>` | `src/main/scala/nebflow/agent/DelegateWakeLeg.scala:9`–`:24`、`:51`、`:123`（工具批次中途冻结 = 断点留无 result 的 tool_use） |
| 次数与间隔上限 | `DelegateRevivalMaxPerTask`（缺省 2）、`DelegateFreezeAutoResumeMax`（缺省 3）、`DelegateFreezeAutoResumeBackoffMs`（缺省 60s 递增）——**「最小损失」不是无限重试，有次数上限与递增间隔** | `Defaults.scala:1750`、`:1281`、`:1289`；开关 `nebflow.delegate.freeze.autoResume`（`Defaults.scala:1260`–`:1263`） |
| 自动续跑的既有腿 | `FreezeAlertSweep.autoResumeTick`：provider 恢复后按健康读数自动续跑同一会话（「续在检查点、已完成的不重做」），**只作用于被冻结的 delegate** | `src/main/scala/nebflow/agent/FreezeAlertSweep.scala:18`–`:30` |
| 对用户/模型的口径 | 「供应商恢复后引擎会自动续跑（同一会话、续在检查点，已完成的不重做，有次数上限与递增间隔）」——O-14 的恢复提示语按同一口径写 | `AgentEvent.scala:309`（`InfraHintZh`） |

**`bot`/`temp`/`ask` 上 O-14 的落地时序（作者裁定口径：「从上次正常运行的节点，重新发一次工具结果来触发LLM」）**：

1. 判官判 `act(terminateTurn)` 且 `KillGate` 校验该类别允许 ⇒ 签发 `JudgePermit(action=TerminateTurn)`；
2. **动手之前**先落盘（§10.2 的 `interruptedTurn` 记录：本轮已完成工具调用清单、在飞调用与耗时、被掐原因、`verdictId`/`permitId`、拍次），并写 `RevivalCheckpoint.write`（台账 fail-soft：写失败只 WARN，不阻塞终止）；
3. 执行 `AgentCommand.LlmFailed(LoopDetectedError)`（本轮失败，**不冻结会话、不落终态**）——三类会话不冻结，所以这一步之后会话回 idle；
4. **续跑 = 重发工具结果触发 LLM**（既有机制，不是新造）：
   - 定位「上一个正常运行点」：`ResumeHandoff.rollbackToCheckpoint` 给出转录里**最后一个有结果的工具调用**边界；其后的无结果半截调用一律丢弃并计入 `dropped`；
   - 把**那次工具调用的结果**作为一条正常的 `tool_result` 消息重新投给 LLM（`BackoffSupervisor` 续跑交接单注释逐字写明「断点停在工具调用中途时，模型收到的是**那次调用的 tool_result**」，`BackoffSupervisor.scala:1817`–`:1818`），由该结果触发模型继续，而不是发一条系统提示；
   - 边界安全性：若该边界结果是 `AskHost`/权限类，先过 `ResumeHandoff.recoverableAskHostOnly`（`ResumeHandoff.scala:661`），不可恢复 ⇒ **转人工卡**，不硬续；若整轮**没有任何**已完成工具调用（没有可回的「正常运行」点）⇒ 不续跑，直接出卡；
5. 恢复提示语如实：用 `ResumeHandoff.formatCheckpointRollbackNotice`（`ResumeHandoff.scala:650`）说明「回滚到第 N 条消息、丢弃了哪些半截调用」，并逐字声明「已完成的不重做」；**禁止再说 "interrupted by a crash"**（删 `BackoffSupervisor` 的 `nudgeText` 那句）；
6. 次数与间隔按 `DelegateRevivalMaxPerTask`（`Defaults.scala:1750`）／`DelegateFreezeAutoResumeBackoffMs`（`:1289`）的同款上限执行；用尽则**转人工卡**（不再自动续跑），卡面写明「续跑 N 次仍死循环」+ 台账摘要。

**「已完成的工作不重做」是这四条一起保障的**（缺一条就退化成「重启重做」）：① 终止前落 `RevivalCheckpoint` 台账（机器可读，不是靠提示语）；② `ResumeHandoff.rollbackToCheckpoint` 把边界钉在**最后一个有结果的工具调用**上，半截调用丢弃并计 `dropped`；③ **重发那次工具结果作为触发**（模型像刚拿到工具结果一样继续，而不是从系统提示重规划）；④ 文案逐字声明「已完成的不重做、别从头重规划」。因此**恢复提示语不得再说「interrupted by a crash」**（现状 `BackoffSupervisor` 的 `nudgeText` 必须删，§10.2 已列）。

**与 O-11 的对齐（批二已定口径，不再「等批二」）**：规则与看门狗**永不自动重启** `bot`/`temp`/`ask` 会话（O-11 定案）；**唯一例外** = 判官授权 `terminateTurn` 之后按本节续跑——它不重启进程、不换 actor、不重放整段上下文，只在同一会话内**重发一次工具结果**触发 LLM 继续。既有的 `FreezeAlertSweep.autoResumeTick` 自动续跑只作用于**被冻结的 delegate**，三类会话从不冻结 ⇒ 天然不受它影响，两条规则不冲突。

### 10.3 子代理活动桥接成父会话进展（问题 10）

| 改动 | 内容 | 依赖小模型？ |
|---|---|---|
| 桥接 | 子会话的工具活动（`markToolProgress` 写点已存在，`AgentState.scala`）在父会话侧投影为一次「有活性」事件：父会话在等 `Subagent` 时，任何子会话的工具活动 ⇒ 父会话的 `lastProgressSignalAt` 推进（写点仍是单点，只是加一个"子会话代理写"的来源标记） | 否（P0-a） |
| 授权上报 | `Subagent` 工具把自身 `Timeout`（15 min）作为 `toolDeadlineMs` 上报（`AgentSessionExecution.scala:2119` 已有入参 `Defaults.declaredToolTimeoutMs` 的通道），使有效相位阈值 = `max(600s, 900s+60s)` | 否（P0-b） |

## 11. 12-11 事故推演（D10 第一段）

| 六环 | 现状为什么成环 | 改造后哪一环节断掉 |
|---|---|---|
| ① 进展信号只有一个写点，父会话等 `Subagent` 永远「never seen」 | —— | **P0-a 桥接**：子会话工具活动投影为父会话进展 ⇒ 父会话根本进不了嫌疑态。断 ①。 |
| ② 看门狗抢在工具自身授权之前（600s vs 15min） | —— | **P0-b 授权上报**（有效阈值 960s > 15min 工具授权，工具自己先动手）+ **KillGate 判官**（即便命中，也由判官看证据：子会话在动 ⇒ `pass`）。断 ②。 |
| ③ 判成真卡死就开火（纯规则） | `stuck-fire level=stop` | KillGate 改造后：`stop` 必须持票；判官判 `pass` ⇒ 零动作零通知（只落日志）；判 `act(restart)` ⇒ 允许重启一次，第 3 次同形 ⇒ 转人工。断 ③。 |
| ④ 被掐那一轮不落盘，模型原样再派 | —— | **P0-c 落盘 + 恢复提示语如实**：模型看得到「上次派过、被中断」。断 ④。 |
| ⑤ 恢复提示语说「crashed」 | —— | 同 P0-c。 |
| ⑥ 熔断器对不上周期（5 min 窗 vs 10.5 min 周期） | —— | §10.1 形态计数 ⇒ 第 3 次同形即转人工，人来了才知道要不要继续。断 ⑥。 |

**结论**：六环里 ①②④⑥ 由 P0（不依赖小模型）就能断；③ 需要 P2（看门狗接判官）；⑤ 是文案。**任何一种单独上都能打断循环**——但按**作者裁定批一（O-9）：不先发，整体一起上**，所以六环的断点只作为**实施顺序**（P0 先做、判官腿随后），不构成两批发版。

### 11.1 止血项（不依赖小模型；P0 不单独发版 —— 作者裁定 O-9）

| 项 | 内容 | 改动量 | 风险 | 收益 |
|---|---|---|---|---|
| P0-a | 子会话活动桥接为父会话进展信号 | 小（一个写点的来源扩展 + 测试） | 低（只会更少判死） | 直接消灭 49% 的 Subagent 形态掐杀 |
| P0-b | `Subagent` 默认授权 900s 上报 `toolDeadlineMs` | 极小（一个入参） | 低（只会更晚判死） | 看门狗不再抢在工具授权之前 |
| P0-c | 被中断那一轮落盘 + 恢复提示语如实 | 中（持久化字段 + 文案 + 测试） | 中（schema 变更需迁移） | 模型不再原样重派 |
| P0-d | 熔断按「连续同形重启且无新进展」计数，触顶转人工提醒 | 小 | 低 | 长循环必然被人看见 |
| P0-e | 看门狗对「有活跃子会话」的会话单拍豁免（与 P0-a 互为兜底，二者取一即可） | 极小 | 低 | 兜底 P0-a 未覆盖的形态 |

**P0 的验收**：12-11 00:23 之前的 watchdog 事件做离线回放，`stuck-fire level=stop` 计数必须为 0（不改判据，只改豁免与授权上报，因此可精确回放）。

## 12. 既有裁定对照（D11 / 验收 6）

| 日期 | 裁定 | 本方案是否回退 | 依据位置 |
|---|---|---|---|
| 2026-08-30 | 判死权归工具授权与 ceiling | **不回退，且加强**：KillGate 在 `toolRemainingMs > 0` 时默认 `pass`（证据包里带该字段，§3.1） | `TaskStuckWatcher.classify` 注释 `:278`–`:292` |
| 2026-09-12 | 方向 A：有进展信号不得判死；超授权交回工具自身 | 不回退（`classify` 不动，KillGate 只在其后加一层判定） | 同上 |
| 2026-09-23 | 6 条 8 项，包括：后台 idle/连坐判死改只提醒；节点等后台转挂起再评、仍无人接手只告警转人工；死会话看护降为只提醒；分发器 30min→4h | 不回退（A9/A12 定性维持；「只提醒」正是本方案的默认出口） | `NodeEngine.scala:481` 已落；`Defaults.scala:750` |
| 2026-10-09 | 拆 Delegate 3600s 预算：「从来不加超时限制」 | 不回退；顺带把 A6 的 15 min 从「杀」改成「触发」 | `BackoffSupervisor.scala` 的 `DelegateBudget` 墓碑注释 |
| 2026-10-20 起 | loop 预算「量工作不量等待」 | 不回退；等卡期间**不计预算**正是这条的延伸 | — |
| 2026-12-03 | bot/temp/ask 会话永不冻结（原表述「主会话永不冻结」，实现为 `rootFreezeExempt` + 冻结降级） | 不回退，且改成结构性保证（§6 表：`bot`/`temp`/`ask` 无 `freeze`/`restart`/机器 `cancel` 动作）；命名按批一裁定改为三类，不再写「主会话」 | `LoopGuard.scala:145`、`AgentSessionExecution.scala:4227`–`:4240` |
| 2026-12-03 Q1 | 回滚护栏（不跨 turn/不跨不可逆副作用/≤20 条） | 不回退，推广到全深度 | `LoopJudgeLeg.validateRewind` |
| 2026-12-03 Q3 | 冻结 30 min TTL + 用户消息可唤醒 | 冻结保留（只给 Delegate/子代理/Flow 节点）；**等卡不复用 TTL，且永不自动放行**（§9.3，**O-3 已裁**） | `LoopGuard.scala:152` |
| 2026-12-12（批一 O-11 / 批二定案） | 三类会话是否「永不自动重启」 | **加强**：是（结构约束）；唯一自动例外 = 判官授权终止本轮后按 O-14 重发工具结果续跑（§10.2.1）。**批二已定案，无待裁** | `Defaults.scala:1260`–`:1263`（既有自动续跑只作用于冻结 delegate） |
| 2026-12-12（批一 O-14） | 判官可对三类会话请求终止**本轮** | 不回退：允许，且必须走既有最小损失续跑设计（§10.2.1） | `ResumeHandoff.scala:630`、`RevivalCheckpoint.scala:116` |
| 2026-12-03 Q2 | fail-open（`bot`/`temp`/`ask`）/ 子会话硬阈值 | **推翻后半、改前半**（§5.1） | `AgentSessionExecution.scala:2275` |
| 2026-12-12 | 引擎只触发、小模型判、失败转人工 | 本方案的实施对象 | 任务书 §1 |

## 13. 可观测（D12 / 验收 1、3）

| 事件 | 字段 | 用途 |
|---|---|---|
| `kill-gate-suspect` | suspectId、sessionId、kind、depth、suspicion、指纹、证据包摘要 | 「触发」面统计 |
| `kill-gate-verdict` | suspectId、verdict（pass/act/escalate）、action、reason、model、耗时、去重键、是否人显式绕过（`retryByHuman`/`retryAfterProviderChange`） | 判官效果与成本（费用只记 `judge-cost`，不设闸，O-8） |
| `kill-gate-permit` | permitId、**source（`judge`/`human`/`agent`/`lifecycle`）**、cardId/verdictId、`human` 的 `clickedBy`、`agent` 的 `initiator`（发起会话 id，作者 2026-12-12 裁定 R2）、action、suspectId；`lifecycle` **必须带封闭枚举 `cause`**（`SessionDeleted`/`ParentSessionDeleted`/`DispatcherTurnFinished`/`ScheduleWindowClosed`/`ChildTerminalReap`/`DeadBodySettled` —— 自由文本编译不过；「用户点取消」走 `human` 并带 `clickId`，不记 `lifecycle`，§2.2.1） | **取证核心**：谁授权的（`lifecycle` 只允许出现在非检测器调用点，§2.2.1） |
| `kill-gate-exec` | permitId、action、结果（成功/失败原因）、被掐轮落的 `interruptedTurn` 引用、**续跑台账路径（`revival-checkpoint.json`）与 `resumeHandoff` 是否交付** | 动作面 + O-14 的可取证面 |
| `kill-gate-wait-tick` | cardId、suspectId、已等时长、本拍为何没有动作（`no-deadline`/`remind-ladder`）、是否被误套权限等待定时器（`permission-timer-applied=false` 断言位） | 审稿 A 的取证面：证明等卡**没有**走 10 分钟 deny 腿 |
| `kill-gate-card` | cardId、suspectId、出卡/提醒/点击（含点了哪个按钮、谁点的、等了多久、按钮后果是否被展开过） | 人的沉淀 ⇒ 将来校准判官（也是 D12「人点了什么」） |
| `kill-gate-judge-failure` | 失败形态（timeout/chain-exhausted→改称 `no-verdict`/bad-reply/exception/undecided）、原文头部、是否触发「更换 provider 并重问」 | 验收 2 |
| `kill-gate-dedup` | 去重键（§3.3 三种形态）、命中次数、本次是否只提醒、是否人显式绕过 | O-8 去重的取证面：证明「同段只问一次」而不是「按时间静默」 |

**P6 落地记录（2026-12-13）**：事件词表已逐条落到真实日志点，并钉进静态门禁 V12
（`scripts/check-kill-gate.mjs` 第 20 项：8 个事件名逐个必须在 `src/main` 出现，改名/删事件即红——
历史日志与扫描脚本都按这些名字取证，静默改名等于取证能力归零）。两处与初版表不同，按实际落地改写：

- **`kill-gate-exec` 与 `kill-gate-permit` 分面记**：许可面（谁授权）在 `KillGate.logPermit`，
  动作面（成功/失败原因）在 `KillGate.execute` 的真实执行点新落 `kill-gate-exec`
  （`result=ok|failed|no-port`）。两面分开才能区分「有票但动作失败」与「动作成功但票有问题」。
  本批实测：12-13 生产日志 153 529 行里 permit 审计行 0 条（门禁还没真正杀过任何东西）⇒ 零盲杀是**真空成立**，
  不是「扫了没扫到」。
- **校准集与回放工具**：`KillDecisionLog`（`~/.stand/logs/killgate/decisions.jsonl`，
  `approve`/`release` 两类，带判官原话，写入 fail-soft）；离线回放 `scripts/replay-kill-gate.mjs`
  （`--logs` 盲杀取证 + `--replay` 判据链回放 + `--selftest` CI 自检，不调 LLM）。
  验收读数见 §15 与本变更 `tasks.md` P6。

**「盲杀为零」的单条查询**：`jq -r 'select(.type|startswith("kill-gate-exec")) | .permitId' <logs>` 中凡 `source` 不是 `judge|human` 的一律视为盲杀；CI 加一个断言脚本（`scripts/check-kill-gate.mjs --logs` 或离线回放测试的一部分）。

**校准集**：人点「放行（判错）」的卡 = 判官误报样本；人点「终止」而判官说 `pass` 的 = 漏报样本。两者都落盘成 JSONL（`D:\stand-data\logs\killgate\decisions.jsonl`），供以后做提示词/阈值标定。

## 14. 灰度与回退（D13）

> **2026-12-13 P6 收口改写**：初版这张表列了 13 个「建议键」，P6 实测只有 4 个真被读取，
> 其余是从未落地的影子键（读不到 = 回退不了 = 比没有更坏）。本版按**删除优先**收口成
> 5 个真开关 + 3 条结构事实：**旧路径还存在的才留开关**，旧路径已被作者裁定固化的一律从表里删掉。
> 键名以代码里的实际拼写为准（`nebflow.killgate.*`），读取单点 = `KillGateSwitches`（`sys.props`
> 优先、`sys.env` 兜底，热更即生效，不做运行期缓存）。

| 改造点 | 开关（实际键名） | 默认 | 回退方法 / 现状 |
|---|---|---|---|
| 许可证总闸（KillGate 生效） | `nebflow.killgate.enabled`（`NEBFLOW_KILLGATE_ENABLED`） | `true`（已全开） | 关 ⇒ `KillGate.request` 只落 `kill-gate-suspect`/`kill-gate-disabled`，**零动作**（逐字回到「检测器自己动手」的旧路径）。回归：`KillGateSwitchesSpec` 负控 |
| 影子模式（只记不动作） | `nebflow.killgate.shadow`（`NEBFLOW_KILLGATE_SHADOW`） | `false`（影子阶段已过，交付态是全开） | 开 ⇒ 判词/台账/`kill-gate-shadow` 照落，动作降级 `Acted` → `Authorized`（端口零调用）。回归：`KillGateSwitchesSpec` 负控 |
| 三类会话不自动重启（O-11） | `nebflow.killgate.noAutoRestartForBotTempAsk` | `true` | 关 ⇒ 不裁剪结构动作集（看门狗可对 bot/temp/ask 冻结/硬恢复/整会话取消）。回归：`KillGateSwitchesSpec` 正控 + 负控。唯一例外仍是 O-14 续跑 |
| 等卡等待上限（独立等待类型，不套权限等待 10 min） | `nebflow.killgate.wait.timeoutMs`（`NEBFLOW_KILLGATE_WAIT_TIMEOUT_MS`） | `0` = **永不超时**（作者裁定 O-3）；`>0` 只加提醒 | `>0` 也仍然永不自动放行（到期只落 `kill-gate-wait-tick` 提醒一次再继续等） |
| 子会话活动桥接 | `nebflow.stuck.childActivityBridge` | `true`（P0-a，独立于 KillGate） | 关 ⇒ 现状（不写子会话活动代理） |
| `Subagent` 授权上报 | `nebflow.stuck.subagentDeadlineReport` | `true`（P0-b） | 关 ⇒ 现状 |
| 熔断形态计数 | `supervision.killGate.breakerShape` | `false` | 关 ⇒ 恢复时间窗（该键一直真被读，保留） |
| LoopGuard 全深度 | ~~`supervision.killGate.loopDepthAll`~~ | **已删除** | P3 删掉 `judgeScopeEnabled` 后「全深度」是**唯一**路径，旧路径不存在 ⇒ 不再设开关 |
| LoopGuard 失败转人工 / `AskBashGuard` 失败出卡 / 门控腿失败转人工 | ~~`supervision.killGate.loopFailClosed`~~ / ~~`askBashEscalate`~~ / ~~`gateEscalate`~~ | **已删除** | 作者裁定「直接生效」（O-1 同批改）——失败即转人工是统一语义，不保留两套 |
| 卡态提醒阶梯 | ~~`supervision.killGate.remindLadderMs`~~ | **已删除** | 提醒阶梯只有一档（`kill-gate-wait-tick` 提示一次）；多档阶梯没有真实需求，不欠着 |
| 编译器级强制 | 无开关（编译期形态） | — | 执行面由 `nebflow.killgate.shadow` 控制（只记不动作） |

**灰度顺序（作者裁定 O-10：「全开」，不分档、不设每档 24h 观察）**：影子（只记）→ **一次全开**（`bot`/`temp`/`ask`、子代理、Delegate、Flow 节点同时生效；Flow 相关腿随 Flow 退役自动消失）。生效仍靠本表的开关回退，不靠时间分档。观察口径只作为上线后的读数要求（`kill-gate-*` 与 `stuck-fire` 计数），不是发版闸门。

**回归口径（P6 落地记录）**：`KillGateSwitchesSpec` 5/5（每条真开关都有「关掉恢复旧路径」的用例，含影子零端口调用与总闸零动作两条负控）；`KillGate*` + `TaskStuckWatcher*` 共 79/79 绿。

## 15. 迁移顺序、测试与离线回放（问题 12 / 验收 4、5）

### 15.1 分期（在任务书 §7 基础上补细节，可推翻）

| 期 | 交付物 | 前置 | 验收 |
|---|---|---|---|
| P0 | P0-a…P0-e 五项（§11.1） | 无（不依赖判官） | 离线回放零 stop；六环推演 ①②④⑥ 有对应测试。**不单独发版**（O-9），随整体交付 |
| P1 | `KillGate` 契约 + `KillGatePort` + **编译器级 `Permit` 强制**（47 调用点、≥26 测试文件，§2.2.1–§2.2.2）+ 静态门禁 `check-kill-gate.mjs` + `kill-gate-primitives.json` | 无 | 门禁在故意旁路时变红（负控）；`KillGate` 无票执行抛错有测；**删掉 `Permit` 实参 ⇒ 编译失败**（正控：改坏一处本地验证） |
| P2 | 看门狗 A1/A2/A3 接 KillGate（影子 → 生效）+ 转人工卡 + **去重规则（O-8）** + **等卡暂停子代理（O-12）** | P1 | 判官三种判词 × 五种失败形态的接线测试；去重（同段只问一次）与暂停恢复的接线测试；卡态不计预算/看门狗豁免有测 |
| P3 | LoopGuard 全深度 + 四处失败语义统一 + `AskBashGuard` 出卡（**同批直接生效，无影子期**，O-1） | P1 | 12-03 事故回放（三类会话不冻结）；子会话接线测试（`depth>0` 走同一链） |
| P4 | A5–A8 其余（熔断、子代理原语、单轮重试、节点帽）；**O-14 终止本轮 + 重发工具结果续跑**；Flow 条目只做最小改动（O-10） | P1 | 每一项一条触发/判定/执行/失败四件套测试；续跑「不重做」断言 |
| P5 | 权限卡核对与对齐（D8 表）：桌面写卡/MCP 卡**不补判官腿**（O-7），按「与工具权限卡同口径、由权限模式决定」记载 | 无 | 核对表逐行 PASS/FAIL；`AutoAll` 下两类卡直接放行有断言 |
| P6 | 可观测与验收（§13）+ 离线回放工具 + 校准集 | P2、P3 | 「盲杀为零」脚本断言；回放零 stop（12-11 段 + 12-12 01:18–06:30 段） |

### 15.2 测试设计（每项都要正控 + 负控）

| 类型 | 内容 | 判红方式 |
|---|---|---|
| 纯函数单测 | 判词解析（含 `undecided`/坏 JSON/越级 action）；动作集校验（`bot`/`temp`/`ask` 无 freeze）；证据包字段完整性；熔断形态计数；授权上报的阈值推导；**去重键构造（三种形态）** | 断言具体字段与错误分支 |
| 接线测试（真 actor） | 看门狗命中 → 判官 stub → 三种判词分别执行/放行/出卡；等卡态不计预算且不重启；子会话等卡期间父会话不动作；**等卡暂停子代理 → 点「继续」恢复且不重跑** | 用 stub 把结果固定成两个相反方向（always-pass / always-act），接线错位必然一边红 |
| 负控（必须存在） | 判官 stub 恒定 `pass` ⇒ 引擎**一次都不该杀**；判官 stub 恒定 `act(terminate)` ⇒ 该杀的必须被杀；判官 stub 恒定 `unavailable` ⇒ 必须出卡且**零动作**；**同一在飞调用第二拍命中 ⇒ 不调判官（去重）**；**暂停期间跨 120s 活性窗 ⇒ 子代理不被判死** | 上述是防止「接了线但没生效」与「去重/暂停写成新强杀」的关键 |
| 离线回放 | 以 `D:\stand-data\logs\watchdog\*_events.jsonl` 的事件为输入，重放判据链（不含真实 LLM：判官用录制判词或规则 stub），统计 `stop` 次数 | 12-11 00:23 段 **与 12-12 01:18–06:30 段（`#4627`/`#4628` 双循环）必须 0 次 `stop`** |
| 验收断言 | 日志扫描：任何 `kill-gate-exec` 无 permit ⇒ 失败 | CI 静态 + 一次回放 |
| 编译期强制（O-2） | 破坏性原语签名携带 `Permit`：删掉实参 ⇒ **编译失败**（正控）；`Permit` 构造对包外不可见（负控：包外 `new` 不出来）；`source=lifecycle` 只出现在非检测器调用点 | `sbt compile` + L-3 静态门禁 + 一次故意改坏本地验证 |
| 类别结构（保护范围） | 用 `sessionKind=bot`/`sessionKind=temp`/`ask:<hash>` 三种夹具，判官请求 `freeze`/`restart`/机器 `cancel` ⇒ 结构性拒绝（降级为 `remind` + 出卡）；`delegate`/子代理仍可冻结 | 三态夹具 + 动作集断言 + `RootAgentIdentity` 单点未被复制（grep 级断言） |
| 等卡不超时（审稿 A） | 等卡跨 3×10 min 仍不动、不 deny、只提醒（负控）；`waitTimeoutMs>0` 时只多一条提醒且仍不放行 | 虚拟时钟接线测试 + `check-permission-gate.mjs` 与其实例测试同步改动 |
| 最小损失续跑（O-14） | 判官 `act(terminateTurn)` 后：`RevivalCheckpoint` 台账先于终止存在、边界钉在最后一个有结果的工具调用、**该工具结果被重发一次作为触发**、已完成工具调用不重发；无已完成工具调用 ⇒ 出卡不续跑（负控）；台账缺失 ⇒ 拒绝复活（`RECOVERY_UNVERIFIED`，负控） | 桩会话 + 台账断言 + 重发消息逐字断言 |
| 判官单槽（O-13） | 判官失败 ⇒ 出卡且**不自动换 provider**；点「更换判官 provider 并重问」后才用新 provider 问第二次（负控：未点按钮前 provider 配置不变） | 配置断言 + 卡按钮映射断言 |

### 15.3 「不改 src」的边界（本次交付的诚实说明）

本文件与 `proposal.md`、`tasks.md`、`specs/` 一起构成**方案**；`src/` 一行未动。因此：

- `trace.json` 的 `implementation` 指向**将要改的文件**（都已存在，路径校验通过）；
- 每个 scenario 的 `tests` 用 `manual` 记载「实施后必须有哪条自动化测试」，理由是「本变更是方案变更，测试文件在实施期才创建，路径校验当前无法引用尚不存在的文件」。实施时把 `manual` 换成真实 `tests` 条目。

### 15.4 本批（批一裁定 + 审稿 3 项）的校验记录

| 校验 | 命令 | 结果 |
|---|---|---|
| SDD 链路完整性 | `node scripts/check-sdd.mjs` | 本变更目录的 `proposal/design/tasks/specs/trace` 链完整；仓库全量校验仍被 `openspec/changes/frontend-forms-repairs` 的**既有**缺失用例拦红（非本批引入：`git diff feat/base HEAD -- openspec/changes/frontend-forms-repairs/` 为空） |
| SDD 校验器自测 | `node --test scripts/tests/check-sdd.test.mjs` | 见交付回报 |
| 文档图内联 | `python3 scripts/check-doc-figures.py` 对四个文档 | 本批补 `figs/permit-loop.png`（§底层规矩内联）与 `figs/session-class-matrix.png`（§5.2 内联）后通过 |
| 行号复核 | 逐锚点 `sed -n "<N>p" <file>` 对照 | 31 个主锚点里 12 个随 `437710ecc` 漂移，已按实测改写（`AgentSessionExecution`、`AgentProcessing`、`Defaults`、`LoopGuard` 各自表内），其余不变 |
| 变基 | `git rebase feat/base`（`feat/base` = `437710ecc`） | 无冲突落地；变基后重跑上表全部校验 |

**图**：本文件的两张图由工具生成（matplotlib）后内联，数据取自本文件与 §5.2 的分类矩阵——`figs/permit-loop.png`（许可证闭环与失败出口）、`figs/session-class-matrix.png`（三类保护 × 动作集矩阵）。

### 15.5 P6 落地记录（2026-12-13，全案收官）

P6 五项全部落地，读数一律来自**真实运行日志/真实测试**（无一处示意值）：

| 项 | 落点 | 实测读数 |
|---|---|---|
| 事件词表 | `KillGate.execute` 补 `kill-gate-exec`（动作面结果）；静态门禁 `V12` 逐事件钉住 | `check-kill-gate.mjs` **20 项 exit 0**（V12 新增；负控 14/14，含「删一个事件名 ⇒ 红」） |
| 「盲杀为零」扫描 | `scripts/replay-kill-gate.mjs --logs`；CI `.github/workflows/ci.yml` static job「Kill-gate static gate + blind-kill scanner self-test」 | 生产日志 `stand.2026-12-13.0.log` + `stand.log`（153 529 行）permit 审计行 **0** 条 ⇒ 零执行、零盲杀；`--selftest` 3/3 |
| 校准集 | `KillDecisionLog`（`approve`/`release` + 判官原话，fail-soft） | `KillDecisionLogSpec` **3/3** |
| 灰度开关全表 | `KillGateSwitches`（3 条真开关）+ §14 表按实际键名重写 | `KillGateSwitchesSpec` **5/5**（含两条负控 + 结构动作集正/负控）；`KillGate*`+`TaskStuckWatcher*` **79/79** |
| 离线回放 | `scripts/replay-kill-gate.mjs --replay`（判据链回放，不调 LLM） | 12-11 段：105 条开火 / acted **0**；12-12 01:18–06:30：57 条开火 / acted **0**；12-13 全天：487 条开火 / acted 0 ⇒ 两段均零 stop |

**顺手补修（授权范围内，作者 2026-12-13 放行令第 1 项）**：`WebSocketRoutes.scala` 的 ask 会话
`sessionCwd` 此前恒为 `Option.empty`（ask 面 Bash 没有工作区根，读 scope 失效）。本批把
`AskSessions.sessionCwd` 接进该 spawn 参数，并修掉这条链上另外三处实测阻塞（Windows 盘符大小写归一、
Windows 上 `grep -rn … .` 的部分失败误判为整体失败、`printf` 漏在只读白名单外）。
`AskBashExecutionSpec` 由 2 红转 **4/4 绿**——§15.4 里点名的「环境红」已消。

## 16. 裁定记录（14 项全部已裁，权威表与作者原话在 `proposal.md`「已裁记录」）

| ID | 裁定 | 落点 |
|---|---|---|
| O-1 | 同批改，直接生效（无影子期） | §2.2、§15.1 P3、§14 |
| O-2 | 直接做到编译器级 | §2.2.1–§2.2.2 |
| O-3 | 永不自动放行，只提醒 | §8.2、§9.3 |
| O-4 | 弹卡交人，不自动 failed | §10.1、§6.1 A5 |
| O-5 | 不问判官，直接弹卡 | §6.1 A3 |
| O-6 | 轮次帽弹卡；重试保留失败 + 告知卡 | §6.1 A7/A8 |
| O-7 | 不补判官腿，随权限模式 | §1.7 D8、§15.1 P5 |
| O-8 | 不设费用闸，只做去重 | §3.3、§13 |
| O-9 | 不先发，整体一起上 | §11、§11.1、§15.1 |
| O-10 | 全开不分档；Flow 按将删处理 | §14、§5.2、§6.1 A2 |
| O-11 | 三类会话永不自动重启；唯一例外 = O-14 续跑 | §6、§10.2.1、§12 |
| O-12 | 等卡暂停在飞子代理，人点继续才恢复 | §8.2.2、§7.3 |
| O-13 | 不自动换 provider，弹卡让人确认 | §3.4、§7.3 |
| O-14 | 允许终止本轮，从上次正常运行点重发工具结果续跑 | §10.2.1 |

**没有待裁项了**：本方案按上表 14 项写死；实施中若与源码冲突，按「先改文档再改实现」的规矩回写本表。


### 8.3 连带要求：父会话不能因为子会话等卡而被判死

现状 `waitingForAskHost`（`:418`）只豁免「自己正在 `AskHost`」。改造后子会话进入等卡态时，**父会话在等 `Subagent` 返回**——必须扩展豁免：

- 新增 `waitingForChildKillGate(rec)`：把 `agentRegistry` 里 `parentSessionId == rec.sessionId` 且 `waitKind == "kill-gate"` 的子记录算作「有活性事实」，父会话这一拍不动作（只留痕）。
- 与 A6 的关系：`SubagentPrimitives` 的 120s 活性窗照常，但**只要子会话在等卡就不算活性缺失**（卡态本身就是活性事实）。

