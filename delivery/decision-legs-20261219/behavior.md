# 行为对比（Before / After）

## Before

```mermaid
sequenceDiagram
    participant A as 非根 Agent（Edit）
    participant EX as AgentSessionExecution
    participant H as InteractionHub / 前端
    participant KG as KillGate（卡死判定）
    participant L as PendingAskLedger

    A->>EX: Edit 同文件（第 1..4 次）
    EX->>H: 每次一张 Permission 卡（合并度 = 0）
    H-->>A: 批准一次 → 只放行本次
    A->>EX: 再次 Edit 同文件
    EX->>H: 又一张卡
    KG->>KG: small-llm 空回文 / 超时 → escalate_human
    KG->>H: 卡面返回空 / hub 无可达 root → 无日志、无卡
    H-->>KG: 无人看见（静默黑洞）
    L->>H: boot 重放 25 条历史 pending（来源会话已不在）
```

- Before：同文件多次写入逐张出卡；KillGate 判定失败转人工后可能没有任何卡也没有失败日志；判定腿模型失败没有
  delegate 同款失败卡；历史 pending 提问（来源会话已不在）重连即重放。

## After

```mermaid
sequenceDiagram
    participant A as 非根 Agent（Edit）
    participant EX as AgentSessionExecution
    participant RG as RuleJudgeLeg（small-llm）
    participant H as InteractionHub / 前端
    participant KG as KillGate（卡死判定）
    participant L as PendingAskLedger

    A->>EX: Edit AGENTS.md（结构化）
    EX->>RG: reviewDetailed（仅 AGENTS.md 结构化写入；红线不进）
    alt shadow（缺省）
        RG-->>EX: allow / deny / unavailable
        EX->>EX: 记 write-gate-shadow.jsonl（would=allow/block）+ 审计
        EX->>H: 仍出 Permission 卡
    else enforce 且 allow
        RG-->>EX: allow
        EX->>EX: [write-gate-judge] waived → Allow
    else 模型失败（空回文 / 超时 / HTTP 错误）
        RG-->>EX: Unavailable + LegFailureInfo
        EX->>H: llmFailure decision 卡（model_failure：腿/模型/摘要/耗时）+ 仍出卡
    end
    H-->>EX: 作者批准（同任务同文件）
    EX->>EX: WriteCardMerge.grant（卡面带 mergeScope 范围文案）
    A->>EX: 同任务同文件再次 Edit
    EX->>EX: [write-card-merge] waived → Allow（零新卡）
    KG->>KG: small-llm 失败 / escalate_human
    KG->>H: RequestAck（有界 3s 等 hub 渲染回执）
    alt ack=true
        H-->>KG: 卡已送出 → cardId + kill-gate-card-raised 日志
    else ack=false / hub 未装配
        KG->>KG: kill-gate-card-missing ERROR 日志（显式失败行）
    end
    KG->>H: 模型失败另发 llmFailure 卡（reasonKind=model_failure）
    H-->>KG: 作者点「重试」/「人工处理后继续」/「换模型」
    L->>L: bootReconcile：isPendingLive 护栏 → staleSession 命中 → 清账 + 丢弃清单日志
```

- After：卡面三动作（换模型写 small-llm / 重试 / 人工处理后继续），重试与确认走后端 `llmFailureAction` 收卡并回发
  `llmFailureRecovered`；同轮同腿失败合并一张卡（`occurrences` 递增）；KillGate 转人工必有卡或显式失败日志；
  历史 pending 过期清理留逐条清单日志，正在等待的保守保留。
