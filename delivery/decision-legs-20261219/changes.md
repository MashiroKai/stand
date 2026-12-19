# 变更说明：权限卡 / 人工判定卡频发修复批（A–F）

## What

依据台账 #5508 只读诊断（R1–R8）与作者 2026-12-19 裁定，本批交付六项行为修复：

- **A/E · AGENTS.md 写入判定腿（影子模式缺省）**：非根会话对任意层 `AGENTS.md` 的**结构化 Write/Edit** 接入既有
  `RuleJudgeLeg` 判定腿；新增 `supervision.ruleGuard.writeGateJudgeMode = off | shadow | enforce`（缺省 `shadow`）。
  影子模式照常调判定腿并记录「若生效会放行 / 拦截」（`<dataRoot>/events/write-gate-shadow.jsonl` + `stand.audit`
  审计行 `[write-gate-judge:shadow]`），但**仍然出卡**；`enforce` 模式仅 `allow` 放行、`deny`/`unavailable` 一律出卡
  （fail-closed）。红线（`Soul.md` / `User.md` / `Memory.md` / 自定义权威文件 / 根会话 / Bash 形态）不接判定腿，
  保持硬卡。**影子模式需换包重启后生效**（`SharedResources` 构造期读配置一次）。
- **B/R4 · KillGate escalate 不再静默**：`InteractionHub` 增加渲染回执（`RequestAck` + 有界 3s ack）；
  `KillGateCardFace` 确认 hub 真正把卡送出后才返回 cardId，否则关槽并返回空；`KillGate.escalate` 在
  「卡面未装配 / 卡面返回空 / 渲染失败」三条路径一律落 `kill-gate-card-missing` ERROR 行（含 suspect/session/root/
  cause/pausedFreed），成功挂卡落 `kill-gate-card-raised` INFO 行。
- **C/R5 · 历史 pending 提问过期与不重放**：`PendingAskLedger.bootReconcile` 新增 `staleSession` 判据与
  `isPendingLive` 误清护栏。来源会话已不在（非 delegate：统一注册表查无此会话或非等待态；delegate：既有任务行终态）
  的 pending AskUser 一次性过期清理（关卡帧 + 回执行 + 待办销账 + 逐条**被丢弃条目清单日志**），不再重放；
  正在被等待的（`isPendingLive = true` 或探测异常）保守保留、不清不重放；DB 面（D-8 重水合腿）同口径。
- **D/R3 · 同任务同文件写入合并一张卡**：新增 `WriteCardMerge`（键 = `task:<taskId>|规范化路径`，无 taskId 回退
  `session:<sessionId>|规范化路径`）。结构化 Write/Edit 卡片批准后登记任务内许可，同任务对同一文件的后续写入
  自动 `Allow` + `[write-card-merge]` 审计行；卡面（`mergeScope` + askReason 范围文案）写明「一次批准覆盖本任务内
  对该文件的后续写入」。不同文件 / 不同任务 / Bash 形态不合并。
- **F · 判定腿 LLM 调用失败出人工卡（不加兜底候选）**：`KillGate`/`LoopJudgeLeg`/`RuleJudgeLeg`/AGENTS.md 写入判定
  四腿的模型调用失败（空回文 / 超时 / HTTP 错误 / 回文不可解析）复用 delegate 同款 `llmFailure` 帧与前端卡面
  （`LlmFailureCard.recordDecisionLegFailure`）：卡面写明判定腿、模型、失败原因（`model_failure` vs
  `judge_escalation`）、错误原文摘要、耗时；同轮同腿重复失败合并一张卡（`occurrences` 递增）；动作为「换模型
  （写 small-llm 槽）」「重试」「人工处理后继续」（WS `llmFailureAction` 收卡并回发 `llmFailureRecovered`）。
- **G/R6 · 判定腿统一健康闸/熔断**：本批未做，列为后续项（见 Impact）。

## Why

今日 58 张人工卡 = 52 张 AskUser（业务询问，设计上就该问人）+ 6 张 Permission（全是 `Soul.md` /
`bots/bot-default/Soul.md` 同一文件多次 Edit）。同时 `KillGate` 当日 4 次 `escalate_human(empty reply)` + 1 次 10s
超时全部转人工且无卡可看（R4 静默黑洞）；`pending-asks.json` 残留 25 条历史未答 AskUser 重连即重放，制造「卡一直挂
着」的观感。本批解决的是「卡数」「转人工却没人看见」「模型失败无提示」三类问题，而不是「要不要问」：

- 判定腿失败必须让人看见（F）：不引入兜底候选，失败即出卡交人工换模型/重试/确认；
- 转人工必须有卡或显式失败日志（B）：消除静默黑洞；
- 同文件多次写入合并（D）：6 张 Permission 卡按文件合到 2 张；
- 历史 pending 清理（C）：过期且不重放，清理留清单可审计；
- AGENTS.md 写入先影子对照（E）：判定结果 vs 作者实际批准可统计，再切 fail-closed。

## Impact

- **验收对照**：今日 58 张卡在新逻辑下逐类计数见
  `.stand/tmp/decision-legs-20261219/evidence/perm-card-comparison.md`（AskUser 52→52；Soul/User Permission 6→2；
  KillGate 模型失败/转人工由无卡→有卡）。
- **影子模式生效条件**：`shadow` 为缺省；需换包重启后生效。对照统计落 `<dataRoot>/events/write-gate-shadow.jsonl`
  （`phase=verdict` / `phase=outcome` 两行按 key 连接；`WriteGateShadow.summarize` 产出 wouldAllow / wouldBlock /
  agree / wouldReleaseButDenied / wouldBlockButApproved 计数）。切换 `enforce` 仅需改配置重启。
- **F 动作语义**：`retry` 清该腿失败卡 + 清 KillGate 该段去重账本（下次命中重新调判官）；`ack` 清卡 + 审计。
  「换模型」写 `small-llm` 槽位（判定腿唯一模型槽）。
- **回归**：R4 日志与心跳、pending 清理清单日志、影子/合并/失败卡均有单测覆盖（定向 `testOnly` 读数见交付记录）。
- **未覆盖 / 后续**：G/R6（三条判定腿统一健康闸 / 熔断）未做；AskUser 52 张压降（诊断 R7）未做；本批未 push、
  未合并主检出，保留 worktree 等全量门。
