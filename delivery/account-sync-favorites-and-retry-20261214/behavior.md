# 行为：收藏并入账号云同步 + 同步失败原因透传与低频重试

作者裁定（2026-12-14 19:07）：账号同步 403「修好直接上线」；收藏「并入同一套云同步」；
默认模型选择与思考档「暂不」。沿用 2026-12-10 裁定：同步无提示、前端零改动。

## Before

账号静默同步只搬 `llm.providers` 与 `secrets/`；收藏只活在单机档
`<dataRoot>/canvas-favorites.json`（前端读 `/api/canvas-favorites`），跨设备不存在搬运，
A 机删收藏也不会传到 B 机。同步失败时两条腿都把响应体丢掉，只回字符串 `HTTP 403`
⇒ 日志与诊断路由读不出服务端给的原因，既有会话自愈判据（`HTTP 403` 且体含 `token`）
永不成立；失败后也没有任何重试腿 ⇒ 一次拒绝 = 静默卡死到下次登录或下次本地写入。

```mermaid
flowchart LR
  A["本机收藏档 canvas-favorites.json"] -->|"无通道"| B["另一台设备的收藏档"]
  W["neblink-server 403 + 原因"] -->|"响应体被丢弃"| E["lastError = 'HTTP 403'"]
  E -->|"零重试"| X["静默卡死"]
```

## After

同一套引擎（`AccountCloudSyncService` + `CloudSyncTransport`）多搬一族 `favorites`：
本机收集 → 云端按 LWW（`updatedAt` → `deviceId` → `idem`）与墓碑合并 → 拉取后**物化回**
本机收藏档（前端读到的那一份），界面零改动。失败时原因透传给调用方与 `lastError`，
并按 60s → 5min → 15min（稳态 15min）单飞重试，成功即停。

```mermaid
flowchart TB
  F["本机收藏档（前端 /api/canvas-favorites）"] --> C{"作用域判据<br/>路径在本机专属根下？"}
  C -->|"是（数据根/机器根/主目录/临时目录）"| DK["favorites:device:&lt;deviceId&gt;:&lt;归一键&gt;"]
  C -->|"否"| AK["favorites:account:&lt;归一键&gt;"]
  DK --> P["PUT /api/v1/account/sync（真 Bearer 设备会话）"]
  AK --> P
  P --> S["服务端 LWW + 墓碑"]
  S -->|"GET 拉取（他机）"| M{"device 面属于本机？"}
  M -->|"是 / account 面"| MAT["物化回 canvas-favorites.json（禁回声推送）"]
  M -->|"否"| SKIP["丢弃（不落地）"]
  P -.->|"非 2xx"| ERR["lastError = 'HTTP &lt;status&gt;: &lt;原因&gt;'"]
  ERR --> R["重试 60s → 5min → 15min（单飞，成功即停）"]
  R --> P
```

| 面 | 触发 | 结果 | 判据 |
|---|---|---|---|
| 收藏收集 | 登录触发 / 防抖推送（`canvas-favorites` 写成功）/ 单飞重试 | `favorites` 族上行（account 面 + 本机 device 面） | E2E 用例断言桩收到 `favorites:account:*` 与 `favorites:device:dev-A:*` |
| 收藏物化 | 拉取赢下 LWW | 写回 `<dataRoot>/canvas-favorites.json`（版本 +1，禁回声推送） | B 机档面快照（`evidence/e2e-homes/B-canvas-favorites-after-pull.json`） |
| 删除墓碑 | 本机档少了一条曾在档内的收藏 | `deleted=true` 上行；对端物化删除，不复活 | `B-canvas-favorites-after-delete.json` 为空表 |
| 原因透传 | 非 2xx | `HTTP <status>: <服务端 error/message/reason/detail 前 200 字>` | 单测 + 真 HTTP 403 用例 |
| 低频重试 | 拉取或推送失败 | 单飞重试，成功清零阶梯 | 重试用例：恢复后 `lastError` 清空且请求数冻结 |

