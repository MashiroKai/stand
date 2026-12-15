# Design — graceful-restart-resume

> 结论先行。所有引用一律 `commit` 或 `file:line`（现行为 `feat/base` tip `3ed89b68b`；历史行为标注 commit）。

## 0. 结论速览

**一句话结论**：恢复面（工具边界落盘 + 启动续跑）**已经比 9.19 强**，缺的不是恢复能力，而是三件「机关」——没有「边界让出」这一步（今天直接让渡会把在飞那次工具调用的结果连人带结果丢掉）、四个调用方仍传 `WaitIdle(300s)`、`RestartNow` 仍被后台任务硬拦。本变更把重启收敛成一个门：**广播边界让出 → 复用现有 `inFlightPlan` 判据做落盘确认（3 秒窗，超时照走不中止）→ 既有八步切换原样不动 → 启动恢复腿全员接回并注入一行重启事实**；后台 / 远程 / 定时任务改为记账处置，不再拦重启。

**为什么不是推翻重做**：`RestartNow`（2026-12-01）、`RootSessionRevival`（2026-12-01）、`DelegateRevival`（2026-10-22）、`ResumeHandoff`（2026-11-07）、`ProjectCrashRecovery`（2026-09-07）已经在盘上，且判据是机械可求值的。本变更只做**删除与接线**：删掉四处等待默认、删掉 F5 硬拦、补上边界让出这一步。

**三件已自决的事**（理由见 §13）：park 窗口默认 3 秒硬上限 10 秒；窗口到期**不中止重启**（这是与旧 `WaitIdle` 最本质的区别）；后台任务不再阻塞、改记账 + 通报。

## 1. 考据：9.19 的机制到底是什么

### 1.1 时间轴（实测，非推断）

| 事实 | 证据 |
|---|---|
| 热重启编排器 `HotRestart` 引入 | commit `529c38a26`、`2bcf4b809`（2026-09-08） |
| `VERSION` 对齐 `2026.9.19` | commit `949ce9159`（2026-09-19） |
| 次日升 `2026.9.20` | commit `3f6898969`（2026-09-20） |
| 更新编排器（hotupdate 批 1）引入 | commit `980efa028`（2026-09-20）——**比 9.19 晚一天** |
| `DelegateRevival` 引入 | commit `90ba89eb1`（2026-10-22） |
| `ResumeHandoff`（工具边界回放）引入 | commit `971a0c61d`（2026-11-07） |
| `RootSessionRevival` + `RestartMode.RestartNow` | commit `7a0e7ce68` / `259e280b9`（2026-12-01），作者令 2026-11-30 22:57「回到 9.19 直接重启 + 断点续跑」引用见 `421a857d3` |
| 后台任务跨重启记账 `bg-tasks-inflight.json` | commit `28b9b2a66`（2026-12-04） |

在 `949ce9159` 的整棵树上检索 `DelegateRevival|RootSessionRevival|ResumeHandoff|RevivalCheckpoint`：**0 命中**。⇒ 9.19 不存在 root / delegate / 通用续跑腿。

### 1.2 9.19 的五问五答

**(a) 谁发起停。** 单一入口 `HotRestart.requestRestart(source, mode)`（`949ce9159:src/main/scala/nebflow/core/hotrestart/HotRestart.scala:93-125`），唯一触发面是 WS `restart` 命令（`949ce9159:src/main/scala/nebflow/gateway/WebSocketRoutes.scala:1586-1617`，`waitIdle` 默认 **true**，`waitTimeoutMs` 默认 600000）。9.19 没有更新链路，也没有 CLI 面。

**(b) 会话在哪一步让出。** **没有「让出」这一步。** `begin` 只做两件事：置 `draining` 关准入（`949ce9159:HotRestart.scala:152-156`）、flush 既有持久面（`:162-164`）；随后 `gatewayShutdown.complete` 触发优雅关停并 JVM 退出（`:195-200`）。在飞的 turn 是被**杀在半途**的，不是停在边界上。9.19 唯一有边界的形态是 flow 节点：优雅停机钩子把 `Running` 翻成 `interrupted`（该语义 2026-09-13 落，今天仍生效，见 `src/main/scala/nebflow/core/project/ProjectCrashRecovery.scala:25-27`）。

**(c) 状态落在哪。** 转录在**每个工具批边界**由 `persistIfSession` 写盘（今天同一单点：`src/main/scala/nebflow/agent/AgentRegistryEmit.scala:50`，调用点 `AgentProcessing.scala:1284`、`:1350`）。flow 节点另有 `TurnStateStore` 写 `<dataRoot>/sessions/<sid>/turn-state.json`（`949ce9159:src/main/scala/nebflow/core/flow/TurnStateStore.scala:10-24`）——**该壳后来被审计判为「假恢复链」并退役**，现行 `RevivalCheckpoint` 明确不复用其任何 API（`src/main/scala/nebflow/agent/RevivalCheckpoint.scala:34-41`）。

**(d) 重启后谁把会话接回来。** 9.19 只有 flow 轨：`ProjectCrashRecovery`（2026-09-07，boot 快段认领 + 慢段 rehydrate，`ProjectCrashRecovery.scala:11-38`）。root / delegate **无人接**——这正是 2026-11-30 作者令之后才补的三条腿。

**(e) 后台任务怎么处置。** 作为 F5 域参与「忙」判定（`949ce9159:HotRestart.scala:83-85`），`WaitIdle` 等它结束，超时取消重启。**没有任何跨重启记账**。

### 1.3 与作者口径的差异（如实说明，不补写）

作者的表述是「参考我们 9.19 版本的 nebflow：在工具执行边界停住，重启之后直接续跑」。代码上成立的部分只有：**重启是就地进程替换（换 JVM 不换端口、不重启 OS），不存在「等整个系统空闲」这回事**——9.19 的等待是会话级的 `WaitIdle`，而且当时没有更新链路，日常更是直接重启。不成立的部分是：9.19 **没有**「在工具边界停住」的让出步，也**没有** root/delegate 的续跑（那三条腿是 10 月—12 月补的）。今天的能力面**大于** 9.19。

⇒ 本变更的定位是「把 9.19 那种『重启就是重启』的体感恢复回来」，手段是删掉后加的等待默认 + 补上 9.19 缺失的让出步，而不是回到 9.19 的代码。

## 2. 现状清点

![现有机制清点：可直接复用 / 要改 / 缺](figs/session-forms-boundary.png)

