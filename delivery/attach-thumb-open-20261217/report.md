# 附件缩略图（图片 / 视频）点击打开 — 交付说明（2026-12-17）

## 目标

会话中所有以「附件缩略图 / 小图」形态出现的图片与视频，点击后走与正常图片 / 视频消息
相同的打开路径（`openMediaItemClick` → `mediaOpenRoute.routeMediaClick` → 统一灯箱
`.nf-lightbox`）：图片显示放大图，视频打开播放层。改动收敛在附件面单源
`js/chat/attachmentFace.js`，各界面只补数据（path / mime / 字节源）；不新造查看器、不改布局。

## 界面盘点（修前 / 修后）

| 界面 / 形态 | 渲染入口 | 修前行为 | 修后行为 |
| --- | --- | --- | --- |
| 主输入框待发送附件（`#attachment-preview`） | `chat.js::renderAttachmentPreviewInner`（4787 / 4801）→ `attachmentFace` | 图片缩略图、视频附件面点击无反应（只有 ✕ 生效） | 图片 → 灯箱图片；视频 → 灯箱视频播放；pdf 图标点击不变；✕ 真删且不误开 |
| 消息窗 / 全屏消息预发送附件（`.fm-att-strip`） | `messages/fmComposer.js` → `attachmentFace` | 图片、视频点击无反应 | 图片 / 视频点击走同一灯箱链路（视频上传前即有 objectURL 字节源） |
| 引用携带附件组（`.att-strip-atts`） | `input/quoteAttachmentGroup.js` → `attachmentFace` | 图片、视频点击无反应 | 图片 / 视频点击走同一灯箱链路；✕ 只删单件不误开 |
| AskUser 卡附件行（历史答面 / 只读附件行） | `chat.js::renderAskAttachments` → `attachThumbFace` / `attachFileFace`（3626 / 3637） | 图片已有 `openMediaLightbox` 可点；视频文件 chip 点击无反应；pdf 点击=下载 | 图片保持；视频 chip 走统一视频播放层；pdf 保持下载 |
| AskUser 答复附件芯片 | `askAttachments.js`（214 传 `activate:false`） | 外层 `button.ask-answer-attach-open` 点击 → 同路径预览；✕ 删除 | 保持（不双开；✕ 不误开） |
| 用户气泡 / Bot 回复的媒体附件 | `popArtifacts.js::buildUserMediaRow` / `buildFileCard` | 自 #491 起媒体 / 文件附件即出气泡为独立 Pop 卡行，走 Canvas / `openPopArtifact`，不是附件小图形态 | 未改（既有打开路径） |
| AskUser 提问选项媒体 / 对话框媒体托盘（`.ask-media-thumb`） | `askDialog.js::createMediaTray`（236） | 仅图片（`accept="image/*"`），已有 lightbox 全局 click 委托可点 | 未改（既有可点，无视频） |
| AskUser 提问层附件（live `llmQuestion:true`） | `chat.js::attachQuestionFace` → `buildFileCard` | 走 Canvas 文件 / 媒体卡打开 | 未改（既有路径） |
| 后台 delegate 面板 / 转交卡片 | `handoffCards.js`（109-112 / 231-234）等 | 只显示附件数量 / 附件名文本，无缩略图 | 不在范围 |
| 引用块内 48px 媒体缩略 | `msgQuote.js::quoteMediaCell`（871） | 纯展示，整卡点击 = 跳到原消息 | 未改（既有交互契约「不提供展开/大图点击」，见未验证项） |
| 纯图标形态（iconOnly 非图片 / 视频） | `attachmentFace` iconOnly 分支 | 无交互 | 行为不变（无 `is-clickable` / `role=button`） |

## 改动文件

- `src/main/resources/web/js/chat/attachmentFace.js`
  - 18：引入 `openMediaItemClick`（与 `popArtifacts.js` 原有静态 import 同源）。
  - 77 / 160-164：图片 / 视频判据（mime、`itemTypeForFileName`、常见视频扩展名兜底）。
  - 263-283：`defaultActivate` — 组装 `{kind,name,src,path,mime?,blob?}` 调
    `openMediaItemClick(item, undefined, el)`；读取活 `img.att-thumb` 的 `currentSrc||src`
    作为字节源；忽略 `.is-failed`；祖先已有 button / role=button / 链接时让位。
  - 286-330：`finishFace` — 显式 `opts.onClick` 优先生效；无显式 onClick 且
    `activate !== false`、kind 有效、有字节/路径/干填源时挂默认激活（`is-clickable`、
    `role=button`、`tabIndex=0`、aria-label）。拖拽位移 > `ATT_DRAG_SLOP_PX`（10px）不
    打开；✕ / 重试 / 进度环控件目标不打开；pointercancel 清起点；Enter/Space 打开。
- `src/main/resources/web/js/chat.js`
  - 3637-3647：AskUser 附件行视频 chip 传 `{name, path, mime:'video/mp4'}`、不挂下载
    onClick，由单源默认激活走视频播放；非视频保持原下载动作。
  - 4787 / 4801：主输入框附件面补传 `path`（图片）与 `{name, mime, path, src}`（其余）。
- `src/main/resources/web/js/askAttachments.js` 214：答复附件芯片传 `activate:false`（外层
  预览按钮已有打开动作，避免嵌套交互与双开）。
- `src/main/resources/web/js/input/quoteAttachmentGroup.js` 125：引用附件组视频档补
  `mime:'video/mp4'`（视觉不变）。
