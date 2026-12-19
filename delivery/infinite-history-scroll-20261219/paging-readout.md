# Mashiro 会话分页只读读数（已脱敏：仅保留计数/字节/游标）

- 会话 id：`d7c3cb54-dd90-4f3f-bbf6-e7898c425cff`（bot-default Bot 会话）
- 会话文件：`D:\stand-data\sessions\d7c3cb54-dd90-4f3f-bbf6-e7898c425cff.ui.json`（约 20.3 MB，只读流式）
- 采样时刻：2026-12-19 约 16:40（+08:00）
- 方法：`evidence/measure_paging.py` 按 `SessionStore.getHistoryPage` + `trimHistoryPageByBytes`（512 KiB，`fileChanges` 投影去 diff）规则重放；未访问 `:6138`。

| 项 | 读数 |
|---|---|
| TOTAL | 1600 |
| 类型计数 | tool 1258 / user 181 / ai 118 / askUser 31 / askPermission 10 / system 2 |
| INITIAL limit=20 | offset=1580，count=20，bytes=200850，hasMore=True |
| INITIAL limit=50 | offset=1550，count=50，bytes=272614，hasMore=True |
| PAGE step=1 | beforeIndex=1550 → offset=1500，count=50，bytes=325137，hasMore=True |
| PAGE step=2 | beforeIndex=1500 → offset=1450，count=50，bytes=344257，hasMore=True |
| PAGE step=3 | beforeIndex=1450 → offset=1400，count=50，bytes=295363，hasMore=True |
| PAGE step=30 | beforeIndex=100 → offset=50，count=50，bytes=160421，hasMore=True |
| PAGE step=31 | beforeIndex=50 → offset=0，count=50，bytes=322494，hasMore=False |
| 结果 | REACHED_OFFSET 0，共 31 页，全程无字节裁剪 |
