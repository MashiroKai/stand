# Screenshots — #5165/#5167 续做：回滚顶部折行 + 无截断=悬浮设计 + diff/token 并入「运行中」胶囊 + 底部让位

## Viewport

- Desktop `1440 × 900`，Mobile `390 × 844`（`isMobile: true`, `hasTouch: true`），各 light / dark 两主题，dpr 1。
- `before*.png` = 基线 `feat/base`（`c70ef940b` 导出的 web 树）；`after*.png` = 本分支最终树（已对齐 `c70ef940b`）。
- 四组合源图（含 `-light-light-*` 真明色 / `-dark-dark-*` 真暗色，以及 `composer` 视图）在
  `.stand/tmp/5165-delegate-followup-20261217/evidence/shots/`；读数在同目录上一级 `after-readings.json`
  （`bottomReadings` 字段含每个视图的底部让位实测）。

## Scenario

- 夹具与 `tests/delegate-live-banner-ui.spec.mjs` 同一套 boot mock：打开 delegate 会话弹窗（长会话标题
  「条几何纯扫描 · 无截断会话标题验证 ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 超长标题」+ 超长模型名
  `provider/very-long-model-name-abcdefghijklmnopqrstuvwxyz-0123456789`），注入 `agentStart` 进入运行态，
  依次喂 `delegateStatsUpdate` / `usageUpdate` / `agentToolEnd` 实时帧；`floating` 视图与 `popup` 视图
  都是同一弹窗**滚到底**后的画面（`scrollTop = scrollHeight`）。
- `before.png`（基线 `c70ef940b`，桌面 light popup）：上一轮把标题改成折行后，头部被撑成两行（原样式被破坏），
  正下方多出一枚独立统计小胶囊 `+159 -69 60.4k tok`；底栏状态胶囊无 diff/token。该独立小胶囊
  （`.bgagent-live-capsule`）同时是 `check-glass-unify` 的 G7a 违规：顶带半透明底 α=0.160 且无模糊。
- `before-mobile.png`（基线，手机 light popup）：标题折成 4 行撑高 heading，状态胶囊被推到折行标题之下，另有独立统计小胶囊。
- `before-desktop-floating.png` / `before-mobile-floating.png`（基线，滚到底）：内容不能从顶部胶囊下方穿过——
  手机模态顶垫 72px 把聊天滚动体压到 y=72，顶部内容被裁；桌面折行头部与独立统计胶囊压在内容上。
- `after.png`（本分支，桌面 light popup，滚到底）：桌面标题胶囊恢复原单行样式（`nowrap + ellipsis`、原高度），
  diff+token 并入底栏同一颗「运行中」状态胶囊：`运行中 · 5s +159 -69 60.4k tok`；独立统计小胶囊已删除。
  底部让位生效：底栏高 64px（`--bgagent-chat-reserve: 64px`），内容区 `padding-bottom/scroll-padding-bottom`
  = 64 + 12（呼吸缝）= 76px；最后一行「✓ 读取 — Verified bottom reserve」bottom=727.22 ≤ 底栏 top=745
  （净空 17.78px），完整露在悬浮底栏之上。
- `after-mobile.png`（本分支，手机 light popup，滚到底）：手机标题固定 48px 单行（`nowrap + overflow hidden + clip`，
  不折行不撑高）；diff+token 并入顶部同一颗状态胶囊；底部让位：底栏/安全区实测预留 66px，内容区底垫 78px，
  底行 bottom=759.97 ≤ 底栏 top=778（净空 18.03px），完整可见。
- `after-desktop-floating.png` / `after-mobile-floating.png`（本分支，亮色，滚到底）：悬浮设计——顶部胶囊
  （`pointer-events:none` + 透明 absolute 浮层）浮在内容之上，内容从胶囊下方穿过：桌面第 5 轮气泡
  top=120.34 / bottom=164.81 跨标题胶囊底缘 capBottom=141.5；手机第 5 轮气泡 top=63.22 / bottom=130.16
  跨状态胶囊底缘 capBottom=96；同时最后一行的 bottom 仍在底栏 top 之上（完整可见）。
- `after-desktop-dark.png` / `after-mobile-dark.png` / `after-desktop-dark-floating.png` / `after-mobile-dark-floating.png`：
  暗色主题同布局对照（单行标题 + 同一颗运行中胶囊 + 悬浮穿过 + 末行完整露出）。
- 贴底判定按**让位后的底边**（底栏上缘）算：`followBottomInset = padding-bottom − --bgagent-chat-reserve = 12px`
  （呼吸缝），`isNearBottom` 与 `shouldFollowBottom` 的几何腿用 `scrollBottomDistance − inset < 200`；
  实测新消息到达时仍自动贴底（桌面 scrollTop=maxScroll=628、手机 716），新末行 bottom 仍 ≤ 底栏 top。

## Fixture or command

```bash
# 基线取证（feat/base c70ef940b web 树导出；按预期红，展示旧缺陷现场）
git archive feat/base src/main/resources/web | tar -x -C <tmp>/base-web-c70ef940b --strip-components=4
node tests/delegate-live-banner-ui.spec.mjs \
  --web-root D:/stand/stand/.stand/tmp/5165-delegate-followup-20261217/base-web-c70ef940b \
  --tag before --out D:/stand/stand/.stand/tmp/5165-delegate-followup-20261217/evidence

# 本分支实跑：118/118 ALL GREEN（截图与 after-readings.json 同目录）
node tests/delegate-live-banner-ui.spec.mjs --tag after \
  --out D:/stand/stand/.stand/tmp/5165-delegate-followup-20261217/evidence

# 毛玻璃统一闸：基线 red（.bgagent-live-capsule），本分支 exit 0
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
