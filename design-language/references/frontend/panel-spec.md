---
type: spec
status: active
---

# 面板设计语言（panel spec）—— 面板族唯一版式 · 唯一标准

> 作者令（contact-panel-unify 链 · 2026-11-06，逐字）：
> (c)「面板宽度与形态：不要做成弹窗，要运用整个面板的宽度」；
> (d)「按钮去重：不要保留功能重复的按钮，比如已经有返回键了，就不要再放叉号键（X）」；
> (e)「规范统一：顶部文字大小等面板设计，可以参考项目面板，统一整理出一套面板的设计语言」。

本文是**「面板设计语言」的唯一落点**：面板的顶部标题、行高节奏、分组间距、按钮规格、
分隔线、危险项配色、滚动吸顶、宽度形态、按钮去重——谁听到「面板该长什么样」，答案就在
这一页。可执行面 = `scripts/check-panel-unify.mjs`（前端门禁链 `make frontend-gates` +
CI + 单闸 `make panel-unify`）。**改判据改本文，改豁免也改本文**，脚本只是执行器。

令牌单源 = `css/design-system.css` §⑲ `--ds-panel-*` 段（值全部 = 既有刻度的别名；
唯一新数值 = `--ds-panel-title-lh: 1.4`，作者令逐字 15px/600/1.4 档，按
`--ds-fs-bubble 14.5` 具名例外槽先例出生）。

## 0. 面板分类（三类表面，一套语言）

| 类 | 表面 | 例 |
|---|---|---|
| P-A 页化面板 | 覆层铺平 / 画布页签 pane / 手机页壳——占满所在表面，内容自体滚动 | 好友·群信息面板（`#profile-face-overlay .pf-modal`）、项目面板（`.canvas-tab-pane[data-type="projects"]`）、执行器面板（type=executors） |
| P-B 弹窗头面板 | 玻璃卡但头部 = 面板标题条（cfg-modal 族） | 设置模态、自我资料卡（settingsIdentity）、dropbox、规则 |
| P-C 手机页 | `body.mobile-layer` 页面壳（大标题 + 悬浮返回钮） | 手机消息/联系人/后台页 |

同一类面板只许一套版式；三类共用同一套标题/行距/按钮/分隔线令牌。

## 1. 顶部标题（P1 判据：同类面板标题只能取规定令牌，裸字面量即红）

标题字重一律走 `--ds-fw-*` 档（禁 700 / 禁 300，`--ds-fw-title` 同规）；行高只有
标题条声明 1.4 档，胶囊/卡名行不声明行高（—）。

### 1.1 面板标题登记表（本表被 `scripts/check-panel-unify.mjs` P1 解析，禁改格式）

| 槽 | 选择器 | 表面 | 字号令牌 | 字重令牌 | 行高令牌 |
|---|---|---|---|---|---|
| T1 | `.cfg-modal-title` | cfg-modal 族面板标题条（设置 / 自我资料卡 / 好友·群信息 / dropbox / 规则…） | `--ds-panel-title-fs` | `--ds-panel-title-fw` | `--ds-panel-title-lh` |
| T2 | `.canvas-header` | canvas 页签胶囊头（项目面板 / 执行器面板等画布面） | `--ds-fs-subtitle` | `--ds-fw-btn` | — |
| T3 | `.flow-agent-name` | 后台智能体 / Flow 弹窗头身份行 | `--ds-fs-body` | `--ds-fw-title` | `--ds-lh-title` |
| T4 | `.executor-card-name` | 执行器卡名行（后台智能体面板） | `--ds-fs-body` | `--ds-fw-title` | — |
| T5 | `.pf-hero-name` | 好友 / 群信息面板主体名 | `--ds-fs-title` | `--ds-fw-title` | — |
| T6 | `.nf-fwd-header-title` | 转发选择弹窗标题条（桌面层；手机层用共享标题胶囊 `.mobile-panel-capsule`） | `--ds-panel-title-fs` | `--ds-panel-title-fw` | `--ds-panel-title-lh` |
| T7 | `.nf-fwd-confirm-title` | 转发确认卡标题（发送给） | `--ds-panel-title-fs` | `--ds-panel-title-fw` | `--ds-panel-title-lh` |

登记行的语义：① 该选择器在 CSS 里必须存在（陈旧登记 = 红）；② 表内三令牌列（非 —）
的声明必须出现在命中规则里，且值**逐字等于令牌**（`var(--ds-panel-title-fs)` 形态；
裸字面量 / 借别的令牌名 = 红）。加新面板标题 = 先改本表再写 CSS。

