# #5151 权限判定行为（before / after）

## before（故障行为）

```mermaid
flowchart TD
    A[工具调用] --> B{档位 = resolveSafetyModeChain}
    B -->|confirm-edits| C{工具名}
    C -->|Write/Edit| D[Ask 出卡]
    C -->|Bash| E{命中 danger/injection?}
    E -->|否，如 ls/git/echo| F[Allow 静默执行]
    E -->|是| D
    C -->|ask_edit/ask_write| F
    C -->|Curl GET/普通只读| F
    D --> G[显示侧：列表帧只报全局 confirm-edits / 兜底 confirm-edits]
    G --> H[用户看到「逐次确认」但 Bash/ask_* 直接放行]
```

## after（修复行为）

```mermaid
flowchart TD
    A[工具调用] --> B[SharedResources.effectiveSafetyModeFor 解析唯一档位]
    B --> M{档位}
    M -->|auto-all| L1[Allow：工具全放行；MCP L3 由 McpToolGate 仍 Ask]
    M -->|auto-edits| Q1{工具类}
    Q1 -->|Write/Edit/ask_edit/ask_write/只读| L2[Allow]
    Q1 -->|Bash 任意带 command / Curl 非只读 / 插件挂载 / MCP 未声明| K1[Ask 出权限卡]
    M -->|confirm-edits| Q2{工具类}
    Q2 -->|Write/Edit/ask_edit/ask_write / Bash 任意带 command / Curl 非只读 / 插件挂载 / MCP 未声明| K2[Ask 出权限卡]
    Q2 -->|Read/Glob/Grep/新未知工具| L3[Allow]
    K2 --> J{用户批准?}
    J -->|是| EX[执行工具；可选升级仅写本会话覆盖并广播]
    J -->|否/超时| DN[不执行]
    B --> D[显示出口同源：overlaySessionList + SessionService.sendSessionList + 前端镜像]
    D --> UI[权限胶囊与服务器有效档位逐字一致；未知显示 … 不伪装逐次确认]
```

要点：

- **before**：`confirm-edits` 下普通 Bash 与 `ask_edit/ask_write` 不经过权限卡直接执行；列表出口只报全局档，Bot 默认/会话覆盖/父链在界面被抹平，且前端未知值兜底显示「逐次确认」。
- **after**：`confirm-edits` / `auto-edits` 下任何带 command 的 Bash 与写类工具（含 Ask 的 `ask_edit/ask_write`）未批准都会走 `PermissionDecision.Ask`（权限卡），批准后才执行；`auto-all` 才直接执行（MCP L3 例外仍出卡）。显示出口与工具闸门共用 `resolveSafetyModeChain`；前端在服务器帧到达前显示 `…`，切换档位不做乐观更新，等引擎回执/广播帧后同步。确认卡升级只改发卡会话的覆盖（重启保留），不冒充全局。
