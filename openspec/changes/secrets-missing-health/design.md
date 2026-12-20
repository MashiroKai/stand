# Design: secrets-missing-health

## 1. 四件东西的落点与关系

```
boot(GatewayMain runGateway)
  ├─ [A 启动自检] SecretsHealth.bootCheck(dataRoot)          ← config 加载后（需要 stand.json）
  │     ├─ 缺失 ⇒ ERROR 日志（个数+引用名，零值）+ 快照入内存
  │     └─ [B boot 补配] SecretsSyncRepair.launch(...).start  ← 等传输就绪(有界)→syncNow→复核→日志
  ├─ [C 巡检]     SecretsHealth.launch(1.hour).start          ← EvidenceTempSweep 同形 fiber
  │     ├─ 齐→缺 ⇒ ERROR 日志 + 取证件文件 logs/secrets-missing-<ts>.json
  │     └─ 缺→齐 ⇒ INFO 日志（补回）
  └─ [D 读数面]  HealthRoutes GET /api/health/secrets          ← DiskWatermark 家族（零凭据+no-store）

界面(secretsBanner.js)
  └─ 轮询 GET /api/health/secrets ──缺──> #top-overlays #secrets-banner（桌面+手机同宿主）
        ├─ 立即补配 ⇒ POST /api/account/sync/now ⇒ 中文结果行（成功/失败/未登录）
        └─ 查看详情 ⇒ 展开缺失引用清单 + 补配口径

删除审计(SecretsAudit)——旁路观测，与 A-D 无耦合
  ├─ SecretsStore.delete(name, source)   ⇒ JSONL + 引擎日志（来源=panel/perception）
  └─ AccountCloudSyncService.deleteLocalSecret / writeLocalSecret ⇒ JSONL + 引擎日志（来源=account-sync）
```

分层：`SecretsHealth`/`SecretsAudit` 放 `core.secrets`（零 gateway 依赖，读 stand.json 走
`PathUtil.configJsonReadPath` + circe，与 `SecretsStore.channelConfig` 同一读法）；boot 补配腿
放 `gateway.SecretsSyncRepair`（要触达 `AccountCloudSyncRegistry`，`private[gateway]`）。
核心原则沿用 SecretsStore 红线①：**全程零值暴露**——只做存在性检查（`Files.exists`），
不读任何密钥文件字节；日志与取证件文件只含文件名/大小/时间戳。

### 读数面落点（按仓内惯例的说明）

不往 `/api/health` 现有载荷并键（NearPathStats 纪律：不碰既有端点的任何键与语义），
而是按 `/api/health/disk`（DiskWatermark）先例新增同族端点 `GET /api/health/secrets`：
零凭据（watchdog/作者探视用）、no-store、新端点新键。载荷只含引用名（`config-<32hex>`
形文件名，非密钥值；值文件本体是 owner-only ACL，知道名字拿不到值）。
前端横幅轮询此端点（60s + 立即补配后即时重查）。

### 补配腿为什么是「等传输就绪的有界等待」

boot 早期 relay client 尚未接线（`setRelayClient` 在 neblink 装配点才调）。
腿 = fiber 内每 2s 查一次 `svc.status().connected`，上界 60s：就绪即 syncNow→复核→日志；
超时且确实缺 ⇒ 一条 INFO（未连接账号云同步，等登录同步腿/巡检兜底）。不引入新的常驻
线程（fiber 挂 cats-effect 调度器）；未登录/传输不可用即放弃本次，不重试轰炸。

### 巡检为什么放 fiber 而不是 ScheduledExecutor

仓内周期腿既有形状 = `EvidenceTempSweep.launch(interval)` 的 `IO.sleep` 递归 fiber
（GatewayMain `.start.void`），无新线程、失败只 warn 不断链。SecretsHealth.launch 同形，
周期 1 小时（量级符合「每小时」要求）。

### 取证件文件（齐→缺 时立刻落）

`<root>/logs/secrets-missing-<yyyyMMdd-HHmmss>.json`：`{at, missingRefs, dir:{name,size,
ctime,mtime}[]}`（secrets 目录顶层全清单，**不含内容**），外加一条引擎 ERROR 行带文件路径。
与 12-19 取证的缺口直接对应：下次「静默清空」发生时，清单+时刻当场落盘，
`logs/secrets-audit.jsonl` 里最后一次删除/物化审计行就是删除者指纹。