## 2. 行高节奏与间距

| 项 | 令牌 | 值 | 用在哪 |
|---|---|---|---|
| 点面行高节奏 | `--ds-panel-row-h` | 48px（= `--ds-hit-tap-lg`） | 导航行 / 开关行等整行可点行（`.pf-nav` / `.pf-switch`） |
| 分组间距 | `--ds-panel-group-gap` | 16px（= `--ds-space-4`） | 面板正文单列分组流（`.pf-fields` 的行间） |
| 面板左右内距 | `--ds-panel-pad-x` | 16px（= `--ds-space-4`） | 行起笔 / 收笔离面板缘（hero / fields / note） |

参考面 = 项目面板：卡片列表留白分隔、无分隔线、无卡片盒；面板正文一律同一节奏。

### 2.1 与设置页 iOS 行语言（--set-* 族）的划界（dispatcher 补令 2026-11-06）

**面板 ≠ 设置行**：main 已落 settings-ios-rows 批（`js/settingsRows.js` ×
`css/settingsRows.css` × `--set-*` 令牌段：设置页 iOS 行高 44/50、chevron 盒 20、
图标盒 20、间隙 12、iOS 分组卡）。本规范的 `--ds-panel-row-h` 48（点面行）管的是
**面板正文的整行可点行**（导航 / 开关行，profile / canvas 族面板）；`--set-*` 管的是
**设置页 iOS 行**。两类表面不同档（48 点面 vs 44/50 设置行），互不收编、互不重复出生：
设置页里的行**不**进本规范登记表，面板里的行**不**改用 `--set-*`。若 rebase 后某一面
同时消费两族，以表面归属定档（面板面读本表、设置页读 --set-*），禁为同一几何发明
第二套令牌。

## 3. 按钮规格

### 3.1 面板信息密度：信息不重复（指向，正文不在此）

面板内**同一信息只出现一次**；**摘要区与全文区不得重复展示同一事实**；摘要只留
「类型标记 + 一句话要点」。这条是设计期要求（作者令 2026-11-21 10:18「把设计时 信息
不重复写进设计文档要求」，语境 = 权限卡瘦身，通用化为面板信息设计要求）——**判据正文
唯一落在 `disclosure-dedup-spec.md` §3.5（U2b）+ §3.1（U1/U2）**，此处只做指针，不复制
口径（同文 §0 单源边界）。写面板时先过那一节的 D1–D5 自检问句。

- **扁平**：不靠阴影 / 浮雕 / 高光——判据与例外 = `flat-button-spec.md`（按钮面六态同规）。
- **圆角**：面板档按钮 `--ds-radius-button`（10px）/ 输入件 `--ds-radius-input`（8px）/
  chip `--ds-radius-chip`（6px），8 档阶梯（`design-tokens-ledger.md` §2.1）。
- **focus-visible 环**：键盘焦点必须可见——`outline: 2px solid var(--ds-focus-ring);
  outline-offset: 2px`（组件档先例 `.ds-turn-btn:focus-visible`）；输入件走
  `--nf-field-ring` 族（`input-surface-spec.md` 单源）。禁裸 `outline: none` 不留替代。
- **危险项配色**：红单源 = `--color-danger`（`base.css`，亮 `#c0392b` / 暗 `#f26b6b`）；
  按钮族同一红的令牌组 = `--btn-danger-ink` / `--btn-danger-stroke`；面板行级危险项
  字 / 图标取 `--ds-panel-danger-fg`（§⑲ 槽，= `--color-danger` 别名）。

### 3.2 视角悬浮按钮与同角位多钮自动合胶囊（2026-12-10 作者新设计标准裁定）

> 作者裁定（2026-12-10）：「源码和渲染切换的按钮，不是应该跟我们 BOT 资料页的设计一样，使用视角悬浮按钮吗？我们需要更新面板的设计标准：所有的功能按钮，尽可能都使用视角悬浮按钮来设计；如果视角内有多个按钮，则自动合成一个胶囊。」

