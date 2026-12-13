# Worktree Manifest — friend-manual-unread-clear-20261212

- Branch: `fix/friend-manual-unread-clear-20261212`
- Base: `6331262a6` (local `feat/base`), worktree `task-4702-82b5f9bc`
- Task: #4702 — 好友会话手动「标为未读」后绿标 `1` 永久不消（僵尸位 `conv-manual-unread`）根治
- Scope: 服务端「已读」语义单点（撤真实未读 + 撤手动未读位）+ 前端撤掉「只在无 `lastMessage` 才清」的死守卫 + 设备会话同族漏清 + Scala/Playwright 回归

## Modified / Added Files

### Server (single point: read = real cursor + manual-unread bit, same拍)
- `src/main/scala/nebflow/gateway/SocialRoutes.scala`: `POST /api/conversations/{id}/read` 变薄壳，判据与帧形收进新 `ConversationReadSemantics`（`readFrame` / `manualClearedFrame` / `apply`）——先撤手动位（拿「原本是否存在」），再推进上游游标；上游失败时**仍撤位**并只广播 `conversationUnreadChanged{manualUnread:false}`（不谎报 `unread:false`）。
- `src/main/scala/nebflow/neblink/social/ProfileDescriptions.scala`: `ConvManualUnreadStore.setManualUnread` 返回 `IO[Boolean]`（本次是否真有语义变更），供「幂等调用不广播」判据；无变更时不重写盘。

### Client (drop the unreachable guard; both legs always sent)
- `src/main/resources/web/js/messages.js`: 新增 `clearServerManualUnread(conversationId, hadManual)`；`markConvRead`（开窗/补齐）、`openConversation`、滑动手势「标为已读」、删除会话四处不再把撤位放在「无 `lastMessage`」的 `else` 里；`openDeviceConversation` 补同族漏清（设备会话已读上报打服务端行 id，撤不到 `dev:<id>` 这条会话键上的位）。

### Tests
- `src/test/scala/nebflow/gateway/ConversationReadSemanticsSpec.scala` (new): 3 例 — 撤位后盘上不含该会话且重启不复活、上游失败仍撤位且不谎报、无位时失败零广播/成功仍广播。
- `tests/mark-unread-multi-client-sync.spec.mjs`: 夹具加 `readFails`（`POST /read` → 502 且不动手动位）+ 请求账本；新增回归用例覆盖开窗与滑动手势两个入口，刷新（`syncManualUnreadConversations()`）后绿标不复活。

## Verification

- `sbt testOnly nebflow.gateway.ConversationReadSemanticsSpec nebflow.gateway.session.MarkUnreadMultiClientSyncSpec`: **Passed: Total 6, Failed 0**.
- `node scripts/build-web.mjs`: **OK** (388 sources, orphans 0, unregistered 0).
- `playwright test tests/mark-unread-multi-client-sync.spec.mjs`: **2 passed**；同用例在 `HEAD`（修前）`messages.js` 下 **1 failed**（从未发过 `PUT manual-unread {unread:false}`）。
- `scalafmtCheck` / `Test/scalafmtCheck`: PASS。
- checkJs: 324 → 324 全域诊断、`messages.js` 8 → 8（本批零新增；该闸在 `feat/base` 与主目录本就红）。

## Evidence

- `D:\stand\stand\.stand\tmp\task-4702-82b5f9bc\evidence\` — `playwright-after-pass.txt`、`playwright-prefix-fail.txt`、`scala-tests.txt`、`build-web.txt`、`tsc-before.txt`、`tsc-after.txt`、`preexisting-reds.md`（存量红对照与逐条取证法）。
