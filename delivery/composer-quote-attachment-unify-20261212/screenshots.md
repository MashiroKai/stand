# 交付截图（输入框引用×附件统一样式 2026-12-12）

viewport:

- 桌面：1280×800 @1x，`colorScheme` 分别 light/dark，无 `hasTouch`；
- 手机：375×812 @2x，`hasTouch: true`，`body.mobile-layer` 在场，同一 `colorScheme` 两档；
- 拍摄对象是输入框条本体（`#input-bar` 元素截图），不含会话区，避免把上下文环境算进判据；
- 好友 composer 两张（`fm-*.png`）：1280×900 @1x / 375×812 @2x 两档都出了，落盘窄档是 375×812 @2x 那张，元素为 `#stage`。

scenario:

同一帧型在改前树（基线 `ce1b96e5a`）与改后树上各拍一次：输入框里 1 条「消息引用」
（被引消息自带 1 图 + 1 PDF）+ 2 个直接附件（1 图 + 1 PDF）。

- 改前：引用胶囊正文里塞「我：[图片] photo.png」文件名，直接附件同样带文件名，引用携带的附件与直接附件在条带里**不可区分**（图 `before.png`、`before-*.png`）。
- 改后：引用走紧凑胶囊（`我：[图片] 3 段`——不含携带附件名）；被引消息的附件在其胶囊**下方独立成组**（`.att-quote-atts`），直接附件留在条带本体；两组件的形态**完全一致**：图片=28×28 纯缩略图、文件=28×28 纯类型图标（PDF 字形），零文件名，文件名只进 `title`/`aria-label`（图 `after.png`、`after-*.png`）。
- 好友 composer（fm 面）：`fm-light.png` / `fm-dark.png` 为**只有改后**的取证 —— 该面的被试件 `tests/fixtures/fm-composer-quote/harness.html` 是本批新增，基线树里没有同一 harness，故无改前对照。

fixture or command:

```bash
# 改后（本批树）
node tests/capture-composer-quote-attachment.mjs \
  --root . \
  --out .stand/tmp/task-4674-3e5b2d8e/evidence/composer-quote-attachment \
  --label after

# 改前（基线 ce1b96e5a 的归档树，用同一采集脚本、同一帧型）
node tests/capture-composer-quote-attachment.mjs \
  --root /d/stand/stand/.stand/tmp/base-circ \
  --out .stand/tmp/task-4674-3e5b2d8e/evidence/composer-quote-attachment \
  --label before

# 好友 composer 面（改后，由该面的 spec 实拍）
npx playwright test tests/composer-quote-attachment-fm-unify.spec.mjs
```

## before.png（改前 = 基线 `ce1b96e5a`）

引用胶囊与被引用消息的携带附件混在同一条带、且都带文件名；「哪个附件属于哪条引用」
只能靠位置猜。文件名实测：胶囊内 `我：[图片] photo.png`，直接附件 `我自己的-草稿.pdf`。

![before](before.png)

## after.png（本批树）

引用胶囊在上，其携带附件以缩略图/图标成组紧随其下；直接附件在条带本体。
两组件同款同尺寸（实测 28×28）、零文件名。

![after](after.png)

## 其余取证（evidence 目录，绝对路径）

- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\before-desktop-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\before-mobile-light.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\before-mobile-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\after-desktop-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\after-mobile-light.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\after-mobile-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\fm-light.png`（好友 composer，仅改后）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\fm-dark.png`（好友 composer，仅改后）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\spec-desktop-light.png` / `spec-desktop-dark.png`（断言腿自带的实拍，同一场景；与 `after-*` 是不同采集腿，故单列不混用）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\spec-mobile-light.png` / `spec-mobile-dark.png`（同上，手机档）

## 截图没表达、但验收要的读数

- 两种移除的语义（同组引用附件单删 / 整条引用联动清理）由 `tests/composer-quote-attachment-unify.spec.mjs`
  的 DOM + 发送载荷断言覆盖，不靠肉眼。
- 双端三面一致性由 `tests/composer-quote-attachment-fm-unify.spec.mjs` 的 cross-surface 断言覆盖。
