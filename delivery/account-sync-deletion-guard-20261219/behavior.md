# 行为：一次账号同步在删除保护下的路径

## Before

旧码 `syncNow`：`syncPull` → `applyPulledItems`（远端 secrets 墓碑直接 `deleteLocalSecret`，无备份）→ `collectLocalDelta`（本地缺失的 state-active secrets 一律推断为墓碑并上行，无数量/空库/显式删除门槛）→ 无本地条目时只写 `lastSyncAt/lastError`。隔离实例只要 `transportProvider` 有值就能同步；登录过期只落 `lastError` 字符串，界面无提示。

```mermaid
flowchart LR
  A["triggerLoginSync / triggerBackgroundPush / POST sync/now"] --> P["syncPull"]
  P -->|"Right"| M["applyPulledItems：远端 secrets 墓碑 → 直接删本地（无备份）"]
  P -->|"Left(err)"| F["settleFailure：写 lastError + 重试梯（界面无提示）"]
  M --> C["collectLocalDelta：本地缺失的 active secrets → 推断墓碑并推（无门槛）"]
  C --> U["syncPush（任意条数墓碑）"]
  U --> S["写 lastSyncAt / lastError=null"]
```

## After

`syncNow` 在入口先看隔离拒绝；拉取后的远端 secrets 墓碑先备份再删（失败不删）；收集侧 secrets 墓碑只来自显式删除（`pendingDelete`），并受 O1 空库/半库丢弃与 O2 批量上限拒绝；任何失败/拒绝都有中文横幅（`accountSyncNotice` WS 帧 → 持久通知）与 WARN 日志。同步成功清 `pausedNotice` 与失败重试梯。

```mermaid
flowchart TB
  T["triggerLoginSync / triggerBackgroundPush / POST /api/account/sync/now"] --> G{"O4 隔离拒绝?"}
  G -->|"是"| X["Left(refusal) · status.enabled=false · 零 transport · 启动 WARN"]
  G -->|"否"| P["syncPull（GET /api/v1/account/sync?mode=managed）"]
  P -->|"Left(err)"| F["settleFailure：lastError；登录过期→pausedNotice+横幅（首次）；排重试梯"]
  P -->|"Right(pulled)"| M["applyPulledItems"]
  M --> B{"远端 secrets deleted=true 且本地文件在?"}
  B -->|"是"| BK["备份到 dataRoot/secrets-backup-ts/（0600）"]
  BK -->|"备份 OK"| D["deleteLocalSecret + state deleted=true"]
  BK -->|"备份失败"| K["保留本地文件（fail-closed）+ WARN"]
  B -->|"否"| K2["按原 LWW 合并（active → writeLocalSecret）"]
  D --> N["若本批备份过密钥 → 横幅：设备 X 删除了 N 个密钥，已备份至 …"]
  K --> N
  K2 --> N
  N --> C["collectLocalDelta"]
  C --> E{"secrets 待推墓碑（仅 pendingDelete）?"}
  E -->|"O1 空库/半库"| W["丢弃墓碑 + WARN 禁止推送 secrets 墓碑（pendingDelete 保留）"]
  E -->|"O2 >5 条"| R["整次拒绝：不推任何条目 · lastError=原因 · 横幅（单次上限 5）"]
  E -->|"≤5 条且非空库/半库"| OK["推 secrets 墓碑 + 其它族增量"]
  E -->|"无"| OK2["仅推其它族增量（或空）"]
  W --> Z["无 push 项 → 写 lastSyncAt / lastError=null / 清 pausedNotice；有项 → syncPush"]
  OK --> Z
  OK2 --> Z
  Z -->|"push Left(err)"| F2["writePushFailure：保持待推送 state(stAfterPull) + lastError；登录过期→横幅"]
  Z -->|"push OK / 空"| S["写 lastSyncAt/lastError=null/清 pausedNotice · clearRetry"]
```

| 行为 | 触发 | 读数（验收） |
|---|---|---|
| 隔离拒绝 | `--home` 副本 + 生产 device/neblink + 非配置端口（如 6201） | `AccountCloudSyncDeletionGuardSpec` O4：`status.enabled=false`、`lastError` 含 `isolation_instance_with_production_credentials`、`syncNow=Left`、transport 调用数 0 |
| 空库不推墓碑 | state 活跃但 `secrets/` 空 | O1 用例：无 secrets 墓碑、日志含 `禁止推送 secrets 墓碑` |
| 半库不推墓碑 | 本地 secrets < 已知活跃一半 | O1 用例通过 |
| 批量删除拒绝 | 一次 >5 条 `pendingDelete` | O2 用例：`syncNow=Left`、无任何 push 项、横幅 `账号同步已拒绝：本次同步将删除 6 个密钥（单次上限 5）` |
| 只有显式删除产墓碑 | 同步推断（删本地文件不走 `SecretsStore.delete`）vs `SecretsStore.delete` | O3 用例：仅后者产生 1 条墓碑 |
| 拉取先备份再删 | 远端 secrets 墓碑 + 本地文件存在 | O5 用例：生成 `secrets-backup-*` 目录、文件 0600、本地文件删除、横幅 `设备 … 删除了 N 个密钥，已备份至 …` |
| 备份失败不删 | 无法写备份目录 | `backupLocalSecretBeforeDelete` 返回 false → 保留本地文件与 state（fail-closed） |
| 登录过期提示 | 401 / `Invalid or expired token` / `Not logged in` | O6 用例：`pausedNotice="账号同步已暂停：登录过期"`、横幅只发一次、成功清除、业务 403 不误报 |
| 通知出口 | 任何 notice | WS 帧 `{type:"accountSyncNotice", code, level, text, timestamp}` → `main.js` `addNotification('account-sync', msg.text, {dismissAfter:0})` |

## 不改动的边界

- 服务端与 `CloudSyncTransport` 协议、LWW 排序（`(updatedAt, deviceId, idem)`）不变；墓碑仍是 `deleted=true, payload=None`。
- 面板/LLM 配置/收藏的删除推断语义不变（仅 secrets 族加显式删除与阈值保护）。
- 隔离防呆**不**阻止独立身份/独立登录的租户实例（多租户设计；O4 判据定为不扩）。
- 不新增账号同步开关配置键；no-login 状态下仍由既有登录/transport 条件决定是否同步。
