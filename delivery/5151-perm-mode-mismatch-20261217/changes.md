# #5151 权限系统失灵：显示「逐次确认」实际全部放行

## What（改了什么）

- **工具闸门收紧到作者三档口径**（`src/main/scala/nebflow/core/permissions.scala`）：
  - `EditTools` 补入 Ask 会话绑定文档编辑工具 `ask_edit` / `ask_write`；
  - `bashReason` 改为：confirm-edits / auto-edits 下**任何带非空 `command` 的 Bash 调用都要人工放行**（危险/注入规则命中时仍优先给出具体规则标签，未命中时回退 `bash.requires-confirm`）；无 `command`（后台轮询等非真实调用）维持不误拦；
  - 删除死函数 `checkBash` / `checkCurl`。
- **显示出口与工具闸门共用同一个解析器**：
  - `SharedResources.effectiveSafetyModesFor(sessions)` 批量调用 `resolveSafetyModeChain`（3 层继承 + Ask 覆盖 + Delegate 父链）；
  - `overlaySessionList` 与 `SessionService.sendSessionList`（WS `sessionList` 帧）都改用该解析器；
  - `GatewayMain` 给 `SessionService` 注入该解析器。
- **会话级覆盖写入统一并广播**：
  - `handleSetSessionSafetyMode` 的设置/清除分支都走 `applyPermissionUpgrade`（`WsDispatchCtx.applyPermissionUpgrade / clearSessionSafetyOverride`）：落盘 + 内存 ref + `wsHub.broadcast(sessionSafetyModeSet)`，修多窗口/多端显示不同步；
  - 清除分支此前只回请求连接。
- **前端不再伪装未知档位、不再乐观抢跑**：
  - `state.defaultSafetyMode` 初值由 `'confirm-edits'` 改为 `''`（未知），`safetyLabel/safetySnapshot/currentMode/modelPanel.initialMode` 未知时显示占位符 `…` 而不是「逐次确认」；
  - Ask composer 与主 composer 的档位切换都等引擎 `sessionSafetyModeSet / sessionList` 回执帧再改显示；
  - `modelOptions` 错误兜底帧不再硬写 `confirm-edits`（档位字段回 `null`）；
  - 确认卡递进升级只改本会话覆盖 + 文案写明「仅当前会话生效」（不再误称全局）；
  - `composerCapsules` 测试钩子把 `refresh` 同步挂到可调用对象上，修复 `__composerCapsules?.refresh?.()` 空操作；
  - 升级选项对 `ask_edit` / `ask_write` 同样给出。
- **回归测试**：新增 `PermissionEnforcementMatrixSpec`、`SafetyModeDisplayParitySpec`、`PermissionGateParitySpec`、`tests/permission-mode-display-parity-e2e.spec.mjs`；扩展 `ToolReversibilitySpec` 与 `AskDelegationIntegrationSpec`。

## Why（根因）

作者报障（2026-12-17 13:19:52）：「我们的权限系统现在好像是虚假的 显示是逐条确认 但是实际在全部放行」。

1. **闸门根因**：`ToolReversibility.bashReason` 在 confirm-edits / auto-edits 下只拦命中 danger/injection 规则的 Bash，普通 Bash（`ls`/`git`/`echo`…）静默放行；`ask_edit`/`ask_write` 不在 `EditTools` 被静默放行。作者历史口径是「1. Write Edit Bash 都需要确认；2. 自动放行编辑工具 Write Edit；3. 全部放行」。
2. **显示 vs 实际分裂**：仓库里存在三套不等价的档位解析——工具闸门 `resolveSafetyModeChain`；`SessionService.sendSessionList` 只报全局档；`overlaySessionList` 的内联解析缺 Ask 覆盖与 Delegate 父链。前端又用列表帧重写 `state.safetyModes`，未知值兜底 `confirm-edits`。实际运行数据根里 `safety.defaultMode = auto-all`、Mashiro Bot 会话 `safetyModeOverride = auto-all`，而另一处解析/默认兜底可把它显示成逐次确认。
3. **升级写错位**：确认卡升级后端写会话级覆盖，前端却按全局切换（`applyGlobalSafetyMode`）并承诺「所有会话生效」。
4. **多端不同步 + 乐观更新**：`handleSetSessionSafetyMode` 只向请求连接回帧；Ask composer 点击时先改本地 state 无回滚。

## Impact（影响）

- 影响所有会话角色（主会话 / Temp / Bot / Delegate / Subagent / Ask）与三个权限档。
- `confirm-edits` 下：Write/Edit/ask_edit/ask_write、任何带命令的 Bash、Curl 非只读方法、插件挂载、MCP 未声明工具/L3 都会出卡；Read/Glob/Grep 直接放行。
- `auto-edits` 下：仅写类（含 ask_edit/ask_write）自动放行；Bash、Curl 非只读、插件挂载、MCP 未声明/L3 仍拦。
- `auto-all` 下：工具闸门全部放行；MCP L3 宿主动作仍由 `McpToolGate` 白名单红线拦下（既有策略表 §2.2）。
- 新增未知工具名仍按作者令默认白名单放行。
- 会话列表 `safetyMode` 与工具闸门读数从此逐字一致（含 Bot 默认、会话覆盖、Delegate 继承、Ask 覆盖）。
