# Screenshots — 附件缩略图（图片 / 视频）点击打开（2026-12-17）

## Viewport

- 桌面端 `1440 × 900`（`1440-light` / `1440-dark`），Chromium headless，Playwright。
- 手机端 `375 × 812`、`hasTouch: true`（`375-light` / `375-dark`），触摸点击统一走
  `locator.tap()`；启动后经既有 `mobile/navController.js` `pushPage('chat')` 切到会话页。
- 明 / 暗主题各一组：`light` = 默认亮色，`dark` = `document.documentElement.dataset.theme = 'dark'`。

## Scenario

同一份自包含夹具，在 **修前基线（`f514c5046` 源码）** 与 **本分支** 上各跑一次：

| 场景 | 界面 | 修前（before） | 修后（after） |
| --- | --- | --- | --- |
| main-image / main-video | 主输入框待发送附件条 `#attachment-preview` | 点击图片缩略图 / 视频图标面：无反应，不出现任何查看层 | 图片 → 统一灯箱 `.nf-lightbox.on` 显示图片；视频 → 统一灯箱视频播放层 `.nf-lightbox-av`（`VIDEO controls`） |
| fm-image / fm-video | 消息窗预发送附件条 `.fm-att-strip`（fmComposer） | 点击图片 / 视频：无反应 | 同一条灯箱链路打开（图片 / 视频播放） |
| quote-image / quote-video | 引用携带附件组 `.att-strip-atts`（quoteAttachmentGroup） | 点击图片 / 视频：无反应 | 同一条灯箱链路打开 |
| askcard-image | AskUser 卡附件行（历史答面 `renderAskAttachments`） | 图片缩略图本来就可点（既有 `openMediaLightbox`） | 保持可点（回归） |
| askcard-video | AskUser 卡附件行（视频文件 chip） | 点击无反应 | 走视频播放层打开（视觉仍是文件 chip） |
| reply-image | AskUser 答复附件芯片（`askAttachments`） | 外层预览钮点击 → 灯箱打开 | 保持只开一次、不双开；✕ 删除不误开（回归） |

非媒体（pdf）图标点击在修前修后都不打开任何层；✕ 删除按钮在修前修后都真删除且不误开
（见配套 spec 断言与 `report.md`）。`before.png` / `after.png` 为主输入框图片场景
`1440-light` 点击后画面（修前无查看层 / 修后灯箱打开）。

### 主输入框 · 图片（1440 light）

![before：主输入框图片点击后无查看层](before.png)

![after：主输入框图片点击后灯箱打开](after.png)

### 主输入框 · 视频（1440 light）

![before：主输入框视频附件点击后无查看层](main-video-1440-light-before.png)

![after：主输入框视频附件点击后视频播放层打开](main-video-1440-light-after.png)

### 主输入框 · 手机端暗色（375 dark）

![before：手机暗色图片点击前](main-image-375-dark-before.png)

![after：手机暗色图片点击后灯箱打开](main-image-375-dark-after.png)

### 消息窗 fmComposer · 图片与视频（1440 dark / 375 dark）

![before：fmComposer 图片点击后无查看层](fm-image-1440-dark-before.png)

![after：fmComposer 图片点击后灯箱打开](fm-image-1440-dark-after.png)

![before：fmComposer 视频点击后无查看层](fm-video-375-dark-before.png)

![after：fmComposer 视频点击后视频播放层打开](fm-video-375-dark-after.png)

### 引用携带附件组 · 图片与视频（1440 light / 375 light）

![before：引用附件组图片点击后无查看层](quote-image-1440-light-before.png)

![after：引用附件组图片点击后灯箱打开](quote-image-1440-light-after.png)

![before：引用附件组视频点击后无查看层](quote-video-375-light-before.png)

![after：引用附件组视频点击后视频播放层打开](quote-video-375-light-after.png)

### AskUser 卡附件行 · 图片（既有保持）与视频（1440 dark / 375 dark）

![before：AskUser 卡图片既有可点](askcard-image-1440-dark-before.png)

![after：AskUser 卡图片灯箱打开](askcard-image-1440-dark-after.png)

![before：AskUser 卡视频芯片点击后无查看层](askcard-video-375-dark-before.png)

![after：AskUser 卡视频芯片点击后视频播放层打开](askcard-video-375-dark-after.png)

### AskUser 答复附件芯片 · 回归（1440 light / 375 dark）

![before：答复附件芯片点击前](reply-image-1440-light-before.png)

![after：答复附件芯片点击后灯箱打开（单开）](reply-image-1440-light-after.png)

![before：手机暗色答复附件芯片点击前](reply-image-375-dark-before.png)

![after：手机暗色答复附件芯片点击后灯箱打开](reply-image-375-dark-after.png)

## Fixture or command

```bash
# 本批新 spec（自包含：route 静态 WEB + mock /api/sessions、/api/nf-ticket、/api/nf-file、
# /api/askuser/attachments + routeWebSocket；零后端 / 零 sbt）
ATTCLICK_EVIDENCE_DIR='D:/stand/stand/.stand/tmp/attach-thumb-open-20261217/evidence' \
ATTCLICK_PHASE=after \
PW_SELFCONTAINED_ONLY=1 npx playwright test tests/attachment-thumb-click-open.spec.mjs

# 修前基线取证（同一条命令，在修改源码前的 worktree 上跑，PHASE=before）
# 输出：evidence/before/<phase>-<combo>-<scenario>-<before|after>.png
#       evidence/after/<phase>-<combo>-<scenario>-<before|after>.png
# 全量 152 张截图 + 8 份 JSON 读数：
#   D:/stand/stand/.stand/tmp/attach-thumb-open-20261217/evidence/
```

夹具路径（spec 内 `fx`）：`/tmp/attclick-fixture/shot.png`（自编码 240×160 PNG）、
`/tmp/attclick-fixture/clip.mp4`、`/tmp/attclick-fixture/notes.pdf`，
`/api/nf-file` mock 按票据返回同一份 PNG / 视频字节。
