# Unified chat search — design

## 取证（批0 动刀之前，2026-12-11）

复现物证（真实代码路径，非模拟）：

| 腿 | 复现 | 结论 |
| --- | --- | --- |
| 后端定位 | `src/test/scala/nebflow/gateway/session/LocateNormalizedAndArchiveMarkSpec.scala` 首版在 base `915050156` 上跑：期望 `Some((120,200))`、实得 `None` | `SessionStore.locateUiMessageIndex` 原样 `contains` 撞上压平片段 |
| 后端标记 | 同文件第二腿：回放窗口外的命中 `extra.replayable` 实得 `None`（字段不存在） | 生产路径无「不可回放」判据（**该腿所依据的判据后经作者裁定属误判、已撤回，见「批0 裁定撤回：`ReplayProbe` 移除」**） |
| 浏览器 | `tests/chat-search-unified-b0.spec.mjs` 在 base 上跑（`B0_BACKEND=prefix`，`WEB_ROOT` 指向 base 的 web 目录）：① 无高亮 + 失败提示、③ 发 1 次 locate 且弹失败提示、② 逐 Bot `/history` 两次、索引零请求 | 三条缺陷全部实证 |

夹具自证（防止「夹具自己在骗」）：同一 spec 断言
`raw.includes(textPrefix) === false && strip(raw).includes(strip(textPrefix)) === true`——
即这条命中**确实**落在「压平片段 vs 原始多行正文」的失配面上。

根因链（逐行可查，base `915050156`）：

1. `src/main/scala/nebflow/core/RecallEngine.scala` 的 `trim`（base 行 1543）把正文
   `\s+` 压成单空格后截断 100 字，作为索引 `snippet`；
2. `src/main/resources/web/js/chatSearch.js#scrollToMessage`（base 行 3623-3624）取该
   snippet 的前 80 字作 `textPrefix` 发 `locateHistoryAnchor`；
3. `SessionStore.locateUiMessageIndex`（base 行 3200）用 `mText.contains(p)` 比对⇒
   正文前 80 字含换行即失配 ⇒ `found=false` ⇒ `search.jumpFailed` toast。
4. 索引源与回放面不同源：`.ui.json` 被 `MaxStoredUiMessages`（1600）裁剪，索引源是未裁剪的
   `<sid>.json` + 压缩前快照。批0 曾据此推断「`extra.origin` 恒为 `"memory-db"` ⇒ 前端无法
   区分回放窗口内外的命中，需要后端逐命中标记不可回放」——**该推断已被作者裁定为误判并撤回**
   （见下节）：可回放性的真源不是「`.ui.json` 里有没有这条」，而是 `locateHistoryAnchor` 能否
   定位到该行。
5. `chatSearch.js#wrapItem` 是点击载荷的唯一构造点，且是**白名单**对象——批0 之前
   `res.origin` 从未随载荷走到点击路径（旧的三元 `res.origin === 'archive'` 永远读不到值）。

## 批0 决定（已落地）

- **归一化比对**：`SessionStore.normalizeForMatch` = 去掉非字母/非数字 + 小写，与前端
  `chatSearch.js#stripForMatch` 逐字同口径。定位腿两侧共用这一条规则（后端唯一判据）。
  定位前把 `textPrefix` 归一化后再截 80 字符（cap 从「原始 80 字符」改为「归一化后
  80 字符」，不改变调用方语义，只保证换行/标点不占配额）。
- **可回放性字段词汇保留，判定来源不在此层**：`extra` 词汇面（`origin` / `replayable`）
  与前端处置保留，但 `RecallEngine.queryChatMessages` 恢复为恒报
  `origin:"memory-db"`、**不再读 `.ui.json`**；`ChatSearchAdapter` 的压缩前归档段仍照旧
  产出 `replayable:false`（兜底路径，字段词汇前后端单一）。
  归档/不可回放的**判定**改由批1 以 `locateHistoryAnchor` 为唯一真源重做
  （见「批0 裁定撤回」）。
- **前端处置**：`replayable:false` 或 `origin:'archive'` 的命中不再走定位腿，改为
  就地展开可读原文（`.search-result-archived-body`，行头带「归档」标识）+ 信息级提示；
  `wrapItem` 补齐 `origin`/`replayable` 两个字段。
- **Bot 腿改索引**：`socialSearchCore.js` 的 Bot 腿先 `GET /api/search/chat?q&kinds=message&sid`
  （覆盖全部历史、只回命中行），整轮内一旦判索引不可用即回落既有逐 Bot
  `/history?latest=true&limit=200` 扫描（行为与接入索引前逐字一致）。

