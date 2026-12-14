# behavior — 交付配置面板（project-delivery-config-20261214）

## behavior mermaid

保存主链路（前端 → REST → Store → Notify）：

```mermaid
sequenceDiagram
  participant P as 交付配置面板
  participant N as nodeData.putDeliveryConfig
  participant R as ProjectsRoutes PUT
  participant S as DeliveryConfigStore
  participant F as branch-policy.json
  participant Nt as DeliveryNotify（异步 fiber）

  P->>N: PUT {expectedVersion, mode, developmentLine, integrationLine, acceptCheck}
  N->>R: POST 语义（Bearer auth）
  R->>S: write(ws, expectedVersion, patch)
  S->>F: read 当前配置
  alt expectedVersion 不匹配
    S-->>R: Left（配置刚被其他人更新过，请刷新…）
    R-->>N: 409 {error: 人话}
    N-->>P: Error（无 HTTP 码）
    P->>P: 拒绝框「保存被拒绝」+「配置没改，还是 X」
  else A→B 且目标线/基线/门禁缺一
    S-->>R: Left（三句人话之一）
    R-->>N: 409 {error}
    N-->>P: 拒绝框「切换被拒绝：A → B」+「配置没改，还是 A」
  else 校验全过
    S->>F: version+1 原子落盘（未知字段保全）
    S-->>R: Right(新配置)
    R->>Nt: notifyConfigSaved(...).start（不拖响应）
    R-->>N: 200 {saved:true, config}
    N-->>P: 成功重渲（服务端真相回填草稿）
    Nt->>Nt: botsForProject 命中→逐个 HandoffToBotPort 投递<br/>0 命中→升级 Nebula 根会话；全败→logger.warn
  end
```

通知护栏（⑤ 裁定：摘要去重 + 在飞单飞）：

```mermaid
flowchart TD
  A[notifyConfigSaved] --> B{digest 同上次?}
  B -- 是 --> S1[Suppressed：配置未变化，不重复推送]
  B -- 否 --> C{同项目在飞?}
  C -- 是 --> S2[Suppressed：上一次推送还在投递]
  C -- 否 --> D{botsForProject 命中?}
  D -- 命中 --> E[逐个 deliver → 全败=Failed / 有活=Delivered]
  D -- 0 命中 --> F{Nebula 根会话?}
  F -- 有 --> G[Escalated(rootSid)]
  F -- 无 --> H[Failed：显式失败，绝不静默丢]
```

## before

- 配置只读：面板策略条为展开式灰字说明（口径文案），无保存动作；
  `branch-policy.json` 无面板写路径；A/B 模式概念未落地（P0 在另一分支）。
- 队列行为：changeQueuePanel 的队列 / 筛选 / 预演 stepper 依赖
  `fetchProjectChanges + fetchProjectCleanupPlan` 双端点；本批后队列面整体退役。

## after

- **保存**：面板四项可写（mode / developmentLine / integrationLine / acceptCheck），
  PUT 带 expectedVersion；成功 = 服务端配置回填草稿（输入框即时回读真实落盘值）；
  被拒 = 人话拒绝框（无码），草稿保留可改后重存。
- **门禁可填**：acceptCheck 单行命令字符串，留空 = 未配置（落盘时键被移除）；
  建议值方案另见金库建议单（不替作者写配置）。
- **数字真实**：GET 返回 `numbers = {branches: GitWorktrees.branchTips().size,
  worktrees: worktreeList().size, readAt}`——每次打开 / 刷新实读。
- **互斥槽位**：git 证据视图打开时配置面板隐藏（CSS 单点），返回键收场；
  `renderCandidateEvidenceCards` 行为逐字保持（`tests/delivery-config-panel.test.mjs`
  用例 4：真实 chg-adc0a30b 渲染 + 返回键）。
- **回归面**：`tests/delivery-config-panel.test.mjs` 4 用例（骨架 / 切换+409 人话 /
  保存落盘+CAS / git 证据视图挂载与收场）全绿；Scala 侧 3 spec 12 用例全绿。
