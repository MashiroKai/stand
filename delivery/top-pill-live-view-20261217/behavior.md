# 查看链路行为对比（Before / After）

## Before

```mermaid
sequenceDiagram
    participant U as 用户（桌面/手机）
    participant P as 顶部胶囊 / 入口
    participant LS as liveSessions 面板
    participant WS as 网关 WS
    participant C as Canvas
    U->>P: 点击「查看」
    Note over P: 无 liveView 投影：入口恒显（灰钮）；无现场时也占位
    P->>WS: 无 ticket 前无占位签
    P->>WS: cuWatchTicket / browserWatchTicket
    WS-->>P: ticket 成功 → 才 openWorkspaceItem（此前无反馈）
    WS-->>P: ticket 失败 → 仅 toast，无签
    P->>C: 打开实时页（等待期间用户只见原页面不变）
    Note over P: nth-child(n+4) 截断：桌面/手机都被砍到 3 枚；目标关闭后无统一失效投影
```

## After

```mermaid
sequenceDiagram
    participant U as 用户（桌面/手机）
    participant P as 顶部胶囊（live-view 条件项）
    participant WS as 网关 WS（liveView 投影）
    participant LS as liveSessions 面板 / 全局入口
    participant C as Canvas 查看签
    Note over WS: CU/BU 动词前后 touch 活跃钟（CU TTL 90s / BU 120s）；<br/>关闭/TTL/会话终态 invalidate
    WS-->>P: liveSessionsResult.liveView（visible/count/kinds/targets）
    P->>P: visible=true → 占最左槽（手机 P4 自动任务让位 ≤3）
    LS->>LS: #live-sessions-entry-btn 同源显隐
    U->>P: 点击「查看」（单目标直达 / 多目标选择层）
    P->>C: 立即 openOptimisticWatchTab → 加载占位签（不等 ticket）
    P->>WS: cuWatchTicket / browserWatchTicket
    alt ticket 成功
        WS-->>P: ticket → 占位签填充实时画面（_watchState=live）
    else ticket 失败 / 超时
        WS-->>P: error
        P->>C: failWatchTab：签内明确失败态 + 重试按钮 + toast
    end
    WS-->>P: 目标失活/关闭 → liveView.count 降/消失（≤3s）；断线立即隐藏
    P->>C: 已开签显示末帧 + 「已失活 · 末帧存档（非直播）」
```