| # | 机制 | 位置 | 判定 |
|---|---|---|---|
| 1 | 八步热重启编排（intent → spawn → C1 → C2 → 优雅让渡） | `HotRestart.scala:19-45`、`:152-253` | **可直接复用**（本变更不改它） |
| 2 | 五域在飞判定（F1 节点 / F2 子任务 / F3 活跃 turn / F4 在飞 LLM / F5 bg 任务） | `HotRestart.scala:107-135`（F5 在 `:128`） | 复用；F5 语义要改 |
| 3 | `RestartMode.RestartNow`（忙不等） | `HotRestart.scala:1104-1120`、`:223-238` | 复用为默认；**F5 硬拦要删** |
| 4 | `WaitIdle` 排队 + 超时取消 | `HotRestart.scala:259-273` | **要改**：退化为显式 opt-in |
| 5 | 工具批边界落盘 `persistIfSession` | `AgentRegistryEmit.scala:50`；`AgentProcessing.scala:1284/1350` | **可直接复用**（边界让出的落盘点就是它） |
| 6 | 在飞判据 `inFlightPlan`（末轮悬挂工具调用） | `ResumeHandoff.scala:64-69`（判据）、`ResumeHandoff.scala:74,130-139,479-545`（plan/Cause/atToolBoundary） | **可直接复用** → 兼作「落盘确认」读数 |
| 7 | 无感续跑注入（回放 tool_result，不是系统提示） | `ResumeHandoff.scala:675`（`userInput`）、`RootSessionRevival.scala:64-69` | 复用；**要改**：加一行重启事实 |
| 8 | root 会话 boot 续跑 | `RootSessionRevival.scala:9-46`；装配 `GatewayMain.scala:3346-3356` 邻域 | **可直接复用** |
| 9 | delegate 跨重启复活 | `DelegateRevival.scala:17-47`；装配 `GatewayMain.scala:1345-1360` | **可直接复用** |
| 10 | 后台清扫收殓 / 复活分流 | `SubAgentStartupRecovery`（`GatewayMain.scala:1353-1370`、`:2019`、`:3645`） | 复用 |
| 11 | flow 节点崩溃恢复（含 interrupted 语义） | `ProjectCrashRecovery.scala:11-38`；挂载 `GatewayMain.scala:1700/1750/1816` | **可直接复用** |
| 12 | 复活断点台账（可机械求值的「已完成到哪」） | `RevivalCheckpoint.scala:6-41`、`:55-80` | 复用；**要改**：从 delegate 独享扩到全部续跑腿 |
| 13 | 悬挂工具调用收尾（`recovered-after-crash`） | `SubagentCrashRecovery.scala:8-20` | **可直接复用**（park 窗口到期的兜底就是它） |
| 14 | ask 待答跨重启持久 + 复活 | `PendingAskLedger.scala`、`PendingAskSessionGate.scala`；commit `224597bb3`（2026-12-08） | 复用；ask 会话本体的续跑腿**缺** |
| 15 | 后台任务登记（本地 + 远端） | `BgTaskRegistry.scala:11,36,68`、`:728-729`（`restartBlockers`） | 复用读数；**要改**：当日志处置 |
| 16 | 被终止 bg 任务快照 + 重启通报 | `BgTaskRegistry.scala:340`（写）、`RestartNotice.scala:196-209`（写/读）、`RestartRecoveryNotice.scala:9-15` | **可直接复用** |
| 17 | 优雅停机标记 / 重启原因判定 | `RestartNotice.scala:15-30`、`BootDispatcherWake.scala:293-315` | **可直接复用** |
| 18 | 邮箱 boot 对账（终态补投） | `MailboxBootSweep.scala:12-26` | 复用 |
| 19 | 边界让出（park）信号 + 窗口 | —— | **缺**（本变更新增） |
| 20 | Bot 会话 / 临时会话续跑腿 | —— | **缺** |
| 21 | 阻塞型 Subagent 跨重启分流 | 现由 `ResumeHandoff` 的 `recoverableAskHostOnly` 资格闸一律留人工（`ResumeHandoff.scala:664-675`） | **要改** |
| 22 | 远端设备任务重启后重挂接输出 | `BgTaskRegistry.scala:68`（`deviceName`）有登记，无重挂 | **缺** |
| 23 | 定时任务错过触发的补拍 | 宿主调度器持有（schtasks / launchd），进程内无账 | **缺**（本批只登记，不实现） |

## 3. 会话形态的边界语义

边界统一形状：**工具批已落盘、结果已配对、下一轮 LLM 调用尚未派发**。对六种形态（`AgentKind` 只有 `Root/Flow/Delegate/External` 四种，Bot 与 ask 是 Root 轨上的会话形态，见 `actor/AgentState.scala:36-37`）：

| 形态 | 执行循环 | 边界在哪 | 停住时那次工具调用怎么收尾 | 长命令 / 后台任务跨重启 |
|---|---|---|---|---|
| 主会话（root） | `AgentProcessing` 的 `ToolsComplete` 批处理（`AgentProcessing.scala:910`）+ `persistIfSession`（`:1284`） | 批落盘之后、下一轮派发之前 | 该批已配对落盘；若正卡在批内某次长工具调用 → **窗口内到不了边界**，按 §4-B 走 `recovered-after-crash` | bg 任务走 §6；前台长命令见 §4-B |
| Bot 会话 | 与 root 同一执行器（`AgentSessionExecution`） | 同上 | 同上 | 同上；**回复去重**：续跑只在出站未投递时进行（见 §13-⑤） |
| delegate | 同执行器 + `SubAgentTaskStore` 行 | 同上，且任务行翻 `running` 在边界之后 | 同上；父会话收「续作结果」而非失败（`DelegateRevival.scala:42-47`） | 同上 |
| 阻塞型 Subagent | 父会话在 `Subagent` 工具上等待（`SubagentCrashRecovery.scala:8-20` 描述的死链） | 父的边界 = `Subagent` 工具返回之后 | 子被 kill 在半途 → 父的悬挂 `tool_use` 目前**不属 AskHost**，资格闸留人工（`ResumeHandoff.scala:664-675`）⇒ 必须改：按「子会话是否有可续转录」分流 | 子进程内的 tool 随引擎死；子若有 transcript 则同 id 复活（复用 #9） |
| flow node | `NodeEngine` + flow-map 节点状态 | 节点状态从 `Running` 翻 `interrupted` 的时刻（优雅停机钩子） | 节点整体按「重跑」恢复，不续到工具粒度（现状即如此） | bg 任务见 §6 |
| ask（canvas file-QA） | ask 会话上的同一执行器 | 同 root | 悬挂的是 `AskHost` → 待答行已持久（`PendingAskLedger`），重启后重新激活卡片 | 同 root |

**关键取舍**：flow 节点不参与「边界让出」——它已经有更强的语义（节点级 interrupted + 整体重跑），再给它加一层工具级 checkpoint 是重复机制。见 §13-③。

## 4. 状态机

![重启状态机：唯一的等待是 park 窗口，且到期不取消重启](figs/restart-state-machine.png)

| 状态 | 进入条件 | 责任方 | 超时 | 失败分支 |
|---|---|---|---|---|
| 1 Requested | 任一调用方 `GracefulRestart.request(intent)` | 编排器 | —— | 冷却窗（沿用 `HotRestart.scala:209-219`）、已在途则幂等合并并**接同一回执信号**（沿用 `:189-204`） |
| 2 Yielding | 受理成功 | 编排器广播 park 信号；各会话在边界自查 | `parkWindowMs`（默认 3000，硬上限 10000，prop `stand.restart.parkWindowMs`） | —— |
| 3 Parked | 编排器复读 `inFlightPlan`：会话转录处于干净边界（末轮无悬挂 `tool_use`） | 编排器判读 + 会话落盘 | 窗口到期仍有 unparked → 走 B 不中止 | —— |
| 4 Flushed | 全部已 park 或窗口到期 | 编排器调既有 `sessionStore.flushPendingUiWrites / flushPendingMessages`（`HotRestart.scala:162-164` 现成） | —— | flush 异常 → WARN 后继续（崩溃恢复 sweep 兜底） |
| 5 Switching | flush 完成 | 既有八步 `begin(settle=false)`：intent → spawn → C1 → C2 → handover | C1 2s / C2 30s（沿用 `HotRestart.Timing`） | **A 中止**：清 draining、恢复准入、`HandoverFailure`、旧实例继续服务（零停机） |
| 6 Booting | 后继进程 bind 成功 | 新实例 `SuccessorContext.get` | —— | 后继首启失败 → 旧实例已退出，靠宿主拉起（现状即如此） |
| 7 Resuming | 新实例 boot 链 | root → delegate → flow → ask/bot 各腿（含一行重启事实） | 各腿自带预算（boot 上限 4、年龄 7d，`RootSessionRevival` 装配面） | 单会话失败 fail-soft：WARN + 留人工，不拖垮 boot |
| 8 Done | 恢复汇总完成 | 编排器广播 `completed` + 回执完成 | —— | —— |

