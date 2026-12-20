---
type: spec
status: active
---

# Markdown 渲染规范（markdown render spec）—— 用户侧与模型侧同一套可读标准

> 作者令（2026-12-19 16:10，#5505 补充，逐字）：
> 「这张图就是用户侧发Md的内容会显示不清楚，特别是表格类」
>
> 适用范围：所有把 Markdown 源落成可见文字的渲染面（主会话 AI 气泡、用户侧气泡
> ——Bot 会话 / 好友会话 / 群聊会话（含群成员）/ 引用块内用户侧内容、解释弹窗、
> 委托卡、提问卡等）。模型侧与用户侧共用**同一套元素族与同一支尺**，不按发送方
> 另起一套样式。相关：[[design-tokens-ledger]]、[[glass-spec]]、[[input-surface-spec]]。

## 1. 单一渲染管线

| 项 | 唯一落点 | 说明 |
|---|---|---|
| Markdown → HTML | `src/main/resources/web/js/utils.js` `renderMarkdownWithMath` | marked + highlight + 数学/图围栏；不新增第二渲染器 |
| 用户侧气泡入口 | `utils.js` `renderUserTextNode(parent, text)` | `looksLikeMarkdown` 为真 ⇒ 走共享管线并挂 `.md-body`；纯文本 ⇒ `appendUserTextWithFences`（提及/引用牌 + 图围栏，逐字不变） |
| 落 DOM + 横滚提示 | `js/dom.js` `setHtmlTree` → `markHScrollTree` / `refreshHScroll` | 给真正溢出的 `.md-table-wrap` / `pre` 打 `.nf-hscroll`，宿主打 `.nf-has-xscroll`（供 `↔` 徽标） |
| 元素族样式 | `css/chat.css`「共享 markdown 元素族」 | 选择器族同时命中 `.md-body` / `.bubble.ai` / `.bubble.injected` / `.fm-msg-bubble` / `.ask-bub.ai` |

用户侧气泡的 live 腿（`chat.js renderUserBubble`）与两条历史恢复腿
（`persistence.js restoreFromStorage` / `buildHistoryRowInner`）必须同走
`renderUserTextNode` —— 单点，不允许某条腿回退纯文本。

## 2. 表格（重点）

| 维度 | 标准 |
|---|---|
| 容器 | `.md-table-wrap` 横向滚动（`overflow-x: auto`）；溢出时宿主 `.md-table-block.nf-has-xscroll::before` 显示常显 `↔` 徽标（占既有 30px 顶部槽左半，复制钮在右；**不得**用 `mask-image` 淡出被读成「内容被裁切」） |
| 宽度 | `.md-table-wrap > table { width: max-content; min-width: 0 }` —— 宽表按内容宽在容器内横滑；1440 下窄表**不**被 `min-width: 100%` 强行拉满 |
| 单元格 | `th, td`：`white-space: nowrap`、`min-width: 4em`、`line-height: inherit`、`vertical-align: top`、`padding: var(--ds-space-1) var(--ds-space-2)` —— 390 宽下不许挤成竖排、不许逐字换行 |
| 字号/行高 | `table { font-size: 1em; line-height: inherit }` —— 与所在气泡正文逐值一致（桌面 14.5px、手机 17px 等由气泡自身决定） |
| 层级 | 表头 `background: color-mix(in srgb, currentColor 14%, transparent)` + `font-weight: 600`；单元格边框 `1px solid color-mix(in srgb, currentColor 22%, transparent)`；偶数行斑马纹 `td { background: color-mix(in srgb, currentColor 5%, transparent) }` |
| 滚动条 | `scrollbar-color: var(--color-code-block-scrollbar) transparent`（随主题令牌） |
| 圆角 | 单元格沿用 `var(--ds-radius-chip)`（全面圆角批 2026-11-22） |

颜色一律相对 `currentColor` 混合，绿底用户气泡 / 白泡 / 暗泡同一套值自动可读；
**禁止**写死 `#f5f5f5`、`#22252e`、`--color-border` 等只适配一种底的底色/边框。

