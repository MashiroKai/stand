# 界面横幅 before / after（accountSyncNotice）

## Viewport

- 1280 × 480（两图同尺寸；见 `before.png` / `after.png`）。
- 上方标题栏 52px，聊天区域圆角面板；底部为账号同步通知横幅区域（`after.png` 中展示两条文案示例）。

## Scenario

- **Before**（12-18 beta.3 / 49792a288）：账号同步登录过期、远端删除密钥、批量删除拒绝都只在日志与 `status.lastError` 可见，界面没有任何中文提示；密钥被远端墓碑删除时用户只看到文件消失，且旧码无备份。
- **After**（本修复）：后端在 `AccountCloudSyncService.emitNotice` 发出 WS 帧 `accountSyncNotice`，前端 `main.js` 收到后调用 `addNotification('account-sync', msg.text, { dismissAfter: 0 })` 显示持久中文横幅。三类文案：
  - `账号同步已暂停：登录过期`（code=`login-expired`）
  - `账号同步已拒绝：本次同步将删除 6 个密钥（单次上限 5）`（code=`secrets-delete-batch-refused`）
  - `设备 5c5118fd 删除了 86 个密钥，已备份至 <dataRoot>/secrets-backup-20261219-155000`（code=`remote-secrets-deleted-backed-up`）
- 说明：这两张图是**契约级渲染示意**（非实机截屏），由 `render_notice_figures.py` 生成，仅用于交付文档展示；不含任何真实密钥值。

## Fixture or command

```bash
python3 render_notice_figures.py   # 生成 before.png / after.png（PIL，1280×480）
```

对应实现：`src/main/resources/web/js/main.js:4378-4384`（`onMessage('accountSyncNotice', …)`）；后端文案与帧构造：`src/main/scala/nebflow/gateway/AccountCloudSyncService.scala:264-273,398-409,849-854,1547`。