**B 分支的语义（本变更的心脏）**：`parkWindowMs` 到期而仍有会话未到边界 → **照走**，把未到边界的会话名写进回执 `unparked` 与启动通报；这些会话的重启后处置 = 既有 `recovered-after-crash` 收尾（`SubagentCrashRecovery.terminateDanglingToolCalls` 的同一语义），而不是等它。这是「重启不被任务拖住」的机械保证。

**为什么不需要新的盘上文件**：park 是否完成可以从转录**直接判读**（`inFlightPlan` 已是纯函数），落盘确认用既有 flush，切换用既有八步。本变更**不新增任何持久面**——删掉等待，不是加一层状态。

## 5. 「不中断」的判据（四条，全部可机械验）

1. **续跑会话的转录末条仍是工具边界的 `tool_result`**：`ResumeHandoff.plan(transcript).atToolBoundary == true`（`ResumeHandoff.scala:130-139`）。
2. **会话自己知道发生过重启**：注入轮带一行系统级事实（新增 `ResumeHandoff.Plan.restartNote`），形如「Δ 本会话经历过一次引擎重启（<原因>，<时间>）；你已完成的步骤不会重做，请从断点继续」。它排在回放的 `tool_result` **之前**，不替代它。
3. **不重复已完成步骤**：`RevivalCheckpoint` 的 `cursor / completedTurns / completedToolRounds` 读数进上下文（`RevivalCheckpoint.scala:58-70`），台账单调（每次复活重写整件）。
4. **不丢工具结果**：boot 后全会话扫描「未配对 `tool_use` 数 == 0」；每个悬挂调用都被配成 `tool_result` 或 `recovered-after-crash`。这条同时是验收仪表的读数。

## 6. 后台任务 / MCP / 远程设备 / 定时任务在边界上的处置

| 类别 | 现状 | 本变更 |
|---|---|---|
| 等待型 bg（等结果的后台命令） | F5 域 → `RestartNow` **硬拦拒绝**（`HotRestart.scala:227-238`） | **不再拦**。切换前写 `bg-tasks-inflight.json`（现成：`BgTaskRegistry.scala:340` → `RestartNotice.writeBgTasksInFlight`），重启后由 `RestartRecoveryNotice` 通报并在面板标 `interrupted-by-restart`；等待方的会话续跑时看到的是「该任务因重启终止」的终态 |
| persistent 服务型（dev server 等） | 同上（2026-11-29 起并入 F5） | **不再拦、不自动拉起**。记账 + 通报 + 面板如实；作者未要求自动恢复 |
| 远端设备任务（`kind=remote`，`BgTaskRegistry.scala:36,68`） | 同上 | **重挂接**：对端进程不受本机重启影响，重启后按 `jobId + deviceName` 重挂输出腿；对端已结束时如实标 broken（这是新增腿，见 §2-#22） |
| MCP 服务 | 随进程 stop（优雅关停 `.guarantee` 链内含 mcp，`HotRestart.scala:34-37`） | **不变**：重启后按配置重连；无跨进程状态需求 |
| 定时任务 | 宿主调度器（schtasks / launchd）持有，进程内无账 | **不变**：重启窗口内错过的触发按既有 TTL 扫描补跑；本批只登记这一事实，不新增机制 |

## 7. 调用方统一

![六个调用方 → 一个门](figs/callers-unify.png)

| 调用方 | 现状 file:line | 改法 |
|---|---|---|
| 应用内更新（设置页 WS） | `WsSystemHandlers.scala:501-511`（`WaitIdle(300s)` 在 `:509`） | `Intent.Update`，走 confirm 后重启腿 |
| P2P 远程更新 | `NeblinkRoutes.scala:1314-1321`（`:1319`） | 同上 |
| 中继隧道更新 | `NeblinkRelayTunnel.scala:1270` | 同上 |
| 更新编排器默认 | `UpdateTypes.scala:204`（默认 `WaitIdle(awaitIdleMs)`）、`UpdateDefaults.awaitIdleMs`（`:44`，300 秒） | 默认 mode 由 `Intent` 派生，不再取 `awaitIdleMs` |
| 界面重启命令 / `stand restart --hot` | `WsSystemHandlers.scala:77-99`（`waitIdle` 默认 false → `RestartNow`，`:97-99`）；`RestartCommand.scala:89-113`（`waitIdle:false`） | `Intent.Manual`；`waitIdle` 保留为显式 opt-in |
| 热更换模板 / 插件 | 现无统一面 | `Intent.Template`，同一 park 窗口，无版本闸 |

`UpdateOrchestrator` 的相位表已声明「重启一律委托，不复制」（`UpdateOrchestrator.scala:20-22`），且已走窄入口 `requestRestartAwaitingHandover`（`:266-271`）——**所以调用方统一不需要改编排逻辑，只需要把 mode 的来源从调用方常量换成 `Intent`**。`modeToken`（`:458-462`）随之扩一个 intent 维度，保持日志可读。

## 8. 与在飞更新流程批的接口（冻结形状）

`UpdateCoordinator.prepare / confirm / later / state` 落地后，**`confirm` 之后的重启腿**改为：

```scala
// 入口（本变更冻结；实现批 B1 落地）
GracefulRestart.request(
  intent  = Intent.Update(runId, targetVersion, installPhase = AfterHandover),
  outcome = Some(signal)          // 需要观测交接时传；沿用 HotRestart.HandoverSignal
): IO[Either[HotRestart.HandoverFailure, RestartReceipt]]

// 回执（同步返回，秒级）
final case class RestartReceipt(
  restartId: String,              // 幂等合并时同一 id
  acceptedAtMs: Long,
  intent: Intent,
  parkWindowMs: Long,
  parked: List[String],           // 已到边界的会话 id
  unparked: List[String],         // 窗口到期未到边界（启动后按 recovered-after-crash 收尾）
  bgDisposition: List[BgDisposition],   // jobId, kind, device, verdict
  phase: RestartPhase             // Yielding | Switching | HandedOver | Aborted
)
```

`confirm` 只需要两件事：**同步拿到 receipt**（决定立刻给用户回执，不再「正在等待任务结束」），以及在需要观测时用 `signal.get` 等 `HandoverCompleted`（沿用 `requestRestartAwaitingHandover` 的现有契约 `:266-271`）。更新批的 `later` 语义不受影响：`later` 是「稍后重启」，它与本机制的唯一交点是同一张 receipt。

## 9. 三端文案（删词清单 + 新增句）

**删除**（全部出现点必须消失）：`等任务结束`、`等待当前工作完成`、`最多 5 分钟`、`最长 300 秒`（现英文 `waiting for in-flight work to finish (up to Ns)`，`HotRestart.scala:266-268`）。

