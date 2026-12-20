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

## 批1 决定（本 diff，2026-12-12）

作者令（批1 指令更正）把两件事定死：

1. **`ChatSearchAdapter` 归档标记保留不动**：`extractArchiveDocs` 按「时间戳早于回放最早行」构造，
   其命中天然落在回放窗口外，产出 `origin:"archive"` / `replayable:false` 是成立的构造事实；
   「定位腿为唯一真源」只约束**生产路径**（`RecallEngine` / `memory.db`）——那里不预判、不读
   `.ui.json`，一律由 `locateHistoryAnchor` 的实测结果决定能否回放。
2. **失败面收敛**：定位判定不成立时，前端就地摊开完整原文（面板不关、信息级提示），
   绝不弹「未能在会话中定位该消息」。

### 身份锚：`mid` 双端单点配方

批1 的落地锚是消息身份而不是文本片段：`mid = <ts>:<role>:fnv1a64(normalize(text))`，
`normalize` 只留 `\p{L}`/`\p{Nd}` 再小写。Scala（`nebflow.shared.ChatMessageIdentity`）与浏览器
（`web/js/messageIdentity.js`）**逐字节互逆**，两侧用同一组测试向量钉住（`ChatMessageIdentitySpec` /
`tests/message-identity.test.mjs`）。为什么不用 `crypto.subtle`：它是异步 API，而打标与构符都在同步
渲染腿上；FNV-1a 是纯算术，双端可逐字节复刻。

定位腿（`SessionStore.locateUiMessageIndexByMid`）的匹配顺序刻意是「精确 `mid` → 角色 + 指纹 +
|Δts| ≤ 2000ms 容差 → 都没有则 `None`」：

- **为什么需要容差**：LLM 侧落戳（索引行 `ts`）与 UI 侧落戳（`.ui.json` 行 `timestamp`）不同源，
  实测会差 1–5ms。逐字节 `mid` 在这种差下必然失配——这正是作者报障的「搜到却定位不了」的另一半。
- **为什么容差必须有界**：同一段正文可能在多轮里重复出现（重发、引用），无界容差会把命中拉到
  几个月前的同文行；指纹相同 + 2s 内才是同一行的可信证据。
- **为什么改写正文必须判 `None`**：指纹不等说明「索引里那一份」在回放面已被改写（编辑/压缩重写），
  硬指到最近一行会把用户带到内容不同的位置——不可回放才是诚实结论，前端据此就地摊开原文。

### 失败面：展开态进模型（`expanded=null` 偶发的根因与根治）

批0 的归档腿在 4 次里失败 1 次（`expanded=null`），根因不在「点击没生效」而在**渲染时序**：
旧实现点击时直接按 `data-key` 直查 DOM，若结果列表在这两步之间被重绘（去抖检索、分页合并、
来源筛选重绘都会），直查拿不到活行，只有提示落地。批1 改成模型状态驱动：`archivedExpanded`
（按行键）是唯一真源，`resultElement` 在渲染时恢复展开态；活行不在场时整片重绘。于是「重绘」
不再能吃掉展开态，偶发被结构性消除（`chat-search-unified-b0.spec.mjs` ③ 连跑 5 次验证，见
交付报告）。

### 打回修复：跨会话跳转必须先切会话（2026-12-12 验收）

验收方实测「活动会话 s1、命中在 s2 第 25 条」的点击到高亮 = 8530ms（5/5 稳定复现）。根因链是设计顺序
错，不是性能问题：

1. `revealLocator` 先发 `locateHistoryAnchor`（此时活动会话还是 s1）；
2. 应答回到 `main.js` 的 `historyAnchorResult`，因 `state.activeSessionId !== sid` 判 `applied=false`，
   **页面不替换**（`main.js:2905`）；
3. 前端接着切会话、等首屏，然后按身份直查 DOM——行不在（它在第 25 条，首屏是最新 50 条），
   `waitUntil` 把 8000ms 的 `SWITCH_BUDGET_MS` 等满；
4. 超时后落 `scrollToMessage` 翻页腿，该腿再发一次定位（旧代码漏 `mid`，只能走 textPrefix 腿）。

修法（顺序即契约）：**先切会话（`enterSessionForLocate`，3s 前置预算，到点不阻塞定位）→ 发一次定位
（带 `mid`，`currentOffset` 取目标会话自己的分页档）→ 应答若仍判未应用则立刻补发一次**。实测从 8639ms
（旧脚本，同一条用例）降到 428ms，且全程只有一帧定位、帧内 `mid` 非空。