## 3. 代码块

| 维度 | 标准 |
|---|---|
| 滚动 | `pre { overflow-x: auto; overscroll-behavior-x: contain; max-width: 100% }`；`pre code` 默认 `white-space: pre`，任何情况**不裁切**内容（取消 18px 右缘 `mask-image`） |
| 内容撑宽 | `pre code { display: block; width: max-content; min-width: 100% }` —— 让溢出量计入 `pre.scrollWidth`（溢出小于右内距时也会出现横滚，行尾不贴边） |
| 换行开关 | `.nf-code-wrap pre, .nf-code-wrap pre code { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word }`，且 `pre code { width: auto; min-width: 0 }` |
| 工具条 | `.code-block-toolbar`（语言标记 + 换行 / 行号 / 复制）在 390 宽内自动换行；溢出时 `::before` 显示 `↔`（`.code-block-wrap.nf-has-xscroll > .code-block-toolbar::before`），按钮不得被挤出容器 |
| 切换联动 | 换行/行号开关切换后调用 `refreshHScroll(wrap)` 重测 `↔` 徽标 |
| 行号 | `.nf-code-linenos .nf-code-line::before` 计数器不进 `textContent`（复制不混行号） |
| 字号 | 沿用 `pre { font-size: var(--ds-fs-hint) }` 与手机层正文档；**不**在 `.fm-msg-md` 单独写死字号 |

## 4. 列表 / 任务列表 / 引用 / 行内代码

- 左右内距与行距由 `.md-body` 元素族统一提供，用户侧气泡（Bot / 好友 / 群聊）与
  Bot AI 气泡同值（`.fm-msg-md` / `mobileLayer.css` 不再写死第二套 `code` / `table`
  字号或 `pre` mask）。
- 任务列表：`li:has(> input[type="checkbox"])` 去原生圆点；复选框 `width/height: 1em`、
  `accent-color: currentColor`、`margin-right: var(--ds-space-1)`，与文字基线对齐。
- 引用块：左边框 `3px solid color-mix(in srgb, currentColor 30%, transparent)`、背景
  `6%`、文字 `82%`，`padding: var(--ds-space-half) var(--ds-space-2) var(--ds-space-half) var(--ds-space-inline-x)`，
  右侧圆角 `var(--ds-radius-chip)`；颜色随 `currentColor`，亮/暗/绿底同源。
- 行内代码：背景 `color-mix(in srgb, currentColor 9%, transparent)`，不写死黑/白 rgba。

## 5. 暗色与对比度

- 暗色只允许经由 `currentColor` / 主题令牌自适应；暗色块禁止再写 `#f5f5f5`、`#22252e`、
  `rgba(0,0,0,0.05)`、`rgba(255,255,255,0.08)` 这类只适配单主题的覆写。
- 表头/斑马纹/边框/引用块在亮暗两主题都必须与背景有可辨层级（实测读数而非目测）。

## 6. 门禁（运行期）

本规范当前为**运行期判据**，无常驻静态脚本：

- `tests/md-user-markdown.spec.mjs`（`check:frontend` 成员）：Bot / 好友 / 群聊三类
  会话的用户侧气泡 + 引用块，390 / 1440 × 亮 / 暗：表格容器 `overflow-x: auto`、
  单元格 `white-space: nowrap` + `min-width > 0`、字号/行高与气泡正文一致、表格不被
  拉满（1440 窄表）、无 `mask-image` 裁切、`↔` 徽标在场、可 `scrollLeft` 横滚、无页面级
  横向溢出；代码块 `pre` 可横滚、`pre code` 撑宽、工具条按钮在容器内、换行/行号
  开关正常；列表/引用/任务列表/行内代码与 AI 气泡同内距同行距。
- `tests/md-render-surfaces.spec.mjs`（`check:frontend` 成员）：解释弹窗 / 委托卡 /
  提问卡 / 后台摘要条等其他渲染面的同一元素族判据。

新增或调整本条判据时，先改本文件再改测试；本文件是唯一正文。