| 面 | 现状 | 改为 |
|---|---|---|
| 确认框 | 「将等待当前工作完成后重启」（`WebSocketRoutes.scala:1581-1582` 的历史文案，`WsSystemHandlers.scala:90` 邻域） | 「重启 Stand？正在跑的任务不会被中断——它们在下一个工具边界让出，重启后继续。」 |
| 进度 | `quiesce / draining / spawning / handing-over / completed / failed`（`HotRestart.scala:20-42`） | 帧名不变（前端契约），**文案**改为：「正在让任务停到安全点（最多 3 秒）」→「正在切换新实例」→「新实例已就绪，正在接回任务」 |
| 重启后回来的一句 | 现状通报只报「有几个待处理项」（`RestartRecoveryNotice.scala:9-15`） | 「已重启（<原因>，<时间>）。已接回 N 个会话；M 次工具调用在重启瞬间被截断，已如实标记。」 |

服务端英文口径同样删 `waiting for in-flight work to finish`，改 `parking sessions at their next tool boundary (up to Ns)`。

> **实现批 B1 的落地口径（只写此刻为真的话）**：表内的 park 承诺句（「在下一个工具边界让出」「停到安全点（最多 3 秒）」）随 B2 的 park 信号一起落地，B1 里**不许出现**。B1 落的是中性三句：确认面「the gateway restarts in place and work still running continues after the restart」（WS `restart` 的 confirm 闸 → 等价于「重启 Stand？正在跑的任务会在重启后接着跑。」）、进度「正在切换新实例」（帧名 `spawning` 不变 → `switching to the new instance`）与「新实例已就绪，正在接回任务」（帧名 `handing-over` 不变 → `the new instance is ready — re-attaching tasks`）。删词清单的四个中文短语与英文 `waiting for in-flight work` 在 B1 已清零。**locale 键不在本批追加**：重启确认 / 进度 UI 已按 2026-11-06 作者令退役（前端零消费），零消费的键即死文案（feat/base 的 `check-dead-copy-keys` 门判红）；中文键随 B2/B3 的 UI 接线一并落地。
> **实现批 B2 的落地口径（只写此刻为真的话）**：表内的 park 承诺句**已随 B2 落地**——
> 确认面（WS `restart` 的 confirm 闸，`WsSystemHandlers.confirmSentence`）= 「running tasks
> are not interrupted: they yield at their next tool boundary (up to <实际生效的 parkWindowMs/1000>s)
> and continue after the restart」；进度帧 `quiesce`（帧名不变）的新文案 = 「parking sessions at
> their next tool boundary (up to Ns)」；`draining` / `spawning` / `handing-over` 帧名与文案
> 不变。**locale 面仍零新增键**（重启确认 / 进度 UI 无前端消费 ⇒ 零消费键会被死文案门判红）；
> 回执读数（`parked` / `unparked` / `parkWindowMs` / `phase`）经 `restartResult` 与 CLI
> `stand restart --hot` 的回复给出，是这条回执的真实消费点。中文键仍留 B3/B4 的 UI 接线。


## 10. 实现拆批（每批独立可绿）

| 批 | 内容 | 独立可绿的理由 | 涉及文件 |
|---|---|---|---|
| **B1 统一门与回执** | `GracefulRestart` 门 + `Intent` / `RestartReceipt` 类型 + 六调用方改道 + 默认去 `WaitIdle` | 纯编排层，行为等于今天的 `RestartNow`（恢复腿已在），既有 `HotRestartSpec` / `HotUpdate*` 全绿即可 | `core/hotrestart/GracefulRestart.scala`（新）、`HotRestart.scala`、`WsSystemHandlers.scala`、`NeblinkRoutes.scala`、`NeblinkRelayTunnel.scala`、`UpdateTypes.scala`、`UpdateOrchestrator.scala`、`cli/RestartCommand.scala` |
| **B2 边界让出**（已落地，2026-12-15） | park 信号 + 各执行器边界自查 + `parkWindowMs` + flush 确认 + unparked 记账 | 只在 B1 之上加窗口；窗口到期走 B 分支不中止，故 B2 单独合入不会改变成败语义 | `HotRestart.scala`、`agent/AgentProcessing.scala`、`agent/AgentSessionExecution.scala`、`core/ResumeHandoff.scala` |
| **B3 续跑全覆盖 + 一行事实** | bot / ask / 阻塞 Subagent 三腿 + `Plan.restartNote` + `RevivalCheckpoint` 扩到全部腿 | 恢复面增量，各腿自带预算与 fail-soft，失败只留人工 | `agent/RootSessionRevival.scala`、`agent/DelegateRevival.scala`、`agent/RevivalCheckpoint.scala`、`core/ResumeHandoff.scala`、`agent/PendingAskLedger.scala` |
| **B4 后台/远程处置 + 通报** | 删 F5 硬拦 → 记账处置 + 远端重挂接 + 面板态 + 通报文案 | 只动处置与展示，不动切换链 | `HotRestart.scala`、`core/tools/BgTaskRegistry.scala`、`core/RestartNotice.scala`、`agent/RestartRecoveryNotice.scala`、web 后台任务面板 |

顺序 B1 → B2 → B3 → B4；B1 与 B4 可并行（不同文件面）。**不建议合并为一批**：B2 引入唯一的时序风险（让出期间准入仍开），必须能被单独回滚。

## 11. 验收：场景 → artifact → verification

规范场景 12 条见 `specs/graceful-restart-resume/spec.md`（`GRR-REQ-001..006` / `GRR-SCN-001..012`），`trace.json` 逐条挂到 **现存** 实现文件；`tests` 为空，覆盖率以 `manual` 说明「哪一批落地、跑哪个 spec 的哪个用例字面量」——本批是设计批，测试文件尚不存在，`check-sdd` 要求实现路径必须已存在，故以现存的将来被改文件为锚，并在 `tasks.md` 里按批登记用例字面量。

实现批的验收仪表（每批都要读）：

- boot 后 `未配对 tool_use 数 == 0`（§5-4）
- 每次重启的 `receipt.parked ∪ receipt.unparked` 等于该次重启前的在飞会话全集（无漏记、无重记）
- 重启总时长从「发起」到「新实例 bind」的 p95 ≤ 12 秒（含 park 窗口；旧口径是 300 秒上限 + 不可预测）

## 12. 风险与不做的事

**风险**

1. **让出期间准入仍开**（沿用 `RestartNow` 的「准入不关闭」语义，`HotRestart.scala:1116-1119`）：park 完成后新到的工作可能刚起一轮就被杀。收窄：B2 在「全部 park 完成」那一刻**才**关准入（比今天的 `RestartNow` 更紧），窗口期内不关。**已落地（B2）**：关闸点在 `parkSessions` 的窗口收尾（全部 park 或到期），中止腿照旧恢复准入。
2. **删掉 F5 硬拦意味着用户可能丢掉正在跑的长命令**：以「记账 + 通报 + 面板态」补偿，绝不静默。若作者认为长命令必须保住，唯一出路是让 bg 任务可跨进程接管（大改），本批不做。
3. **flow 节点恢复与 `ProjectCrashRecovery` 的 interrupted 语义强耦合**：B2 不动 flow 轨，但若有人顺手给节点加工具级 checkpoint，会与节点级重跑打架。spec 里以「flow 节点不参与 park」写入约束。
4. **bot 会话续跑可能重复对外发消息**：B3 必带出站去重（按 outbox 幂等键），否则宁可留人工。

