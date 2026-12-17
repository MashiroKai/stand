# #5151 显示对照截图

- **viewport**：1440 × 900，深色主题，zh-CN。
- **scenario**：Bot 会话（sessionKind=bot，Bot 默认权限 = `auto-all`），全局默认 = `confirm-edits`。
  - before.png：旧前端 + 旧后端帧（列表/`modelOptions` 的 `safetyMode` = 全局 `confirm-edits`，`botSafetyDefault` = `auto-all`）⇒ 权限胶囊显示「逐次确认」，而实际执行按 Bot 默认 `auto-all` 全部放行。
  - after.png：新前端 + 新后端帧（列表/`modelOptions` 的 `safetyMode` = 有效档位 `auto-all`，`botSafetyDefault` = `auto-all`，`defaultSafetyMode` = `confirm-edits`）⇒ 权限胶囊显示「全部放行」，与工具闸门读数一致。
- **fixture or command**：WS 帧桩（无后端、非 :6138 生产实例），真实 `src/main/resources/web` 模块图 + 真实浏览器：
  - before：`CHATFACE_WEB_ROOT=<base 4f59b62b4 的 web 树> FRAME_MODE=before node .stand/tmp/5151-perm-mode-mismatch-20261217/evidence/_capture-5151.mjs`
  - after：`CHATFACE_WEB_ROOT=<修复 worktree web 树> FRAME_MODE=after node .stand/tmp/5151-perm-mode-mismatch-20261217/evidence/_capture-5151.mjs`
  - 复跑断言：`node tests/permission-mode-display-parity-e2e.spec.mjs`（4/4 passed，含「未知状态显示 … 不伪装逐次确认」「切换不做乐观更新」）。

截图：[before.png](before.png) → [after.png](after.png)。