为什么不是「加大预算」或「先等首屏再定位」就够了：预算只是把症状等得更久；而「先等首屏」在首屏慢时
依然会把定位拖后。真正的前提只有「会话已切换（`activeSessionId === sid`）」，首屏只是避免落页被首屏
覆盖，因此它是**有界**的等待且超时照发。

### 复审打回：显式导航必须让阅读位守护让路（2026-12-12 第二轮）

真后端对「命中早于当前窗口且差距 ≤ MaxHistoryPage(500)」的定位返回 `replace=false` 的**前置补页**。
补页把 115 行插在当前窗口**上方**，目标行因此停在视口上方约 5500px。此时前端做两件错事：

1. `flashRow` 用平滑滚动过去（`+781ms` 发起），但阅读位守护的 `ResizeObserver` 为补页造成的布局
   增长**回写 `scrollTop`**（`persistence.js:2049`，`+783ms` 把视口拉回底部）——平滑滚动当场被取消，
   目标行永远停在屏幕外（实测 `rowTop=-5522`、`scrollTop=6005=scrollHeight-clientHeight`）。
2. 之后的用例用「逐帧直写 `scrollTop` 持续 1.5s」把行硬拖进视口再截图，把这个缺陷掩护掉了。

修法：显式导航前 `releaseHistoryAnchor(chat)` 叫停守护（`persistence.js` 新增导出，守护自身多存一个
`stop`）；长距离直接落位（平滑滚动在长距离上本就慢且极易被任何外来回写取消）；落地后
`holdRowInView()` 在 1.2s 内盯着这一行，离开可视区就瞬时对齐（分块挂载仍可能按「锚点还原」再改
`scrollTop`，实测 1.5s 内 `scrollTop` 从 132 漂到 694——守护把它纠回来，行始终在 351..439）。

判据同步升级：`rect` 必须完整落在聊天容器可视区内、1.5s 后仍在，且按 `data-mid` 追同一行（高亮类
1.8s 自动摘除，用类做 1.5s 复检会自欺）。mock 也改真语义：`currentOffset` 在场且命中在窗口之前 ⇒
`replace=false`；不这么改，前置补页这条路径在任何用例里都跑不到。

### 二审打回：首屏内的身份解析（2026-12-12 第三轮）

`revealLocator` 之前在「行已在 DOM」时用 `rowByMid(mid) || rowByLegacyAnchor(text)`——第一条
失配（LLM 侧与 UI 侧落戳差 1–5ms 是常态）就直接退到**文本扫描取首条**，于是更早的同文案行
（甚至另一角色的同文案行）被当成命中：探针实测 51ms、零请求、高亮第 393 条而目标在第 395 条。

修法把这条捷径换成与定位腿**同序**的判定：逐字节 `mid` → 同角色+同指纹+|Δts| ≤
`MID_TS_TOLERANCE_MS` 取最近 → 指纹不等就返回 null（交给定位腿/就地摊开，与 CS-SCN-007
一致）。文本扫描降级为「命中没有身份」或「行没有 `data-mid`」的兜底，并按角色过滤。
容差上限是 `web/js/messageIdentity.js` 的具名常量（与 Scala `MidTsToleranceMs` 同值 2000），
`chatSearch.js` 里不再出现字面量。快速路径保持**零请求**：容差腿只在精确 mid 未命中时走。

落点守护同时按建议修了两处：遇到用户输入（wheel/touchmove/pointerdown/keydown）立刻收手；
行比容器高时以「行顶可见」为满足条件并对齐行顶（此前 `rowFullyVisible` 永不成立，守护会把
行顶每帧拉回容器顶，用户约 1.2s 内滚不动）。

### 顺带修掉的既有夹具腐化（与本批无关但挡门禁）

`tests/search-full-paging.spec.mjs` 的 8 条腿在 base 上同样红，原因是三处**有日期的**契约变更没跟上：
`SEARCH_PAGE` 50→25（`7c8f2c99a`，2026-12-03）、续取改 cursor + 应答必须带 `indexGeneration`
（`1bd3c54b0`，2026-11-16）、手机层默认首页改 `messages` 后 `[data-chrome="search"]` 被消息页搜索条
遮挡（`d3b4044f7`，2026-12-08）。改夹具不改判据（仍要求首屏一页、逐段前进、翻到最早一条）。

## 四批路线图（批2 最小重放，批3 未落地）

- 批1（已落地）：身份锚 `mid` + 定位腿容差、唯一跳转腿 `revealLocator`、失败面收敛
  （就地摊开完整原文）。
