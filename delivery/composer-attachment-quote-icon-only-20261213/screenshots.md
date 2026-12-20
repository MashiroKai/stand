# 输入框「附件-only 引用」只留图标块 — 修前/修后实拍

- 分支：`fix/composer-attachment-quote-icon-only-20261213`（基于本地 `refs/heads/feat/base` `e7b3557b4`）
- 作者原话（附实拍 `757759937586000_IMG_2531.png`）：「不需要有两行显示，只需要保留下面的图标，去掉上面那行文字即可。」
- 采集脚本（同一夹具、同一输入框、同一视口，唯一变量 = `--root` 指向的代码树）：
  `tests/capture-composer-attachment-quote-icon-only.mjs`

## Scenario

场景 A「附件-only 引用」= 复刻作者截图那条：引用一条纯文件消息
（`kind:'file'`、`fileName:'校园服务现状调查.md'`、`senderRole:'tool'`、`senderName:'Spider'`，
即引用摘要是 `[文件] 校园服务现状调查.md` 的附件占位摘要）。修前：上方一行文字胶囊
（`Spider: [文件] 校园服务现状调查.md ❌`）+ 下方 `MD` 图标块（两行，正是作者点名的形态）。
修后：只剩 `MD` 图标块（✕ 角标在块上，点击即整条清空引用态）。

场景 B「带实质正文的引用」（对照，本批不动）：引用一条有正文且带两件附件的消息
（`text:'这条消息带两件附件：一张照片和一份报告'`）。修前修后都是「胶囊在上 + 归属附件组在下」，
且**截图逐字节相同**（sha256 相同，见下表）——证明文字引用条零回归。

## Viewport

| 档 | 视口 | 设备参数 |
| --- | --- | --- |
| 桌面 | 1280×800 | `deviceScaleFactor:1`、无触摸 |
| 手机 | 375×812 | `deviceScaleFactor:2`、`hasTouch`、`body.mobile-layer` |

明/暗：`page.emulateMedia({ colorScheme })`；动画 `reducedMotion:'reduce'`（与既有采集腿同款）。

## Fixture or command

夹具 = `tests/fixtures/quote-message/harness.html`（真模块：`chat.js` / `msgQuote.js` /
`reference.js` / `input.js`，真 `pendingAttachments` + 真渲染链，无 stub、无打包）。

```bash
# 修后（本分支）
node tests/capture-composer-attachment-quote-icon-only.mjs \
  --root  D:/stand/stand/.stand/worktrees/task-4719-136701cb \
  --out   D:/stand/stand/.stand/tmp/task-4719-136701cb/evidence/composer-quote-attachment-quote-icon-only \
  --label after

# 修前（同一脚本、同一场景，被服务代码树 = feat/base e7b3557b4 的干净 worktree）
node tests/capture-composer-attachment-quote-icon-only.mjs \
  --root  D:/stand/stand/.stand/worktrees/tmp-base-4719 \
  --out   D:/stand/stand/.stand/tmp/task-4719-136701cb/evidence/composer-quote-attachment-quote-icon-only \
  --label before
```

## 修前（feat/base e7b3557b4）

手机层（作者报障形态，两行）：

![修前 · 手机 · 附件-only 引用 = 文字胶囊 + 图标块两行](before.png)

桌面：

![修前 · 桌面 · 附件-only 引用 = 文字胶囊 + 图标块两行](before-desktop-icon-only-light.png)

## 修后（本分支）

手机层（只剩图标块，无上方文字行、无空高）：

![修后 · 手机 · 附件-only 引用只剩 MD 图标块](after.png)

桌面：

![修后 · 桌面 · 附件-only 引用只剩 MD 图标块](after-desktop-icon-only-light.png)

暗色（同一形态，配色随主题）：

![修后 · 手机 · 暗色](after-mobile-icon-only-dark.png)

![修后 · 桌面 · 暗色](after-desktop-icon-only-dark.png)

## 对照：带正文的消息引用（本批不动）

修前/修后逐字节相同（下表 sha256 相等）⇒ 文字引用条未被破坏：

![修后 · 手机 · 带正文引用仍是胶囊 + 附件组两行](after-mobile-text-quote-light.png)

![修后 · 桌面 · 带正文引用仍是胶囊 + 附件组两行](after-desktop-text-quote-light.png)

| 文件 | 字节 | sha256 前 16 |
| --- | ---: | --- |
| before.png（= before-mobile-icon-only-light） | 21655 | e81223088d515788 |
| after.png（= after-mobile-icon-only-light） | 9653 | d3a953dbf229c520 |
| before-desktop-icon-only-light.png | 6586 | 943da26718a43dba |
| after-desktop-icon-only-light.png | 2827 | 7025cecb66921fe8 |
| before-mobile-text-quote-light.png | 21797 | be0c407f7f1572a1 |
| after-mobile-text-quote-light.png | 21797 | be0c407f7f1572a1（相同） |
| before-mobile-text-quote-dark.png | 24818 | 9d7b1df0289cced5 |
| after-mobile-text-quote-dark.png | 24818 | 9d7b1df0289cced5（相同） |
| before-desktop-text-quote-light.png | 6997 | 0f401265dde93d39 |
| after-desktop-text-quote-light.png | 6997 | 0f401265dde93d39（相同） |
| before-desktop-text-quote-dark.png | 7687 | e611ca393fc9b896 |
| after-desktop-text-quote-dark.png | 7687 | e611ca393fc9b896（相同） |

## 实测读数（机械判据，可复跑）

`tests/composer-quote-attachment-unify.spec.mjs` 与 `tests/composer-quote-attachment-fm-unify.spec.mjs`
里的 `附件-only 引用` 用例读的是渲染后的真 DOM 与真 `pendingAttachments`：

| 判据 | 实测 |
| --- | --- |
| 附件-only 引用渲染出的文字胶囊数 | 0（修前 1） |
| 图标块数（第二行） | 1（文件档 `file-icon`、图片档 `thumb` 且 `img.att-thumb` 源为 `data:image/`） |
| 第一行高度（`.att-strip-quotes`） | 0px |
| 图标块相对条带顶缘偏移 | ≤2px（无 10px/13px 胶囊净空残留；手机层同上） |
| 条带高度 − 图标块高度 | ≤6px（不再叠一行文字的高） |
| 点图标块 ✕ 后 | `pendingAttachments` 中该 ref 消失、DOM 无残留、发送帧 `refs === null` |
| 纯文字消息引用 | 胶囊仍在（文字含正文摘要）、胶囊高 >10px、可整条移除 |

复跑：

```bash
EVIDENCE_DIR=D:/stand/stand/.stand/tmp/task-4719-136701cb/evidence/composer-quote-attachment-quote-icon-only \
  npx playwright test tests/composer-quote-attachment-unify.spec.mjs \
                     tests/composer-quote-attachment-fm-unify.spec.mjs \
                     tests/input-quoted-image-close.spec.mjs \
                     tests/image-quote-and-dismiss.spec.mjs \
                     tests/mobile-quote-image.spec.mjs --reporter=line
```