**不做**

- 不做 persistent 后台服务的重启后自动拉起。
- 不做 MCP 子进程状态迁移。
- 不新增任何持久面（不写新的 marker/journal 文件）。
- 不改 `VERSION` / branch-policy / 发布线 / 9.19 之前的 archive 分支。
- 不改 `ProjectCrashRecovery` 的判据，不改 `DelegateRevival` 的资格闸（只扩 `RevivalCheckpoint` 的写入面）。

## 13. 已自决 + 理由 / 待裁定

**已自决**

1. **park 窗口默认 3 秒、硬上限 10 秒**。理由：作者的痛点是「无限等」，而工具调用本身可能是分钟级；3 秒覆盖绝大多数批边界，10 秒是安全上界。数值可 prop 配置，不写死在规范里。
2. **窗口到期不中止重启**。这是与 `WaitIdle` 最本质的区别，也是作者原令「重启不等待任务结束」的机械落点。代价是极端长调用会被截断——由 `recovered-after-crash` 如实收尾。
3. **flow 节点不参与边界让出**。它已有更强的节点级 interrupted + 整体重跑语义（`ProjectCrashRecovery.scala:25-27`），叠加工具级 checkpoint = 重复机制（违反「先删后加」）。
4. **不新增盘上状态文件**。park 是否完成可由转录判读（`inFlightPlan` 纯函数），落盘确认用既有 flush。
5. **bot 会话续跑必须带出站去重**，无去重则退化为留人工（宁可少续，不可重发消息）。

**已裁定（2026-12-14 23:53 作者逐项选「推荐」——下表五条按推荐生效，末列 = 实现落批）**

| # | 事项 | 推荐（= 裁定） | 落点 |
|---|---|---|---|
| ① | 后台任务不再拦重启后，**正在跑的长命令**允许被截断吗？ | 允许（记账 + 通报）；同一会话续跑时以「该任务因重启终止」终态告知 | B4 |
| ② | `WaitIdle` 是**彻底删除**还是保留为显式 opt-in（`--wait-idle` / `waitIdle:true`）？ | 保留为 opt-in，默认永不使用；删除会让「等干净再重启」的运维场景失去出口 | B1（门内派生上限） |
| ③ | 阻塞型 Subagent 跨重启：按「子转录可续」自动复活，还是继续留人工？ | 自动复活（与 delegate 同款资格闸），因为它已有同 id 复活腿，留人工是白丢工作 | B3 |
| ④ | 重启后那句通报的**粒度**：每个会话一条，还是每个 owner 根会话一条？ | 每 owner 一条（沿用 `RestartRecoveryNotice` 现有「每重启每 owner 最多一条」，`RestartRecoveryNotice.scala:9-15`），避免刷屏 | B3/B4 |
| ⑤ | 远端设备任务重启后**重挂接**是否进 B4，还是另立一批？ | 进 B4，但允许 B4 拆两半（本地处置先合，远端重挂接后合） | B4 |

### 实现批 B2 的落地偏离（2026-12-15；逐条点名，作者可逐条核）

1. **落盘确认 = 自报 ∧ 复读判据**（不是单独一条纯判据）。`ResumeHandoff.inFlightPlan` 只对「尾部
   悬挂」命中（实际唯一形态 = 纯 AskHost 尾部）；卡在单次长工具调用里的会话，盘上仍是**上一批**
   的干净边界 ⇒ 单看转录会把「还在跑」误判成「已让出」。所以 parked 的判据是「会话在工具批边界
   回报（`HotRestart.noteParked`）**且**编排器复读它的转录 `inFlightPlan(...).isEmpty`」——判据
   仍走同一点，新增的只是「会话确实停在这里」这一格信用面。
2. **中止腿新增「把已 park 的会话放回去继续」**。设计 §4 状态 5 的 A 分支只说「清 draining、
   恢复准入、旧实例继续服务」；但已停在边界的会话若不唤醒，就成了「旧实例在服务、会话却停在半
   回合」。落点：`HotRestart.abort` → `resumeParkedSessions`（发既有
   `AgentCommand.ResumeFromBoundary`，零新命令、零注入文本）。成功让渡腿恒不做。
3. **flow 负控落在候选读取单点**（`AgentRegistryPort.parkCandidates` 的默认实现，filter
   `kind != AgentKind.Flow`）；编排器不再二次判 kind。该成员给窄桩一个默认实现，定向 spec 的
   `new SessionStorePort:` / `new AgentRegistryPort:` 桩零改动。
4. **park 窗口只挂 `RestartNow`**。显式 `WaitIdle`（`Intent.Manual(waitIdle = true)`）的让出由
   既有排空环承担——那时五域已空，park 是空操作；该路径回执的 `parked/unparked` 仍为空、相位
   直接 `Switching`。
5. **回执相位**：门等 park 窗口结束（否则 `parked/unparked` 填不实）才同步返回，故**返回那一刻**
   相位已是 `Switching`；`Yielding` 在窗口期内可被**合并请求**观测到（`merge` 回当前相位）。
   `parkOutcomeSync` 用 `compareAndSet(Yielding → Switching)`，绝不把已收敛的终态写回中间相位。
6. **`AgentSessionExecution` 未改**（B2 文件清单列了它）：下一轮模型派发的唯一落点在
   `AgentProcessing` 的 `ToolsComplete` 普通臂（`pipeLlmCall` 就在那里），而 `AgentSessionExecution`
   只有 AskHost 批的预落盘腿与 LLM 调用体，没有工具批边界 ⇒ 落点只在 `AgentProcessing`。
7. **测试契约反转**：B1 的 GRR-13 把 park 承诺句列为「B1 里不许出现」的禁用词条；B2 落地后它们
   是交付物，故该用例的禁用词表删去四条 park 词条、并正向断言确认面与 `quiesce` 帧的新文案。
8. **CLI/WS 回复补回执读数**：`restartResult` 增 `parkWindowMs / parked / unparked`；
   `stand restart --hot` 的回复把 `parked N / unparked M` 打出来（回执的真实消费点）。
9. **缺口（未做，交后续批）**：
   - **unparked → 重启后通报** 的跨进程传递未做。回执与 WS/CLI 回复已给出名单（进程内、同步），
     但重启后的通报（`RestartRecoveryNotice`）属 B4 的通报面；跨进程载体候选 = `shutdown-marker.json`
     （写点在关机钩子 `ShutdownState`，非 HotRestart）或 `bg-tasks-inflight.json`（B4 的 bg 面）——
     本批不新增文件、也不硬凑一条无人消费的字段。
   - **parked 会话的 boot 续跑腿**未做：parked 会话盘上末轮 = 已配对的 `tool_result`（干净边界），
     而 `RootSessionRevival.inFlightPlan` 只命中尾部悬挂（纯 AskHost）⇒ 重启后 parked 会话不会被
     自动接回（它的工作一步没丢，但需要人叫一声）。续跑腿的接线属 B3「续跑全覆盖」；建议的口径 =
     末轮是 `user(tool_results)` 的未收尾回合按 `ResumeFromBoundary` 续推（零注入）。
   - **park 窗口到期后 unparked 会话的 `recovered-after-crash` 收尾**未在 B2 加新代码：既有
     `SubagentCrashRecovery.terminateDanglingToolCalls` / 续跑腿已覆盖悬挂尾部形态；B2 只负责
     记账与照走。

