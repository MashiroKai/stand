# 手机消息类菜单锚定浮层 + 桌面资料页次级面板换板修复

## 范围与意图

作者 2026-12-14 02:28 五项拍板（阶段 1 样张审阅后）：

1. 样张方向通过，进入阶段 2 实施。
2. **手机菜单浮层配色 = 跟随主题**（亮主题浅色浮层、暗主题深色浮层——不是样张默认的「始终深色」）。
3. **桌面端「资料页 → 次级面板」= 方案 A · 面板内下钻**：修 `hidden` 属性被 `.bot-modal{display:flex}` 压过的失效（父面板不隐藏、子面板竖向堆叠），机制/返回头/Esc 链不变；`botMode.js` 私有 `openBotSubPage` 并回 `profileCardKit.openProfileSubPage`（删同构重复）。
4. **消息菜单不加「删除」**：菜单项集合维持现状（`messages.*` 命名空间 2026-09-18 四答硬禁删除/撤回键的口径不变）。
5. **锚定浮层只换消息类菜单的壳**：主会话/好友会话气泡行长按菜单 + 文件卡长按菜单（`showAnchoredMenu`）；联系人行、设备切换等非消息调用方维持弹窗退场批全屏动作表形态（`showPopupMenu` 不回退）。

配套裁定：手机长按判据（`messageLongPress.js` 600ms/10px）零改动复用；引用链路（`startQuote→syncQuoteDraft→appendRefToActiveView→composerStrip`）零改动；菜单打开期间整层 `user-select:none + -webkit-touch-callout:none` 抑制 iOS 原生选词/系统菜单二次弹出（IMG_2556 病灶），消息行常态文本可选性不变。

## 验收

- 手机层（390×844，亮/暗）：长按自己/对方气泡 ⇒ 锚定浮层指向该气泡（上方优先、不足翻下、横向钳视口）；点外/Esc/选项点击关闭；「引用」⇒ 输入栏引用胶囊出现并发送 wire 带 ref；菜单项命中 ≥44px。
- 桌面（1440×900 与 1280×800，亮/暗）：Bot 资料页 → Soul/人设/飞书子面板、好友资料页 → 自我介绍子面板：`hidden` ⇒ computed `display:none`（父面板真隐藏）、子面板独占 frame、‹ 与 Esc 两条返回腿还原。
- 门禁实数对比：css-structure / ui-kit / ui-structure / design-tokens 前后读数；`node --test tests/*.test.mjs` 两树对比 0 新增失败；`node scripts/build-web.mjs` 0 orphans / 0 unregistered。
- 真渲染实拍（非样张）前后对照存证据目录；iOS 真机原生选词/系统菜单行为列为需真机验证遗留项（Chromium 无法复现）。

## Verification limits

静态门禁不渲染页面：锚定位置/翻转几何、触击域、computed display、前后对照均以 Playwright 真渲染用例与实拍为准，lint 通过不构成其验收证据。`check-openspec.mjs` 需 pinned OpenSpec 二进制（`--download` 或 `--binary`），本批未执行官方校验，格式对齐既有单文件 change。
