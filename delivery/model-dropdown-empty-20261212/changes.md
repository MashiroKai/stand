# 模型下拉「未配置模型」误报根除 — 变更说明（batch: model-dropdown-empty-20261212 · #4701）

## What

- 前端 `src/main/resources/web/js/composerCapsules.js`：
  - 新增 `effectiveCatalog()`（= 引擎全局 `modelOptions` 清单 → 配置兜底 `fallbackCatalogOptions()`），
    菜单 `renderMenu()` 的一级/二级列表改为读它；`labelFor()` / `resolveRefInCatalog()` /
    `firstConfiguredModelRef()` 同口径（这些原本只认内存 `catalog`，与胶囊 `modelSnapshot()`
    的 config 兜底不一致）。
  - 空态二分 `catalogEmptyState()` + 共用行 `appendCatalogEmptyRow()`：只有「已收到回帧 +
    全局清单为空 + 配置兜底为空」才是「未配置模型」，此前一律 loading（`...`，同胶囊语义）；
    主输入条与 Ask 输入条共用这一行。
  - `openMenu()` / `refreshAll()` 去掉 `if (sid)` 门禁：无 `activeSessionId` 也发
    `getModelOptions`（服务端空 sessionId 回全局清单）；`refreshAll()` 不再
    `catalog = []` + 立刻 `renderMenu()`，改为只按会话 id 去重补发请求（`catalogRequestSid`），
    菜单开着时随镜像重画。
  - `onMessage('modelOptions')` 去掉 `msg.sessionId === activeSessionId` 严格过滤：全局清单
    无条件接收（与 `main.js` 同帧写 `defaultModelRef`/`allModelRefs` 同口径），会话级字段仍由
    `main.js` 按 `msg.sessionId` 落进各自镜像表，本模块读 `modelSnapshot(activeSessionId)`。
- 后端 `src/main/scala/nebflow/gateway/WsConfigHandlers.scala`：`handleGetModelOptions` 包
  `handleErrorWith`，异常时 `logger.warn` 并回一帧合法 `modelOptions`（空 `models` + 回显
  `sessionId` + follow 语义的思考/安全档位），原逻辑改名 `handleGetModelOptionsOrRaise`。
  协议字段零变更、正常路径零变更。
- 测试：新增 `tests/input-model-menu-config-fallback.spec.mjs`（10 项，覆盖 config 兜底、
  服务端不回帧、无 `activeSessionId`、异 `sessionId` 晚到回帧、loading/no-model 二分）；
  实拍对照落在本批 `before.png` / `after.png`。

## Why

作者在 #4694 只读排查后拍板立刻派修（引用「两项立刻派修 + 立清眼前绿标」）：输入框点模型选择器
弹出的「未配置模型」是**假话**——同一帧里胶囊正显示 `gemini-4-neon`。根因是两处数据源不一致：
胶囊有 `parsedConfig.llm.providers` / `fallback.preferred` 兜底，菜单只遍历内存 `catalog`，
而 `catalog` 会被四处打空：`if (sid)` 门禁不发请求、回帧被会话 id 过滤整帧丢弃、切会话先清空
再渲染（回帧前画空态）、服务端读错静默不回帧。空态还不会区分「还没问到」，因此一句话把
「未配置」栽给了配置本身。

## Impact

- 用户可见：只要配置里有 provider，模型下拉就一定列出服务商与模型，不再出现「未配置模型」；
  请求在途时显示 loading（`...`），真零 provider 且已收到回帧时才说「未配置模型」。
  无激活会话、切换会话、WS 重连后的下拉同样不再空白。
- 不可见但相关：全局清单不再随会话切换被清空或丢弃，`getModelOptions` 读路异常时客户端必定
  收到一帧（不再永久悬空）；会话级 override / bot 默认值的作用域不变（仍按 `msg.sessionId`
  落表，`modelSnapshot` 只取当前会话）。
- 风险面：菜单渲染清单从「只认引擎帧」变为「帧 → 配置兜底」，配置里有但引擎未回报的 provider
  现在也会出现（这正是 #4701 要的语义，且与胶囊一致）；未改任何协议字段、CSS 与点击行为。
