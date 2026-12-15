# Account Managed LLM & Secret Sync

## Purpose

Provide passwordless, automatic silent account-level synchronization of `llm.providers` and `secrets/` across devices using server-managed encryption at rest (`mode: "managed"`) with strict per-device secret scope isolation.

## Requirements

### Requirement: [E2EE-REQ-001] Passwordless managed account sync for LLM config and secrets

System SHALL automatically synchronize `llm.providers` (`llm_config`) and `secrets/` (`secrets`) across devices using `mode: "managed"` over `/api/v1/account/sync` with existing Bearer session auth and zero master password. Client SHALL auto pull-and-merge on login, debounce-push local changes without sync UI, and rely on server-side static AES-GCM encryption at rest without logging plaintext payloads.

#### Scenario: [E2EE-SCN-001] Managed mode protocol roundtrip and silent two-device sync
GIVEN two devices A and B authenticated under the same account without a sync master password WHEN device A saves `llm.providers` and an account-scoped secret and device B triggers login sync THEN `CloudSyncCodec` encodes `mode="managed"` payloads to `/api/v1/account/sync` and device B receives the provider config and account-scoped secret silently.

#### Scenario: [E2EE-SCN-003] Debounced background push without echo
GIVEN rapid consecutive local secret writes on device A WHEN `AccountCloudSyncService` schedules background push with debounce THEN burst writes coalesce into a single remote `syncPush` without echo pushes during pull writes.

#### Scenario: [E2EE-SCN-004] Deterministic LWW conflict resolution with bounded history
GIVEN a local item and a remote item with an older rank (`updatedAt`, `deviceId`, `idem`) WHEN `syncNow` merges the pulled item THEN the deterministic winner is preserved and the losing version is recorded in entry `history` capped at 8.

### Requirement: [E2EE-REQ-002] Secret device scope isolation and backward compatibility

Secrets metadata SHALL carry `scope` (`"account"` or `"device"`), `deviceId`, and `deviceName`, with legacy `secrets-meta.json` entries without `scope` defaulting to `"account"`. Pull and tombstone collection MUST apply only `account` entries and `device` entries matching the local `deviceId`, never overwriting or deleting another device's device-scoped secrets.

#### Scenario: [E2EE-SCN-002] Cross-device secret scope isolation
GIVEN device A creates a device-scoped secret and an account-scoped secret WHEN both devices sync via `/api/v1/account/sync` THEN device B receives the account-scoped secret and MUST NOT materialize device A's device-scoped secret, and vice versa.

#### Scenario: [E2EE-SCN-005] Legacy secrets-meta backward compatibility and scope metadata roundtrip
GIVEN a v2 `secrets-meta.json` entry omitting `scope` and a secret updated via `setMetadata` with `scope="device"` WHEN `SecretsCatalog` loads and `SecretsStore` lists entries THEN the legacy entry defaults to `scope="account"` with `deviceId=None` and the device-scoped entry preserves its `deviceId` and `deviceName`.

### Requirement: [E2EE-REQ-003] Document favorites ride the same account sync channel

文档收藏（`<dataRoot>/canvas-favorites.json`，即前端 `/api/canvas-favorites` 读的那一份）SHALL 作为 `favorites` 族并入**同一条**托管同步通道：同一 `CloudSyncTransport`、同一登录触发与防抖推送、同一 LWW（`updatedAt` → `deviceId` → `idem`）与墓碑规则，拉取后**物化回本机收藏档**（作者 2026-12-14 裁定「并入同一套云同步」）。

- 条目键：`favorites:account:<归一键>` / `favorites:device:<deviceId>:<归一键>`；归一键 = `CanvasFavoritesRoutes.canonicalFavKey`（与单机档 path 归一同源，禁第二套归一）。
- 设备作用域隔离：路径落在**本机专属根**（数据根 / 机器根 / 用户主目录 / 系统临时目录）之下 ⇒ `device` 作用域，绝不串到别的设备（那些路径在别处不是同一个文件）；其余绝对路径 ⇒ `account` 作用域跨设备。
- 删除即墓碑并参与 LWW：A 机删除后 B 机物化档同步删除，且 B 机不得再推回来（不复活）。
- 不新增同步界面、前端零改动（沿用作者 2026-12-10 裁定）；默认模型选择与思考档不纳入（作者 2026-12-14 裁定「暂不」）。

#### Scenario: [E2EE-SCN-006] Favorites cross devices on the account scope only
GIVEN device A has an account-scope favorite and a device-local favorite WHEN A syncs and B pulls THEN B's materialized `canvas-favorites.json` contains the account-scope entry and MUST NOT contain the device-local one.

#### Scenario: [E2EE-SCN-007] Favorites delete propagates as a tombstone
GIVEN the same favorite exists on A and B WHEN A removes it and both sides sync THEN B's materialized favorites no longer contain it and a subsequent B push MUST NOT resurrect it.

### Requirement: [E2EE-REQ-004] Sync failures surface the server reason and retry at low frequency

非 2xx 的 `syncPull` / `syncPush` SHALL 把服务端错误信封里的原因带进 `Left`（形态 `HTTP <status>: <reason>`，原因截 200 字符），进日志与 `account-cloud-sync.json` 的 `lastError`（`GET /api/account/sync/status` 可见），使既有会话自愈判据（`HTTP 403` 且体含 `token`）重新可用；失败后 SHALL 按 60s → 5min → 15min（稳态 15min）**单飞**重试（同一时刻只有一个待发重试），成功即停并清零阶梯；推送失败时本地条目 SHALL 保持「待推送」状态（不得记成已同步）。全程不新增任何界面提示。

#### Scenario: [E2EE-SCN-008] Reason passthrough and bounded retry
GIVEN the server rejects account sync with 403 plus a reason WHEN the engine syncs THEN the caller and `lastError` see `HTTP 403: <reason>`, exactly one pending retry exists at a time, and the ladder stops on the first success.

#### Scenario: [E2EE-SCN-009] Real HTTP end-to-end two-home sync
GIVEN a server speaking `/api/v1/account/sync` with `Authorization: Bearer <device session token>` and two homes A and B with real `NeblinkClient` transports WHEN A is login-triggered and pushes and B pulls THEN B materializes `llm.providers`, account-scope secrets, its own device-scope secrets only, and account-scope favorites — asserted over real HTTP, not an in-memory stub.
