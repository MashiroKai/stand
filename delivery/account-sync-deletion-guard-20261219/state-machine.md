# 状态机：secrets 条目的删除判定与同步服务可用态

## Before

旧码中 secrets 条目只有一个「local active / deleted」二态：只要本地 `secrets/` 里找不到某个 state 中 `deleted=false` 的条目，`collectLocalDelta` 第 5 步（基线 `AccountCloudSyncService.scala:655`）就无条件推断为删除并生成墓碑；没有显式删除信号，没有空库/半库门槛，没有批量上限；拉取侧收到远端墓碑直接 `deleteLocalSecret`（`:323-325`），无备份。隔离实例只要拿着生产 deviceId/登录态就能接入同步。

```mermaid
stateDiagram-v2
  [*] --> Active: 本地有文件 / state deleted=false
  Active --> Tombstone: 本地文件不在（同步推断，无条件）
  Active --> Active: 本地文件内容变化 → active upsert
  Tombstone --> Tombstone: 推送 deleted=true
  Tombstone --> LocalDeleted: 拉取远端 deleted=true → 直接删本地文件（无备份）
  LocalDeleted --> Active: 本地文件重新出现 → active upsert（ts=max(now, prev+1)）
  Active --> Disabled: —（旧码无隔离拒绝态，enabled 恒 true）
```

## After

secrets 条目引入 `pendingDelete`（显式删除待推标记）与拉取端备份跟踪；同步服务新增隔离拒绝态（`status.enabled=false`）。任何 secrets 墓碑都只能由「用户显式删除 → `pendingDelete=true` → 同步」链路产生，并受 O1（空库/半库丢弃）与 O2（>5 条整次拒绝）约束。拉取端远端墓碑先备份再删，失败不删。

```mermaid
stateDiagram-v2
  [*] --> Active: 本地文件存在 / state deleted=false, pendingDelete=false
  Active --> PendingDelete: SecretsStore.delete 成功 → notifySecretExplicitlyDeleted → pendingDelete=true
  PendingDelete --> Active: 本地文件重新出现 → collect 清 pendingDelete
  PendingDelete --> TombstonePushed: 同步收集（本地非空库/非半库 且 本批 ≤5 条）→ 推 deleted=true，pendingDelete=false
  PendingDelete --> PendingDelete: O1 空库/半库 → 丢弃墓碑 + WARN（pendingDelete 保留）
  PendingDelete --> Refused: O2 >5 条 → 整次同步拒绝（LocalDelta.items=Nil，lastError=原因）+横幅
  Refused --> PendingDelete: 用户/状态变化后再次触发同步重新评估
  Active --> Active: 内容变化 → active upsert（pendingDelete=false）
  Active --> RemoteDeleted: pull 收到远端 secrets deleted=true（LWW 胜出）
  RemoteDeleted --> BackupAndDelete: 本地文件存在 → 复制到 secrets-backup-<ts>/（0600）→ deleteLocalSecret → state deleted=true + 横幅
  RemoteDeleted --> Active: 备份失败 → 保留本地文件与 state（fail-closed）
  RemoteDeleted --> Active: 本地文件本就不存在 → 直接记 deleted=true
  TombstonePushed --> Active: 本地文件重新出现（晚于墓碑）→ active upsert
  Active --> SyncDisabled: 构造期隔离∧生产凭据命中 → status.enabled=false, syncNow=Left, 零 transport
```

| 转移 | 判据（代码） | 本机/云端可见后果 |
|---|---|---|
| Active → PendingDelete | `SecretsStore.delete` 成功 → hooks → `markExplicitSecretDeleted`（`AccountCloudSyncService.scala:104-121`、`SecretsStore.scala:426`） | state 条目 `pendingDelete=true`；尚未推墓碑 |
| PendingDelete → Active | 本地同键文件存在（`:772-774`） | 清 `pendingDelete`，不推墓碑 |
| PendingDelete → TombstonePushed | 本地 secrets 数 ≥1 且 ≥已知活跃一半（O1，`:839-848`）且本批 ≤5（O2，`:849-854`） | 推 `deleted=true` 墓碑并置 `deleted=true, pendingDelete=false`（`:855-871`） |
| Active →（推断墓碑） | 不存在：旧码同步推断路径对 secrets 已停用（`:824-828` 只收 `pendingDelete`） | 空库/缺文件不再产生 secrets 墓碑 |
| O1 丢弃 | `localSecretCount==0` 或 `local*2 < knownActive`（`:840-848`） | WARN `禁止推送 secrets 墓碑`，墓碑丢弃，`pendingDelete` 保留 |
| O2 拒绝 | `pendingSecretTombstones.size > 5`（`:849-854`） | 返回 `LocalDelta(Nil, state, Some(text))`；整次同步不推任何条目；`lastError` 记原因；横幅 `账号同步已拒绝：…` |
| RemoteDeleted → BackupAndDelete | 远端 `deleted=true` 且 LWW 胜出，本地文件存在（`:475-495`） | 先复制到 `<dataRoot>/secrets-backup-<ts>/`，再删本地；state `deleted=true`；横幅 `设备 X 删除了 N 个密钥，已备份至 …`（`:398-409`） |
| RemoteDeleted → Active | 备份失败（`:446-449,493-495`） | 本地文件保留、state 不改写，WARN，下次同步重试 |
| 任意 → SyncDisabled | `AccountSyncIsolationGuard.refusal`（隔离标识 ∧ 生产凭据，`AccountSyncIsolationGuard.scala:74-91`） | `status.enabled=false`、`lastError` 含 `isolation_instance_with_production_credentials`、`syncNow` Left、登录/写钩子短路、零 transport |
| 登录过期（错误态） | `settleFailure`/`writePushFailure` 且 `isLoginExpiredError`（`:229-261`） | `pausedNotice="账号同步已暂停：登录过期"`；首次推横幅；下次成功清 `pausedNotice`（`:193,214`） |