1. **视角悬浮按钮优先（Viewport FAB）**：面板内功能操作按钮（如源码/渲染切换、刷新、新建、保存/取消、搜索、筛选、工具箱、详情/全屏等）尽可能统一使用**视角悬浮按钮**设计，通过跨端公共单源挂载器 `js/components/viewportFabs.js`（`mountCornerFabs`，`js/mobile/panelHeader.js` 同源重导出）挂载到容器/视口四角（`tl` / `tr` / `bl` / `br`），保持内容区与卡片清爽专注，避免按钮散落在内容流或卡片/页脚内。
2. **同视角多按钮自动合成胶囊**：
   - 同角位仅 **1 枚**可见按钮时，自动呈标准圆形悬浮按钮（`.g2-fab.stand-fab--<corner>`）；
   - 同角位出现 **≥ 2 枚**可见按钮时，自动收口合成为一个清透毛玻璃**组合胶囊**（`.stand-fab-group.is-pill.action-pill-group.stand-fab-group--<corner>` / `.ui-pill-group.nf-glass.action-pill-group`），最多 3 枚，胶囊内子按钮（`.stand-fab-pill-btn` / `.ui-pill-btn`）常态必须 `border: 0; background: transparent; box-shadow: none;`，严禁出现多余独立圆形边框或背景边缘；
   - 动态增减按钮时可通过 `setCorner(corner, nextItems)` 自动在单圆钮与组合胶囊之间切换。
3. **三端防遮挡与安全区**：桌面亮色、桌面暗色与手机端（390×844）均通过 `--fab-corner-top/right/bottom/left`（手机端底角自动避让 `#mobile-dock` `--mobile-dock-top` 与 `env(safe-area-inset-bottom)`）及滚动体底部净空（`padding-bottom` / `--mobile-scroll-end`）保证零遮挡、零溢出。
4. **底中悬浮例外（`bc` 角位，2026-12-19 作者裁定「居中悬浮吧」）**：整页唯一的主行动按钮（典型 = 手机端录音列表「开始录音」）允许挂在底缘**水平居中**的 `bc` 角位（`.stand-fab--bc` / `.stand-fab-group--bc`，`js/components/viewportFabs.js` 与 `css/glass.css` 同源），作为四角之外的唯一例外：
   - 几何：水平居中于视口（左右对称，中心偏差 ≤ 1px），左右两侧各留 ≥ 16px；纵位取 `--fab-corner-bottom` 的底中派生式，**必须避让 `#mobile-dock`**（FAB 底缘与 dock 顶缘净空 ≥ 8px），不得贴视口底；
   - 滚动体底部净空 ≥ 80px（列表末行可完整滚出 FAB 上方），需要时可启用 §3.3 同款透明渐隐遮罩（`.mobile-page:has(<FAB 选择器>:not([hidden]))::after`，仅 FAB 可见时生效，不设实底横带）；
   - 禁止：同一面出现多个 `bc` FAB；把底中 FAB 用于可从顶栏/行内自然承载的次操作；录音直录进行中必须隐藏该 FAB（由捕获条接替主操作）；
   - 机检：`tests/recording-ui-redesign.spec.mjs` 断言居中偏差、左右 ≥ 16、与 dock gap ≥ 8、body 底净空 ≥ 80。

### 3.3 Canvas 悬浮按钮（2026-12-18 作者回滚令：按钮浮在内容上方、内容从按钮下方穿过）

> 作者令（2026-12-18 09:51，语境 = 手机看板 HTML 文档查看器）：「回滚顶部与底部的『裁切框』，恢复『悬浮按钮浮在内容上方、内容可以从底部穿过去』的设计；并把这套设计写进设计标准、面板要求和自动化检查。」

