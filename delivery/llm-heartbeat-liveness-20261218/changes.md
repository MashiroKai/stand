# LLM 流式看门狗：SSE 注释心跳计为连接活性

## What

- 新增 `StreamChunk.Heartbeat`（无内容活性帧）：OpenAI 兼容与 Anthropic 两个流式适配器把以 `:` 开头的 SSE 注释行（代理写的 `: keep-alive`）解析为 `Heartbeat`，顺序与 `data:` 帧保持交错，不污染正文/思考/工具调用。
- `LlmInterface.inactivityTimeout` 增加 `isHeartbeat` 与 `firstTokenWallClockCap`：心跳只重置静默计时器，不置 `gotFirst`（首字前仍按首字超时窗、首字后仍按非活性窗）；新增首字节墙钟上限，心跳不能无限续命。
- 新增默认值 `Defaults.LlmFirstTokenWallClockCapSec = 600` 与配置项 `llm.streamTimeouts.firstTokenWallClockCapSec`（`0`/缺省按 600s），`GatewayMain` 启动时经 `applyStreamTimeouts` 注入。
- 下游全部显式忽略 `Heartbeat`：`interface.scala` 的 `markUp`/胜者/置锁、`AgentStreamPipelines`（合批与聚合）、`AgentSessionExecution`（管线入口剥离）、`LlmLogWriter`（不落 SSE 事件日志）、`CacheAttribution`（usage 不计）、`HealthMonitor.serving`、`SmallLlmMemoryExtractor`、`PiLoopWiring`、`ChatRoutes`（REST SSE 过滤）与 `GatewayCodecs`（补全穷尽匹配）。
- 新增 4 个 spec：SSE 解析、看门狗心跳行为、下游零影响、端到端 mock-server（心跳续首字、心跳不触发 `markUp`、纯心跳不产生空完成）。

## Why

2026-12-18 凌晨 kimi 会话首字超时事故：上游思考块整块到达，长时间无任何 `data:` 帧；代理侧已加 `: keep-alive` 注释心跳，但 Stand 旧解析丢弃注释行、看门狗只认同 `StreamChunk` 元素，连接有字节流动仍被首字 90s / 非活性 120s 误杀（整次尝试零 chunk、124.7s 无 chunk → 重试预算耗尽 Stuck）。本批按作者裁定 B-2 让看门狗把注释心跳计为「连接仍有活性」，不靠调大超时掩盖问题。

## Impact

- 仅在代理产生 SSE 注释行的连接上改变行为：首字前心跳可推迟首字超时（但受 600s 首字节墙钟上限约束）；首字后心跳可避免非活性误杀；无心跳连接行为逐字节不变。
- `Heartbeat` 无内容、不落 INFO+ 日志、不产生 WS/SSE 内容帧、不计 usage、不触发 `markUp`，纯心跳流仍以「Stream completed with no content」失败（不产生空 assistant 消息）。
- 配置键位于既有 `llm.streamTimeouts` 节下（`firstTokenWallClockCapSec`），默认 600s，重启生效。