## 2. 删除审计

- `SecretsAudit.append(action, name, source, detail)`：单行 JSON 追加
  `<root>/logs/secrets-audit.jsonl`（`Files.write(APPEND+CREATE)`，失败只吞——审计绝不
  反向阻断业务删除）+ 同内容引擎日志行（logger.warnSync，含 `[secrets-audit]` 前缀）。
- 接线点（逐条）：
  - `SecretsStore.delete`：新增 `source: String = "api"` 参数；实际删成后记
    `action=delete, source=<panel|perception|api>`（SecretsRoutes 删面板传 panel，
    PerceptionService 传 perception）。
  - `AccountCloudSyncService.deleteLocalSecret`：`action=delete, source=account-sync`，
    detail 带触发 itemKey。这条是全引擎唯一静默删除路径（取证件 §2 表），补上后
    「云端墓碑拉取清空本机」这类事件当场留痕。
  - `AccountCloudSyncService.writeLocalSecret`：`action=write, source=account-sync`。
    超出 brief 字面（只点名删除路径）的理由：取证件疑点② 的「weixin token + meta +
    catalog 三连写」唯一形状就是这条**静默写**（见 §3-②），不补则「写入者是谁」下次仍无证。
- **不做**「删除前把密钥内容另存一份」（见 §4 与派发侧代裁项）。

## 3. 排查（只读复核，2026-12-20；锚点为本批工作树 feat/secrets-health@ecd4b475d）

在 `src/main/scala` 穷举能删 secrets 命名空间文件的路径（grep 覆盖：`Files.delete`/
`deleteIfExists`/`os.remove`/`deleteRecursively`/`REPLACE_EXISTING`/`orphan|reconcile`/
`purge|wipe|prune|cleanUp`/`secrets-meta|secrets-catalog`/`weixin(-i)` 等十余组，300+ 命中
逐一比对命名空间）。逐条结论（成立/排除/证据不足）：

