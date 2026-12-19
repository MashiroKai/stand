# Behavior

## Before

- 会话只保留 `.ui.json` 窗口 `MaxStoredUiMessages=1600` 条；裁剪/收缩时窗口首部更早的消息被直接丢弃，无归档、无恢复路径。
- WS/REST 历史分页只能翻到窗口顶端；`beforeIndex` 到达窗口首部即 `hasMore=false`。
- 到顶只显示「— 没有更多消息 —」，不区分是否曾丢失更早消息；无归档段区分。
- `total` 仅表示当前窗口长度；`locateUiMessageIndex*` 只理解窗口内下标。

```mermaid
flowchart LR
    A[".ui.json 追加"] -->|超过 1600 条| B["裁剪窗口首部（直接丢弃）"]
    B --> C["剩余 1600 条"]
    C --> D["历史分页仅到窗口顶端"]
```

## After

- 裁剪前先把窗口首部被裁消息按全局序号写入 `history/seg-<gen>.json`（+ `.idx` + `manifest.json`）；归档落盘成功后才原子重写裁剪后的 `.ui.json`。
- 归档失败：本轮不裁剪、写回未裁窗口（不丢行），标 `archiveDegraded=true`，下次 flush 重试。
- 历史分页按全局序号透明接续：归档 `[0, archivedCount)` + 活跃窗口 `[archivedCount, total)`，跨段/跨窗口边界无缝拼接；`total = archivedCount + windowLen`；裁剪只前移 `windowBaseOrdinal`，`cursor_stale` 仅结构变更。
- 到顶文案三态：`lostBefore==0` →「— 没有更多消息 —」；`lostBefore>0` →「更早的 N 条已无法恢复」；`lostBeforeUnknown`（`lostBefore=null`）→「更早的消息已无法恢复（数量未知）」。
- 归档行渲染带 `data-nf-archive="1"`，归档段顶部插入唯一淡分隔「以下来自历史归档」，随上滑补页上移。

```mermaid
flowchart TD
    A["append / flush 需要裁剪"] --> B["按全局序号写 seg-<gen>.json（临时→fsync→rename）"]
    B --> C["生成 .idx + 原子写 manifest.json"]
    C --> D{"归档是否成功"}
    D -->|是| E["原子重写裁剪后的 .ui.json（前移 windowBaseOrdinal）"]
    D -->|否| F["不裁剪：写未裁窗口 + archiveDegraded=true，下次重试"]
    E --> G["getHistoryPage：段/窗口/跨边界按全局序号拼接"]
    G --> H{"到顶状态"}
    H -->|lostBefore=0| I["— 没有更多消息 —"]
    H -->|lostBefore>0| J["更早的 N 条已无法恢复"]
    H -->|未知| K["更早的消息已无法恢复（数量未知）"]
```

```mermaid
sequenceDiagram
    participant U as 前端上滑
    participant W as WS/REST
    participant S as SessionStore
    participant A as history/ 归档
    U->>W: getHistory(beforeIndex=2580, limit=50)
    W->>S: getHistoryPageWithMeta(2580, 50, maxBytes)
    S->>A: 读 seg 段范围（.idx 切片）
    S->>S: 拼接活跃窗口，页字节/单消息裁剪
    S-->>W: messages + offset=2530 + archivedCount/windowBaseOrdinal/lostBefore
    W-->>U: 帧（归档行 + 窗口行 + 元数据）
    U->>U: 归档行 data-nf-archive，插唯一「以下来自历史归档」分隔
```
