# 账号云同步删除事故防护（O1–O6）

## What

- **O1 空库/半库保护**：`collectLocalDelta` 只在本地 secrets 条目数 > 0 且不低于账户已知活跃 secrets 数一半时，才允许推送 secrets 墓碑；否则丢弃本次全部 secrets 墓碑并记 WARN `禁止推送 secrets 墓碑`（pendingDelete 保留）。`AccountCloudSyncService.scala:839-848`。
- **O2 批量删除保护**：单次同步将产生超过 `MaxSecretsTombstonesPerSync = 5` 条 secrets 墓碑时，整次同步拒绝（不推任何条目，state 不改写，`lastError` 记原因），记 WARN + 中文横幅 `账号同步已拒绝：本次同步将删除 N 个密钥（单次上限 5）`。`AccountCloudSyncService.scala:849-854,1544`；`syncNow` 的拒绝分支 `:173-181`。
- **O3 显式删除才产 secrets 墓碑**：`SecretsStore.delete` 成功路径调用 `AccountCloudSyncHooks.notifySecretExplicitlyDeleted`（`SecretsStore.scala:426`；`AccountCloudSyncHooks.scala:17,35,38,68-70`）→ `markExplicitSecretDeleted` 置 `pendingDelete=true`（`AccountCloudSyncService.scala:104-121`）；`collectLocalDelta` 第 5 步对 secrets 只收 `pendingDelete` 条目（`:824-828`），同步推断（本地文件不在）永不生成 secrets 墓碑；本地文件又出现时清 `pendingDelete`（`:772-774`）。
- **O4 隔离实例保护**：新增 `AccountSyncIsolationGuard`（`AccountSyncIsolationGuard.scala`）。判据：隔离标识（非生产 home / 非配置端口 / 非生产 deviceId）∧ 生产凭据（生产设备身份 / 生产登录态指纹交集，只比 SHA-256 指纹不落明文）⇒ 拒绝启用账号同步：构造期记 WARN（`AccountCloudSyncService.scala:75-76`）、`status.enabled=false` 且 `lastError` 记拒绝理由（`:133,139`）、`syncNow` 直接 `Left`（`:151-152`）、`triggerLoginSync`/`triggerBackgroundPush` 短路（`:304-314`）、零 transport 调用。`RefusalCode = isolation_instance_with_production_credentials`。
- **O5 拉取端保护**：远端 secrets 墓碑落地前，若本地文件存在，先复制到 `<dataRoot>/secrets-backup-<yyyyMMdd-HHmmss>/`（目录/文件 0600 限权）再删（`AccountCloudSyncService.scala:421-449` 与 `mergeRemoteSecret` `:475-495`）；备份失败则不删本地文件（fail-closed，`:493-495`）；一轮同步结束若备份过密钥，推中文横幅 `设备 <id8> 删除了 N 个密钥，已备份至 <path>`（`other` 设备显示 `其他设备`，`:398-409`）。
- **O6 登录过期中文提示**：`isLoginExpiredError` 识别 HTTP 401 / `invalid or expired token` / `not logged in`（`:1559`，不误伤业务 403）；`settleFailure` / `writePushFailure` 落 `pausedNotice = "账号同步已暂停：登录过期"` 并只在首次进入过期态时经 WS 帧 `accountSyncNotice` 发中文横幅（`:229-261,264-273`）；同步成功清 `pausedNotice`（`:193,214`）。`/api/account/sync/status` 新增 `pausedNotice` 字段（`AccountCloudSyncRoutes.scala:35`）。
- 前端：`main.js` 监听 `accountSyncNotice` → `addNotification('account-sync', msg.text, { dismissAfter: 0 })` 持久横幅（`src/main/resources/web/js/main.js:4378-4384`）；`AccountCloudSyncRoutes.scala:53-59` 把 noticeSink 接到 `wsHub.broadcast`。
- 协议/状态兼容：state 条目新增 additive `pendingDelete`（缺省 false）、`SyncState` 新增 additive `pausedNotice`（缺省 None）；编码/解码兼容旧档（`AccountCloudSyncService.scala:1588,1601,2113,2134,2170,2179`）。
- Spec：新增 `AccountCloudSyncDeletionGuardSpec` 9 个用例（O1 空库/半库、O2 批量拒绝+横幅、O3 显式删除/推断不产墓碑、O4 信号矩阵+guard 读 home+service 拒绝零 transport、O5 备份+横幅、O6 过期提示只推一次/成功清除/业务 403 不误报、`isLoginExpiredError` 判据）。

