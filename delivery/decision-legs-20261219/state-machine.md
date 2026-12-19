# 状态机对比（Before / After）

## Before

```mermaid
stateDiagram-v2
    [*] --> RequireCard: 非根会话结构化写 AGENTS.md / Soul.md
    RequireCard --> HumanCard: 一律出卡（无判定腿）
    HumanCard --> Approved: 作者点批准
    HumanCard --> Denied: 作者点拒绝 / 超时
    Approved --> Done: 执行本次写入
    Denied --> Done: 拒绝
    Done --> RequireCard: 同文件下一次写入（再出一张卡）
    RequireCard --> HumanCard: 判定腿模型失败（无失败卡提示）
    state KillGate {
        [*] --> JudgeCall: 卡死判定调用 small-llm
        JudgeCall --> Escalated: escalate_human / empty reply / 超时
        Escalated --> NoCard: 卡面空 / hub 无可达 root（零日志静默）
        Escalated --> Card: 卡面返回 cardId（未校验是否真挂出）
    }
    state PendingBoot {
        [*] --> Replay: 历史 pending 重放（来源会话已不在也重放）
    }
```

- Before：结构化 Edit/Write 受保护文件一律出硬卡、同文件每次一张；KillGate escalate 之后若卡面返回空或 hub 无可达
  root 则零日志静默；历史 pending 提问只按 requesterGone（仅 delegate）分流，非 delegate 来源已不在仍被重放。

## After

```mermaid
stateDiagram-v2
    [*] --> Evaluate: 非根会话结构化写受保护文件
    Evaluate --> RedLine: Soul/User/Memory/Custom/根会话/Bash
    RedLine --> HumanCard: 硬卡（不进判定腿）
    Evaluate --> AgentsWrite: AGENTS.md 结构化写入
    AgentsWrite --> JudgeCall
    JudgeCall --> ShadowRecord: 模式 = shadow（缺省）
    ShadowRecord --> HumanCard: 记 would=allow/block（JSONL+审计）后仍出卡
    JudgeCall --> EnforceAllow: 模式 = enforce 且 allow
    EnforceAllow --> AutoAllowed: 放行 + [write-gate-judge] 审计
    JudgeCall --> EnforceCard: enforce 且 deny/unavailable
    EnforceCard --> HumanCard: 出卡（fail-closed）
    JudgeCall --> FailureCard: 模型失败（空回文/超时/HTTP 错误）
    FailureCard --> HumanCard: llmFailure decision 卡（model_failure）+ 仍出卡
    HumanCard --> MergeGrant: 同任务同文件批准
    MergeGrant --> AutoAllowed: 后续同任务同文件写入自动放行
    HumanCard --> ModelSwitch: 换模型（small-llm）/ 重试 / 人工处理后继续
    ModelSwitch --> FailureCardCleared: llmFailureRecovered
    state KillGate {
        [*] --> JudgeCall2: 卡死判定调用 small-llm
        JudgeCall2 --> Escalated2: escalate_human / 模型失败
        Escalated2 --> Card2: hub ack=true → cardId + raised 日志
        Escalated2 --> MissingLog: ack=false / hub 未装配 → ERROR missing 日志
        JudgeCall2 --> FailureCard2: 模型失败 → llmFailure(model_failure) 卡
    }
    state PendingBoot2 {
        [*] --> Classify: bootReconcile
        Classify --> LiveGuard: isPendingLive=true / 探测异常
        LiveGuard --> Retained: 保留、不清理、不重放
        Classify --> StaleCheck: staleSession / requesterGone
        StaleCheck --> ExpiredCleanup: 来源会话不在 → 清账 + 丢弃清单日志
        StaleCheck --> Rehang: 来源存活 → 重挂
    }
```

- After：AGENTS.md 结构化写入按模式三分（off / shadow 缺省 / enforce）；模型失败与「判定要求转人工」是两种原因各
  自出卡且同卡面可辨；KillGate escalate 要么 `kill-gate-card-raised` 要么 `kill-gate-card-missing`；历史 pending
  在 `isPendingLive` 护栏保护下过期清理并留清单日志；同任务同文件批准后自动放行。
