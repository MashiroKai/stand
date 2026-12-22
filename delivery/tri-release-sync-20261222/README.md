# 台账 #5804 · 三端同步发布 — 第一批交付说明（tri-release-sync-20261222）

- 批内容：三端同步发布设计稿（权威件在项目文档库 vault `docs/三端同步发布方案__20261222_102400.md`，本目录 `三端同步发布方案__20261222_102400.md` 为评审快照）、`release/TRI-PLATFORM-RELEASE.md` 三端同号发布执行清单、`scripts/check-release-consistency.py` 只读版本对账器、`tests/release-consistency.test.py` 定向测试、`release/RUNBOOK.md` 交叉引用一行。
- 权威与快照：设计稿以 vault 版为权威（配图在 vault `assets/20261222_tri-release-sync/`）；本目录快照不含图，行文与 vault 版同文。
- 设计稿要点：版本口径=单一 `VERSION` 三端同号（甲案，荐）；发布动作=五阶段流水线（①作者令 ②构建门禁 ③制品落位 ④官网清单双域部署 ⑤三端触发与回执），①④⑤作者亲手、②③自动带闸；失败回退矩阵逐层可撤；官网面 6 条可派工清单（stand-website 仓本轮不动手）；待作者裁定 3 件（push 触发环境审批、changelog 工单优先级、对账器列为必跑）。
- 验证读数：`python3 tests/release-consistency.test.py` 全绿退出 0；`check-release-consistency.py --self-test` 退出 0；实读 `--website D:/stand/website` 无 FAIL（ok 1 / info 2 / skip 5）；`check_wiki_docs.py --project stand` 本稿新增 violations 0。过程证据在 `.stand/tmp/tri-release-sync-20261222/evidence/`。
- 红线：未 push、未打 tag、未改 `VERSION`、未合入 `feat/base`；CI 未动；发布副作用全部仍归作者令。分支 `feat/tri-release-sync-20261222` 基线 `a2508b81a`。