## Why

2026-12-18 22:40:21（+08）的隔离实例 `task-5383-5385-mobile-style/data-root`（`--home` 副本 + `--port 6201`）复制了生产 `device.json` / `neblink/` 登录态 / `account-cloud-sync.json`（87 条活跃 secrets）却**没有复制 `secrets/`**。旧客户端在同步拉取后，`collectLocalDelta` 第 5 步把本地不存在的 86 条 secrets 一律推断为「已删除」，以生产 deviceId 推上 95 条墓碑（86 secrets + 5 llm_config + 2 panel + 2 favorites）；服务端无 history 表，墓碑覆盖密文为 null，PC 12-19 13:26 同步后被删光密钥。

根因有三层：①「本地没有 = 用户删除」的推断对 secrets 这类高价值数据没有门槛；② 没有空库/半库、批量删除、显式删除保护；③ 复制生产身份/登录态的隔离实例可以接入账号同步。本批按 O1–O6 补齐这些保护，并把登录过期以中文横幅显式提示用户（而非只在日志里留 `lastError`）。

范围边界：O4 保持「隔离标识 ∧ 生产凭据交集」判据（作者 2026-12-19 15:38 裁定**不扩**）：多租户租户实例（非默认 home + 自己的独立身份登录并同步）必须能继续同步；O4 命中的是「复制了生产身份/登录态的副本」这一事故形态。服务端、同步协议、服务端 LWW 语义均不改。

## Impact

- **secrets 删除语义**：同步不再把「本地文件缺失」当删除；只有用户显式删除（`SecretsStore.delete`）过的密钥、且单次 ≤5 条、且本地不是空库/半库，才会产生 secrets 墓碑。超过 5 条整次同步被拒绝（其它族也不推，用户需分多次删或先排查）。
- **隔离实例**：复制生产 home/凭据（同 deviceId 或凭据指纹有交集）的隔离实例（如 `--home` 副本 + `--port 6201`）启动即拒绝启用账号同步：`status.enabled=false`、`syncNow` 返回 400（`error=sync_failed`，message 带 `isolation_instance_with_production_credentials`）、后台登录/写钩子触发全部短路、零 pull/push。独立身份/独立登录的租户实例（如 V7EUCHT `stand-mt\v7eucht`）不受影响，仍正常同步。
- **拉取端**：远端 secrets 墓碑仍会生效，但删前必有 `<dataRoot>/secrets-backup-<ts>/` 备份与中文横幅；备份失败则保留本地文件并下轮重试。
- **界面**：新增三类持久中文通知（`accountSyncNotice`）：`账号同步已暂停：登录过期`、`账号同步已拒绝：本次同步将删除 N 个密钥（单次上限 5）`、`设备 X 删除了 N 个密钥，已备份至 …`；不影响现有通知/WS 协议。
- **登录过期**：401 / `Invalid or expired token` / `Not logged in` 时 `status.pausedNotice` 非空，横幅只推一次（重试梯不刷屏）；同步成功后自动清除；业务 403 不误报。
- **兼容**：旧 state JSON 无 `pendingDelete`/`pausedNotice` 字段按缺省 false/None 读取；写入为 additive 字段，旧客户端可忽略。正常同步（无 secrets 删除、无墓碑）行为不变。
- **已知边界**：O4 不阻止「独立身份登录的租户实例」；该形态按普通已登录实例管理。无独立「关闭账号同步」配置键。
