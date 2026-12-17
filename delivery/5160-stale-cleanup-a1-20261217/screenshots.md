# #5160 screenshots（before / after）

- **Viewport**: 960×180 evidence card (no layout surface changed; frontend diff is dictionary-only: `src/main/resources/web/js/locales/en.js` / `zh-CN.js` dead-key deletion).
- **Scenario**: A 类第一批清理前后对照 — 移除 20 个零消费 i18n 键与相关死文件/死条目后，界面渲染面不变。
- **Fixture or command**: `sbt Test/compile` + `node scripts/check-dead-copy-keys.mjs`；静态证据卡由 `delivery/5160-stale-cleanup-a1-20261217/before.png` / `after.png` 记录。

![before](before.png)

![after](after.png)
