# Unified chat search

聊天检索的四个入口（聊天页放大镜、消息页/桌面消息面板搜索条、手机搜索页、`stand recall`）
最终共用**一条索引查询腿 + 一套命中处置契约**。本 change 立的是这条契约与四批路线图；
**批0 在本 diff 内落地**，批1–批3 作为未勾选任务留在同一份规划里，不另起 change。

作者报障（2026-12-11）两条同一根因的两个面：

1. 聊天页右上角放大镜搜到 Bot 消息，点进去弹 toast「未能在会话中定位该消息」；
2. 消息页搜索条很慢。

已核实的三个机制（不是推测，见 design.md 的取证清单）：

- `RecallEngine.trim` 产出的索引 snippet 会压平空白，前端把它当 `textPrefix` 发给
  `locateHistoryAnchor`，而后端 `SessionStore.locateUiMessageIndex` 用**原始正文**
  `String.contains` 比对 ⇒ 正文前 80 字里有换行就失配 ⇒ `found=false` ⇒ 失败 toast。
- `SessionStore.MaxStoredUiMessages` 裁剪 `.ui.json`，而索引源是 `<sid>.json`（未裁剪）
  ⇒ 存在「搜得到、回放窗口无原位」的命中，而生产路径上 `extra.origin` 恒为
  `"memory-db"`，前端**无法区分**这类命中，只能走定位腿并失败。
- 消息页 Bot 腿逐 Bot 拉 `/api/sessions/{sid}/history?latest=true&limit=200` 在前端
  `includes`：既慢又只覆盖最新 200 条。

批0 只做**止血**（三项），不改检索排序/分词/索引 schema，不删旧全扫腿。