### 实现批 B3 的落地偏离与缺口（2026-12-15；逐条点名，作者可逐条核）

1. **重启事实行的块序**：§5-2 写「排在回放的 `tool_result` 之前」；实现排在**回放的
   `tool_result` 块之后、指令块之前**（无回放块时作为注入文本首行）。理由：Anthropic
   协议的块序要求 `tool_result` 紧随对应 `tool_use`（`ResumeHandoff.plan` 既有注释
   「工具边界先，指令随后 —— 协议的块序要求」）。`GRR-7` 断言 `toolResultIdx < noteIdx`
   与「恰好一行重启事实」。文字载荷本身不变（`Δ engine restart (cause: …, at: <ISO>)`）。
2. **干净边界尾（parked 形态）续跑只在热重启后继 boot 生效**：`WebSocketRoutes.bootResumeInterruptedRootSessions`
   以 `SuccessorContext.get.isDefined` 作 `includeBoundaryTail` 闸。理由：普通冷启动里
   用户手动 Interrupt 也可能停在批边界（盘上 = 干净工具边界尾），不得把用户停掉的会话
   自动续回去。cold boot 仍只扫「悬挂尾」。
3. **「parked 干净边界尾」与「unparked 但盘上停在更早的干净边界尾」不可区分（缺口）**：
   B2 偏离 9 已记「parked/unparked 名单不跨进程传递」（本批不新增盘上文件）。普通长工具
   调用（非 AskHost 混合批）在崩溃时盘上留下的是**上一批**的干净边界 ⇒ 后继 boot 的边界
   尾续跑会把它当成 parked 续回（重发该轮 LLM 派发）。带 AskHost 的混合批（本批 e2e 的
   会话 B）因 AskHost 持久化腿留下悬挂尾 ⇒ 落 recovered-after-crash 收尾（见 7）。
   要彻底消除该歧义需要把 unparked 名单跨进程传给后继（B4 的通报/处置面或复用 intent
   文件扩字段）——本批不做，如实列缺口。
4. **temp 会话不参与本腿**：`candidate` 与收尾扫描池都过滤 `sessionKind=temp`（它们是
   即用即弃会话，续跑无意义）。
5. **ask 会话扫描面**：ask-<8hex> 不进 `_index.json` ⇒ 经 `AskGatewayServices.instance.registry.all`
   （AskSessionRegistry 绑定表）逐条读转录；判据/资格闸与 root 同一点。待答卡片的重激活
   复用既有 `AskHostTools.recoverPending` boot replay（`GatewayMain.scala:3646`），本批不另造。
6. **bot 会话留人工（验收补 A，2026-12-15；按作者裁定落地）**：core 里**不存在** bot
   出站 outbox / 幂等键（`grep outbox` 只在 BU 接管完成桥、DeviceResultOutbox、邮箱等，
   无 bot 出站面）。作者裁定原文「bot 会话续跑必须带出站去重（按 outbox 幂等键），无去重
   则退化为留人工（宁可少续，不可重发消息）」。本批按「留人工」落：`sessionKind="bot"`
   的会话两类形态（悬挂尾部、干净边界尾）都**不进自动续跑集**；其有未配对工具调用的照常
   走 `settleUnresumable` 如实收尾；`RootSessionRevival.lastBootCounts` /
   `ResumeOutcome.manualBotSessions` 记下「留人工 N 个 bot 会话」读数，供 B4 重启通报单列。
   若后续补 bot 出站 outbox/幂等键，再放开该闸。用例：`ResumeCoverageSpec` GRR-8（悬挂尾）
   与 GRR-8e（边界尾：bot 不续、root/ask 同形态续）。
7. **未续跑会话的 `recovered-after-crash` 收尾腿（新增）**：`RootSessionRevival.settleUnresumable`
   在续跑派发前扫描同一扫描池：盘上有未配对 `tool_use` ∧ 不属本 boot 自动续跑集的会话 ⇒
   复用 `SubagentCrashRecovery.terminateDanglingToolCalls` 配 `recovered-after-crash` 错误
   `tool_result` 并立即 `flushPendingMessages` 刷盘（幂等、fail-soft、不改
   `ProjectCrashRecovery` 判据）。boot 序：`GatewayMain` 的 root 续跑腿由 fork 改为同步
   `await`（先于 `RestartRecoveryNotice`）——否则通报腿先读到旧悬挂尾 → 会话 spawn 时
   `doSpawnRootAgent` 的边界回退会把悬挂消息整条丢掉，收尾白做。
8. **RevivalCheckpoint 扩面不新增盘上文件**：`bump` = 读旧 `revivalCount` + 1 重写既有
   `<dataRoot>/sessions/<sid>/revival-checkpoint.json`（delegate 独享扩到 root/bot/ask；
   `factsLine` 同一 `Facts.describe` 读数进注入上下文）。
9. **阻塞型 Subagent 自动复活（验收补 B，2026-12-15；按作者裁定落地）**：作者裁定 =
   阻塞型 Subagent 自动复活、与 delegate 同款资格闸。落法 = **闸的判定逻辑一字不改**
   (`DelegateRevival.eligibility` 零改动)，扩的是喂给这个闸的候选集：
   - `BlockingSubagent` spawn 时写一条 `DelegateRegistry.Record` 座位记录（executor/cwd/
     项目绑定/父会话/项目工作区），正常 `reap` 即摘除；仅进程崩溃留下的在飞子会话记录
     跨 boot 存在（供闸 `DelegateRegistry.find(taskId)` 命中并重建座位）。
   - `SubAgentStartupRecovery.sweepLegacy` 把「有可续转录」的阻塞型子会话行
     （`source="subagent"` ∧ `toolCallId` 在场；可续 = 转录非空 ∧ (recoverableAskHostOnly ∨
     checkpoint 回退后仍有已验证消息)）投影为 delegate 候选形态喂给同一资格闸，过闸者走
     既有 `DelegateRevival.revive/reviveAll` 腿（与 delegate 孤儿共享 boot cap）；复活失败
     不落 delegate 收殓链（任务行原样保留）。盘上任务行 `source` 保持 `subagent`。
   - 父会话分流（`RootSessionRevival.settleUnresumable`）：`GatewayMain` 从 sweep 的
     `Report.revived` 算 `waitingBlockingSubagentCalls`（`parentSessionId -> toolCallIds`），
     经 `RootSessionRevival.Deps.waitingSubagentCalls` 传给 boot 收尾腿；命中的悬挂
     `Subagent` 调用**保持等待**（`terminateDanglingToolCalls(... keepWaiting)` 不配
     recovered-after-crash）；子会话不可续/未复活的，父调用照常 recovered-after-crash 收尾。
   - 用例：`BlockingSubagentRevivalSpec` B1（可续→子复活、父调用保持等待、父不重复派发）、
     B2（不可续→父调用 recovered-after-crash）、B0（keepWaiting 纯函数）；
     `BlockingSubagentEndToEndSpec` 钉 spawn 写座位记录 / reap 摘除。
