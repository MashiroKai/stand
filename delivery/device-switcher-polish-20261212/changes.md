# 设备切换器四条追加裁定 — 变更说明（batch: device-switcher-polish-20261212）

## What

- 前端：`profileDevices.js` 整件退役；切换本体（读数 `getDeviceList` + 触发 `switchToDevice`）迁新模块
  `src/main/resources/web/js/deviceSwitch.js`；桌面 `activityBar.js` 与手机 `mobile/navController.js`
  两张切换面改为**只渲染本机 + 在线对端**，离线与未知对端整行不渲染；可切换行右槽彻底清空
  （`contextMenu.js` 的 `chevron` 参数与 `.fm-menu-chev` DOM/CSS 删除，手机 `mark` 槽不再传 `›`）。
- 后端：`src/main/scala/nebflow/gateway/NeblinkRoutes.scala` **仅注释**（设备域退出端点
  `POST /api/neblink/devices/{id}/sign-out` 的唯一前端消费者 = 已退役的只读设备清单，
  端点保留为设备域撤销的公共面）。零行为变更、零路由变更、零协议变更。
- 测试：`tests/settings-device-switcher.spec.mjs` 按新口径重写并补「仅剩本机」极端用例；
  删除三个整文件死测试与 `login-arch-console` 的 C7 块；`profile-multidevice.spec.mjs` 收窄到
  仍存活的单页资料判据；`check-settings-button-uniform.mjs` 不再读已删文件。

## Why

作者 2026-12-12 16:25 拍板四项裁定：①只读清单退役（产线已无挂载点、只剩测试在消费）；
②切换清单只显示本机 + 在线对端（离线整行不渲染，未知同口径）；③「切换设备控制台」标题保留；
④右槽 `›` 箭头也去掉（易被误读为存在次级目录/子菜单）。起因 = 作者看实拍后判定
「行右槽出现箭头」与「清单里躺着不能点的离线行」两处都在制造误读。

## Impact

- 用户可见：切换清单从「本机 + 在线 + 离线 + 未知」四类行收敛为「本机 + 在线对端」；
  行上无「切换」文字、右槽无箭头，可点暗示只剩行悬停/按压高亮；整行点击切换、作用域换键、
  WS 重连与「不整页刷新」全部不变；标题与入口行名不变。
- 不可见但相关：个人主页 / 桌面资料面不再有设备清单（逐设备退出的前端入口随之消失，
  剩官网个人主页与命令行界面（CLI）两口）；`profileDevices.js` 与其 `.pd-*` 样式族整体消失。
- 无障碍：可切换行的语义**只**由 `aria-label`「切换到 {name}」承担（视觉文案为零），
  读屏与键盘路径不变；禁用行（本机）语义不变。
- 后端：零行为影响（注释级）。跨端契约 `/api/neblink/status` 的 `peers[].online` 三态读数不变，
  过滤只发生在前端渲染面。
- 回滚：`git revert 34df251e4` 即可整体回退（单个提交，未合并 `feat/base`、未 push）。