- `src/main/resources/web/js/input/attachments.js` 139-144：视频附件也生成本地 objectURL
  （`att.preview`），上传完成前 / 后点击都能立即播放。
- `src/main/resources/web/js/messages/fmComposer.js` 129 / 140-141：预发送视频档同样建
  objectURL 字节源（视觉仍为文件图标 chip）。
- `src/main/resources/web/css/input.css` 524-531：`.att-thumb-wrap.is-clickable` /
  `.att-file.is-clickable` 仅补 `cursor:pointer` 与 `border-radius` 及 focus-visible 焦点环
  （复用现有 token；不改尺寸 / 布局 / 其它视觉）。
- `tests/attachment-thumb-click-open.spec.mjs`（新增）：22 项断言 × 4 组合
  （375/1440 × light/dark），自包含 fixture（无后端）。

## 测试读数

### 新 spec（`tests/attachment-thumb-click-open.spec.mjs`）

```bash
PW_SELFCONTAINED_ONLY=1 npx playwright test tests/attachment-thumb-click-open.spec.mjs
```

| 阶段 | 375-light | 375-dark | 1440-light | 1440-dark | 合计 |
| --- | --- | --- | --- | --- | --- |
| 修前基线 | 15/22 | 15/22 | 15/22 | 15/22 | 60/88（7 红/组） |
| 修后 | 22/22 | 22/22 | 22/22 | 22/22 | 88/88 |

修前 7 红（每组相同）：M1 主输入框图片、M2 主输入框视频、F1 fmComposer 图片、
F2 fmComposer 视频、Q1 引用附件组图片、Q2 引用附件组视频、A2 AskUser 卡视频芯片。
修前已绿的 15 项（删除不误开、非媒体不变、AskUser 图片既有可点、答复芯片单开 / 删除、
零页面错误）修后保持绿。读数 JSON 与截图见全量 evidence 目录。

### 相关既有 spec

`tests/attachment-thumb-unify.spec.mjs`、`tests/askuser-attach-unify.spec.mjs`、
`tests/unified-image-viewer-double-tap.spec.mjs`、`tests/askuser-paste-route.spec.mjs`、
`tests/chat-composer-consumers.spec.mjs`、`tests/composer-quote-attachment-unify.spec.mjs`、
`tests/composer-quote-attachment-fm-unify.spec.mjs`（日志：
`.../tmp/attach-thumb-open-20261217/delivery/relevant-specs.log`）：

- 5 个 spec 全过；
- `attachment-thumb-unify` 2 红：基线既有（#5181 合并后该 spec 仍在 `chat.js` 查
  `function renderAttachmentFace` 得 0、缩略 className 得 0；其 `renderAskUser` 现状为问面卡），
  与本次改动无关；
- `chat-composer-consumers` 与基线 `git archive HEAD` 导出的 web 树对比：基线 15 pass /
  15 fail → 修后 16 pass / 14 fail（FCC-SCN-010 修后转绿，无新增红；其余为基线既有
  `#attachment-preview > *` 计数 / harness 问题）。

### 前端静态门禁

`node scripts/run-checks.mjs --profile static` → 首跑 128/134。6 项红中仅 `focus-ring`
为本次引入，已修（`node scripts/check-focus-ring.mjs` PASS）；其余为基线既有或待本批
入库后转绿：

- `radius-tokens`：基线 `chat.css:2476-2477` 方角；
- `glass`：基线 `mobileLayer.css:7307` `.bgagent-live-capsule`；
- `js-types`：基线既有 8 项；本次改动文件（`attachmentFace.js` / `quoteAttachmentGroup.js`）
  的 TS 错误计数与 `tests/type-baseline.json` 一致，无新增；
- `script-tests`：基线两条 prompt 相关 not ok（511 / 570）；
- `worktree-manifest`：临时清单需入库后 `stand-wt.py audit`（入库后应转绿）。

关键单项门禁全 PASS：`check-css-structure`、`check-focus-ring`、`check-input-surface`、
`check-secondary-composer`、`check-message-item-unify`、`check-ui-structure`、
`check-selector-standard`、`check-dupe-fetch`、`check-resource-field-surfaces`、
`check-dead-copy-keys`、`check-attachment-persistence`；`check-radius-tokens` 仅余基线 2 条。

## 证据

- 全量证据（修前 / 修后各 72 张截图 + 4 份 JSON）：
  `D:/stand/stand/.stand/tmp/attach-thumb-open-20261217/evidence/`
- 代表截图与本交付文档同目录（相对路径内嵌于 `screenshots.md`）。

## 未验证项 / 说明

- 本批不需要 sbt；未跑后端集成，spec 为自包含 mock（`/api/sessions`、`/api/nf-ticket`、
  `/api/nf-file`、`/api/askuser/attachments` + routeWebSocket），未做真实后端 WS E2E。
- 未在真机测试；手机端为 Playwright `375×812 hasTouch` + `tap()` 模拟触摸。
- 拖拽 / 横滑位移 >10px 不打开、pointercancel、键盘 Enter/Space 打开仅有代码保证，spec 未单测。
- 主输入框视频夹具带 `path`（点击走 `/api/nf-file` 票据 mock），fmComposer 视频走上传前
  objectURL；两者均已实测打开视频播放层。
- 引用块内 48px 媒体缩略（`msgQuote.quoteMediaCell`）维持既有「纯展示、整卡跳原消息」契约，
  未改成单开灯箱；如需覆盖跳转语义需作者另行裁定。
- AskUser 提问选项媒体托盘仅支持图片且既有 lightbox 委托已可点；delegate / 转交卡片无缩略图面。