1. **悬浮件是浮层，不占位**：Canvas 查看器顶部胶囊/关闭钮与底部工具条/页码点/dock 一律 `position: fixed/absolute` 浮在内容之上，**绝不**在内容容器（`.canvas-tab-pane`）上加 `padding-top` / `padding-bottom` 留出实底占位带，**绝不**用容器裁切（iframe/pane 被垫高缩短成上下两条分界带 = 回归）。内容容器必须**全幅铺满**到视口/面板上下缘，与悬浮件 bbox 重叠，滚动时正文从按钮**下方穿过**。
2. **初态让位与首尾可达写进滚动容器自己的内边距**：让位随内容一起滚动，而不是由外层容器永久预留。顶部初态让位 = 滚动容器（或 iframe 文档 `body`）的 `padding-top` + `scroll-padding-top`，值取单一来源令牌（桌面 `--cv-safe-top` / 两行返回钮 `--cv-head-2row`；手机 `--mf-strip-h` / `--cv-safe-top`）；底部净空 = `padding-bottom` + `scroll-padding-bottom`，取 `max(--canvas-bottom-clearance, --mobile-scroll-end)`（桌面无 `--mobile-scroll-end` 即 0）。**禁写死像素**。HTML 查看器的滚动在 iframe 文档内部，故让位必须注入文档内（`<style id="nf-mobile-clearance">` 的 `html body{padding-top/bottom; scroll-padding-top/bottom}`，由 `htmlSafeAreaCSS` + `readCanvasSafeAreaInsets` + `observeCanvasSafeArea` 生成/跟随；pane 本身零垫）。
3. **可读性只许渐变遮罩，不许实底带**：需要保证按钮下文字可读时可用透明→底色渐变 scrim；不得用不透明实底横带把上下切出「分界框」。既有登记：手机端录音列表底中悬浮 FAB 下方列表渐隐遮罩 `body.mobile-layer .mobile-page:has(.rm-fab-primary.stand-fab--bc:not([hidden]))::after`（扁平按钮门禁已在 `flat-button-spec.md` 例外清单登记，遮罩是页面伪元素而非按钮面，仅在 FAB 可见时生效）。
4. **适用范围 = 全部 Canvas 查看器文档格式，手机与桌面同一规则**：HTML（iframe 文档，首要受验面）、Markdown、纯文本、代码（Monaco）、PDF（`.pdf-pages` 自滚容器）、EPUB（`.epub-reader-viewport`）、YAML/可自滚 pane（`.canvas-tab-pane.scrollable`）、图片/视频等舞台型 fit 查看器（在视口内按可用区 fit，不产生可滚占位带）、URL 内置浏览器流与降级卡（`.takeover-viewport` / `.canvas-url-body` 自持滚动内边距）、Office/大文本壳层（壳内自带流内工具条者，由各自滚动区承担）。**HTML 必须在三层检查中各至少一例**。
5. **禁止形（机器判据，`scripts/check-canvas-viewer-floating.mjs`）**：
   - **F1**：JS 给 `pane` 挂 `.canvas-viewer-safe-top` / `.canvas-viewer-safe-bottom` 必须同一次 `classList.add()` 带 `'scrollable'`（pane 自身即滚动容器）——HTML/URL 这类内容在内层滚动的 pane 禁挂。
   - **F2**：通用 `.canvas-viewer-safe-top` / `.canvas-viewer-safe-bottom` 规则必须带 `:not(.canvas-tab-pane)`（或限定于具体自滚容器类如 `.canvas-md-scroll` / `.pdf-pages` / `.takeover-viewport`），防止再次把 pane 裁成占位带。
   - **F3**：`.takeover-viewer` 本体与 `body.mobile-layer` 下的 `.canvas-tab-pane[data-type="url"]` 禁声明非零 `padding-top` / `padding-bottom`；`.canvas-tab-pane`（非 `.scrollable`）同样禁声明顶/底 padding（唯一例外 = 桌面 URL 页签在流地址栏净空 `.canvas-tab-pane[data-type="url"]` 单条，阻止地址栏钻进桌面悬浮头）。
   - **F4**：HTML 查看器必须保留文档内让位接线（`htmlSafeAreaCSS` + `id="nf-mobile-clearance"` + `observeCanvasSafeArea`），且 `iframe` 为满幅 `flex:1` 而非被外层 padding 裁短。
   - **F5**：本规范 §3.3 必须存在（标准与判据同生共死；改判据先改本节）。
6. **三层自动化检查**：
   - 静态门：`scripts/check-canvas-viewer-floating.mjs`（注册于 `scripts/run-checks.mjs` · `static` 档，不设豁免台账）；
   - 渲染断言：`tests/canvas-viewer-floating-content.spec.mjs`（Chromium + WebKit，390×844 手机浅/深 + 桌面，HTML 为主例，断言 iframe/pane 全幅、与上下悬浮 chrome 重叠、文档内 padding/scroll-padding > 0、首块初始在胶囊下、滚到底末块在底部控件之上）与 `tests/canvas-all-types-safe-area.spec.mjs`（全格式矩阵）；
   - 外观基线：`tests/appearance-baseline/panels/mobile-canvas-html.json`（已批准基线，`node tests/appearance-baseline/panel.mjs compare all` 校验）。

## 4. 分隔线

默认**无分隔线**（留白分隔，参考面 = 项目面板卡片列表）。密排行列表确需分隔时 =
`1px solid var(--ds-panel-sep)`（= `--color-frame-border-light` 别名，§⑲ 槽）。
字段行 / 导航行画 border 分隔 = 红判据（真渲染腿：`.pf-fields` 行级零分隔线零卡片盒，
`tests/friend-info-panel.spec.mjs` P2 已钉）。

