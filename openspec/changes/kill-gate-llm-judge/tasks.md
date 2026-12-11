# Tasks

> 本变更是方案变更：`src/` 未改一行。下面每项都是「实施期要做的事」，因此全部未勾选。
> 勾选口径：代码 + 正控/负控测试 + 开关默认值三件齐了才允许勾。

## P0 — 止血（不依赖小模型，是否先发由作者裁：见 design.md §11.1、O-9）

- [ ] P0-a 子会话工具活动桥接为父会话进展信号（写点仍是 `markToolProgress` 单点，加来源标记；负控：子会话零活动时父会话仍按时进入嫌疑）。
- [ ] P0-b `Subagent` 把自身默认授权（15 min）上报为 `currentToolDeadlineMs`，附阈值推导单测（有效阈值 = max(600s, 授权+60s)）。
- [ ] P0-c 被中断那一轮落盘（`interruptedTurn` 记录）+ 恢复提示语如实（删除固定 "interrupted by a crash"，逐字列出已完成调用与在飞调用）。
- [ ] P0-d 熔断改「连续同形重启且无新进展」计数，触顶转人工提醒；`withinTimeRange` 只作日志描述。
- [ ] P0-e（与 P0-a 二选一即可）看门狗对「有活跃子会话」的会话单拍豁免，附 AVOID 双保险测试。
- [ ] P0 验收：用 `D:\stand-data\logs\watchdog\*_events.jsonl` 的 11-28…12-12 段做离线回放，`stuck-fire level=stop` 计数为 0（12-11 00:23 段必为零）。

## P1 — 立约束

- [ ] `KillGate` 契约：`Suspect` / `Action` ADT（9 个动作）/ `Permit`（单次、绑定、60s 失效）/ `request(suspect, ladder)` 四件套。
- [ ] `KillGatePort` 装配面（core 不 import agent，与 `RuleGuardJudge.Face` 同款）；未装配 ⇒ 只触发。
- [ ] 运行时断言：执行前无票 ⇒ dev 抛错 / prod 记 ERROR 并跳过动作（负控测试）。
- [ ] `openspec/kill-gate-primitives.json` 原语清单 + `scripts/check-kill-gate.mjs` 静态门禁 + 接 `run-checks.mjs --profile static`。
- [ ] 门禁负控：故意在 `TaskStuckWatcher` 里直接调 `cancelInflightFor` ⇒ 门禁必须变红。
- [ ] 引擎级约束文档（`openspec/specs/<capability>/spec.md` 落定本文件的 KG-REQ-001/002）。

## P2 — 看门狗接判官（A1/A2/A3）

- [ ] 判官腿 `KillGateJudge`：证据包（design.md §3.1 字段全）+ 严格 JSON 判词 + 越级降级 + 缓存/静默窗/配额。
- [ ] `TaskStuckWatcher` 的分类结果改为 `Suspect`（不再直接进 L1→L4 阶梯）；阶梯本身保留为「可请求动作集」。
- [ ] 子代理轨 raw Stop / hard-cancel / transportAbort / bridge Cancelled 四处改为持票执行。
- [ ] Flow 轨 L2/L3 改为持票执行；L1 退役状态保持。
- [ ] 类③ 环境失效：`failEnvLostNode` 改为持票（判官判「环境已失效」才终态化）或直接转人工（两种口径见 O-5）。
- [ ] 转人工卡接线（复用 `InteractionHub`，`waitKind=kill-gate`），卡面九块内容齐全。
- [ ] 等卡态：不计预算、不进阶梯、看门狗豁免、用户消息可作答（三条接线测试 + 负控）。
- [ ] 父链豁免：子会话等卡期间父会话不产嫌疑（负控：子会话未等卡时父会话照常进入嫌疑）。

## P3 — LoopGuard 全深度 + 失败语义统一

- [ ] 删 `judgeScopeEnabled = judgeEnabled && depth == 0`（`AgentSessionExecution.scala:2258` 及 `:2248`–`:2252` 注释），改为全深度。
- [ ] 四处判定腿失败语义统一到「转人工」：写闸灰区、Bash 警告灰区、`AskBashGuard`、`LoopJudgeLeg`。
- [ ] `AskBashGuard` 灰区失败改出卡（行为变更，需作者确认 O-1 同批）。
- [ ] `escalate_human` 真正出卡（现状只是保留原判，design.md §1.3 结论 1）。
- [ ] Root 结构性动作集（禁 freeze/cancel/restart）实现 + 越级降级留痕。
- [ ] 12-03 事故回放：主会话不冻结仍成立（回归钉），子会话 `depth>0` 走同一链（接线钉）。

## P4 — 表 A 其余

- [ ] A5 重启预算：形态计数熔断 + 触顶转人工（`freezeAndHold` / `failed` 两种现状出口都改）。
- [ ] A6 子代理原语：120s 活性窗保留判据但改持票 Stop；15 min 硬超时改触发（与 10-09 裁定一致）。
- [ ] A7 单轮重试预算触顶：改转人工（或保留 Permanant 失败但落卡；见 O-6）。
- [ ] A8 节点轮次帽：改「暂停该节点 + 出卡」，不自动 failed（见 O-6）。
- [ ] A9/A10/A11/A12：逐项定性写入文档并给出「不改造的理由」（维持类要有反例证据）。

## P5 — 权限卡对齐（D8）

- [ ] D8 核对表逐行复核：写闸、Bash 灰区、`AskBashGuard`、桌面写卡、MCP 卡、`AskHost`/`AskUserQuestion`。
- [ ] 桌面写卡与 MCP 卡评估补小模型预判腿（见 O-7），补「先小模型、失败弹卡」或写明不补的理由。

## P6 — 可观测与验收

- [ ] 事件词表落地：`kill-gate-suspect|verdict|permit|exec|card|judge-failure`（字段见 design.md §13）。
- [ ] 「盲杀为零」日志扫描断言脚本 + CI 接线（无 permit 的执行 ⇒ 非零退出）。
- [ ] 人的点击沉淀为 `decisions.jsonl` 校准集（放行/终止 + 判官原文）。
- [ ] 灰度开关全部落地（design.md §14 表），每个开关一条「关掉恢复旧路径」的回归测试。
- [ ] 离线回放工具（回放判据链，不真调 LLM），验收口径：12-11 段零 stop。

## Verification gates

- [ ] `node scripts/check-sdd.mjs`（文档链完整）
- [ ] `node --test scripts/tests/check-sdd.test.mjs`
- [ ] `node scripts/check-kill-gate.mjs`（新增静态门禁；含负控）
- [ ] `sbt "testOnly <触及的规格>" scalafmtCheckAll`（实施期按批分别跑）
- [ ] `git status` 证明 `src/` 零改动（本方案期）
