# 模型下拉清单状态机 — before / after（#4701）

对象：`composerCapsules.js` 模型胶囊下拉的清单状态（`catalog` / `catalogReceived` /
`activeSessionId` / 服务端 `getModelOptions` 回帧）。判据来源：#4694 只读排查坐实的四处缺陷 +
作者 2026-12-12 22:59「两项立刻派修」裁定。

## Before（改前树 `6331262a6`）

```mermaid
stateDiagram-v2
    [*] --> NoRequest: 无 activeSessionId
    NoRequest --> NoRequest: openMenu/refreshAll 被 if (sid) 挡住，永不发请求
    [*] --> EmptyRender: 切会话
    EmptyRender --> EmptyRender: catalog = [] + 立刻 renderMenu ⇒ 画出「未配置模型」
    EmptyRender --> AwaitFrame: 发 getModelOptions (仅当 sid 非空)
    AwaitFrame --> Dropped: 回帧 sessionId ≠ activeSessionId（切会话/重连竞态）
    Dropped --> EmptyRender: 整帧丢弃，无 loading 态、无兜底
    AwaitFrame --> Filled: 回帧 sessionId 恰好匹配
    AwaitFrame --> AwaitFrame: 服务端读错静默不回帧（无 handleErrorWith）
    Filled --> EmptyRender: 再切会话（清空 catalog）
    note right of EmptyRender
        胶囊读 modelSnapshot() 仍有 config 兜底 ⇒ 显示 gemini-4-neon
        菜单只读 catalog ⇒ 同一帧里显示「未配置模型」
    end note
```

## After（本批）

```mermaid
stateDiagram-v2
    [*] --> Requested: 无/有 activeSessionId 都发 getModelOptions（门禁拆除）
    Requested --> Loading: 打开菜单且未收到回帧、配置兜底为空 ⇒ '...'
    Requested --> ConfigFallback: 配置有 provider ⇒ 直接列 provider/模型（effectiveCatalog）
    Requested --> Filled: 任意 sessionId 的回帧（全局清单无条件接收）
    Filled --> Filled: 切会话不清空，只按 session id 去重补发请求
    ConfigFallback --> Filled: 回帧到达后以引擎清单为准
    Filled --> NoModel: 回帧 models 为空且配置兜底为空 ⇒ 「未配置模型」
    Requested --> NoModel: 同上（已收到回帧判定）
    Requested --> Filled: 服务端读路异常 ⇒ handleErrorWith 回一帧空 modelOptions
    note right of ConfigFallback
        菜单与胶囊同一份清单（catalog → fallbackCatalogOptions）
        空态不再把「还没问到」说成「没配置」
    end note
```

状态差异：改前存在「无请求」「回帧被丢」「清空后空渲染且无 loading」三条死路，改后每一条都
收敛到 loading 或 config 兜底；「未配置模型」只剩一个入口（已收到回帧 + 两处都空）。
