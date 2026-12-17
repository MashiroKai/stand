# 电脑端直录 UI 实施批（#5112）— 修前/修后实拍对照

## Viewport

- 桌面 **1440×900**，`deviceScaleFactor: 1`，无触摸；明/暗两档由 `colorScheme: light / dark` 仿真。
- 取景 = 侧栏录音面板整页截图（同一夹具、同一视口；唯一变量 = 被服务的前端代码树）。
- `before.png` / `after.png` = 录音中（live）· 亮色档；其余三态亮暗对照见同目录 `before-*` / `after-*`。

## Scenario

侧栏「录音」面板 · 电脑端三态：

1. **空闲（idle）**：顶栏动作槽 = 单枚 32px 毛玻璃胶囊 `[mic 开始录音][upload 导入]`；
   修前是两枚独立 32px 胶囊按钮（各挂 `.g2-fab` 档独立样式）。
2. **录音中（live）**：顶栏 toggle 锁存为 pause（`aria-pressed="true"`，蓝宝石 0.14 锁存底色）；
   录制条动作行只有两枚 —— 40×40 墨色实底圆钮（18px 实心停止方块）+「取消」文字钮（最右）。
   修前录制条是 pause / stop / resume / cancel 四枚（含 pause/resume 文字钮），顶栏「录音」钮仅作入口。
3. **暂停（paused）**：顶栏 toggle 为 play（仍 `aria-pressed="true"` 锁存）；录制条位置与两枚动作不变，
   计时冻结、音量条归零。修前暂停后录制条会切换出「继续」文字钮。

亮/暗两档均为同一结构，配色全部走既有令牌（`--sapphire` / `--color-frame-*` / `--ds-control-bg-hover` 等），无新造令牌。

## Fixture or command

夹具 = `tests/recording-panel-ui.spec.mjs`（静态树桩，零端口；真渲染 `index.html` + `recordingSidebar.js` + `recordingPanel.css`）。

```sh
# 改后（本分支；after-*.png）
RECORDING_UI_SHOTS="D:/stand/stand/.stand/tmp/task-5112-record-ui-impl/evidence/shots" \
  node tests/recording-panel-ui.spec.mjs
# → recording-panel-ui: 72 PASS（含 light/dark 三态截图与几何/aria 断言）

# 改前（base 8aca0229d 的两份 web 文件 + 该基线 spec；before-*.png）
NEBFLOW_WEB_ROOT="<base-web 拷贝>" \
RECORDING_UI_SHOTS="D:/stand/stand/.stand/tmp/task-5112-record-ui-impl/evidence/shots-before" \
  node <base 8aca0229d 的 recording-panel-ui.spec.mjs 副本>
# → recording-panel-ui: 66 PASS
```

同批静态/单测：

```sh
node scripts/check-action-pill-group.mjs                        # OK · 424 files · 0 violations
node --test scripts/tests/check-action-pill-group.test.mjs      # 5 pass / 0 fail
```

## 三态对照（亮色）

| 态 | 修前 | 修后 |
| --- | --- | --- |
| 空闲 | ![修前 · 空闲 · 亮](before-idle-light.png) | ![修后 · 空闲 · 亮](after-idle-light.png) |
| 录音中 | ![修前 · 录音中 · 亮](before-live-light.png) | ![修后 · 录音中 · 亮](after-live-light.png) |
| 暂停 | ![修前 · 暂停 · 亮](before-paused-light.png) | ![修后 · 暂停 · 亮](after-paused-light.png) |

## 三态对照（暗色）

| 态 | 修前 | 修后 |
| --- | --- | --- |
| 空闲 | ![修前 · 空闲 · 暗](before-idle-dark.png) | ![修后 · 空闲 · 暗](after-idle-dark.png) |
| 录音中 | ![修前 · 录音中 · 暗](before-live-dark.png) | ![修后 · 录音中 · 暗](after-live-dark.png) |
| 暂停 | ![修前 · 暂停 · 暗](before-paused-dark.png) | ![修后 · 暂停 · 暗](after-paused-dark.png) |

`after.png` 与 `after-live-light.png` 同图；`before.png` 与 `before-live-light.png` 同图。