| 路径 | 触发条件 | 能否删 secrets 文件 | 结论 | 证据 |
|---|---|---|---|---|
| `SecretsStore.delete` | 面板/REST DELETE（confirm 闸 + 引用拒删）、PerceptionService 邮箱授权码移除 | 是（单个、有引用保护） | **排除**（必打 `Secret deleted`，两案日志 0 条） | SecretsStore.scala:407-428；SecretsRoutes.scala:511；PerceptionService.scala:1179 |
| `AccountCloudSyncService.deleteLocalSecret` | 仅 syncNow→applyPulledItems→mergeRemoteSecret 收到 `item.deleted=true` 墓碑 | 是（单个、静默） | **成立为唯一静默引擎删除路径**；整目录清空成立当且仅当云端对每个条目都有墓碑 | AccountCloudSyncService.scala:323-326,1269-1274 |
| `AccountCloudSyncService.writeLocalSecret` | 同上非墓碑支（物化云端条目） | 不删（REPLACE_EXISTING 覆盖写） | **成立为 13:26:09 三连写唯一形状**（写 token 文件+meta+catalog 一序列、零日志） | AccountCloudSyncService.scala:1237-1267 |
| 写入失败 fail-closed 清理（SecretsStore.postVerify/createOwnerOnly/mint finally、writeLocalSecret finally tmp） | 本次写入失败/收窄失败 | 只删**自己本次**的 tmp/半成品 | **排除**（不可能清别人的文件） | SecretsStore.scala:582,606,633；ConfigCredentialStore.scala:29,38 |
| `WeixinIngressToken.ensure` / `WeixinOutboundAdapter.ensureToken` | bridge 启动 | 只动自己那一个 token 文件；失败只清自己刚写的 | **排除（作为删除者）**；且 mint/regen 必打日志 | WeixinIngressToken.scala:76-97；WeixinOutboundAdapter.scala:188-210 |
| `SecretsCatalog.refresh/writeAtomically` | 每次存储变更 | 只写/重建 `secrets-catalog.md`，失败只删自己的 `.tmp-` 兄弟件；**从不以「catalog 无此名」删密钥文件** | **排除（孤儿清理不存在）** | SecretsCatalog.scala:348-380,391-403 |
| boot reconcile / sweep 家族（EvidenceTemp/WorkspaceTmp/TempNamespaceSweep/mailbox/delegate TTL/seed heal 等） | boot + 周期 | 命名空间严格锚定，零触碰 `secrets/` | **排除** | TempNamespaceSweep.scala:45-80；GatewayMain.scala:607-633 |
| `RootLayout.migrate`（换数据根，move 档） | 显式 migrate（平铺首次登录/CLI），**绝不在 boot 自动跑** | 删**源根**整条目（含 secrets/），但先逐文件 sha256 核对副本 | **排除**（有日志 `[migrate] moving N entries`，与「零日志」不符） | RootLayout.scala:19-21,167-179 |
| `FirstLoginCutover.rollback` | 登录切根 prepare/commit 异常回滚，仅 `createdNewAccountDir` | `os.remove.all` 本次**新建**的账号根（含 secrets/） | **排除**（只限本流程刚建的目录；但**静默**——若未来在既有根上误触发会是零日志整删，值得注意） | FirstLoginCutover.scala:148,180,191 |
| `ConfigSnapshot.cleanupStaleTmp` + `AtomicJson.cleanupStaleTmp` | boot + 配置保存成功腿 | 只删 dataRoot 顶层 `*.tmp.<uuid>` 残迹；不进 secrets/、不匹配 `.tmp-<8hex>` | **排除** | ConfigSnapshot.scala:160-163；AtomicJson.scala:207-243 |
| 引擎外：`scripts/coldstart.sh` | 手工冷启动 | secrets 是符号链接，搬迁=先 cp 后 rm 链接本体；选择性清理显式保留 secrets | **排除（仓内脚本面）** | coldstart.sh:367-381,483-520 |
| 引擎外：`stand secrets` CLI / 定时任务 | — | CLI 无 delete 子命令；repo 内无清 secrets 的定时任务 | **排除** | SecretsCommand.scala:51 |

**问题①（boot/换根/catalog 重建会不会把「catalog 里没有的密钥文件」当孤儿删）**：
**排除**。`SecretsCatalog.rows` 是目录全量枚举（引用无关），`refresh` 只写侧车文件；
引擎内唯一「引用」逻辑方向是反向的——`SecretsStore.delete` 因被引用而**拒删**
（SecretsStore.scala:414）。不存在任何以「不在 catalog/sidecar」为条件的删除。

**问题②（PC 13:26:09 weixin token + meta + catalog 三连写是谁写的）**：
**成立——`AccountCloudSyncService.writeLocalSecret` 是引擎内唯一一次序列内写全三件
（token 文件 tmp+ATOMIC_MOVE → SecretsCatalog.save → SecretsCatalog.refresh）的路径**
（AccountCloudSyncService.scala:1237-1267），且完全静默；`weixin-ilink-*` 不在上传过滤
黑名单（只滤 `.`前缀/rollback/social-/daemon-，:1201-1203），会随账号云同步跨机落地。
它前后还会动：meta 侧车（:1254-1266）+ catalog（:1267）+ tmp 兄弟件自清理（:1252）；
不触碰其它任何文件。**取证难点收窄**：writeLocalSecret 的唯一调用链是 syncNow
（:345←:270←:126），而 syncNow 收尾无论成败必写状态文件——PC 状态文件 birth=14:39:24
与 13:26:09 已发生物化写矛盾。两个候选解释（都待审计数据定谳，本批不裁）：
(a) 13:26 那次 syncNow 在 applyPulledItems 之后、writeState 之前抛异常中断
（runSyncSafe 会打 `[account-sync:*] sync error: <class>`，取证时未按该前缀检索）；
(b) 13:26 的写入者另有其人且形状恰好同构。**本批的删除/物化审计 + 巡检取证件
就是为下次把这两者当场分开。**

**残余（证据不足档，维持取证件结论）**：两案删除者身份最终仍需 USN 日志或本批新
审计面落成的下一案数据；引擎外驻留进程（假设 B）不在 repo 取证范围。

