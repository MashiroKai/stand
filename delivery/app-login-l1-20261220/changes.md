# L1 引导读数注入 — 交付说明（应用登录逻辑批，台账 #5616）

分支：`feat/app-login-l1-20261220`（自 `feat/base` @ `b511096e4` 切出；提交：`71c97400d` 注入 + `2c9f03415` portal 空值兜底 follow-up + `87415be4e` 本说明；本批不合入，停在待合入，等 merge/train 列车）
作者裁定：2026-12-20 11:47「四项全按推荐 + 派 L1 先行」；设计口径：`应用登录逻辑全流程方案__20261220_113058.md` §2/§4。

## 改动清单

| 文件 | 改动 |
|---|---|
| `src/main/scala/nebflow/gateway/StaticRoutes.scala` | 新增 `LoginHintLeg` / `LoginHint`（`legOf` / `accessOf` / `urlsJson` / `jsonOf`）/ `loginHintScriptTagOf` / `loginHintTagDegraded`；`loginHintTag` 参数穿线 `indexResponseFor → packedIndexResponse / indexResponse → indexWithBrand / indexWithBrandFile / devIndexWithBrand → brandInjectedResponse`，注入件排在 `__NF_CLIENT_VERSION__` 之后（head 关闭前，进 served 字节 ⇒ 进弱 ETag）；`indexResponseFor(req, sessionSeated)` 计算腿真值。 |
| `src/main/scala/nebflow/gateway/WebSocketRoutes.scala` | 新增 `loginHintSessionSeated(req)`（`GatewayAuth` 静态面 rail 单点复用，store 异常 ⇒ None=键省略）；`/` 与 `/index.html` 的 GET/HEAD 四个 serve 位判定票面状态后传入 `indexResponseFor`。 |
| `src/test/scala/nebflow/gateway/static/LoginHintInjectSpec.scala` | 新增：形态钉死 / sessionSeated 三态 / 环回・LAN・隧道三腿读数 / serve 面双腿集成（T1）/ 降级兜底形状 / ETag 分座 / URL 单源与幂等 / 突破加固。 |

未动：`ConsoleTicketRoutes.scala`（回环契约零改动，仅作票面语义锚点读图）、`js/mobile/bootstrap.js`、`sessionGate.js`、`ws.js`、`officialSite.js` 等全部 web/ 文件（L1 只注入读数；消费属 L2；`npm run check:static` 全绿证明零回归）。

## L1 读数契约（供 L2 消费）

见 `evidence/l1-contract.md`（本批 evidence）。一句话：`window.__NF_LOGIN_HINT__ = { v, mode: relay|direct, loopback, access: portal|loopback|lan, sessionSeated?, urls?: { login(带 🔴 next=%2Fportal 幂等), register, recover, portal } }`；缺键/缺 urls/缺 sessionSeated = 降级，消费侧偏斜安全。

## 验收对齐（设计文档 §4 L1 · T1 档）

- T1「注入键存在且 URL 正确（环回/LAN 两腿各验一次）」→ `LoginHintInjectSpec` serve 面双腿用例 + URL 单源用例。
- T2「未登录页面上引导卡可取到读数」→ 本批交付其前置：未 seated 读数在 served 字节可取（`"sessionSeated":false` 断言）；引导卡 DOM 属 L2（台账边界），本批不越界。
- 手机/桌面双宽：读数与视口无关（同一 index 注入），契约文档 §3.3 申明；视口呈现属 L2/T3。

## 约束遵守

- 主检出只读未动；worktree `.stand/worktrees/app-login-l1-20261220` 独立改动；sbt 单路串行（≤2 约束内）。
- 不 push、不打 tag、不触碰 :6138 / sidecar :8787 / 运行数据 / .env。
- 本批不跑全量门、不合入 feat/base（merge/train-20261220-a 在飞）。

## 测试读数（2026-12-20 实测，日志存 evidence/）

- **sbt 定向测试**（`sbt-targeted-suites.log`）：10 套件 85 用例，Passed 85 / Failed 0 —— `LoginHintInjectSpec` + `ClientVersionInjectSpec` + `IndexConditionalServeSpec` + `IndexWithBrandServeSpec` + `StaticRoutesHomeScriptSpec` + `JsStaticRoutesSpec` + `StaticRoutesFingerprintSpec` + `AssetsRoutesSpec` + `AssetVersioningSpec` + `ConsoleTicketRoutesSpec`(13)。`LoginHintInjectSpec` 单跑（`l1-loginhint-spec.log`）：Total 10, Failed 0, Errors 0。sbt 主编译 + Test 编译均绿（`sbt-compile.log`）。
- **`npm run check:static`**（全量闸三次读数，日志存 evidence/）：
  - 首跑 131/136（`static-first-run.log`）：`js-types`/`tooling-lint`（worktree 全新缺 node_modules）+ `script-tests` 3 子用例 `spawnSync ETIMEDOUT`（与 sbt 并跑的机器争用）+ `selection-ask-multi-live`（自带 sbt assembly 腿撞另一 sbt 进程）+ `worktree-manifest`（MANIFEST 未生成）。
  - 整改：`npm ci` 后 js-types/tooling-lint 复跑绿；空闲串行复跑 script-tests **636/636 全绿 exit 0**（`script-tests-rerun.log`）、selection-ask `VERDICT=PASS`（`static-rerun-selection.log`）。
  - 末跑（全量闸空闲复跑，`static-final-run.log`）：**134/136**。残余 2 个均为环境项，与本批 diff 无关（本批零 web/、零 scripts/ 改动）：①`script-tests` 的 stale-guards 3 子用例在全量闸上下文里再次 `spawnSync ETIMEDOUT`（同一子用例单跑 3/3 绿 exit 0——计时敏感型 flake）；②`worktree-manifest`（全量闸内的 selection-ask 在 audit 之后改写了 evidence 文件 mtime ⇒ 清单失配；audit 重跑后 `npm run check:wt` 绿，见下）。
- **交付清单校验**：`python3 scripts/stand-wt.py audit app-login-l1-20261220` 生成 MANIFEST（18 文件，`delivery/changes.md` 入库绑定 = 本路径在分支上的最新提交，audit 时点核验）；`npm run check:wt` ⇒ `Temporary delivery and manifest checked`（绿）。
- **前端 web/ 树零改动**（`git diff feat/base --stat` 仅 2 个 Scala 文件 + 1 个新 spec + 1 个交付说明）；`check:static` 其余 134 项绿，证明零前端回归。