## 5. 面板宽度与形态（3(c) 判据）

**不要做成弹窗，要运用整个面板的宽度。** 机械口径：

1. 禁「居中窄卡 + 遮罩」形态：面板主容器不得写死窄宽度再由覆层居中
   （改前 `.pf-modal { width: 420px }` 即此形态，已退役）。
2. 手机层（`body.mobile-layer`，375 视口）：全宽 = `mobileLayer.css`「A 族」既有铺平
   规则（width/height 100%）。
3. 桌面层（1440 视口）：面板内全宽 = 撑满所在表面（覆层 fixed inset 0 → 面板
   100%×100%；覆层底 `--overlay-bg` 全透明 ⇒ 无压暗遮罩、无居中卡）。
4. 实测读数（`tests/panel-language.spec.mjs` W2/W3）：`.pf-modal` 宽度 = 所在容器
   （`#profile-face-overlay`）宽度——375 档 375/375、1440 档 1440/1440；
   改前读数 = 420/1440（窄卡）与 375/375（手机层 A 族既有）。

### 5.1 桌面右键/上下文弹层（非面板面）宽度随内容自适应

桌面右键/上下文动作弹层（`.fm-context-menu` / `.explorer-context-menu` /
`.canvas-tab-context-menu`，单源 `css/split.css`）**不是面板、不套用本节铺满口径，也
不得写死宽度**：面板 `display:flex; flex-direction:column; align-items:stretch;
width:max-content; min-width:140px; max-width:280px` ⇒ 面板宽 = 最长一项（图标 + 间距
+ 文字实宽）+ 左右内边距，同一面板内各项等宽，面板右内缘 − 最长标签右缘 ≤ 24px；
超长标签省略号 + `title`。菜单子按钮不得写 `width:100%`（`position:fixed`
shrink-to-fit 块会把多个百分比子项的 max-content 相加，撑出大片空白）。手机锚定浮层
（`.nf-anchor-menu`）与手机全屏动作表是紧凑手机档，不在此列。

### 5.2 面板横向空间边界（panel-horizontal-bound 批 · 2026-12-21 作者令裁定）

> 作者令（2026-12-21 09:32，语境 = 手机截图：插件卡被视口裁切、插件名切到屏外、
> scope 药丸横向溢出叠上 kind 药丸、描述出界——逐字）：
> 「我们面板都必须要有横向的空间限制 作为面板的设计约束 要避免出现目前插件面板
> 出现的情况。另外群聊设计对话 也要让消息铺满。」

一条裁定两面：**横向有界是面板的设计约束**（本节），**群聊消息行铺满**（第 4 条）。

- **R1 横向有界**：所有面板（§0 三类）内容不得横向溢出视口/所在容器；文档
  `scrollWidth ≤ 视口宽`；祖先滚动链不得出现可横向平移的滚动体
  （`scrollWidth − clientWidth ≤ 1`）。
- **R2 长内容逐件有策略**：长文本、标签/徽章（药丸族）、长路径 URL/token、多键
  chip 行必须逐件声明折行或截断策略之一——默认**折行**
  （`overflow-wrap:anywhere` + `min-width:0` + `max-width:100%`）；确实不可折行的
  小件（单行徽章/行内值）才用 `white-space:nowrap`，且**同块**必须带
  `overflow:hidden` + `text-overflow:ellipsis`。禁「百分比上限 + 共享 nowrap」同体
  ——改前插件卡病根：`.plugins-type-pill` 共享 nowrap 压死
  `overflow-wrap:anywhere`，`max-width:240px` 的 480px 项目串画出药丸 131px。
- **R3 卡片不撑爆不被裁**：flex/grid 子项一律 `min-width:0`（detail 区直子件再加
  `max-width:100%` 结构兜底）；卡片在窄视口（390）只折行增高，不出界、不被视口
  裁切、不与兄弟件重叠。
- **R4 群聊消息行铺满**：会话窗群行行壳上限对群窗放开为 100%
  （`.fm-flow[data-conv-kind='group'] .row.fm-msg`，`css/friends.css`；标记单点 =
  `js/messages.js` `flow.dataset.convKind`）——长消息横向铺满会话窗内容宽（头像列
  属消息行的一部分，泡吃满行壳内容盒），短消息仍按内容自适应、不强行拉满；
  好友窗/设备窗维持 `--ds-bubble-max-w`（80%）上限，零变化。

