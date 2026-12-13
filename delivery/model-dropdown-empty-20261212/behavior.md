# 模型下拉交互行为 — before / after（#4701）

判据来源：#4694 只读排查坐实的四处缺陷与作者派修裁定。消费面 = 主输入条模型胶囊的网络下拉
（含 Ask 输入条同款选择器）。

## Before（改前树 `6331262a6`）

```mermaid
flowchart TD
    A[点模型胶囊] --> B{有 activeSessionId?}
    B -- 否 --> C[不发 getModelOptions]
    B -- 是 --> D[发 getModelOptions]
    C --> E[renderMenu 只遍历内存 catalog]
    D --> E
    E -->|catalog 空| F[灰行: 未配置模型]
    D --> G{回帧 sessionId 等于当前会话?}
    G -- 否 --> H[整帧丢弃, catalog 仍空]
    G -- 是 --> I[catalog 有值, 列出 provider]
    H --> F
    J[切会话] --> K[catalog = [] + 立刻 renderMenu]
    K --> F
    L[服务端读错] --> M[静默不回帧]
    M --> F
```

- 胶囊文案与下拉在同一帧互相矛盾：胶囊 `gemini-4-neon`，下拉「未配置模型」。
- 无会话、切会话、WS 重连、服务端读错四条路径都落到同一句假话，且没有任何加载态可区分。

## After（本批）

```mermaid
flowchart TD
    A[点模型胶囊] --> B[无条件发 getModelOptions: sessionId 可能为空]
    B --> C[renderMenu 读 effectiveCatalog: 引擎清单 → 配置兜底]
    C -->|配置有 provider| D[列出 provider 行]
    C -->|两处都空且未收到回帧| E[灰行: ... 加载态]
    C -->|两处都空且已收到回帧| F[灰行: 未配置模型]
    D --> G[进二级列出该 provider 模型]
    H[任意 sessionId 的回帧] --> I[全局清单无条件接收]
    I --> C
    J[切会话] --> K[不清空清单, 仅按 session id 去重补发一次请求]
    K --> C
    L[服务端读错] --> M[回一帧空 modelOptions, 记 warn]
    M --> F
```

行为差异只有「空态说什么」与「什么时候能拿到清单」：可点行列集、二级层级、选中态回写
（`setModel` 会话 override）、Esc/点外收起、胶囊与菜单的同源显示都逐条不变；新增的只有
loading 态与配置兜底两条此前不存在的可见结果。
