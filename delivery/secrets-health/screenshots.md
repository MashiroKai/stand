# Screenshots — secrets-missing-health（台账 #5492）

## Viewport

- Desktop: 1200×900
- Mobile: 390×844（isMobile + hasTouch，body.mobile-layer 姿态类）
- 主题：Playwright 默认 `prefers-color-scheme: light`（真实页面主题纯随 OS
  媒体查询，无独立开关——深色为同构镜像，本册以亮色出图）。
- 构图：裁到 #top-overlays 顶带区域（横幅盒 + 留白），横幅本身可辨。

## Scenario

密钥缺失中文横幅（`#top-overlays > #secrets-banner`，js/secretsBanner.js）：

- `before-desktop.png` — 读数面 `missing.count = 0`：横幅不渲染（容器恒空、
  零占位，顶带为空）。
- `after-desktop.png` — `missing.count = 3`（三枚假引用名）：红字横幅卡
  （danger/warn 红黄族，无绿蓝）+「立即补配」「查看详情」两枚 uiKit secondary
  药丸钮。
- `after-desktop-detail.png` — 点「查看详情」展开态：缺失的密钥引用清单
  （三条引用名逐条可见）+ 补配口径提示行。
- `after-mobile.png` — 390 宽同一宿主照常成型（卡片、药丸钮、不被遮挡）。
- `before-after.png` — 上两态并排拼图（before 左 / after 右）。

补配结果行（成功/失败/未登录中文文案）的断言由
`tests/secrets-banner.spec.mjs`（8 例，route 注入，零端口）覆盖；交互结果行的
截图不单独入册（文本断言比截图更硬）。

## 样式真实性（收尾批修正）

初版 harness 只挂 base/design-system/chat 三张表，横幅在截图里退回
「裸文字 + 浏览器默认按钮」——归因 (a) harness 缺样式：`--amber` /
`--glass-control-*` / `--cv-radius-pill` 单源在 sapphire.css、`.ui-btn*`
单源在 ui-kit.css，两者都不在初版挂表清单里；真实 index.html 实际加载
66 张样式表（base → … → chat → … → stand-tokens → design-system →
sapphire → … → ui-kit 收尾），全部存在故真实页面成型。已把 harness head
改为与 index.html 相同的 66 张全量清单（保持原顺序，href 加
`/src/main/resources/web/` 前缀）；本册截图均为全量挂表后的真实观感，
spec 8 例复跑全绿（03:1x，断言面为 DOM 级不受挂表影响）。

## Fixture or command

零端口 harness（真实模块，无实例）：

```bash
node node_modules/@playwright/test/cli.js test tests/secrets-banner.spec.mjs
# 截图（本批生成脚本，harness + page.route 注入读数面应答）：
node D:/stand/stand/.stand/tmp/secrets-health/capture-shots.mjs
```

harness：`tests/fixtures/secrets-banner/harness.html`（加载真实
secretsBanner.js / uiKit.js / i18n + index.html 同款 66 张样式表；
`/api/health/secrets` 与 `/api/account/sync/now` 由 route 注入）。
