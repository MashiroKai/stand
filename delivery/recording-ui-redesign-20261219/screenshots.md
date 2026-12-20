# 录音界面改版 B 批（#5484）— 修前 / 修后实拍对照

## Viewport

- 手机 **390×844**（`isMobile: true, hasTouch: true`）与桌面 **1440×900**，`deviceScaleFactor: 1`；
  亮 / 暗两档由 `colorScheme: light / dark` 仿真。
- `before.png` / `after.png` = 手机 390 录音列表默认页 · 亮色档；`before-dark.png` / `after-dark.png` 同页暗色档。
- 其余对照：手机左滑三钮（02a）、行内删除确认（03）、长按原位菜单（08）、手机文稿页、桌面侧栏（10）、
  桌面横拖三钮（11c）、桌面删除确认卡（11d）、桌面文稿页（12），各含亮暗两档。
- 唯一变量 = 被服务的前端代码树（before = base 之后的 HEAD `7b5e61e2a` 提交树；after = 本批提交树），
  夹具与视口相同。

## Scenario

1. **手机列表默认（before → after）**：修前是卡片盒式列表（每行圆角卡片、内距 12、字号 13），无底部录音入口；
   修后无卡片盒、列表横内距 16、行内单行省略不重排，底部居中悬浮「开始录音」主按钮（`.rm-fab-primary.stand-fab--bc`，
   与底栏 dock 留缝 ≥8px），运行中行说明「进行中，完成后可删除」。
2. **手机左滑三钮（after-02a）**：左滑展开等宽三钮横排「重命名 / 交给智能体 / 删除」（每钮 84px，删除为危险色）；
   仅已转写完成行可用「交给智能体」；运行中行不出左滑；行高保持恒定 84.5px（单行省略、内容不重排）；
   另一行滑开自动合上；点空白收回；`prefers-reduced-motion` 下无位移过渡。
3. **手机行内删除确认（after-03）**：点删除后行内替换为确认条（取消 68px + 确认删除 112px），行高不变；
   不做撤销（作者 14:30 裁定「不要撤销」）；运行中 / 直录期间前后端一律禁删（后端 409 `ALREADY_RUNNING`）。
4. **手机直录锁态（after-04）**：直录期间列表行操作锁定，不能左滑删除。
5. **手机文稿页（after-mobile-doc）**：修前内联「重试 / 删除」动作行与元信息露引擎短名；
   修后内联动作移除，右下角悬浮胶囊 = 搜索圆钮 + 主按钮「交给智能体」（曲线转发箭头）。
6. **手机长按原位菜单（after-08）**：长按行原位整行替换为不透明 surface 菜单（细边 + 浮影），
   不带标题，占满原行盒（两侧 16px）、不压邻行；4 钮：重命名 / 交给智能体 / 导出 Markdown / 删除（危险色）。
7. **桌面侧栏（before-desktop → after-desktop）**：保留卡片盒（三行、运行中置顶、缩略块在右）；
   悬停出现 ⋯ 圆钮（28×28），右键菜单 4 项（删除红字 + 红描边），鼠标横拖三钮（3×36px 图标无文字）。
8. **桌面重命名 / 删除确认（after-11b / 11d）**：居中玻璃模糊卡；重命名「取消 / 保存」，删除确认「取消 / 确认删除（危险色）」。
9. **桌面文稿页（before-desktop-doc → after-desktop-doc）**：去掉内联「重试 / 删除」与引擎短名外露，
   右下角 `.recording-doc-fab` 40×40 曲线转发箭头（lucide `forward`，与手机 5 处入口同一图标）。

## Fixture or command

夹具 = `tests/recording-ui-redesign.spec.mjs`（零端口静态树桩；覆盖手机 01/02a/03/04/05/06a/06b/08 与桌面
10/10b/11/11b/11c/11d/12，亮暗两轮，含几何 / 对比度 / 交互断言；同步落样机 `audit.mjs` 的几何与对比度口径）。

