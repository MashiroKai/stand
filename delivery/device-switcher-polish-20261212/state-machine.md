# 切换清单的可见性状态机 — before / after

判据来源：作者 2026-12-12 16:25 裁定②（离线设备不显示、未知同口径、只剩本机照常出本机行）。
状态取自 `/api/neblink/status` 的 `device`（本机）与 `peers[].online`（对端读数）。

## Before（本批前）

```mermaid
stateDiagram-v2
    [*] --> ReadPeers
    ReadPeers --> SelfRow: device.id 存在
    ReadPeers --> EmptyCopy: 无 device.id
    SelfRow --> SelfCurrent: 渲染「本机」标记（不可点）
    ReadPeers --> PeerOnline: peers[].online === true
    ReadPeers --> PeerOffline: peers[].online === false
    ReadPeers --> PeerUnknown: peers[].online 缺失
    PeerOnline --> Switchable: 可整行点击切换
    PeerOffline --> DisabledOffline: 置灰 + 「离线」+ 空心环（常驻行）
    PeerUnknown --> DisabledUnknown: 置灰 + 「未知」+ 警示黄（常驻行）
    Switchable --> [*]
    DisabledOffline --> [*]
    DisabledUnknown --> [*]
    SelfCurrent --> [*]
    EmptyCopy --> [*]
```

四类行同时可渲染：本机、在线对端、离线对端、未知对端。

## After（本批）

```mermaid
stateDiagram-v2
    [*] --> ReadPeers
    ReadPeers --> SelfRow: device.id 存在
    SelfRow --> SelfCurrent: 渲染「本机」标记（不可点、零空态文案）
    ReadPeers --> PeerOnline: peers[].online === true
    ReadPeers --> Filtered: peers[].online === false（离线）
    ReadPeers --> Filtered: peers[].online 缺失（未知）
    PeerOnline --> Switchable: 可整行点击切换（右槽无文字无箭头，语义走 aria-label）
    Filtered --> [*]: 整行不渲染
    Switchable --> [*]
    SelfCurrent --> [*]
```

只剩两个可达渲染态：本机行与在线对端行。离线与未知**合并进同一个 `Filtered` 终态**
（不渲染、不置灰、不出状态词）；本机恒在、且只剩本机时零空态文案（`deviceNone` 只在
连本机读数都拿不到时出现）。读数层不参与过滤（仍如实返回三态），过滤只发生在渲染面。