**写面板时的可执行复核清单**（渲染腿 = `tests/panel-horizontal-bound.spec.mjs`：
插件面板手机 390 + 桌面 1440 两档、群窗桌面 1280 + 手机 390 两档）：

1. 手机 390 与桌面 1440 两档展开全部卡片/长内容夹具，目检零出界、零重叠、零裁切；
2. `docScrollW ≤ 视口宽`；root 到文档的祖先链无 `scrollWidth − clientWidth > 1`；
3. 长串夹具（长项目串 / 长 URL / 长 token）逐件有 R2 策略声明（§5.2.1 登记）；
4. 文字墨迹出盒（文本节点 Range 量法）> 4px = 红；
5. 新面板/新卡族先在 §5.2.1 登记截断档，再写 CSS（登记陈旧 = 红）。

**机检容差**：≤4px 命中外扩豁免——`.nb-toggle::before`
（`width:max(100%,--nf-toggle-hit)` 双面 ≈2px）与 mobileLayer 44px 热区
`::after`（`width:calc(100% + 12px)` 居中，±6px/键）均为既定热区手法且
`content:''` 零墨迹，Range 量法天然不计；文本类内容溢出无豁免（改前实测
131/56/30/20/19px 远超该档）。

#### 5.2.1 截断策略登记表（本表被 `scripts/check-panel-unify.mjs` P5 解析，禁改格式）

登记语义：① 登记选择器必须在 CSS 里存在（陈旧登记 = 红）；② `wrap` 档 = 命中
规则必须声明折行策略（`white-space:normal` / `overflow-wrap` / `word-break`
任一）且禁 `white-space:nowrap`（级联变体行须保持变体块内的压过声明）；③
`nowrap` 档 = 命中规则某一块必须同块声明 `white-space:nowrap` +
`overflow:hidden`（或 `overflow-x:hidden`）+ `text-overflow:ellipsis`。加长内容
面 = 先改本表再写 CSS。

| 选择器 | 表面 | 截断档 | 备注 |
|---|---|---|---|
| `.plugins-type-pill.project` | 插件卡 scope 药丸（项目清单串） | wrap | 改前共享 nowrap+`max-width:240px` 压死折行 ⇒ 480px 项目串画出药丸 131px 叠上 kind 药丸（本批根因）；变体块保持 `white-space:normal` 压过共享档 |
| `.plugins-card-meta` | 插件卡版本·作者行 | wrap | `min-width:0` + `overflow-wrap:anywhere`（作者名可为长路径「UniUni2000/slideblocks-skill」） |
| `.plugins-source-text` | 插件卡源行 URL 文本 | wrap | `overflow-wrap:anywhere`（长 GitHub URL token） |
| `.plugins-source-detail` | 插件卡源行不可达详情 | wrap | `flex-basis:100%` + `overflow-wrap:anywhere`；`[hidden]` 守卫在场 |

## 6. 滚动与吸顶

- **画布族面板**（项目面板等）：头带让位令牌 `--panel-head-clear`（单行档，56）/ 
  `--panel-head-2row`（自带返回条的双行档，102）——语义别名 `--ds-panel-head-clear` /
  `--ds-panel-head-2row`（§⑲ 槽；几何单源 = `projectPanel.css` :root 的
  `--cv-head-*` 派生，禁各面板另抄魔数）。滚动体让位 = 自身 `padding-top`（内容从
  头带下真穿过），不是遮罩。
- **页化弹层面**（好友·群信息等）：面板自体滚动（`overflow-y: auto`），标题条为
  流内行；当前四面内容单屏，不设吸顶带——加吸顶前先改本节。

## 7. 按钮去重（3(d) 判据：有返回键的面不许同时有 X 键）

一面一出口：手机层返回键（`mobileSheetBack` 注入的 `.mfs-back`）在 ⇒ **关闭 X 键不建**
（DOM 级，不是 CSS 藏）；桌面层无返回键 ⇒ X 键保留。判定单源 =
`popSheet.isMobileLayer()`（禁各面板自写 `body.classList` 检查）；守卫与创建必须相邻
（机检 P2：锚形出现行 ±3 行内必须见 `isMobileLayer(`）。删键后可达性对账见登记表
「删后可达性」列——Esc / 点外 / 返回键三条路逐面如实核。

### 7.1 按钮去重登记表（本表被 `scripts/check-panel-unify.mjs` P2 解析，禁改格式）

