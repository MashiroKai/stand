# Secrets missing health: boot self-check, Chinese banner, patrol + evidence, delete audit

## Problem

台账 #5492（取证件 [[PC机模型密钥缺失取证__20261220_015146]]）：两台机的 `<dataRoot>/secrets/`
被同形态静默清空（引擎零日志），stand.json 里的 7 个 `secret:config-…` 引用全部悬空，
此后每个模型调用抛 `Credential reference is missing`（ConfigCredentialStore.scala:76-77），
界面只有这一句英文原因——没有中文说明、没有修复入口、没有任何一处状态面能回答
「缺了几个、缺哪些」。删除路径本身也几乎全部无审计（唯一静默删除路径 =
账号云同步 `deleteLocalSecret`），下次再发生仍无法定谳。

## Intended behavior

1. **Boot 自检**：引擎启动时解析 stand.json 全部 `secret:config-<32hex>` 引用（值零读取），
   逐个核对 `<root>/secrets/<name>` 是否存在；缺失即打一条响亮日志（个数 + 引用名清单）。
2. **可查询状态面**：`GET /api/health/secrets`（零凭据、no-store，DiskWatermark 家族形态）
   返回 `{checkedAt, total, missing:{count, refs[]}}`，供界面与脚本轮询。
3. **Boot 补配**：boot 自检发现缺失且账号云同步传输就绪时，自动触发一次 syncNow，
   补配完成后复核并记录补回结果（成功/失败都有中文口径的日志行）。
4. **运行期巡检**：每小时一次（复用 IO fiber 启动腿模式，不新起常驻线程）复核引用完整性；
   从「齐」变「缺」立刻响亮告警，并把当时 secrets 目录清单（文件名/大小/创建/修改时间，
   不含内容）落到 `<root>/logs/secrets-missing-<ts>.json` 取证件。
5. **中文横幅**：密钥缺失时控制台顶部出横幅「本机缺 N 个模型密钥，模型暂时不可用」，
   带「立即补配」（POST /api/account/sync/now）与「查看详情」；补配成功/失败都有中文结果。
   桌面端与手机端同一 DOM 宿主（#top-overlays），无绿蓝配色（danger/warn 红黄族令牌）。
6. **删除审计**：`SecretsStore.delete` 与账号同步 deleted 应用（`deleteLocalSecret`）逐条写
   审计行（时间、name、触发来源、调用方；JSONL 落 `<root>/logs/secrets-audit.jsonl` + 引擎日志）；
   账号同步的静默物化写入（`writeLocalSecret`）同批补审计——取证件的疑点②（weixin token +
   meta + catalog 三连写）唯一形状正是这条静默写路径。

## Scope

- `nebflow.core.secrets.SecretsHealth`（新）：引用扫描、缺失判定、快照、巡检驱动、取证件。
- `nebflow.core.secrets.SecretsAudit`（新）+ 两个删除/物化路径的接线。
- `nebflow.gateway.SecretsSyncRepair`（新）：boot 补配腿。
- `GatewayMain` boot 两腿（自检 + 巡检/补配启动）；`HealthRoutes` 新端点。
- 前端 `secretsBanner.js`（新）+ index.html 挂载点 + chat.css 样式 + 双语文案。

## Non-goals

- 不做「删除前把密钥内容另存一份」（会多留密钥副本）——方案与风险写在 design.md，
  派发侧代裁 A：不做（AskHost 回执 2026-12-20 02:20；作者未过目，待追认）；本批不实现。
- 不动删除语义本身（引用保护、confirm 门槛保持原样）；不新增任何删除路径。
- 不做离线设备补配通道（台账 #5341 的范围）；本批只做「缺了有人说 + 已登录即可补」。
- 不改同步合并语义（LWW/墓碑原样）；审计是旁路观测，不拦截任何写入。
