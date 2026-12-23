# 未读算法修复批 · 改动表与验证

- 台账：作者 2026-12-23 22:11 网页控制台报障（前批 #4328 的引用提交 2b5a60483 本仓不存在，`git log --all` 无对应未读提交——引用以本批现场取证为准）
- 分支：`feat/unread-algo-fix-20261223`，自 feat/base `84d4ce1b7` 切出；提交 `31c34442d`
- 纪律：不改 VERSION、不 push、不打 tag；无 Scala 改动不涉 sbt；MANIFEST.md 顶部追加批记录

## 改动表

| 文件 | 变化 | 行级要点 |
| --- | --- | --- |
| `src/main/resources/web/js/messages.js` | +118/-7 | ① `reportConversationRead` 唯一写口 + `sendReadReport` 发送腿 + `pendingReadReports`（有界 50）+ `flushPendingReadReports`（每拍重发，游标升级行末条，直发绕免发闸）；② `refreshConversations` 合并落定后开窗自愈（开着 ∧ 非 device ∧ 无手动位 ∧ unread>0 ⇒ `markConvRead` 单点）+ 收尾 flush；③ `markConvRead` 游标取窗口末条 ∨ 行末条较大者；④ 4 个旧 `.catch(()=>{})` 调用点（markConvRead / WS 开窗帧 / 行滑动标已读 / 清会话）+ 设备腿 `markDeviceConvRead` 全部收口同一写口；⑤ 「标为未读」腿作废该会话停泊项 |
| `tests/unread-read-report-retry.test.mjs` | 新 259 行 | node --test + vm 切片自源码（本仓范式）：停泊/撤泊/水位只增、成功腿不撤更大水位、flush 重发+游标升级、空停泊零动作、markConvRead 游标 max 判据、单写口结构断言（`api.markConversationRead` 全文件仅发送腿 1 处、fire-and-forget 绝迹）、开窗自愈语义切片求值（关着/设备/手动位不误清） |
| `MANIFEST.md` | 顶部追加批记录 | 根因/修法/验证三段 |

## 验证读数（全部实测，证据 `.stand/tmp/unread-algo-fix/evidence/`）

| 门 | 结果 |
| --- | --- |
| `node --test tests/unread-read-report-retry.test.mjs`（修后） | **8/8 绿**（after-output.txt，exit 0） |
| 同 spec 对 HEAD 修前源码（before/） | **红**（before-output.txt，exit 1——重试机制不存在） |
| `before-after-probe.mjs` 行为探针 | 修前失败后零重发；修后第 2 拍重发成功基线清零（probe-output.txt） |
| `node --check messages.js` | OK |
| `check-js-types.mjs`（需 node_modules，junction 复用主检出） | 本批触碰文件不在 FAIL 列；9 个 FAIL 全为本批未触碰文件既有基线漂移（recording/*、pcControl、localObjectStore、tokenComplete、main.js） |
| 邻批回归 `mark-unread-multi-client-sync.spec.mjs`（#4702） | 判据面核对：`readPosts > 0` 与手动位两腿语义不受影响 |
| `check-delivery.py --manifest-only` | 见 evidence 目录 MANIFEST 台账 |

## 影响面

- 好友/群/设备三域已读上报失败从「静默丢失」变「停泊重发直到成功」；同 id 幂等（服务端 `setRead` 取 max），重发零新增接口、零后端改动。
- 开窗自愈只影响「当前开着」的会话行（帧路径同语义扩面），关着的会话零动作；设备域与手动标未读显式意图均受闸保护。
- 风险面：上游持续不可达时每拍一次重发 POST（30s 节拍，与既有轮询同量级）；停泊表有界 50 FIFO。
