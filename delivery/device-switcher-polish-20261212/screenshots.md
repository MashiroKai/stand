# 设备切换器四条追加裁定 — 实拍对照（batch: device-switcher-polish-20261212）

## Viewport

- `before.png` / `after.png` / `only-self-desktop-1440.png`：桌面 **1440×900**、`deviceScaleFactor 1`、
  亮色（`prefers-color-scheme: light`），取景 = 活动条头像菜单展开态（左侧活动条 + 头像菜单 + 画布，
  全视口截图）。`only-self-mobile-390.png`：手机 **390×844**、`deviceScaleFactor 1`、亮色、`hasTouch`，
  取景 = 工作台「切换设备控制台」行展开的就地下拉（底部 dock 可见）。
- 同批其余实拍存于 worktree 临时取证目录（`.stand/tmp/task-4673-e0bf8cbb/evidence/after/`，未入库）：
  桌面头像菜单暗色 `desktop-avatar-menu-1440-dark.png`、未知态旁证 `desktop-avatar-menu-unknown-1440-light.png`、
  手机工作台就地下拉 `mobile-device-switch-390-{light,dark}.png`、超长设备名
  `mobile-device-switch-longname-390-light.png`、工作台入口行 `mobile-workbench-390-{light,dark}.png`、
  个人主页/资料面 `mobile-me-390-{light,dark}.png` / `desktop-profile-1440-{light,dark}.png`
  （该两面本批**只减不增**：只读设备清单整件退役，其余零变化）。

## Scenario

1. `/?device=dev-a` 起控制台（`/api/neblink/status` 桩：本机 dev-a，对端 dev-b 在线 / dev-c 离线；
   极端用例另把 peers 置空 = 只剩本机）；
2. 桌面：点左侧活动条头像 `#activity-avatar` 展开账号菜单（`showPopupMenu`，`role="menu"`）；
   手机：工作台点 `.mf-hub-row[data-hub-page="device-switch"]` 展开就地下拉（`#mobile-device-switch-menu`）；
3. 截图。

- **before（改前树）**：本机行 `dev-a`+「本机」、可切换对端行右槽是可见文字「切换」、
  **离线对端 `Linux-C` 作为第三行常驻**（置灰 + 「离线」状态词 + 空心环点）。
- **after（本批四条裁定全部落地）**：清单只剩**本机 + 在线对端**两行；
  离线 `Linux-C` 与未知态**整行不渲染**（不是置灰、不出状态词）；
  可切换行右槽**彻底清空**（无「切换」二字、无 `›` 箭头、无 meta 文案），可点暗示只靠行悬停/按压高亮，
  语义只走 `aria-label`「切换到 {name}」；「切换设备控制台」标题保留。
- **only-self（裁定② 极端用例）**：上游只回本机 ⇒ 桌面头像菜单与手机下拉都照常出**本机一行**
  （「本机」标记在），不出空态文案、不出空容器、不出占位灰行；手机面零横向溢出。

![before](before.png)

![after](after.png)

![only-self desktop 1440x900](only-self-desktop-1440.png)

![only-self mobile 390x844](only-self-mobile-390.png)

## Fixture or command

```sh
# 改后：全部用例（预期 7 passed = 桌面/手机 × 亮暗 4 条 + 未知/离线隐藏 1 条
#       + 手机长名 1 条 + 「仅剩本机」极端用例 1 条）
EVIDENCE_DIR='<worktree evidence 目录>' npx playwright test tests/settings-device-switcher.spec.mjs

# 改前对照（负对照：仅把 src/ 换回 feat/base，spec 保留新版 ⇒ 新断言必红）
git checkout refs/heads/feat/base -- src/
npx playwright test tests/settings-device-switcher.spec.mjs
git checkout HEAD -- src/
```

实测读数（2026-12-12，本 worktree）：

- 改后：`7 passed (15.2s)`；同批 `tests/mobile-topbar.spec.mjs` 2 passed / 1 failed（失败点 =
  既有 `[role="switch"]` 存量红，见批报告「存量红」一节，与本批改动无关——用 HEAD 版本 spec 复测同样红）。
- 改前红读数（负对照）：可切换行 `›` 断言 0 命中且「切换」二字在场、离线行 `[data-device-id="dev-c"]`
  count=1（本批要求 0）、未知行画成第三态（警示黄点 + 「未知」词）。
