# 台账 #5804 · 三端同步发布 — 第一批交付说明（tri-release-sync-20261222）

- 批内容：三端同步发布设计稿（权威件在项目文档库 vault `docs/三端同步发布方案__20261222_102400.md`，本目录 `三端同步发布方案__20261222_102400.md` 为评审快照）、`release/TRI-PLATFORM-RELEASE.md` 三端同号发布执行清单、`scripts/check-release-consistency.py` 只读版本对账器、`tests/release-consistency.test.py` 定向测试、`release/RUNBOOK.md` 交叉引用一行。
- 权威与快照：设计稿以 vault 版为权威（配图在 vault `assets/20261222_tri-release-sync/`）；本目录快照不含图，行文与 vault 版同文。
- 设计稿要点：版本口径=单一 `VERSION` 三端同号（甲案，荐）；发布动作=五阶段流水线（①作者令 ②构建门禁 ③制品落位 ④官网清单双域部署 ⑤三端触发与回执），①④⑤作者亲手、②③自动带闸；失败回退矩阵逐层可撤；官网面 6 条可派工清单（stand-website 仓本轮不动手）；待作者裁定 3 件（push 触发环境审批、changelog 工单优先级、对账器列为必跑）。
- 验证读数：`python3 tests/release-consistency.test.py` 全绿退出 0；`check-release-consistency.py --self-test` 退出 0；实读 `--website D:/stand/website` 无 FAIL（ok 1 / info 2 / skip 5）；`check_wiki_docs.py --project stand` 本稿新增 violations 0。过程证据在 `.stand/tmp/tri-release-sync-20261222/evidence/`。
- 红线：未 push、未打 tag、未改 `VERSION`、未合入 `feat/base`；CI 未动；发布副作用全部仍归作者令。分支 `feat/tri-release-sync-20261222` 基线 `a2508b81a`。

## 续令（2026-12-22，作者三裁 + 官网面交回后）

- 作者三裁原文（2026-12-22 10:38）：① release 线 push 不加环境审批（push 即触发）；② 官网 per-version changelog 页本轮就做；③ 版本对账器 `scripts/check-release-consistency.py` 列为发布前置必跑。
- 官网面衔接：stand-website #5814 已交回并 ff 合入其 staging（tip `e662281`）——版本卡三端分卡、per-version changelog 页（en+zh：`/en/docs/releases/2026.12.20-beta.1` 与 `/en/docs/releases/2026.9.19`）、`releaseNotesUrl` 已改指版本页、Hero 恢复桌面/手机入口（读 `artifacts.desktop`/`artifacts.mobile` 槽位）、首页发布公告横幅、三端一致性断言测试。实测 staging `manifest-beta.json` 的 `releaseNotesUrl` = `https://mystand.space/en/docs/releases/2026.12.20-beta.1`（与 `/en/docs/releases/<version>` 形态一致）。
- 补丁 1（`scripts/publish-update.py`）：清单片段缺省不带 `releaseNotesUrl`（原 snippet 写死 `https://mystand.space/`，下次发布会把站点改指的 per-version 页覆盖回首页——已删）；新增 `--release-notes-url` 旗标显式改指（形态与官网对齐 `/en/docs/releases/<version>`）；缺省即「保留站点现值」，无歧义态。
- 补丁 2（`release/TRI-PLATFORM-RELEASE.md`）：三裁写入执行清单——阶段 1 对账器必跑（裁定③）＋配套工具行标注；阶段 4 扩为「官网清单、release 页与双域部署」（release 页 en+zh＋导航子项＋改指，裁定②；#5814 已建此形态）；回退矩阵「误推 release/*」行改为裁定①（不加环境审批、push 即触发，预防=ff-only 手推前再核 `VERSION` 与分支名）。
- 补丁 3（`tests/publish-update-snippet.test.py` 新增）：4 组断言——缺省无该键／显式改指／minCompatibleEngine 透传／parse_args 认旗标。
- vault 回写：设计稿 status `proposed`→`accepted`，摘要与「结论先行」改记作者三裁，官网面（#5814 交回读数）、第一批落地（续令补丁两行）、「待作者裁定」整节改「作者裁定记录（2026-12-22 10:38）」三裁表；`check_wiki_docs.py` 复验本稿 violations 0。
- 续令验证读数：`python3 tests/publish-update-snippet.test.py` 4 组全绿；`python3 tests/release-consistency.test.py` 全绿退出 0（[ok] 断言 6 行，PASS 行自报 5 组——第一批计数文案遗留，本批未动该文件）；`check-release-consistency.py --self-test` 退出 0；实读 `--website D:/stand/website` 无 FAIL；wiki 校验 mine=0（全库存量 2194 为非本批存量）。证据在 `.stand/tmp/tri-release-sync-20261222/evidence/`。
