# 胶囊现场入口 / 查看签 状态机（Before / After）

## Before

```mermaid
stateDiagram-v2
    [*] --> NoProjection: 引擎无 liveView 投影
    NoProjection --> NoProjection: 顶部胶囊只有 3 枚常驻项（nth-child(n+4) 截断，桌面同样被砍）
    NoProjection --> AlwaysEntry: #live-sessions-entry-btn 恒显（灰钮占位）
    AlwaysEntry --> TicketWait: 点击「查看」后才向后端索票（开签前无占位）
    TicketWait --> LiveTab: ticket 到达 → 才 openWorkspaceItem 开签
    TicketWait --> ToastOnly: ticket 失败 → 仅 toast，无签
```

- Before：没有 `liveView` 投影，前端无从得知 CU/BU 是否正在工作；`live-view` 胶囊项不存在，全局入口恒显；
  「查看」点击无即时反馈（ticket 回来前页面无变化），失败只有 toast。

## After

```mermaid
stateDiagram-v2
    [*] --> S0
    S0: S0 无活跃现场（不渲染 live-view 按钮）
    S1: S1 出现条件成立（active && viewable ≥ 1）
    S2: S2 已显示（1 枚按钮 + 计数徽标 N）
    S3a: S3a 单目标查看页（乐观开签 → 加载态 → 实时）
    S3b: S3b 多目标选择层（桌面 menu / 手机底部面板）
    S4: S4 宽限等待（空轮询 2 次且 >5s）
    S5: S5 TTL 到期 / 全目标失活
    S6: S6 强制清理（invalidate / 断线 / 重启）
    S7: S7 末帧存档（已失活 · 非直播）
    S0 --> S1: 动词开始/结束 touch 活跃钟
    S1 --> S2: ≤1s 占最左槽（手机端 P4 自动任务让位）
    S2 --> S3a: 单目标点击（立即开占位签）
    S2 --> S3b: 多目标点击
    S3b --> S3a: 选中目标
    S2 --> S4: 轮询投影变空
    S4 --> S2: 宽限内恢复
    S4 --> S5: 宽限到期仍空
    S5 --> S0: visible=false（≤3s 按钮消失）
    S2 --> S6: invalidate / WS 断线（fail-closed）
    S6 --> S0: 立即隐藏
    S3a --> S7: 目标失活 / 断开（保留末帧 + 横幅）
    S7 --> S3a: 用户再次点击（固定槽替换旧末帧签）
```

- After：引擎在 `liveSessionsResult.liveView` 单点给出 `visible/count/kinds/targets`；TTL（CU 90s / BU 120s）+ 显式
  invalidate 决定 S0/S5/S6/S7；点击即开占位签（S3a 先 `openOptimisticWatchTab` 加载态，ticket 到达填充实时，
  失败在占位签内 `failWatchTab` + 重试），不空白页。