- 批2（2026-12-20 最小重放）：检索面收敛（查询构造/命中形状单点）与实时行 `data-mid` 统一打标。
- 批3（性能与体验）：命中计数/分页语义统一、归档命中的「跳到压缩前快照」只读视图、
  以及搜索结果面的空态/降级态一致性。

## 批2 最小重放决定（2026-12-20）

本次只重放仍缺且与当前基线兼容的三块，不回放已被后续裁定取代的功能：

| 面 | 唯一出口 | 调用方 |
| --- | --- | --- |
| 浏览器查询构造 | `web/js/searchQuery.js#buildChatSearchParams/Url` | `chatSearch.js`、`socialSearchCore.js` |
| 浏览器命中归一化 | `web/js/searchQuery.js#normalizeChatHit` | 同上 |
| 应答体合法性判据 | `web/js/searchQuery.js#parseChatSearchBody` | 首屏、续取页与 Bot 索引腿 |
| 服务端参数与游标 | `ChatSearchSurface#fromParamMap/encodeCursor/decodeCursor` | `ChatSearchRoutes` |
| 服务端结果形状 | `ChatSearchSurface#hitJson/payloadJson` | `ChatSearchRoutes` |
| 时间界解析 | `ChatSearchSurface#parseTimeBound` | `ChatHistorySearchCore` |
| DOM 身份打标 | `web/js/messageIdentity.js#tagRowMid` | 历史回放腿与 `chat.js` 三类实时行 |

- ~~`stand recall --chat`~~ —— **已被 2026-12-18 裁定③取代**，不新增 CLI 检索面。
- ~~`sessions.ui_first_ts` 回放水位列及 `ReplayFloorSpec`~~ —— **已被 2026-12-18 裁定⑥取代**；
  分段历史归档下，只按 `.ui.json` 窗口地板排除会误伤归档段命中，留待 B2/B3 以分段边界重新设计。

实时行只在正文终态打标：`finishAi` / `finishAgent` 使用同一个终态时间戳，`renderUserBubble`
在行装配后打标。tool/ask/system 等非承载行不打标，继续走既有定位兼容腿。

## 残留与未覆盖（诚实清单）

- `search-full-paging.spec.mjs` 的 6 条失败在 base `915050156` 上**同样失败**（已实测
  对照），与批0 无关。
- `run-checks --profile static` 在 base 与批0 分支上同为 77/127，失败集合逐条相同。
- 批0 之前已裁掉的老消息仍不可定位（历史事实）。`ReplayProbe` 撤回后，批0 **不再自动**
  把它们标成归档命中：现只有 `ChatSearchAdapter` 的压缩前归档段会产出 `replayable:false`；
  「搜得到但定位不到」的其余情形要等批1 用 `locateHistoryAnchor` 的实测结果补标记。
- `tests/chat-search-unified-b0.spec.mjs` 的归档用例（③）用**注入的** `extra` 载荷
  （`origin:'archive'` / `replayable:false`）驱动前端，不依赖后端探针——撤回后仍成立。

## 三审打回：文本腿裁决（2026-12-12）

阻塞项是**一个回落**：`handleLocateHistoryAnchor` 在身份腿 `None` 时仍走 `textPrefix`
腿，应答于是不带 canonical `mid`；前端第 4 步把 `canonical` 退回成命中的 `mid`，而那个
身份的指纹与任何 DOM 行都不等 ⇒ 只能把 `SWITCH_BUDGET_MS`(8000ms) 等满（实测 8138ms /
8402ms，`3b13c4bef` 是 40ms）。

裁定：**回落到此为止**。带 `mid` 的请求只认身份腿，`None` = 不可回放 = `found=false`
（与「指纹相同 + 2s 内才是同一行的可信证据」「不可回放才是诚实结论」一致，前端按
CS-REQ-005 就地摊开原文）；`textPrefix` 腿只服务没带 `mid` 的请求。同一处回收也顺手关掉
第二个后果：正文被索引后改写时，文本腿会把幽灵命中硬指到同文案的邻近行（CS-SCN-007）。

前端留一条**防混部**兜底（旧后端 + 新前端）：应答 `found=true` 但不带 canonical `mid`
时立刻文本落点，不再按身份等——不能为一个永远不来的 `mid` 付 8 秒。

代价记账：带 `mid` 的幽灵命中从此不再有「文本腿猜一行」的机会，答案从「可能错的高亮」
变成「确定的不回放 + 就地摊开原文」。这是用**可预期**换掉**碰运气**，且与
CS-REQ-003 / CS-REQ-005 的失败面收敛一致。
