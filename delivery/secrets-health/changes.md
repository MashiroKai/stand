# Changes — secrets-missing-health（台账 #5492）

## What

Engine (Scala):

- NEW `src/main/scala/nebflow/core/secrets/SecretsHealth.scala` — stand.json 全树
  `secret:config-<32hex>` 引用扫描（值零读取）、存在性缺失判定、快照、boot 自检
  （缺失 ⇒ ERROR：个数+引用名）、每小时巡检 fiber（齐→缺 ⇒ ERROR + 取证件文件
  `<root>/logs/secrets-missing-<ts>.json`；缺→齐 ⇒ INFO）、`/api/health/secrets`
  载荷源。
- NEW `src/main/scala/nebflow/core/secrets/SecretsAudit.scala` — 删除/物化审计
  （JSONL `<root>/logs/secrets-audit.jsonl` + 引擎日志镜像；零值红线）。
- NEW `src/main/scala/nebflow/gateway/SecretsSyncRepair.scala` — boot 补配腿
  （有界等传输 60s ⇒ 一次 syncNow ⇒ 复核 ⇒ 补回结果日志）。
- `GatewayMain.scala` — boot 接线：config 加载后跑 boot 自检，并 `.start` 巡检与补配
  两根 fiber。
- `HealthRoutes.scala` — 新端点 `GET /api/health/secrets`（零凭据 + no-store，
  `/api/health/disk` 家族形态；新端点新键，不碰既有端点键）。
- `SecretsStore.scala` — `delete` 增加 `source` 参数（panel/perception/api），
  �L真实删除写一条审计。
- `AccountCloudSyncService.scala` — `deleteLocalSecret`（唯一静默删除路径）与
  `writeLocalSecret`（唯一静默物化写路径，12-19 PC 13:26:09 三连写形状）逐条审计。
- `SecretsRoutes.scala` / `PerceptionService.scala` — 删除调用点透传 source。

Frontend (vanilla JS):

- NEW `src/main/resources/web/js/secretsBanner.js` — 轮询读数面（60s + focus 重查）；
  缺失 ⇒ `#top-overlays > #secrets-banner` 中文横幅 +「立即补配」（POST
  `/api/account/sync/now`，带会话 Bearer）+「查看详情」（引用清单展开）；
  补配成功/失败/未登录均有中文结果行；成功且复查为 0 ⇒ 横幅摘除。
- `index.html` — `#top-overlays` 内新增 `#secrets-banner` 宿主（桌面/手机同渲染，
  notification-banner 同款宿主纪律；零缺失恒空不占位）。
- `css/chat.css` — `#secrets-banner` / `.secrets-banner-*` 样式（danger/warn 红黄族
  令牌，禁绿蓝；按钮走 uiKit 统一件，零内联造型）。
- `js/locales/zh-CN.js` / `en.js` — 11 条 `secrets.*` 横幅文案（双语对称，零值）。

## Why

两台机的密钥库被同形态静默清空（台账 #5492 取证件），stand.json 的 7 个
`secret:config-…` 引用全部悬空后模型全挂，但引擎无自检、无状态面、无中文说明、
无修复入口；唯一静默删除/物化路径零审计，取证无法定谳。本批补齐
「缺了有人说（自检+横幅+读数面）→ 能补（boot/手动 syncNow）→ 删了留痕（审计）→
再发可定谳（巡检取证件）」闭环。

## Impact

- 新端点/新日志/新审计文件均为**只增**；既有端点键与语义零改动；删除语义零改动
  （引用保护/confirm 闸原样）。
- boot 顺序：自检在 config 加载之后、Auth 之前；自检/巡检/审计任何失败都只 warn，
  绝不阻断 boot 或业务删除。
- 凭据纪律：全程零值暴露——只存在性检查，日志/审计/取证件只含引用名、文件名、
  大小、时间戳。
