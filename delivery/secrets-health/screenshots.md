# Screenshots — secrets-missing-health（台账 #5492）

## Viewport

- Desktop: 1200×900
- Mobile: 390×844（isMobile + hasTouch，body.mobile-layer 姿态类）

## Scenario

密钥缺失中文横幅（`#top-overlays > #secrets-banner`，js/secretsBanner.js）：

- `before-*.png` — 读数面报告 `missing.count = 0`：横幅不渲染（容器恒空、零占位，
  顶带只有既有元素）。
- `after-*.png` — 读数面报告 `missing.count = 3`（三枚假引用名）：横幅可见，
  文案「本机缺 3 个模型密钥，模型暂时不可用」+「立即补配」「查看详情」两键。
  配色 = danger/warn 红黄族（无绿蓝）。

横幅补配结果行（成功/失败/未登录中文文案）的断言由
`tests/secrets-banner.spec.mjs`（8 例，route 注入，零端口）覆盖；交互结果行的
截图不单独入册（文本断言比截图更硬）。

## Fixture or command

零端口 harness（真实模块，无实例）：

```bash
node node_modules/@playwright/test/cli.js test tests/secrets-banner.spec.mjs
# 截图（本批生成脚本，harness + page.route 注入读数面应答）：
node D:/stand/stand/.stand/tmp/secrets-health/capture-shots.mjs
```

harness：`tests/fixtures/secrets-banner/harness.html`（加载真实
secretsBanner.js / uiKit.js / i18n；`/api/health/secrets` 由 route 注入）。
