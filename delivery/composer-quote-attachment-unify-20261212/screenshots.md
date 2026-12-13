# 交付截图（输入框引用×附件统一样式 2026-12-12 · 返修版）

viewport:

- 桌面：1280×800 @1x，`colorScheme` 分别 light/dark，无 `hasTouch`；
- 手机：375×812 @2x，`hasTouch: true`，`body.mobile-layer` 在场，同一 `colorScheme` 两档；
- 拍摄对象是输入框条本体（`#input-bar` 元素截图，附件条就在它上沿），不含会话区；
- 好友 composer 两张（`fm-*.png`）：由 `tests/composer-quote-attachment-fm-unify.spec.mjs`
  在 375×812 @2x 手机档拍 `#stage`（该面夹具 `tests/fixtures/fm-composer-quote/harness.html`
  是本批新增，基线树无同夹具 ⇒ 只有改后）。

scenario:

同一帧型在改前树（基线 `ce1b96e5a`）与本批树各拍一次：输入框里 1 条「消息引用」
（被引消息自带 1 图 + 1 PDF）+ 2 个直接附件（1 图 + 1 PDF）。

- 改前：胶囊正文里塞「我：[图片] photo.png」且**胶囊左侧再挂一张缩略图**；直接附件带文件名；
  引用携带的附件与直接附件混在同一条带、不可区分（`before.png`、`before-*.png`）。
- 改后（返修版，作者验收打回 2026-12-12 后重做）：
  **第一行只有引用胶囊**（消息类型图标 + `作者: 摘要` + ✕，胶囊内**不再有缩略图**）；
  **第二行是全部附件**——引用携带组与直接附件同处一行，图片=纯缩略帧、文件=纯类型图标，
  桌面逐件 28×28、手机逐件 44×44（**严格等宽等高**），删除角标桌面 12px / 手机 18px，
  与相邻件及上方胶囊**零交叠**；文件名只进 `title`/`aria-label`（`after.png`、`after-*.png`）。

fixture or command:

```bash
# 改后（本批树）
node tests/capture-composer-quote-attachment.mjs \
  --root . \
  --out .stand/tmp/task-4674-3e5b2d8e/evidence/composer-quote-attachment \
  --label after

# 改前（基线 ce1b96e5a 的归档树，同一采集脚本、同一帧型）
node tests/capture-composer-quote-attachment.mjs \
  --root /d/stand/stand/.stand/tmp/base-circ \
  --out .stand/tmp/task-4674-3e5b2d8e/evidence/composer-quote-attachment \
  --label before

# 好友 composer 面 + 断言材料自带的实拍（spec-*.png）
npx playwright test tests/composer-quote-attachment-fm-unify.spec.mjs
npx playwright test tests/composer-quote-attachment-unify.spec.mjs
```

## before.png（改前 = 基线 `ce1b96e5a`）

引用胶囊带缩略图、附件与胶囊挤在同一条带；「哪个附件属于哪条引用」只能靠位置猜。

![before](before.png)

## after.png（本批树 · 返修版）

第一行独占引用胶囊（无缩略图），第二行全部附件同行同尺寸、同圆角、同基线；角标小盘不压件。

![after](after.png)

## 几何实测（同一场景，Playwright 盒读数）

| 读数 | 改前 | 改后（返修） |
|---|---:|---:|
| 附件面尺寸（桌面） | 137.3×28（文本胶囊）+ 无引用附件 | 4 件全部 28×28（引用组 2 + 直接 2） |
| 附件面尺寸（手机层） | 文件 44×44 / 缩略 28×28（不等） | 4 件全部 44×44 |
| 等宽等高判定（宽高差各 ≤1px） | 不成立 | **0px 差**（桌面 + 手机） |
| 第二行 top/bottom 偏差 | 不成立（不在同一行） | **0px**（桌面 + 手机） |
| 删除角标直径 | 16px（桌面）/ 22px（手机） | 12px / 18px |
| 角标与相邻件/胶囊交叠数 | 有（压 1/4 件面并蹭相邻） | **0** |
| 胶囊内缩略图 | 有（同一件渲染两次） | **无** |

## 其余取证（evidence 目录，绝对路径）

- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\before-desktop-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\before-mobile-light.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\before-mobile-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\after-desktop-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\after-mobile-light.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\after-mobile-dark.png`
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\fm-light.png`（好友 composer，仅改后）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\fm-dark.png`（好友 composer，仅改后）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\spec-desktop-light.png` / `spec-desktop-dark.png`（断言腿自带实拍，同一场景）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\composer-quote-attachment\spec-mobile-light.png` / `spec-mobile-dark.png`（同上，手机档）
- `D:\stand\stand\.stand\tmp\task-4674-3e5b2d8e\evidence\probe\probe-{desktop,mobile}-{light,dark}.png`（返修过程中自查用的同场景盒读数实拍）

## 截图没表达、但验收要的读数

- 两种移除的语义（组内单件删除 / 整条引用联动清理）由 `tests/composer-quote-attachment-unify.spec.mjs`
  的 DOM + 发送载荷断言覆盖；
- 双端三面一致性与**几何硬门**由 `tests/composer-quote-attachment-fm-unify.spec.mjs` 与
  `tests/composer-quote-attachment-unify.spec.mjs` 的「几何硬门」用例覆盖（等宽等高 ≤1px、
  同行 top/bottom ≤1px、✕ 零碰撞、胶囊零缩略图）。