## 收藏存储与消费点清单

| 位置 | 角色 |
|---|---|
| `src/main/scala/nebflow/gateway/CanvasFavoritesRoutes.scala:28` | 收藏档单源存储 `<dataRoot>/canvas-favorites.json`（`StoreFileName`） |
| `CanvasFavoritesRoutes.scala:45` | `canonicalFavKey`：条目归一键（路径身份，Windows 盘符/UNC 归一），云同步条目键复用同一份实现 |
| `CanvasFavoritesRoutes.scala:58` | `normalizeEntry`：单条校验与归一（`path`/`title`/`savedAt`） |
| `CanvasFavoritesRoutes.scala:118-156` | `readStateAt` / `materializeSynced`：读档与云端物化回本机（锁与路由写腿共用） |
| `CanvasFavoritesRoutes.scala:213-262` | `GET /api/canvas-favorites`、`POST /api/canvas-favorites/mutate`、`PUT /api/canvas-favorites`（前端唯一消费面 + 写成功后触发防抖推送） |
| `src/main/resources/web/js/canvasFavorites.js:128,143,187` | 前端消费：GET 真源 / 首次迁移 PUT / 单条 mutate |
| `src/main/resources/web/js/canvasFavoritesCore.js:63` | 前端归一（`normalizeList`）与去重，纯函数 |
| `AccountCloudSyncService.scala:527` | 收集本机收藏（`readLocalFavorites` → `favorites` 族上行） |
| `AccountCloudSyncService.scala:402` | 拉取侧 LWW 合并 + 物化缓冲 |
| `AccountCloudSyncService.scala:630` | `favoriteScopeOf`：本机专属根判据（device / account 作用域） |

## 合并规则（与密钥/模型配置同一套）

- 键：`favorites:account:<归一键>` / `favorites:device:<deviceId>:<归一键>`；归一键 =
  `canonicalFavKey`（两台设备把同一份文档算成同一键）。
- 全序：`updatedAt` → `deviceId` → `idem`，与到达顺序无关；落败版本进 `history`（上限 8）。
- 墓碑：本机档里消失的、且属于本机作用域的条目 → `deleted=true` 上行；对端按同一全序
  物化删除。删除后不会复活（对端档里已无该条，收集面无从再推）。
- 设备隔离：device 面条目只允许本机 `deviceId` 落地/删除；别机 device 面一律丢弃。

## 重试策略与依据

- 阶梯：60s → 5min → 15min，之后稳在 15min（`DefaultRetryDelaysMs`）。依据：与既有分钟级
  通道 `AccountSyncPoll` 的 60s / 300s 节奏同源；稳态 15min ⇒ 单设备 ≤4 次/小时。403 的根因
  在服务端鉴权面，高频重试无收益只有噪。
- 单飞：`pendingRetryRef` 同时最多一个待发重试；新的登录触发/本地写入取消旧挂单重算阶梯。
- 成功即停：任一次成功取消待发重试并清零阶梯。
- 推送失败必须保持「待推送」：失败时回写**收集前**的同步档，否则 `contentHash` 会被记成
  新值 ⇒ 重试与后续同步都判为「已同步」而永不上行（无声卡死的另一半）。

## 本批不动的边界（作者裁定）

- 默认模型选择与思考档不纳入同步（「暂不」）。
- 不新增任何同步界面/提示；前端一行未改（`canvasFavorites.js` 继续读 `/api/canvas-favorites`）。
- 服务端 `/api/v1/account/sync` 的 403 根因由 neblink-server 侧另一批修，本批零服务端改动。
- 物化不额外发 wsHub 帧：已打开的收藏页在下次 GET / 下一次 `canvasFavoritesChanged` 帧时刷新
  （新增帧需要把 wsHub 接进同步引擎，本批未做）。
