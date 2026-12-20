# 换包后验证读数核对清单（①–⑥，可直接照做）

> 适用：含本修复（`abac22740`，基于 feat/base `49792a288`）的包在各设备替换后验收。
> 红线：**只在隔离 home / 临时端口做破坏性用例（③④⑤ 的造墓碑/删密钥），绝不在生产 home、生产账号云端、生产密钥目录上做**；任何输出只允许文件名/数量/sha256，**绝不打印密钥值**。
> 通用对象：本机网关 `http://127.0.0.1:<port>`，状态接口 `GET /api/account/sync/status`（带网关鉴权，同现有 `withAuth`），日志 `<home>/logs/stand*.log`（Windows）或 `daemon.out`（隔离实例）。建议先把端点读数与日志记录成表。

## 0. 换包完成基线（做 ①–⑥ 之前先确认）
- [ ] `/api/health`：`version` = 新包版本，`phase=ready`，`status=ok`。
- [ ] 监听 PID 命令行含新 jar（`<new>.jar … nebflow.Main --home <home> --port <port>`）。
- [ ] 换包前 `secrets/` 清单（相对路径|大小|sha256）已生成；换包后复算 `missing=0 changed=0`（或与换包前一致）。
- [ ] `GET /api/account/sync/status`：`ok=true`、`enabled=true`（正式 home）、`pausedNotice=null`、`lastSyncAt`/`lastError` 为预期值。
- [ ] 无新 `<home>/secrets-backup-*` 目录（除非预期）。

## ① 隔离实例（复制生产 home/凭据）拒绝启用同步
- 对象：新建临时 home 副本（复制生产 `device.json`、`neblink/`、`account-cloud-sync.json`，**不复制** `secrets/`），用 `--home <副本> --port 6201` 启动新包。
- 操作：启动后读日志、调 `GET http://127.0.0.1:6201/api/account/sync/status`；等过一个防抖/重试周期（≥60s）再查一次。
- 通过读数：
  - [ ] 启动日志有 `WARN … [account-sync] 账号同步已拒绝启用：检测到隔离实例（…）却携带生产设备身份+生产登录态…（code=isolation_instance_with_production_credentials）`。
  - [ ] `status.enabled=false`、`status.lastError` 含 `isolation_instance_with_production_credentials`、`connected` 即使 true 也不发起同步。
  - [ ] 日志无成功 `GET /api/v1/account/sync`（pull）/`PUT`（push）记录；`POST /api/account/sync/now` 返回 `400 {"error":"sync_failed","message":"…isolation_instance_with_production_credentials…"}`。
  - [ ] 该临时 home 的 `secrets/`、`account-cloud-sync.json` mtime 未因同步变化；无新 `secrets-backup-*`。
  - [ ] 对照组：独立身份/独立登录的租户 home（非默认 home + 自己的 deviceId/登录态）`status.enabled=true`（O4 不拦租户实例）。
- 失败即停：若隔离副本出现任何 pull/push 或本地密钥变动 → 立即停该临时实例、回报读数，不得继续换包。

## ② 空 secrets + 87 条活跃状态：不推 secrets 墓碑
- 对象：临时 home 副本，`account-cloud-sync.json` 保留 87 条 secrets active、`secrets/` 目录清空（或仅放 1–2 个文件，使低于半数）；登录态可用测试账号（勿用生产账号云端；若必须复用生产账号，先确认云端无墓碑且只观察日志不产生新墓碑——不建议）。
- 操作：触发一次同步（重启后登录就绪自动触发，或 `POST /api/account/sync/now`）。
- 通过读数：
  - [ ] 日志出现 `WARN … [account-sync] 本地 secrets 条目数=<n>，账户已知活跃=87 — 禁止推送 secrets 墓碑（丢弃 <m> 条；pendingDelete 保留，待本机密钥恢复后评估）`。
  - [ ] 没有 `PUT /api/v1/account/sync` 携带 secrets `deleted=true`；云端只读 SQL `SELECT count(*) FROM account_sync_managed_items WHERE family='secrets' AND deleted=1` 不增加（若用生产只读核对需授权；测试账号直接查）。
  - [ ] 目标 home state 中 secrets `deleted=true` 不增加；`pendingDelete` 可保留。
- 失败即停：出现任何 secrets 墓碑上行 → 停实例，回报。