## 4. 删除前快照（方案与风险——派发侧代裁 A：不做；作者未过目，待追认）

取证件 §5-3(b) 提议「整库删除类操作先把 secrets 目录移入 `.stand/backups/secrets-<ts>/`
再删，7 天 TTL」。本批评估后以 AskHost 提请裁定，**派发侧代裁 A：不做**
（AskHost 回执 2026-12-20 02:20；作者未过目，待追认），
理由：① 两案的删除者都不在引擎内已知路径上，快照挡不住真正的肇因；② 云同步已能一键
补回，快照的边际价值低；③ 多一份本地密钥副本会带来 ACL/TTL/同步抑制三块维护面，
收窄失败反而更糟。本批范围即 §1 的四件 + 审计，不加快照。方案原文与风险留存如下，
供后续复盘：

- **方案（未实施）**：在 `RootLayout.migrate` move 档、`FirstLoginCutover.rollback`、以及任何
  未来的整目录删除入口前，把 `<root>/secrets/` 整目录 move（同卷 rename，零拷贝）到
  `<root>/backups/secrets-<yyyyMMdd-HHmmss>/`；恢复 = 手工 move 回（不做自动恢复）。
- **风险①密钥副本面扩大**：备份目录一旦被其它清扫逻辑误伤或 ACL 收窄失败，
  就变成「宽权限的密钥第二副本」。
- **风险②与云同步对账打架**：rename 窗口内 `readLocalSecrets` 可能把密钥重新上传
  （已删条目复活），需要 `withSuppressed` 级抑制纪律。
- **风险③覆盖面存疑**：对引擎外删除者无效。

### 附：两条「换根腿」在现实流程中何时会碰到非空 secrets（派发侧要求的回执说明，本批不改）

1. **`RootLayout.migrate` move 档**（RootLayout.scala:170-172，`verifyCopies` 后
   `os.remove.all(src)`）：真实流程 = 作者在**平铺数据根**上显式跑
   `stand account migrate`（MigrateCommand.scala:375；默认 **Move** 档
   MigrateCommand.scala:86-87，仅 `keep=true` 才 Copy）。平铺根的
   `secrets/`、`secrets-meta.json`、`secrets-catalog.md` **不在** managedNames 豁免表
   （RootLayout.scala:371-389），属于 migratableEntries（RootLayout.scala:260-266）
   ⇒ 机器上已有密钥时（如 12-19 PC 的 legacy flat root 形态，GatewayMain.scala:588
   的提示即此前提），move 档会在逐文件 sha256 核对副本一致后删掉源根的整个
   secrets/。防护 = 核对失败抛异常中止（RootLayout.scala:288-291）+ `[migrate]
   moving N entries` 日志（RootLayout.scala:176-179）。
2. **`FirstLoginCutover.rollback`**（FirstLoginCutover.scala:190-193，:191
   `os.remove.all(dir)`）：真实流程 = **无 layout.json 的机器上首次登录**
   （AuthRoutes.scala:514-560 设备流登录链：prepare :527 → markIdentityMinted :543
   → commit；任一步异常即 rollback :538/:551/:560）。删除对象 = **本次登录新建**的
   账号目录（`createdNewAccountDir=true` 才删，FirstLoginCutover.scala:190）。
   碰到非空 secrets 的现实路径 = prepare 内的 `claimPendingIfAny`
   （FirstLoginCutover.scala:145 → RootLayout.scala:459-472）已把 pending-claim/<ts>/
   的数据（含 secrets）**复制**进新账号目录之后、后续阶段（身份铸造/指针写）失败
   ⇒ rollback 连目录带已复制的 secrets 一起删。**数据可恢复**：claim 是 copy-only
   （RootLayout.scala:467-468 只 copyTree 不删源），pending-claim 源份仍在；
   无 pending-claim 的普通首登，账号目录在失败点前还不会有 secrets 写入。
   ⇒ 现实风险敞口 = 「claim 之后、commit 之前失败」窗口内的重复可恢复删除，
   记为后续观察项（已报派发侧，本批不改）。
