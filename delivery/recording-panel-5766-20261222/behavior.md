# 录音面板四修批（#5766）— 行为对照

## Before

1. 缺失录音：列表可见、点开/重试 404 红字报死（`RECORDING_NOT_FOUND`，作者实拍
   rec-37119826）。
2. 被重启打断的转写：行状态只显示「失败」，看不出可恢复；重试钮存在但重试必 404
   （owner 登记表缺行）。
3. 手机列表悬浮「开始录音」FAB：scroll-end 末端垫底 + `::after` 渐隐遮罩，滚动中途
   行文字从 FAB 下穿过（作者实拍压字）。
4. 转发钮字形三处不一致：手机左滑三钮与长按菜单 = lucide `forward` 折线字形
   （B批 cc939e99b），桌面文稿 FAB = 曲线箭头（#5454 单源）；桌面右键菜单转发项
   走 lucide 字形。

## After

1. 后端启动补登 owner 缺行（`adoptMissingResources` → `LocalAccountSub` 哨兵，
   只补缺不覆盖）；前端兜底：404 幽灵行就地清除 + 中性提示——列表与详情、
   加载臂与全部动作臂（retry/forward/cancel/export）同口径。
2. 打断行/详情直接亮「转写被重启打断」+ 提示「录音还在，重试即可。」+ 重试钮
   （补登后重试真正可达后端）。
3. 滚域视口让位：`body.mobile-layer .mobile-page:has(.rm-fab-primary.stand-fab--bc:not([hidden])) .mobile-page-body`
   margin 让位（≥80），盒子止于 FAB 带上方——任何滚动位不压字。
4. 四个转发消费点（左滑 / 长按菜单 / 桌面右键菜单 / 两个文稿 FAB）全部
   forwardIcon.js 单源曲线箭头（`data-icon="forward-entry"`，spec 断言 `path d` 全等），
   `RECORDING_ICON.forward` 的 size 参数退役（尺寸由宿主 CSS 单点）。

```mermaid
flowchart LR
    A[列表/详情遭遇 404] -->|Before 红字报死| B["rm-note--err + 幽灵行残留"]
    A -->|After isGhostNotFound| C["dropGhostRow 就地清除"]
    C --> D[中性 rm-note 提示]
    C --> E["详情态复位 + destroyAudio + nav.pop"]
    F[重启 resumeOnBoot] -->|Before| G[owner 缺行 ⇒ 点开 404]
    F -->|After| H[adoptMissingResources 补登 local 哨兵]
    H --> I[点开/重试恢复可用]
```

测试面：`node --test recording-panel-core/api-core`（31 pass）+ redesign spec 145 PASS
（含 4 条 ghost 断言、5 处统一曲线断言、FAB 让位几何断言）+ panel-ui spec 124 PASS
+ `sbt testOnly nebflow.gateway.RecordingTasksSpec`（补登回归）。