判定档：`dom-guard` = 模块调 `mobileSheetBack` 或 `buildPanelPageHeader`（构造共享返回钮）+ 锚形恰好 1 处且 ±3 行内有 `isMobileLayer(` 守卫（或其缓存别名 `const isMobile = isMobileLayer()` 的 `!isMobile`）；`css-hide` = `mobileLayer.css` 必须仍有该键的手机层隐藏规则
（沿袭 2026-10-30「重复返回钮清查批」机制，键常驻 DOM 由页面壳统管）；`record` = 记录行。

| 面 | 模块 | 返回键 | 关闭键锚（创建形态） | 判定档 | 删后可达性 |
|---|---|---|---|---|---|
| 好友信息面板 / 群信息面板（同一实现） | `js/profileFace.js` | buildPanelPageHeader（手机层共享返回钮） | `'pf-close'` | dom-guard | 手机层：返回键 ✓ / Esc ✓ / 点外 ✓；桌面层：X ✓ / Esc ✓ / 点外 ✓ |
| 后台智能体弹窗 | `js/bgAgentPopup.js` | mobileSheetBack | `'bgagent-close'` | dom-guard | 手机层：返回键 ✓ / 点外 ✓（✕ 原为 div，本就不可键盘达）；桌面层：✕ ✓ / 点外 ✓ |
| Flow 弹窗（后台智能体族） | `js/flowAgentPopup.js` | mobileSheetBack | `id="flow-agent-close"` | dom-guard | 同上（同族同款守卫） |
| 设置·自我资料卡 | `js/settingsIdentity.js` | mobileSheetBack | `id="settings-profile-close"` | dom-guard | 手机层：返回键 ✓ / Esc ✓ / 点外 ✓（壳只建一次 ⇒ open 时对账摘除）；桌面层：X ✓ / Esc ✓ / 点外 ✓ |
| 项目面板 | `js/projectTab.js`（画布 pane） | flowmap-nav-bar（链视图返回条） | 页签 × | record | 页签 × 关**页签**、返回条导**视图内**返回——功能不同，非重复，双保留 |
| 执行器面板 | `js/executorsPanel.js`（画布 pane） | 无（页签切换） | 页签 × | record | 页签 × 即出口，面内无第二关闭键 |
| 搜索面板 | `js/chatSearch.js` | 页壳返回（收编页） | `search-modal-close` | css-hide | 手机层：页壳返回 ✓ / Esc ✓（X 由 2026-10-30 批隐藏；搜索面归后续节点，本批不动） |
| 设置面板（设置模态） | `index.html` 壳 + `js/sidebar.js`（关闭接线） | 页壳返回（收编页） | `settings-modal-close` | css-hide | 手机层：页壳返回 ✓ / Esc ✓（X 由 2026-10-30 批隐藏） |
| 消息多选动作条（共享骨架 · 两窗同一实现） | `js/messageSelect.js` | 无（**态**而非浮层：动作条嵌在窗内/输入条上方） | 无 X | record | 出口 = 「退出」键（`nf-select-exit`）✓ / Esc 由宿主 `escClose` 承接 ✓ / 转发完成自动退出 ✓ / 关窗随宿主收口 ✓；零遮罩、零浮层 ⇒ 无重复出口。旧 D7「转发窗」（`js/messages.js` 的 `fm-fwd-modal`）已随本批退役（裁定 3），本行为其继任登记 |
| 转发目标选择器（C-2） | `js/forwardPicker.js` | mobileSheetBack（手机层共享返回钮，挂 `nf-forward-cancel`；确认卡开着先关确认卡） | 无 X（手机层无实底顶栏；桌面层顶栏 `nf-fwd-header-cancel`（UI Kit 标准次级按钮 `ui-btn ui-btn-secondary`）+ 确认卡 `nf-fwd-btn-cancel`（同标准）） | record | 桌面层：取消键 ✓ / 点遮罩外 ✓ / Esc ✓；手机层：共享返回键 ✓ / Esc ✓ / 右滑返回 ✓（返回栈 `sheet:nf-forward-picker-overlay`，确认卡打开先关确认卡）；一面一出口，无重复 X |
| 邮件编辑面板（感知草稿 · 画布页签 pane） | `js/perception.js`（`openMailEditor` 画布 pane） | 无（页签切换） | 页签 ×（canvas 页签条） | record | 页签 × 关页签即出口；面内「放弃」是**放弃草稿**（服务端业务动作，不动页签），非第二关闭键；面的动作钮走视角悬浮按钮胶囊（§3.2），胶囊内无 X |

## 8. 例外清单（豁免必须有理由；陈旧例外 = 红）

