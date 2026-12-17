# Screenshots — #5165/#5167 续做：回滚顶部折行 + 无截断=悬浮设计 + diff/token 并入「运行中」胶囊

## Viewport

- Desktop `1440 × 900`，Mobile `390 × 844`（`isMobile: true`, `hasTouch: true`），各 light / dark 两主题，dpr 1。
- `before.png` = 基线 `feat/base`（`a3a0912a6` 导出的 web 树）；`after.png` = 本分支最终树（已对齐 `a3a0912a6`）。
- 四组合源图（含 `-light-light-*` 真明色 / `-dark-dark-*` 真暗色，以及 `composer` 视图）在
  `.stand/tmp/5165-delegate-followup-20261217/evidence/delegate-live-banner-ui/shots/`。

## Scenario

- 夹具与 `tests/delegate-live-banner-ui.spec.mjs` 同一套 boot mock：打开 delegate 会话弹窗（长会话标题
  「条几何纯扫描 · 无截断会话标题验证 ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 超长标题」+ 超长模型名
  `provider/very-long-model-name-abcdefghijklmnopqrstuvwxyz-0123456789`），注入 `agentStart` 进入运行态，
  依次喂 `delegateStatsUpdate` / `usageUpdate` / `agentToolEnd` 实时帧；`floating` 视图是同一弹窗真实滚动后的画面。
- `before.png`（基线 `a3a0912a6`，桌面 light popup）：上一轮把标题改成折行后，头部被撑成两行（原样式被破坏），
  正下方多出一枚独立统计小胶囊 `+159 -69 60.4k tok`；底栏状态胶囊无 diff/token。该独立小胶囊
  （`.bgagent-live-capsule`，`mobileLayer.css:7300` on `a3a0912a6`）同时是 `check-glass-unify` 的 G7a 违规：顶带半透明底 α=0.160 且无模糊。
- `before-mobile.png`（基线，手机 light popup）：标题折成 4 行撑高 heading，状态胶囊被推到折行标题之下，另有独立统计小胶囊。
- `before-desktop-floating.png` / `before-mobile-floating.png`（基线，滚动后）：内容不能从顶部胶囊下方穿过——
  手机模态顶垫 72px 把聊天滚动体压到 y=72，顶部内容被裁；桌面折行头部与独立统计胶囊压在内容上。
- `after.png`（本分支，桌面 light popup）：桌面标题胶囊恢复原单行样式（`nowrap + ellipsis`、原高度），
  diff+token 并入底栏同一颗「运行中」状态胶囊：`运行中 · 4s +159 -69 60.4k tok`；独立统计小胶囊已删除。
- `after-mobile.png`（本分支，手机 light popup）：手机标题固定 48px 单行（`nowrap + overflow hidden + clip`，
  不折行不撑高）；diff+token 并入顶部同一颗状态胶囊：`运行中 · 4s +159 -69 60.4k tok`（tabular-nums，无溢出/截断）。
- `after-desktop-floating.png` / `after-mobile-floating.png`（本分支，滚动后）：悬浮设计——顶部胶囊浮在内容之上，
  内容从胶囊下方穿过；手机 `.flow-agent-chat` 从模态 y=0 起（`chatY=0=modalY`，静止首条让位 104px），
  滚动后实测气泡 `top=70.34 < capBottom=96 < bottom=137.28`（`passesUnderCapsule=true`）。
- `after-desktop-dark.png` / `after-mobile-dark.png` / `after-desktop-dark-floating.png` / `after-mobile-dark-floating.png`：
  暗色主题同布局对照（单行标题 + 同一颗运行中胶囊 + 悬浮穿过）。

## Fixture or command

```bash
# 基线取证（feat/base web 树导出；按预期红 32 FAIL / 94 checks，展示旧缺陷现场）
git archive feat/base src/main/resources/web | tar -x -C <tmp>/base-web-a3a0912a6 --strip-components=4
node tests/delegate-live-banner-ui.spec.mjs \
  --web-root D:/stand/stand/.stand/tmp/5165-delegate-followup-20261217/base-web-a3a0912a6 \
  --tag before --out D:/stand/stand/.stand/tmp/5165-delegate-followup-20261217/evidence/delegate-live-banner-ui

# 本分支实跑：94/94 PASS（截图与 after-readings.json 同目录）
node tests/delegate-live-banner-ui.spec.mjs --tag after \
  --out D:/stand/stand/.stand/tmp/5165-delegate-followup-20261217/evidence/delegate-live-banner-ui

# 毛玻璃统一闸：基线 red（G7a mobileLayer.css:7300 .bgagent-live-capsule），本分支 exit 0
node scripts/check-glass-unify.mjs
```

![before](before.png)

![after](after.png)

![before-mobile](before-mobile.png)

![after-mobile](after-mobile.png)

![before-desktop-floating](before-desktop-floating.png)

![after-desktop-floating](after-desktop-floating.png)

![before-mobile-floating](before-mobile-floating.png)

![after-mobile-floating](after-mobile-floating.png)

![after-desktop-dark](after-desktop-dark.png)

![after-mobile-dark](after-mobile-dark.png)

![after-desktop-dark-floating](after-desktop-dark-floating.png)

![after-mobile-dark-floating](after-mobile-dark-floating.png)
