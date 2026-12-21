# 录音面板四修批（#5766）— 修前/修后实拍对照

## Viewport

- 手机 **390×844**（Playwright `isMobile` + `hasTouch` 仿真）与桌面 **1440×900**（无触摸），
  亮/暗两档由 `colorScheme: light / dark` 仿真，`deviceScaleFactor: 1`。
- 取景 = 录音面板真实页面截图（零端口真实页面闸；同一夹具、同一视口，唯一变量 =
  被服务的前端代码树：修前 = feat/base `815d9cc17` pristine worktree，修后 = 本分支）。
- `before.png` / `after.png` = 手机**长按原位菜单** · 亮色档（转发钮字形对比的主证据）。

## Scenario

四个消费点/修复点的实拍对照：

1. **转发钮统一（item 4）**：修前手机长按菜单与左滑三钮的「交给智能体」= lucide
   `forward` 折线字形（B批 cc939e99b 引入 `RECORDING_ICON.forward = statusIcon('forward')`，
   破 2026-12-19 14:22「转发图标用这个曲线箭头」单源裁定）；修后 = forwardIcon.js
   单源曲线箭头（`data-icon="forward-entry"`，spec 断言 `path d` 全等）。
   桌面右键菜单（`iconSvg` 直供）与桌面横拖三钮同为曲线（见修后补充表）。
2. **缺失录音优雅降级（item 1）**：同一桩 API（列表含幽灵行 rec-ghost + 详情 404
   `RECORDING_NOT_FOUND`）：修前点开停在详情页红字报死「打不开这份录音 ·
   错误码：RECORDING_NOT_FOUND」；修后行就地移除、退回列表出**中性**提示
   「这条录音已不存在，已从列表移除。」（`ghost-before-light.png` / `ghost-after-light.png`）。
3. **打断转写的状态与重试（item 2）**：重启恢复把运行中标 Failed 的任务行/详情直接亮
   「转写被重启打断」+「录音还在，重试即可。」+ 既有重试钮（行为面见 behavior.md；
   截图与 `after.png` 同族行样式，状态文案断言在 spec `recording-panel-core.test.mjs`）。
4. **开始录音 FAB 压字（item 3）**：列表顶帧 before/after 静观同形；修复本体是
   **滚域视口让位**——页体 margin ≥80、盒子止于 FAB 带上方，任何滚动位都不压字
   （spec 断言「FAB 不压行：页体盒子止于 FAB 带上方」）；旧「scroll-end 末端垫底 +
   `::after` 渐隐遮罩」机制整体删除。

## Fixture or command

夹具 = `tests/recording-ui-redesign.spec.mjs`（零端口真实页面闸：真渲染 `index.html`
+ recording* 前端源树，API 走 route 桩；`RECORDING_UI_SHOTS=<dir>` 落亮/暗截图）。

```sh
# 修后（本分支；shots-after/，redesign spec 145 PASS）
RECORDING_UI_SHOTS="D:/stand/stand/.stand/tmp/fix-recording-panel-20261222/evidence/shots-after" \
  node tests/recording-ui-redesign.spec.mjs

# 修前（feat/base 815d9cc17 pristine worktree；shots-before/。HEAD 既有 stale 探针
# 在「05 悬浮胶囊」处 FAIL 终止 = 既有红非本批引起（pristine 复跑同 FAIL 已裁决）；
# 01/02a/03/04/08 五张已落盘）
RECORDING_UI_SHOTS="D:/stand/stand/.stand/tmp/fix-recording-panel-20261222/evidence/shots-before" \
  node tests/recording-ui-redesign.spec.mjs   # 于 .stand/worktrees/tmp-head-5766

# ghost 前后对照（同一一次性脚本 ghost-pair.mjs，仅 NEBFLOW_WEB_ROOT 不同）
NEBFLOW_WEB_ROOT="<pristine>/src/main/resources/web" GHOST_SHOT="…/ghost-before-light.png" node ghost-pair.mjs
NEBFLOW_WEB_ROOT="<本分支>/src/main/resources/web"  GHOST_SHOT="…/ghost-after-light.png"  node ghost-pair.mjs
```

## 转发钮两消费点对照（亮色）

| 场景 | 修前 | 修后 |
| --- | --- | --- |
| 长按原位菜单 | ![修前 · 长按菜单 · 亮](before.png) | ![修后 · 长按菜单 · 亮](after.png) |
| 左滑三钮 | ![修前 · 左滑 · 亮](before-swipe.png) | ![修后 · 左滑 · 亮](after-swipe.png) |

## 缺失录音优雅降级对照（亮色 · 同桩 API）

| 场景 | 修前 | 修后 |
| --- | --- | --- |
| 点开后端已 404 的录音 | ![修前 · 详情红字报死](ghost-before-light.png) | ![修后 · 中性提示退回列表](ghost-after-light.png) |

## 修后补充（基线已统一、本批只修 stale 探针的面）

| 场景 | 修后 |
| --- | --- |
| 手机文稿页右下主钮（曲线箭头圆钮） | ![修后 · 文稿主钮 · 亮](after-05-detail-light.png) |
| 桌面文稿页右下主钮 | ![修后 · 桌面主钮 · 亮](after-12-desktop-light.png) |
| 桌面右键菜单（iconSvg 直供曲线） | ![修后 · 右键菜单 · 亮](after-11-menu-light.png) |
| 列表顶帧（FAB 让位几何由 spec 断言锁定） | ![修后 · 列表 · 亮](after-01-list-light.png) |

`before.png` = 修前长按菜单；`after.png` = 修后长按菜单。全套亮/暗 31 张（修前 6 +
修后 25）存 `.stand/tmp/fix-recording-panel-20261222/evidence/shots-{before,after}/`。
