# change-queue-closeout-20261218 — 批次/队列状态机 before / after

## Before

```mermaid
stateDiagram-v2
  [*] --> queued: submit
  queued --> landed: landCandidate / reconcilePendingIntents
  queued --> cancelled: cancelChange
  queued --> blocked: land guard
  queued --> needs_revision: drift / gate
  queued --> ready: approveCandidate
  note right of queued
    23 条旧绑定 queued 永久挂起：
    无 superseded 落盘路径，
    租约过期无人消费
  end note
  superseded --> [*]: 枚举存在但无写入
```

## After

```mermaid
stateDiagram-v2
  [*] --> queued: submit（repoId 归一为规范路径 key）
  queued --> landed: 对账观测已合入（祖先或 merge-tree 树相等，最新头）
  queued --> superseded: 同分支更新提交取代 / ahead<=0 无改动 / 超 queueExpiryHours
  queued --> queued: 过期租约释放槽位（条目保留 pending）
  queued --> landing: 合并驱动
  queued --> cancelled: cancelChange
  landed --> landed: 记录 manual merge SHA 证据（不伪造 receipt/门检）
  superseded --> [*]: 可见终态，不挂排队
  note right of superseded
    superseded 终态吸收：
    - SUPERSEDED_BY_NEWER_COMMIT
    - NO_COMMITS_AHEAD
    - QUEUE_EXPIRED
  end note
```
