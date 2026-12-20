# Changes — #5110 乒乓无感压缩漏卡 + 压缩空转循环 + 压缩后 400 `tool_call_id`

## What

1. **压缩后 tool_use / tool_result 成对修复**
   - `CompactUtils.removeOldToolResultMessages` 的 `hasContent`：`ToolUse` 块由 `false` 改为 `true`，
     不再把「仅含幸存 ToolUse」的 assistant 消息整条丢弃 → 消除遗留 tool_result 的孤立 `tool_call_id`
     （OpenAI wire 400 `messages[10].tool_call_id` 的根因）。
   - 新增 `CompactUtils.repairToolPairs`：单向扫描声明（assistant ToolUse）→ 配对（后续 user ToolResult），
     丢弃未成对块，块被删空的整条消息丢弃，其余文本/图片/思考块保留；幂等；合法历史原样返回。
     `emergencyClean` 三个出口统一走 `ensureHeadUser(repairToolPairs(dropOrphanHeadToolResults(...)))`。
   - `OpenAiAdapter.requestMessages` 发送前调用 `repairToolPairs` 兜底（有改动时 `logger.warnSync`），
     保证任何历史/并发写入的未配对块都不会把 400 打到线上；`toOpenAiMessages` 对合法输入行为逐字节不变。

2. **压缩真正缩短上下文（停止 `22→22 / 23→23 / 30→30 / 40→40` 空转）**
   - `CompactUtils.stripImages`：`emergencyClean` phase 1 同时清理旧 tool result 并移除所有 `Image` 块
     （纯图片消息整条丢弃，文本+图片保留文本）。截图 base64 单张约 1.3MB（≈326k tokens），多张图片使
     token 估算恒大于 `hardLimit`（实测 984k / 1.21M / 1.85M / 2.52M），旧实现只剥 tool result 文本，
     消息条数与估算都降不下来，导致每轮/连续触发却无效果。
   - `AgentSessionExecution.runEmergencyCompact`：计算 `changed = cleaned != state.messages`，
     新增 `emergency-compact-effective` / `emergency-compact-noop` 观测行；`changed=false` 时不发
     `CompactComplete` 帧、不写 archive，杜绝「N→N」假卡；`changed=true` 才发帧。
   - `emergencyState.withPingpongCleared` + 清理 `PingpongStateFile`：压缩成功（有效）后清除残留的
     乒乓 S 待换入状态，避免压缩后立刻误换入/状态错乱；`desc` 明确包含
     `removed N image payloads (M image-only messages dropped)`。

3. **乒乓压缩全程无感 + 压缩后继续运行**
   - `AgentPingpong.compactCompleteMode(agentDef, depth)` 单一判定点（`PingpongConfig.enabled` 热读 ×
     gateOpen ⇒ `Some("pingpong")`）。
   - `AgentEvent.CompactComplete` 新增可选 `mode: Option[String]`；仅定义时序列化 `"mode"`，`None`
     时旧载荷逐字节不变。`AgentProcessing`（普通压缩与 archive 失败分支）与
     `AgentSessionExecution.runEmergencyCompact` 均带上 `mode = compactCompleteMode(...)`。
   - `WebSocketRoutes.compactCompleteRowFromFrame` 读取可选 `mode` 持久化到历史条目 `params.mode`
     （旧帧不落键）。
   - 前端双闸门：`main.js`（live：`msg.mode === 'pingpong'` ⇒ 不渲染卡片，saveMsg 落 `mode`）+
     `persistence.js`（replay：`params.mode === 'pingpong'` ⇒ 不重建卡片）；普通 emergency 路径保持原样。
   - `AgentSessionExecution.pipeLlmCall` 新增派发前乒乓换入（`sReadyPending` 有值且非保护会话/无待处理压缩/无
     askMode ⇒ `pp-pre-dispatch-swap` 日志 + `AgentPingpong.executeSwap` 后重入）：长工具循环期间没有
     finishTurn/idle 边界也能完成 S→P 换入，避免 S 滞留导致硬守卫先触发。

## Why

作者 2026-12-17 报障（任务 #5110）叠加三段证据：
1. 10:25 乒乓会话压缩后无反应 + 卡片漏出（无感压缩应零痕迹）。
2. 10:28 截图：压缩后请求 400 `messages[10].tool_call_id` 不配对。
3. 11:37 截图：连续多张卡片 `282 → 21`、`22 → 22`、`23 → 23`、`30 → 30`、`40 → 40`、`50 → 32`，
   随后停「空闲」。

根因链：
- **卡片漏出**：前端只对非 emergency 帧静默；乒乓硬守卫走 `emergency=true` 路径且后端帧不带模式标记，
  live 与历史重放都渲染出卡片。
- **压缩空转死循环**：`emergencyClean` 只截断旧 tool result 文本，未处理截图 `Image` 块（每张 ~326k tokens）；
  估算值恒超 `hardLimit`，每轮触发压缩但消息数/估算基本不变（22→22…40→40），且 `changed=false` 仍发帧、
  仍写 archive/清状态，每轮都重触发形成循环并停摆。
- **tool_call_id 400**：`hasContent` 把仅含幸存 `ToolUse` 的 assistant 消息整条丢弃，留下孤立的 user
  `ToolResult`；OpenAI wire 严格校验 `tool_call_id` 必须对应前文 `tool_use`，直接 400。
- **长工具循环中 S 滞留**：换入只在 finishTurn/idle 边界检查，长工具循环没有边界，P0-2 硬守卫先触发。

## Impact

- 改动文件：
  - `src/main/scala/nebflow/core/compact/CompactUtils.scala`
  - `src/main/scala/nebflow/llm/providers/OpenAiAdapter.scala`
  - `src/main/scala/nebflow/agent/AgentPingpong.scala`
  - `src/main/scala/nebflow/agent/AgentSessionExecution.scala`
  - `src/main/scala/nebflow/agent/AgentProcessing.scala`
  - `src/main/scala/nebflow/actor/AgentEvent.scala`
  - `src/main/scala/nebflow/gateway/WebSocketRoutes.scala`
  - `src/main/resources/web/js/main.js`
  - `src/main/resources/web/js/persistence.js`
  - `tests/fixtures/history-replay/harness.html`
  - 新增单测：`src/test/scala/nebflow/core/compact/CompactUtilsPairingSpec.scala`（P1–P8）、
    `src/test/scala/nebflow/agent/PingpongCompactActorSpec.scala`（A1–A3）、
    `tests/compact-card-pingpong-suppress.spec.mjs`。
- 行为兼容：普通（非 pingpong）压缩仍显示卡片、仍写 archive；`CompactComplete` 旧载荷不变；
  `emergencyClean` 对已合法历史不变；`OpenAiAdapter.toOpenAiMessages` 合法输入输出不变；
  `CompactUtils.repairToolPairs` 幂等。
- 风险/边界：`stripImages` 会丢弃历史图片内容（紧急硬守卫本就以缩短上下文保活为目标，文本保留）；
  修复仅对之后产生的请求/压缩生效，既有脏会话在下次请求时由 wire 兜底 `repairToolPairs` 保证不发 400。
- 验证：目标后端 8 个 spec 共 96/96 通过；前端 e2e `ALL PASS`；截图 before/after 已附。
