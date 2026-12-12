# 设备切换器收尾打磨 — 实拍对照（batch: device-switcher-polish-20261212）

## Viewport

- `before.png` / `after.png`：桌面 **1440×900**、`deviceScaleFactor 1`、亮色（`prefers-color-scheme: light`），
  取景 = 活动条头像菜单展开态（左侧活动条 + 头像菜单 + 画布页签，全视口截图）。
- 同批其余实拍存于 worktree 临时取证目录（`.stand/tmp/task-4673-e0bf8cbb/evidence/{before,after}/`，
  未入库）：桌面头像菜单暗色 `desktop-avatar-menu-1440-dark.png`、未知态 `desktop-avatar-menu-unknown-1440-light.png`、
  手机工作台就地下拉 `mobile-device-switch-390-{light,dark}.png`、超长设备名 `mobile-device-switch-longname-390-light.png`、
  工作台入口行 `mobile-workbench-390-{light,dark}.png`、个人主页只读面 `mobile-me-390-{light,dark}.png` /
  `desktop-profile-1440-{light,dark}.png`（该两面本批**零变化**，用于证明未误伤）。

## Scenario

1. `/?device=dev-a` 起控制台（`/api/neblink/status` 桩：本机 dev-a，对端 dev-b 在线 / dev-c 离线）；
2. 点左侧活动条头像 `#activity-avatar` 展开账号菜单（`showPopupMenu`，`role="menu"`）；
3. 截图。

- **before（改前树）**：可切换对端行右槽是可见文字「切换」（`profile.deviceSwitch`）＋离线行文案「离线」，
  三态点里「离线」是半透明实心灰、「未知」无独立样式（与离线同色）。
- **after（本批）**：可切换对端行右槽只剩 `›` 箭头（悬停/按压升为 accent 墨色并右移 2px，行悬停底色仍在），
  可见「切换」二字整批退役；离线 = 空心环点、未知 = 警示黄点（`is-unknown`）＋文案「未知」；
  行语义改由 `aria-label`「切换到 {name}」承担（`aria-label` 不在截图里，由 spec 断言锁定）。

![before](before.png)

![after](after.png)

## Fixture or command

```sh
# 改后（预期 6 passed：桌面/手机 × 亮暗 + 两条自查腿）
EVIDENCE_DIR='<worktree evidence 目录>' npx playwright test tests/settings-device-switcher.spec.mjs

# 改前对照（负对照：仅把 src/ 换回 feat/base，spec 保留新版 ⇒ 新断言必红）
git checkout refs/heads/feat/base -- src/
npx playwright test tests/settings-device-switcher.spec.mjs
git checkout HEAD -- src/
```

改前红读数（负对照实测，2026-12-12）：`›` 箭头断言 0 命中、`aria-label` 缺失、未知行文案 = 「离线」、
再点头像不收起（菜单 count 仍为 1）、手机长名 `text-overflow` = `clip`；改后 6/6 绿。