### 批0 裁定撤回：`ReplayProbe` 移除（2026-12-11 作者裁定）

批0 首版在 `RecallEngine` 内实现了私有 `ReplayProbe`：`queryChatMessages` 对返回页每条命中
读该会话的 `<sid>.ui.json`，把「该 `(ts, 角色)` 不在文件里」判成 `replayable:false` +
`origin:"archive"`。

作者裁定该判据为**误判**，已整条移除（同分支一个干净的新提交，未 amend）：

- **错在哪**：`.ui.json` 只是回放面的**存储实现**（且被 `MaxStoredUiMessages` 裁剪），
  「文件里没有这条」并不等于「跳不到这条」——`SessionStore.locateUiMessageIndex` /
  前端 `locateHistoryAnchor` 才是「能不能定位」的唯一权威。用文件成员关系反推可回放性，
  等于把一个实现细节升格成语义判据。
- **移除范围**：`RecallEngine.ReplayProbe`（类 + 伴生对象 + 头注）与其在
  `queryChatMessages` 中的调用；`extra` 恢复为 `role` + `origin:"memory-db"`
  （`RecallEngine.scala` 现与 base `915050156` 逐字节一致）。对应 Scala 单测腿
  （`LocateNormalizedAndArchiveMarkSpec` 的 archive-mark 用例）同步删除。
- **保留范围**：`SessionStore.normalizeForMatch` 归一化定位、`socialSearchCore.js` 的 Bot 腿
  索引快路与整轮回落、前端 `chatSearch.js` 对显式 `replayable:false` / `origin:"archive"`
  命中的处理（`ChatSearchAdapter` 兜底路径目前仍会产出该字段）。
- **重做归属**：归档/不可回放判定改由**批1** 以 `locateHistoryAnchor` 为唯一真源重做
  （定位失败即不可回放，而不是先验地读文件猜），字段词汇不变、前端处置不变。

### 备选项与否决理由

- **改 `trim` 让它保留换行**：否决。snippet 是 UI 展示面（单行呈现），保留换行会把
  展示问题搬到索引里；且旧索引体已经压平，改生成端必须重建索引才对历史命中生效。
- **前端不发 `textPrefix`、只发 ts**：否决。ts 对 tool/agent/ask 行为 0，且同 ts 多行
  （分片消息）会定位到错行；textPrefix 是唯一能消歧的锚。
- **逐命中读 `.ui.json` 反推不可回放**：否决（事后裁定）。文件成员关系不是可回放性的
  真源；判定必须在定位腿（`locateHistoryAnchor`）上做。批0 曾实现 `ReplayProbe` 走此路，
  已移除。
- **批0 一并让 `RecallEngine` 删除被裁消息的索引行**：推迟到批1。批0 只做可读展示，
  不动索引 schema/删除路径（回滚面最小）。

## 四批路线图（批1–批3 未落地）

- 批1（归档/不可回放判定重做 + 索引与回放窗口一致性）：以 `locateHistoryAnchor` 为唯一
  真源产出归档标记（定位不到才算不可回放，替代批0 已撤回的 `ReplayProbe` 文件成员判据）；
  `RecallEngine` 同步删除回放面已不存在的行，或在 `sessions` 表记录回放水位
  （`ui_first_ts`）以便批量筛选。
- 批2（统一检索面）：手机搜索页、桌面消息面板、`stand recall` 与聊天页放大镜共用同一
  查询构造与结果形状（当前 Bot 腿已是索引腿，社交会话腿仍走 `/api/search/social`）。
- 批3（性能与体验）：命中计数/分页语义统一、归档命中的「跳到压缩前快照」只读视图、
  以及搜索结果面的空态/降级态一致性。

## 残留与未覆盖（诚实清单）

- `search-full-paging.spec.mjs` 的 6 条失败在 base `915050156` 上**同样失败**（已实测
  对照），与批0 无关。
- `run-checks --profile static` 在 base 与批0 分支上同为 77/127，失败集合逐条相同。
- 批0 之前已裁掉的老消息仍不可定位（历史事实）。`ReplayProbe` 撤回后，批0 **不再自动**
  把它们标成归档命中：现只有 `ChatSearchAdapter` 的压缩前归档段会产出 `replayable:false`；
  「搜得到但定位不到」的其余情形要等批1 用 `locateHistoryAnchor` 的实测结果补标记。
- `tests/chat-search-unified-b0.spec.mjs` 的归档用例（③）用**注入的** `extra` 载荷
  （`origin:'archive'` / `replayable:false`）驱动前端，不依赖后端探针——撤回后仍成立。