| 选择器 | 判据 | 理由 |
|---|---|---|
| `.daemon-config-close` | 7 | daemonPanel 守护进程配置模态与手机返回键并存，同款重复——不在本批四面对照表内，留待面板族收编批统一 dom-guard（机检 --inventory 可见，未登记不判红） |
| `.dropbox-close` | 7 | dropbox.js 模态 X 与手机返回键并存，同款重复——留待面板族收编批统一 dom-guard |
| `.nf-lightbox-close` | 7 | lightbox.js 看图浮层 X 与手机返回键并存，同款重复——留待面板族收编批统一 dom-guard |

## 9. 机检

```
node scripts/check-panel-unify.mjs              # 门禁（红/绿）
node scripts/check-panel-unify.mjs --json       # 机器读
node scripts/check-panel-unify.mjs --inventory  # 盘点（P1 命中 / P2 登记 / 未收编清查）
node scripts/check-panel-unify.mjs --root=<dir> # 跑在另一棵检出上（改前/改后对照）
make panel-unify                                # 单闸入口（= FRONTEND_GATES 成员）
node scripts/check-canvas-viewer-floating.mjs   # §3.3 Canvas 悬浮按钮静态闸（F1–F5）
node scripts/check-canvas-viewer-floating.mjs --root=<dir>  # 改前/改后对照（另一棵检出）
```

- **P1**（§1.1 登记表）：登记选择器在 CSS 里必须存在；字号 / 字重 / 行高令牌列的
  声明必须在场且值逐字 = 令牌（裸字面量即红）。
- **P2**（§7.1 登记表）：dom-guard 行 = 模块调 `mobileSheetBack` + 锚形恰 1 处 +
  ±3 行内 `isMobileLayer(` 守卫；css-hide 行 = `mobileLayer.css` 隐藏规则仍在场；
  record 行 = 登记即可（语义豁免在表内写明）。
- 改前/改后同一份脚本（`--root`）：本批**改前 = 7 红**——P1 ×3（T1 `.cfg-modal-title`
  字号借档 `--ds-fs-subtitle` + 裸字重 `600` + 行高缺声明；T4 `.executor-card-name` /
  T5 `.pf-hero-name` 裸字重 `600`）+ P2 ×4（`'pf-close'` / `'bgagent-close'` /
  `id="flow-agent-close"` / `id="settings-profile-close"` 锚行无
  `isMobileLayer(` 守卫）；**改后 = 0 红**（5 槽 + 9 面 + 3 例外全绿）。真渲染读数 =
  `tests/panel-language.spec.mjs`（四面板标题 computed 读数 + 375/1440 宽度 +
  手机层无 `.pf-close`）。

## 10. 列表选中态（消息列表与同族会话行）

作者令（2026-12-19）：「侧边栏的消息列表，应该要有选中态的显示，就是较深一点的灰色就行」。

- **判据单源**：`role="option"` 的列表行（`#fm-conversations` 内的消息列表行：
  Bot 会话、临时会话、好友单聊、群聊、设备会话；转发目标选择器复用同一行族
  `.fm-row.fm-conv-row` 一并生效）当前打开/激活的那一条 `aria-selected="true"`。
- **底色令牌**：`var(--ds-row-active)`（`css/design-system.css` §⑪ 行激活洗选槽
  = `--color-frame-active` 一跳别名；亮 `#d8d9dd` / 暗 `#2a2d36`，比列表/面板底
  深一档的灰，亮暗各自成立）。禁止在组件里写裸灰度值；换色只改令牌层。
- **形态红线**：只换底色——**无边框、无加粗、无内阴影/外发光等任何装饰**；
  行高、圆角、内距、字阶不随选中态变化。
- **三态可区分**：静息（透明/行底）< `:hover`（`--glass-control-bg-hover`）<
  `[aria-selected="true"]`（`--ds-row-active`）；置顶行选中同样取
  `--ds-row-active`（压过 `--conv-pinned-bg` 与 hover）。
- **互斥**：会话窗（好友/群/设备）开着时仅该会话行选中；否则仅当前
  `activeSessionId` 的 Bot/临时会话行选中；已删除（回收站）行永不选中。
- **同步**：点击、键盘上下（`ArrowUp`/`ArrowDown`/`Home`/`End`，选中随焦点切换）
  与从别处跳转会话（切换会话 / 打开 Bot 会话 / 搜索跳转 / 恢复会话）都经统一
  判据与内容签名闸刷新选中态。