10. **活体观测到的既有竞态（HotRestart 面，本批未改、未修；记档）**：新实例 bind 之后、
   它自己的启动终态 `SuccessorContext.traverse_`（`writeSuccessor *> archiveIntent` 归档
   上一代 intent，`GatewayMain.scala:3445-3469`）跑完之前（约 0.1–1s 窗口，Zone B 的
   `/api/sessions` 已 200 但该块尚未落完），若下一拍重启已被受理并写入新 `intent.json`，
   新实例自己的 `archiveIntent` 会把**新** intent 一并归档/移走 ⇒ 后继读到 `intent file not
   found` ⇒ 拒绝启动 ⇒ `RESTART ABORTED: C1: successor died within 2000ms`（零停机、旧实例
   继续服务——设计内中止腿）。B3 的 e2e 连跑重启在间隔 ~3s 时复现 4 次；脚本现等
   `handover complete — successor pid <pid> serving` 与前任进程退出后再发下一拍，未再复现。
   修复落点应属 HotRestart（如 `archiveIntent` 只归档本代 generation 的 intent 或交接终态
   先于 Zone B 就绪），不在 B3 授权面，未改。**B4 已修**（见 B4 偏离 7）。

### 实现批 B4 的落地偏离与缺口（2026-12-15；逐条点名，作者可逐条核）

1. **删 F5 硬拦的范围与记账处置**：只删 `HotRestart.scala` 两处（`requestRestartInternal` 的
   `RestartNow` 臂 + `begin(settle=false)` 的 pre-spawn 复检）；`HealthRoutes`
   `POST /shutdown?intent=restart` 的 409 fail-closed 不在 B4 点名面，保持不动（既有
   HealthRoutesSpec 409 用例不变）。切换前记账点 = `begin` 的 `flushPersistentSurfaces`
   之后、`writeIntent` 之前：`BgTaskRegistry.writeInFlightSnapshot(PathUtil.dataRoot)`（复用
   `RestartNotice.writeBgTasksInFlight`，fail-soft）。被截断任务在续跑会话上的终态告知 =
   `ResumeHandoff.bgTerminatedByRestartLine` 注入行
   `[Background task terminated] "<desc>" (jobId=…, kind=…[, device=…]): 该任务因重启终止，
   结果丢失；如需继续请重新发起。`——**不以 `Δ` 领跑**，不破坏「恰一行重启事实」锚；
   按 `sessionId == sid || rootSessionId == sid` 归属到续跑会话。
2. **快照向后兼容**：`BgTaskSnapshotEntry` 尾部追加 `deviceName/outputPath/origin/ownerMode/
   ownerName`（均带默认值：`""` / `"nebula"` / `""` / `""`），`Configuration.default.withDefaults`
   解码——旧 8 字段快照照读；`peekBgTasksInFlight`（只读不删，按 `startedAtMs < bootNow`
   过滤上一实例行）供处置腿与续跑注记腿使用，`consumeKilledBgTasks` 保持原读+删语义。
3. **远端重挂口径与遗留**：boot 处置腿（`GatewayMain.bgRestartDisposition`）对
   `kind=remote ∧ deviceName 非空` 的条目调只读动作 `BgStatus`（`BgStatusAction` 经
   `NeblinkRoutes` / `NeblinkRelayTunnel` 分发；对端读 `RemoteExecCancelRegistry.isLive(jobId)`，
   **绝不取消**；`RemoteExecutor.probeRemoteBgStatus`，20s 超时）：
   - `alive=true` ⇒ 按原 `jobId/deviceName/outputPath/归属/startedAtMs` **重挂等待/轮询腿**
     （B4 收尾，见下条 9；缺省重挂动作 = 仅重新 `register` 恢复输出腿，生产 boot 注入
     `RemoteExecutor.reattachRemoteBackground`）；
   - `alive=false`（对端已结束）⇒ 终态展示行 `broken`；
   - 探活失败 / 不可达 / 对端无应答（旧对端）⇒ 保守判「不可证明已结束」⇒ 终态展示行
     `interrupted-by-restart`（`broken` 只在对端明确答复已结束时标）。
   本地任务（`kind != remote` 或 `deviceName` 空）⇒ 终态展示行 `interrupted-by-restart`。
   B4 收尾（提交 `60c3d117a`）补齐原遗留「重挂行只登记、无等待/轮询 fiber」：重挂行
   沿用新发起远端任务同一条腿（`startRemoteHeartbeat` / `runRemoteBgFiber` /
   `remoteTerminalLeg` / `notifyRemoteBgResultOwned`——心跳、句柄图活性、`fillRemote`
   输出灌账、unregister、账本、ExternalEvent、WS 终态帧同一落点）；另修一个 boot
   顺序缺陷：`bgRestartDisposition` 原在早段 boot 链、早于 `RemoteExecutor.initialize`
   ⇒ `probeRemoteBgStatus` 恒 `Left` ⇒ 所有 remote 条目永远落 `interrupted-by-restart`、
   重挂分支从不触发；现移到 neblink 装配后的就绪链（`wireSessionEnsurer` 之后、
   `wireRootResume` 与启动通报之前）。
4. **面板态与展示行**：`interrupted-by-restart` / `broken` 是**终态展示行**
   （`BgTaskRegistry.interruptedRowsRef`，**不进 `tasks`**，不污染 waitingTasks /
   restartBlockers / 节点完成闸），经 `activeTasksJson` 与活动行同形下发（多 `finishedAt /
   deviceName / outputPath / broken / brokenReason`）。前端：`BG_TERMINAL_STATUSES` 纳入两态
   （留存窗与其它终态同规 60s / 每桶最多 5 条；`activeBgTasks` 快照透传后端 `finishedAt`）；
   `bgRowStatus.BG_STATUS_VISUAL` 加两行，复用既有色调（`interrupted-by-restart` =
   `timer-off` + `cancelled` 灰；`broken` = `circle-x` + `error` 红，**零新 CSS 色值**）；
   `bgTaskRowState` / `statusLabel` / 输出详情卡 `statusView` / `bgAgentWorkStrip.taskStateWord`
   / 同族聚合状态同步接线；locale 尾部成块追加 `bg.interruptedByRestart` / `bg.broken`
   （zh/en 各一条，各有消费点）。
5. **缺口③（parked/unparked 跨进程传递）**：不新增盘上文件——扩既有 `shutdown-marker.json`
   （`ShutdownMarker` 加 `parked: List[String] = Nil, unparked: List[String] = Nil`，旧标记缺键
   解码为 Nil）。写点 = `HotRestart.begin` 让渡 [8]（健康自检通过、即将
   `gatewayShutdown.complete` 时把 `HotRestart.lastParkOutcome` 写入，`overwriteIfRecent=true`；
   **中止腿不写** ⇒ 不产生假热重启标记）。后继读取 = `WebSocketRoutes.bootResumeInterruptedRootSessions`
   在 `RestartNotice.consumeShutdownMarker` 之前用新 `peekShutdownMarker`（只读不归档）取
   parked 名单 → `RootSessionRevival.Deps.parkedSessions`。后继 boot
   （`SuccessorContext.isDefined`）上，干净边界尾且**不在** parked 名单里的会话续跑时必须
   注入一行事实 `ResumeHandoff.TruncatedToolCallNoteText`（「上次有一个工具调用在重启时被截断，
   结果丢失 (a tool call was truncated when the engine restarted; its result is lost).」）
   并计入截断数；在名单里的续跑零截断行。标记缺失/损坏 ⇒ 视作空名单（保守：全部边界尾带
   截断行）；非后继 boot = `None`（旧行为不变）。至此 B3 偏离 3 的歧义消除。用例：
   `ResumeCoverageSpec` GRR-8f（在名单里续跑且无截断行 / 不在名单里续跑且带截断行，且该句
   恰出现 1 次、`truncatedToolCalls == 1`）+ `RestartNoticeSpec`（marker 新旧格式往返、
   peek 只读不消费）。
