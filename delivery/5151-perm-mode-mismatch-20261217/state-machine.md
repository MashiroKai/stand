# #5151 权限档位状态机（before / after）

生效档位解析链唯一化为：**会话覆盖 → Ask 覆盖 → Bot 默认 → Delegate 父链 → 全局默认**；显示出口与工具闸门共用同一解析器。

before：三套解析并存（闸门 3 层 / SessionService 仅全局 / overlay 缺 Ask+父链），且 `confirm-edits` 下普通 Bash 与 `ask_edit/ask_write` 直接放行。

```mermaid
stateDiagram-v2
    [*] --> DisplayMode: 列表帧/前端兜底
    [*] --> GateMode: resolveSafetyModeChain
    state DisplayMode {
        [*] --> ListRow
        ListRow --> ConfirmEdits: SessionService 只报全局 confirm-edits
        ListRow --> Unknown: 前端兜底 confirm-edits
    }
    state GateMode {
        [*] --> Effective
        Effective --> AutoAll: Bot 默认/SessionMeta override auto-all
    }
    AutoAll --> SilentAllow: 普通 Bash / ask_edit 静默放行
    ConfirmEdits --> SilentAllow: bashReason 只拦 danger 规则
```

after：单一解析器同时喂给显示与闸门；未批准调用一律进入 `Ask`（权限卡）分支，仅 `auto-all` 或档位允许类直接 `Allow`。

```mermaid
stateDiagram-v2
    [*] --> Resolve: resolveSafetyModeChain（会话覆盖→Ask→Bot→父链→全局）
    Resolve --> ConfirmEdits
    Resolve --> AutoEdits
    Resolve --> AutoAll

    ConfirmEdits --> Ask: Write/Edit/ask_edit/ask_write/Bash/Curl非只读/插件挂载/MCP未声明
    ConfirmEdits --> Allow: Read/Glob/Grep/新未知工具

    AutoEdits --> Allow: Write/Edit/ask_edit/ask_write/只读
    AutoEdits --> Ask: Bash(任意带command)/Curl非只读/插件挂载/MCP未声明

    AutoAll --> Allow: 工具闸门全部
    AutoAll --> Ask: MCP L3 宿主动作（McpToolGate 红线）

    Ask --> Allow: 用户批准（可选升级仅写本会话覆盖）
    Ask --> Deny: 用户拒绝/超时
```

显示出口图（after）：

```mermaid
flowchart LR
    S[SessionMeta 列表] --> R[SharedResources.effectiveSafetyModesFor]
    R --> G[resolveSafetyModeChain]
    G --> O[overlaySessionList]
    G --> W[SessionService.sendSessionList WS sessionList]
    G --> P[AgentSessionExecution.permissionDecision]
    O --> UI[前端 safetyModes 镜像]
    W --> UI
    UI --> CHIP[composer 权限胶囊 data-mode/label]
```