```sh
# 改后（本分支；after 下 30 张）
RECORDING_UI_SHOTS="D:/stand/stand/.stand/tmp/recording-gesture-foundation-20261219/evidence/screens/after" \
  node tests/recording-ui-redesign.spec.mjs
# → recording-ui-redesign: 134 PASS

# 改前（HEAD 7b5e61e2a 的 src/main/resources/web 拷贝；before 下 8 张）
git archive HEAD src/main/resources/web | tar -x -C <before-web>
NEBFLOW_WEB_ROOT="<before-web>/src/main/resources/web" \
  node <before-capture.mjs>   # 采集手机列表/文稿、桌面侧栏/文稿，亮暗两档
```

同批定向读数：

```sh
sbt -batch "testOnly nebflow.gateway.rest.RecordingRoutesSpec"   # Total 8, Passed 8
node tests/recording-panel-ui.spec.mjs                           # recording-panel-ui: 84 PASS
node tests/recording-title-capsule.spec.mjs                      # 14 PASS
node tests/mobile-long-text-clamp.spec.mjs                       # 52 PASS
npx playwright test tests/mobile-conv-row-tap-vs-swipe.spec.mjs  # 4 passed
```

## 默认列表对照（手机 390）

| 档位 | 修前 | 修后 |
| --- | --- | --- |
| 亮 | ![修前 · 列表 · 亮](before.png) | ![修后 · 列表 · 亮](after.png) |
| 暗 | ![修前 · 列表 · 暗](before-dark.png) | ![修后 · 列表 · 暗](after-dark.png) |

## 手机交互四屏（亮 / 暗）

| 场景 | 亮 | 暗 |
| --- | --- | --- |
| 02a 左滑三钮 | ![02a 亮](after-02a-swipe-light.png) | ![02a 暗](after-02a-swipe-dark.png) |
| 03 行内删除确认 | ![03 亮](after-03-inline-confirm-light.png) | ![03 暗](after-03-inline-confirm-dark.png) |
| 08 长按原位菜单 | ![08 亮](after-08-longpress-light.png) | ![08 暗](after-08-longpress-dark.png) |
| 05 文稿页悬浮胶囊 | ![05 亮](after-mobile-doc-light.png) | ![05 暗](after-mobile-doc-dark.png) |

## 手机文稿页对照

| 档位 | 修前 | 修后 |
| --- | --- | --- |
| 亮 | ![修前 · 文稿 · 亮](before-mobile-doc-light.png) | ![修后 · 文稿 · 亮](after-mobile-doc-light.png) |
| 暗 | ![修前 · 文稿 · 暗](before-mobile-doc-dark.png) | ![修后 · 文稿 · 暗](after-mobile-doc-dark.png) |

## 桌面 1440 对照

| 场景 | 亮 | 暗 |
| --- | --- | --- |
| 侧栏卡片盒（修前） | ![前 · 侧栏 · 亮](before-desktop-light.png) | ![前 · 侧栏 · 暗](before-desktop-dark.png) |
| 侧栏卡片盒（修后） | ![后 · 侧栏 · 亮](after-desktop-light.png) | ![后 · 侧栏 · 暗](after-desktop-dark.png) |
| 11c 鼠标横拖三钮 | ![11c 亮](after-desktop-swipe-light.png) | ![11c 暗](after-desktop-swipe-dark.png) |
| 11d 删除确认玻璃卡 | ![11d 亮](after-desktop-confirm-light.png) | ![11d 暗](after-desktop-confirm-dark.png) |
| 12 文稿页转发 FAB（修前） | ![前 · 文稿 · 亮](before-desktop-doc-light.png) | ![前 · 文稿 · 暗](before-desktop-doc-dark.png) |
| 12 文稿页转发 FAB（修后） | ![后 · 文稿 · 亮](after-desktop-doc-light.png) | ![后 · 文稿 · 暗](after-desktop-doc-dark.png) |

样机对照差异说明（逐条）：02a 左滑实测行高 84.5px（样机 85px，差 0.5 来自 13px 行高取整）；
桌面夹具主区为插件面板（样机为完整文稿页带 3 段转录 / 说话人胶囊），12 夹具 2 段转录、说话人胶囊显示
S01/S02（样机「说话人 1 / 2」）；侧栏运行中行折行、卡片标题折行、右键菜单删除项红描边、
元信息「Kai 自托管转写（MOSS）」均与样机一致（样机同款，非缺陷）。