## ③ 单次显式删除 6 个密钥：整次拒绝 + 横幅
- 对象：临时 home（有 ≥6 个测试密钥、已同步活跃；建议测试账号）。
- 操作：通过引擎现有「删除密钥」入口（走 `SecretsStore.delete`）连续显式删除 6 个测试密钥，然后触发同步（`POST /api/account/sync/now` 或等写钩子防抖）。
- 通过读数：
  - [ ] `POST /api/account/sync/now` 返回 `400`，JSON `error="sync_failed"`，`message` 含 `账号同步已拒绝：本次同步将删除 6 个密钥（单次上限 5）`。
  - [ ] 日志有 `WARN … [account-sync] 账号同步已拒绝：本次同步将删除 6 个密钥（单次上限 5）`。
  - [ ] 界面出现持久中文横幅同文案（WS 帧 `accountSyncNotice`，`code=secrets-delete-batch-refused`，`dismissAfter:0`）。
  - [ ] 本次同步**没有推任何条目**（无 `PUT` secrets 墓碑、其它族增量也没推）；云端该 6 条仍为 active（或原状态）。
  - [ ] 随后只删除 5 个（或把 1 个密钥补回后重试）→ 同步成功、产生对应 ≤5 条墓碑（验证上限分支）。
- 失败即停：出现 >5 条墓碑上行或其它族被推送 → 停实例，回报。

## ④ 远端 secrets 墓碑：先备份再删 + 横幅
- 对象：两份临时 home（同测试账号；A 为本地有密钥的目标，B 为制造墓碑的对端）。**仅测试账号/测试密钥**。
- 操作：B 端显式删除 1 个测试密钥并同步（产生远端墓碑）；A 端触发同步拉取该墓碑。
- 通过读数：
  - [ ] A 端 `<home>/secrets-backup-<yyyyMMdd-HHmmss>/` 出现，内有被删的密钥文件（同名；权限 0600）。
  - [ ] A 端本地 `secrets/<name>` 被删除（仅该 1 个；其它文件数/sha256 不变）。
  - [ ] A 端日志有 `WARN … [account-sync] 设备 <id8> 删除了 1 个密钥，已备份至 <path>`（多设备时前缀为 `其他设备`）。
  - [ ] A 端界面持久横幅同文案（`code=remote-secrets-deleted-backed-up`）。
  - [ ] A 端 state 该条目 `deleted=true`、`contentHash=""`。
  - [ ] （可选）让备份目录不可写（如只读权限）后再来一条远端墓碑 → 本地文件**不被删除**、WARN `拉取删除前备份失败，保留本地密钥 …`，state 不变。
- 失败即停：未生成备份目录却删了本地文件，或横幅缺失 → 停实例并保留现场。

## ⑤ 登录过期（403 Invalid or expired token / 401）：中文提示
- 对象：临时 home 或恢复窗口内的正式实例（只读观察，不删密钥）；无需真破坏。
- 操作：让一次同步返回 401/`Invalid or expired token`/`Not logged in`（临时 home 可故意使用失效 token；或在恢复窗口内观察既有过期设备的下一次同步）。
- 通过读数：
  - [ ] `GET /api/account/sync/status`：`pausedNotice="账号同步已暂停：登录过期"`，`lastError` 含过期原因。
  - [ ] 界面首次出现持久中文横幅 `账号同步已暂停：登录过期`（`code=login-expired`）；同一过期态下重试**不重复推送横幅**（日志/WS 只 1 次）。
  - [ ] 同步成功一次后：`pausedNotice=null`，横幅不再出现（旧通知可手动关）。
  - [ ] 反例：业务 403（错误文本不含 token/401 语义）→ `pausedNotice` 不被置为「登录过期」。
- 失败即停：业务 403 被误报为登录过期，或重试刷屏 → 回报。

## ⑥ 正常重启同步回归（无墓碑/无删除）
- 对象：任一已确认云端 secrets deleted=0 的正式/租户 home（恢复完成后）。
- 操作：正常重启一次（或等一次触发同步），只读核对。
- 通过读数：
  - [ ] `/api/health` ready；`GET /api/account/sync/status`：`enabled=true`、`pausedNotice=null`、`lastError=null`、`lastSyncAt` 前进。
  - [ ] `<home>/secrets/` 文件数不变；逐文件 sha256 与同步前备份清单一致（`missing=0 changed=0`）。
  - [ ] 无新 `<home>/secrets-backup-*` 目录。
  - [ ] 日志无 `禁止推送 secrets 墓碑`、无 `账号同步已拒绝`、无 `pausedNotice` 相关横幅（`账号同步已暂停`）与无 `拉取删除前备份失败`。
  - [ ] state `secrets` 族 `deleted` 计数不增加（正常为 0）。
- 失败即停：文件缺失/内容变化/出现备份目录 → 停同步、保留现场并回报。

## 验收记录表（逐项打勾并留证据）
| 项 | 设备/home/端口 | 读数（status/日志/文件） | 结果 | 证据路径 |
|---|---|---|---|---|
| ① 隔离拒绝 | | | ☐ 通过 ☐ 失败 | |
| ② 空库不推墓碑 | | | ☐ 通过 ☐ 失败 | |
| ③ >5 批量拒绝+横幅 | | | ☐ 通过 ☐ 失败 | |
| ④ 拉取备份+横幅 | | | ☐ 通过 ☐ 失败 | |
| ⑤ 登录过期提示 | | | ☐ 通过 ☐ 失败 | |
| ⑥ 正常同步回归 | | | ☐ 通过 ☐ 失败 | |
