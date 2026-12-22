# 三端同步发布 Runbook — CLI 引擎、桌面应用、手机壳一次同号发布

- 管辖面：三端（CLI 引擎 / 自带引擎桌面应用 / 手机壳）同号发布的**执行清单与卡点**——按什么顺序动、谁执行、过闸判据是什么、失败怎么止血。发布流转的权威正文在 `CONTRIBUTING.zh-CN.md` §发布流转（2026-12-09 作者裁定），冲突以规范面为准；OSS 字节落桶与回读闸在同目录 `RUNBOOK.md`；版本比较语义唯一真源是 `nebflow.core.hotupdate.VersionCheck.compareVersions`。本文件只编排既有闸，不新增任何闸的判据。
- 依据：台账 #5804（官网与发布流程优化：三端同步发布）；配套设计稿落项目文档库 vault（三端同步发布方案）。作者 2026-12-22 10:38 三裁：① release 线 push 不加环境审批（push 即触发）；② per-version changelog 页本轮就做（stand-website #5814 已交回 staging）；③ `scripts/check-release-consistency.py` 列为发布前置必跑。
- 配套工具：`scripts/check-release-consistency.py`（只读版本对账器：`VERSION` / jar 制品 / tag / ops 发布状态 / 官网清单五处读数一次核对；`--self-test` 自带断言；不联网、无副作用）——发布前置必跑（裁定③）。

## 版本口径

- 三端同号，单一真源 `VERSION`（格式契约 `ops/release.sh:138-145`；beta 编号 `YYYY.MM.DD-beta.N`，N 同日递进、跨日清零）。
- CLI 引擎：`VERSION` 打进 jar 资源根（`build.sbt:15-18`），jar 名 `stand-assembly-<V>.jar`（legacy `nebflow-assembly-` 族仅品牌迁移前制品）。
- 桌面应用：自带引擎桌面应用——安装包内嵌裁剪运行时与同一 `VERSION` 的引擎 jar；壳包登记版本独立，但写入官网更新清单（`public/updates/manifest*.json`，schema 1 加法扩展）。
- 手机壳：壳内页面由设备引擎伺服，页面版本跟引擎走；壳包自身版本走签名/商店路径，进更新清单 `artifacts.mobile` 槽位（段 1 车道，未全量上线前以现行 manifest 字段为准）。
- PWA / 网页：随引擎版本（引擎静态路由伺服，`window.__NF_CLIENT_VERSION__` 注入）。

## 发布五阶段（卡点表）

| # | 阶段 | 执行者 | 过闸判据 | 失败动作 |
|---|---|---|---|---|
| 1 | 作者令：bump `VERSION` + main 晋级 + 对账 | 作者 | `python3 scripts/check-release-consistency.py --website <website>` 无 FAIL——发布前置必跑（作者 2026-12-22 裁定③；`[info]` 属流程内合法态，作者核对预期） | 停在原地，不推发布线 |
| 2 | 构建与门禁：ff-only push `release/beta`（或 `release/stable`）→ CI | push 由作者执行，其余自动 | web-dist 装配 → assembly → E2E → 三平台 startup-smoke 全绿（`release.yml` / `auto-release.yml` needs 链） | 无发布副作用，修复后重推 |
| 3 | 制品落位：tag `v<VERSION>` + GitHub Release + OSS jar/指针 | 自动 | CI 上传断言绿；本地补发走同目录 `RUNBOOK.md` 闸（须见 `PUBLISH GATE PASSED`） | 删资产 / 作者处置；指针未写则设备不可见 |
| 4 | 官网清单、release 页与双域部署 | 作者（脚本辅助；release 页在 website 仓） | 清单片段合入（`publish-update.py` 缺省不带 `releaseNotesUrl`，保留站点现值）→ `publish-updates.mjs --check-artifacts` 绿 → 新版本 release 页（en+zh：`/en/docs/releases/<version>`、`/zh/docs/releases/<version>`）+ 导航子项 + `releaseNotesUrl` 改指该版本页（裁定②；#5814 已建此形态）→ push staging 验收（双门禁两绿）→ push main | revert 清单/release 页 commit，重走 staging |
| 5 | 三端触发与回执 | 作者 + 用户确认 | `stand update --device <n>`（prepare，不重启）→ 确认后 `--apply`；sha256 三处一致（本地 / OSS 回读 / GitHub Release）；回执留痕 | 见回退矩阵 |

## 回退矩阵

| 故障点 | 止血动作 | 执行者 |
|---|---|---|
| 阶段 2 门禁红 | 无副作用；修复后重推（tag 未打） | 提交方 |
| 阶段 3 GitHub Release 已建、OSS 制品坏/缺 | 删资产或标 prerelease，重传过闸；设备不受影响（清单未更新） | 作者 |
| 阶段 4 staging 清单坏 | revert staging commit 重新部署；staging 与生产隔离，设备读生产清单 | 作者 |
| 阶段 4/5 生产清单坏版本 | revert 生产 manifest + 重部署；OSS 指针回退为上一版（put 旧值过闸）；已 prepare 未 apply 的设备不受影响（两段式）；已 apply 的走引擎内置回滚 | 作者 |
| 需要重发同号 | 不允许——版本包不可变，必须先 bump `VERSION` | — |
| 误推 release/* | push 触发即发布副作用（workflow push 无 dry-run）；作者 2026-12-22 裁定①：不加环境审批、push 即触发——预防只有一条：ff-only 手推前再核 `VERSION` 与分支名 | — |

## 三端触发面

| 端 | 更新面 | 入口 |
|---|---|---|
| CLI 引擎 | 官网清单 → OSS 直拉（sha256+sizeBytes 校验落待装区）→ 两段式 prepare/apply | `stand update --device <n>`；控制台设备卡 |
| 桌面应用 | 应用内换包（本地 jar / 发布清单两来源，校验暂存原子切换，失败回滚）；整包更新为默认（待裁） | 应用内更新入口 |
| 手机壳 | 页面随引擎版本自动跟进；壳包版本走签名/商店路径，进统一发布清单 | 壳内检查更新（段 1 车道） |
| PWA/网页 | 随引擎发布自动生效 | 无 |

## 红线

- 本清单不改变权限面：push、tag、`VERSION`、官网部署、设备触发全部仍是作者令。
- 「发布完成」= 五阶段全部走完且回执留痕；严禁半途报完（`CONTRIBUTING.zh-CN.md` §发布流转第 4 条）。
- 对账器只读：它不替你发布，也不替你回滚。