6. **通报读数与粒度**：`RestartRecoveryNotice.formatNotification` 新增两行
   `- 接回数：N 个会话；截断数：M 次工具调用（重启瞬间被截断，已如实标记）` 与
   `- 留人工：N 个 bot 会话（无出站去重，不自动续跑）`；粒度 = 每 owner 根会话**恰一条**
   （沿用既有 candidateRoots/去重）。读数口径 = **boot 全局**（`RootSessionRevival.lastBootCounts`
   的 `resumed` / `truncatedToolCalls` / `manualBotSessions`），不在各 owner 间分摊；
   `truncatedToolCalls` = 悬挂尾 recovered-after-crash 收尾数 + `settleUnresumable` 收尾数 +
   边界尾带截断行的会话数（每会话计 1）。用例：`BgDispositionAcrossRestartSpec` GRR-14
   （两 owner 各恰一条、含原因/时刻/接回/截断/留人工读数、不泄漏对方 bg jobId）+
   `ResumeCoverageSpec` GRR-8f / GRR-8g。
7. **缺口⑩（既有竞态，单独提交）**：`SuccessorGate.archiveIntent(dataRoot,
   expectedGeneration: Option[Long] = None)` 改为按 generation 判——盘上 intent 的
   generation 等于本后继**消费过**的 generation 才 move 到 `last-restart.json`；盘上已是
   另一代 ⇒ 保留新 intent（info 日志，留给新一代后继消费）；盘上不可解码 ⇒ 保守保留 +
   WARN；`expectedGeneration = None` 保持旧无条件归档语义（既有单测向后兼容）。
   `GatewayMain` 调用点传 `Some(ctx.generation)`。选「按 generation 判」而非「让 C1 对
   已归档 intent 有确定行为」的理由：**不动 C1 的 fail-closed 中止语义**（后继缺 intent
   仍大声失败、不赌博进场），只在归档侧消除「错主归档」根因——新 intent 完好保留 ⇒ 新
   后继照常 `SuccessorContext.load` 进场。回归用例：`HotRestartSpec` gap10（gen1 被覆写为
   gen2 后迟到的 gen1 归档保留 gen2、`SuccessorContext.load` 成功；gen2 自归档成功；
   不可解码文件保守保留）。活体脚本不再等 `handover complete`，bind 后连拍 5 次重启全成功。
8. **活体与门禁读数**：见 tasks.md 验收仪表与交付说明（jar 形态隔离实例）。
9. **B4 收尾（作者裁定⑤「远端重挂进 B4」，提交 `60c3d117a`）**：
   - **重挂等待/轮询腿**（`RemoteExecutor.reattachRemoteBackground`，经
     `BgTaskRegistry.restoreFromSnapshot(..., reattach = …)` 在探活 alive 后注入）：
     复用新发起远端任务那条腿（`startRemoteHeartbeat` → `runRemoteBgFiber` 句柄入
     `bgWaitFibers` 图 → `remoteTerminalLeg`/`notifyRemoteBgResultOwned`）；轮询只读
     `BgStatus`（`probeRemoteBgStatus`）直到对端结束（`alive=false`），再经既有日志
     分片腿 `readBgLogChunk`（generation+offset 从头分片收全；fallback `readBgLogTail`）
     拉回输出调用 `remoteTerminalLeg(Right(output))` ⇒ `fillRemote` 完成 + 输出收全 +
     账本 + ExternalEvent + WS 终态帧；对端不可达继续等到等待上限（沿用
     `bgHttpWaitTimeout`：等待型 1h / persistent 30d），上限到点走既有契约 3
     （`isWaitCapTimeout` ⇒ 先 `bg-cancel` 再落终态）；`outputPath` 缺席/输出拉取失败
     如实落 failed 原因（不虚报）。`runRemoteBgFiber` 加注册闸（fiber 先挂 Deferred
     闸、外层完成句柄入图后才放行）消灭「极快终态先完成、句柄后入图」的残留键竞态。
   - **重挂保护**：`RemoteExecutor.reattachPending` 集在登记行**之前**置位、
     `runRemoteBgFiber` guarantee 清点；`bgWaitAlive` 认在册 ⇒ 重挂行在首次探活完成
     （及整个等待腿生命周期）期间 `BgTaskLiveness.probeRemote` 恒 `Alive`，Reaper
     不回收。登记/预置阶段失败：清保护 + 退行，`restoreFromSnapshot` 兜底落
     `interrupted-by-restart`（`brokenReason = remote reattach failed: …`）。
   - **终态投递**：boot ctx 无活 agent ref；终态落账时（`remoteTerminalLeg` 前）经
     `resolveAgentRef`（GatewayMain 注入 `sharedResources.ensureSessionActorRef`，
     只激活已持久化会话、不造幽灵）现解析属主 ref 后写 `ctx.agentActorRef`——ExternalEvent
     与 WS 终态帧照常；解析不到 ⇒ None（账本+输出留存+轨迹仍完整）。
   - **用例**：`BgDispositionAcrossRestartSpec` GRR-12c（重挂→对端仍活→跟到结束→终态
     completed + 输出完整 + exit 标记 + ExternalEvent + WS 帧）、GRR-12d（重挂→对端
     中途结束→终态+输出）、GRR-12e（重挂行在首次探活完成前/进行中 Liveness=Alive 且
     `BgTaskReaper.reapDead` 不回收，放行后正常落终态）、GRR-12f（boot 接线顺序：早段
     链无 `bgRestartDisposition`、`RemoteExecutor.initialize` 之后且在
     `wireRootResume`/`RestartRecoveryNotice.notifyOnStartup` 之前）。
   - **活体**：远端重挂需对端运行含 `BgStatusAction` 的同版引擎并处于配对网络（隔离
     home 默认不向生产网注册——EnrollGuard）；KAI / PC-20250724ETEA 为在线生产设备，
     不部署新 jar 到对端、不碰对端生产实例的前提下无法构成合法对端，故本轮不跑远端
     重挂活体（原因记档）；隔离实例活体沿用 B4 e2e（本地 bg 部分）。
   - **通报文案**（提交 `a1b374332`）：`formatNotification` 去 Markdown 标记
     （`###`/`####` 标题与 taskId/jobId 反引号 → 纯文本，含 `formatItemLine`）；
     「判定依据：」判 `cause.evidence` 是否自带「依据：」前缀并剥离（消灭
     「判定依据：依据：」）。
   - **HealthRoutes 409 事实（不改代码）**：F5 两处硬拦删除后，`POST /api/shutdown?
     intent=restart` 的 409 仅在 `intent` 含 `restart` ∧
     `BgTaskRegistry.restartBlockers` 非空（即 `tasks` 里仍有任一行：等待型 ∪ persistent
     服务型，本地+远端；含本次重挂成功的 remote 行）时触发；`dryRun=true` 同样先吃
     409。前端无任何入口调它（settings 重启按钮 2026-11-06 已移除，locale 注释明示
     「frontend has no emit face」；且该门自身 Loopback ∧ 无 Origin ∧ BearerFileOnly
     拒 session cookie ⇒ 浏览器页面本就走不到）。实际调用方只有
     `ops/stand-restart.sh --hot` 交权腿（无 dryRun）与 CLI `stand switch` /
     `stand migrate` 的忙检（`?intent=restart&dryRun=true`）。
