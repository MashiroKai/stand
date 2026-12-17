# 删除 provider「点了没用」与后台连接池饥饿 — 交付说明（#5213，2026-12-17）

## 结论（同源判定）

**不同源但同族**：

- #5213 原根因（已合入 `82ecd6f7`）：composer 模型菜单被刷新风暴反复重建 DOM ⇒ 点击丢在旧节点。
- 本次「设置里点删除 provider 没用」根因三层叠加：
  1. **反馈路径依赖非必需 HTTP**：确认后先 `await refreshProjections()`（2 个 GET）才重画卡片和 toast；
  2. **WS 写无回执、无乐观反馈**：LLM provider 删除走 WS `updateConfig`，原实现无 `requestId`/ack；
     失败时既不回滚也不报错（甚至假成功 toast）；
  3. **浏览器同源连接池被后台请求占满**：同源 HTTP/1.1 仅 6 条连接，被链接预览（逐条并发
     `/api/link/unfurl`，单条 1.8–16.3s）、额度探测（每 provider 并发 POST）、delegate 链镜像
     （详情腿并发 4）、wiki 图谱冷建（20s）吃光 ⇒ 用户点击后的投影 GET 在浏览器队尾排队数十秒。
     服务端日志/备份证明删除本身已于 22:23:03 成功落盘（`IricalGemini` 已从 `stand.json` 消失），
     不是点击没到服务端。

## 改动

### 前端（本批已验、随提交合入）

- 新增 `src/main/resources/web/js/bgFetch.js`：全局后台并发闸 `bgFetch`（默认 ≤2 连接、带超时
  AbortController）与用户直发 `fetchWithTimeout`（不进后台队列、超时 abort）。
- 后台腿全部收进闸内并设超时：`linkLayer.js`（unfurl 20s）、`sidebar/quotaChip.js`
  （额度探测 15s，且新增批量 `POST /api/provider/quota {names:[...]}` 合并去重，旧引擎回落逐名）、
  `delegateChainProvider.js`（`MAX_INFLIGHT` 4→2、45s）、`viewers/markdown.js`（wiki graph 45s）。
- 设置/模型写路带超时与可见反馈：`sidebar/providersUi.js` 新增 `flushConfigToServerWithAck(timeoutMs)`
  （WS `requestId` + 匹配 `configUpdated`/`error` 回执，超时/断线返回失败）；`sidebar/providerPanel.js`
  删除 provider 改为乐观消失 + 失败回滚 + 明确 toast，所有用户 fetch 带超时；`webSearchSettings.js`、
  `modelPanel.js` 写路加超时/禁用态/失败回读。
- 防回归：`tests/provider-delete-feedback.spec.mjs`（慢投影 4s + 慢回执 1.2s 下删除反馈/回滚）、
  `tests/bg-fetch-gate.test.mjs`（并发闸/超时/用户优先/源码契约），均注册进 `scripts/run-checks.mjs`。

### 后端（已写代码与性能预算测试，**尚未编译/未跑 sbt，等作者放行**；不随本批合入）

- `ChainStore.scala`：`digestsSync` 按 (mtime,size) 缓存 digest + `writeVersion`；
- `DelegateRoundLedger.scala`：`rowsOf` 按 (mtime,size) 记忆 + append 后失效；
- `ChainsReadFace.scala`：`rowsJson` 去二次读 + subagent-tasks 按 parent 记忆；`latestVerdict` 缓存；
  `chainDigestsJson` 1.5s 版本快照；
- `PresenceRoutes.scala`：`/api/delegates` 由请求内 `taskRows.groupBy(parentSessionId)` 派生
  （去 N+1）；`/api/provider/quota` 支持 `{names:[...]}` 批量并共用单飞/搭车缓存；
- `src/test/scala/nebflow/core/project/ChainsReadFacePerfBudgetSpec.scala`：N=200，
  `rowsJson` P95 ≤1000ms、`chainDigestsJson` P95 ≤500ms、append 后摘要必变。

## 验证读数

| 项 | 修前 | 修后 |
| --- | --- | --- |
| `provider-delete-feedback.spec.mjs`（慢投影 4s / 慢回执 1.2s） | 2 PASS / 5 FAIL（goneMs -1、toast -1、requestId 空、拒绝时假成功） | 7 PASS / 0 FAIL（goneMs 2ms、toastMs 1250ms、restoredMs 2ms） |
| `bg-fetch-gate.test.mjs` | —（新增） | 5 PASS / 0 FAIL |
| `delegate-chain-bulk-load.test.mjs` | OK | OK（429 window attempts=4） |
| `composer-model-menu-stability.spec.mjs`（切模型回归） | — | 5 PASS / 0 FAIL |
| `provider-settings-three.spec.mjs` | 23 PASS / 5 FAIL | 23 PASS / 5 FAIL（同存量失败：按钮圆角样式/移动编辑窗，非本批文件） |
| `settings-imagegen-two-forms.spec.mjs` | 9 passed / 1 failed（mobile 按钮几何 width 0） | 同（基线复现） |
| `web-search-settings.spec.mjs` | 1 passed / 1 failed（mobile modal 隐藏，基线复现） | 同（基线复现） |
| 后端性能预算 spec | 未跑（sbt 被占，等放行） | 未跑 |

## 未验证 / 后续

- 后端 Scala 改动未编译、未跑 `sbt test`，待作者放行后编译并跑
  `ChainsReadFacePerfBudgetSpec`；在此之前不合入 `feat/base`。
- 真实生产 trace 未取；`/api/delegates` 慢请求仅做 N+1/缓存优化，实际 P95 待 sbt 后测。
- `configData` 整页重渲染可能丢点击的旧风险仅记录未改；`menuInputKey` locale 旧遗留不在本批。
