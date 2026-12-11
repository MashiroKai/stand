# Unified chat search — design

## 取证（批0 动刀之前，2026-12-11）

复现物证（真实代码路径，非模拟）：

| 腿 | 复现 | 结论 |
| --- | --- | --- |
| 后端定位 | `src/test/scala/nebflow/gateway/session/LocateNormalizedAndArchiveMarkSpec.scala` 首版在 base `915050156` 上跑：期望 `Some((120,200))`、实得 `None` | `SessionStore.locateUiMessageIndex` 原样 `contains` 撞上压平片段 |
| 后端标记 | 同文件第二腿：回放窗口外的命中 `extra.replayable` 实得 `None`（字段不存在） | 生产路径无「不可回放」判据 |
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
4. 同类失配还有第二来源：`.ui.json` 被 `MaxStoredUiMessages`（1600）裁剪，索引源是未裁剪的
   `<sid>.json` + 压缩前快照，而 `extra.origin` 恒为 `"memory-db"` ⇒ 前端无法区分
   「回放窗口内」与「只在历史里」的命中。
5. `chatSearch.js#wrapItem` 是点击载荷的唯一构造点，且是**白名单**对象——批0 之前
   `res.origin` 从未随载荷走到点击路径（旧的三元 `res.origin === 'archive'` 永远读不到值）。

## 批0 决定（已落地）

- **归一化比对**：`SessionStore.normalizeForMatch` = 去掉非字母/非数字 + 小写，与前端
  `chatSearch.js#stripForMatch` 逐字同口径。定位腿两侧共用这一条规则（后端唯一判据）。
  定位前把 `textPrefix` 归一化后再截 80 字符（cap 从「原始 80 字符」改为「归一化后
  80 字符」，不改变调用方语义，只保证换行/标点不占配额）。
- **可回放性成为数据**：`RecallEngine.queryChatSearch` 的 message 命中逐条判
  「`.ui.json` 里是否真有这条（ts + 角色）」⇒ 命中 `extra` 增加
  `replayable:true|false`，且 `false` 时 `origin:"archive"`。`ChatSearchAdapter` 的
  压缩前归档段同样补 `replayable:false`（字段词汇前后端单一）。
  - 判据不做时间窗推断：裁剪会在中间挖洞（`MaxStoredUiMessages` 之后又追加），
    只有「该 (ts,角色) 在不在文件里」是准确判据。
  - 代价有界：探针按会话在**单次查询内** memo，只对返回页的命中求值；`.ui.json`
    解不出（损坏/旧形状）⇒ 判 `None` = 不声称不可回放（保守）。
- **前端处置**：`replayable:false` 或 `origin:'archive'` 的命中不再走定位腿，改为
  就地展开可读原文（`.search-result-archived-body`，行头带「归档」标识）+ 信息级提示；
  `wrapItem` 补齐 `origin`/`replayable` 两个字段。
- **Bot 腿改索引**：`socialSearchCore.js` 的 Bot 腿先 `GET /api/search/chat?q&kinds=message&sid`
  （覆盖全部历史、只回命中行），整轮内一旦判索引不可用即回落既有逐 Bot
  `/history?latest=true&limit=200` 扫描（行为与接入索引前逐字一致）。

### 备选项与否决理由

- **改 `trim` 让它保留换行**：否决。snippet 是 UI 展示面（单行呈现），保留换行会把
  展示问题搬到索引里；且旧索引体已经压平，改生成端必须重建索引才对历史命中生效。
- **前端不发 `textPrefix`、只发 ts**：否决。ts 对 tool/agent/ask 行为 0，且同 ts 多行
  （分片消息）会定位到错行；textPrefix 是唯一能消歧的锚。
- **按回放窗口起点（min ts）推断不可回放**：否决。中间挖洞会让「窗口内的洞」漏判；
  文件成员判据才是准确的（代价见上，有界）。
- **批0 一并让 `RecallEngine` 删除被裁消息的索引行**：推迟到批1。批0 只做标记 +
  可读展示，不动索引 schema/删除路径（回滚面最小）。

## 四批路线图（批1–批3 未落地）

- 批1（索引与回放窗口一致性）：`RecallEngine` 同步删除回放面已不存在的行，或在
  `sessions` 表记录回放水位（`ui_first_ts`），把 `replayable` 判据从「逐命中读文件」
  降级为「查列」——本批的每查询文件读取是**过渡实现**，批1 应替换为水位列 + 迁移。
- 批2（统一检索面）：手机搜索页、桌面消息面板、`stand recall` 与聊天页放大镜共用同一
  查询构造与结果形状（当前 Bot 腿已是索引腿，社交会话腿仍走 `/api/search/social`）。
- 批3（性能与体验）：命中计数/分页语义统一、归档命中的「跳到压缩前快照」只读视图、
  以及搜索结果面的空态/降级态一致性。

## 残留与未覆盖（诚实清单）

- `search-full-paging.spec.mjs` 的 6 条失败在 base `915050156` 上**同样失败**（已实测
  对照），与批0 无关。
- `run-checks --profile static` 在 base 与批0 分支上同为 77/127，失败集合逐条相同。
- 批0 之前已裁掉的老消息仍不可定位（历史事实），批0 只保证它们「搜得到就看得见原文」。
