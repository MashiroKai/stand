# change-queue-closeout-20261218 — 收口与报警 before / after

## Before

```mermaid
flowchart LR
  A[queued 变更 23 条] --> B[永久挂起<br/>无人收口]
  C[policy missing] --> D[静默退默认<br/>integrationLine=main / 保护清空 / acceptCheck=None]
  E[leaseExpiresAtMs 过期] --> F[无人消费<br/>active 槽位残留]
```

## After

```mermaid
flowchart LR
  A[queued 变更] --> B{reconcileQueuedChanges}
  B -->|源提交祖先目标线或 merge-tree 树相等| C{同分支有更新提交?}
  C -->|是| S1[superseded<br/>SUPERSEDED_BY_NEWER_COMMIT]
  C -->|否| L[landed<br/>记录 manual merge SHA<br/>不伪造 receipt/门检]
  B -->|ahead<=0 无改动批| S2[superseded<br/>NO_COMMITS_AHEAD]
  B -->|超 queueExpiryHours| S3[superseded<br/>QUEUE_EXPIRED]
  B -->|lease 过期| Q[释放槽位<br/>条目保留 pending]
  B -->|repoId/queueKey 别名| N[归一到规范路径 key<br/>幂等]
  M[policy missing] --> W[WARN 写两个路径<br/>+ delivery-config policyFileMissing=true]
```
