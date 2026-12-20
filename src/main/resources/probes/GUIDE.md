# 探针模板与事件触发用法（Bot 指引）

当你要等一个外部状态发生再做事（「X 之后提醒我 / 做某事」），不要 sleep 轮询，也不要只回一句「等着」：
用 `Schedule` 建一条条件触发（`kind="task"`，`condition` 填条件），状态成立时引擎自动唤醒当前会话。
条件按**边沿触发**：未满足 → 成立只唤醒一次，并附一份触发证据快照。

## 1. 条件有哪几种写法

| 写法 | 说明 | 何时唤醒 |
|---|---|---|
| `task-ledger:<taskId>:status=<open\|completed\|closed>` | 内置事件源：任务台账状态 | 任务状态变成目标值（即时） |
| `task-ledger:<taskId>:phase=<phase>` | 内置事件源：任务台账阶段 | 任务阶段变成目标值（即时） |
| `task-ledger:<taskId>:change` | 内置事件源：任务台账任意变化 | 状态或阶段变化（即时） |
| `device-online:<deviceId\|name>` | 内置事件源：设备上线 | 设备从离线/未知变为在线（即时，可选） |
| `device-offline:<deviceId\|name>` | 内置事件源：设备下线 | 设备从在线变为离线（可选） |
| `git-tip:<repo>[#<branch>]` | 内置事件源：分支 tip 变化 | 基线之后出现新提交（land 即时推送 + ≤60s 兜底轮询） |
| `probe:<template> [args...] [--timeout 秒]` | 探针模板（见下表） | 探针退出码 0 |
| `sh -c` 探针（裸命令） | 自定义 shell 探针，退出码 0 = 成立 | 退出码 0（60 秒超时） |
| `task-terminal:<project>:<nodeId>` | 流程节点到终态 | 该节点到达终态 |

纯定时 / 重复任务不用 `condition`，用 `triggerAt` + `repeat`（`hourly`/`daily`/`weekly`）或 `cron`。

## 2. 探针模板清单（`stand probe list` 可随时查看）

| 模板 | 用法 | 成立条件 |
|---|---|---|
| `branch-contains` | `branch-contains <repo> <branch> <commit>` | 分支已包含该提交 |
| `worktree-clean` | `worktree-clean <repo>` | 工作树无未提交变更 |
| `task-status` | `task-status <taskId> <status=VALUE\|phase=VALUE\|change>` | 只读任务台账命中；台账损坏按错误（fail-closed） |
| `port-listening` | `port-listening <host> <port>` | 端口在监听 |
| `http-health` | `http-health <url> [--expect-status 200\|2xx] [--field key=value] [--contains text]` | HTTP 健康接口满足状态码与可选断言 |
| `process-alive` | `process-alive <pid>` 或 `process-alive --name <pattern>` | 进程存活 |
| `log-pattern-count` | `log-pattern-count <logfile> <pattern> [--min N] [--cursor KEY]` | 自上次检查以来新增匹配条数 ≥ N（默认 1）；自带游标，处理日志轮转 |
| `file-present` | `file-present <path> [--changed]` | 文件出现；带 `--changed` 时首次观察建基线，之后内容/大小/时间变化才成立 |

模板公共契约：

- 退出码：`0` = 成立，`1` = 未满足，`2`（及其他）= 模板 / 参数 / 环境错误 —— **只有 0 算成立**；
- stdout 最后一行 = 人类可读原因（原样进入触发证据快照）；诊断信息走 stderr；
- 超时默认 60 秒，可用 `--timeout 秒` 配置（1..600）；超时按未满足 + 可见审计记录，不算成立；
- 游标落在 Bot 调度数据目录（`<dataRoot>/event-tasks/probe-cursors/`），不写仓库、不写被监控目录；
- 模板脚本由引擎从打包资源落盘到 `<dataRoot>/event-tasks/probe-scripts/`，Windows Git Bash 与 macOS bash 3.2 行为对等。

## 3. 触发契约（你该知道的）

- **边沿触发**：条件从「未满足」变为「成立」才唤醒一次（内置事件源按事件快照判断新旧值）。
- **证据快照**：注入内容含规则 id / 名称 / 条件原文、触发时刻、事件来源、旧值 → 新值、原因行、自上次触发以来检查次数；`content` 原样保留；合并触发的多条规则合并成一次注入。
- **检查间隔**：最小 60 秒，可配（`intervalSeconds`，默认 60 秒）；不占 Bot 轮次（后台检查，只有成立才注入）。
- **停机对账**：引擎启动时对所有已武装条件对账；停机期间发生的变化会补触发一次，并标注「停机期间发生」。
- **审计**：每次检查落 JSONL 审计行（`<dataRoot>/event-tasks/audit.jsonl`），探针错误 / 超时不算成立但可见；连续失败会在下次唤醒时告知 Bot。
- **生命周期**：重复任务未满足顺延到下一周期（不变）；一次性事件型规则不套 24 小时自动暂停；探针型保留 24 小时 TTL，间隔可配最小 60 秒。
- **按 Bot 隔离**：自动任务归属当前 Bot，`Schedule` 的 `list` / `get` / `cancel` / `edit` 只作用于本 Bot 的任务。

## 4. 统一入口

```bash
stand probe list                      # 列出全部模板
stand probe show <template>           # 查看模板用法与契约
stand probe run <template> [args...]  # 手动执行一次（透传退出码 0/1/2）
stand probe guide                     # 打印本指引
```

也可以在命令行直接验证条件：`stand probe run file-present /tmp/done`。

## 5. 迁移示例：每小时纯定时巡查 → 事件驱动 + 3 小时兜底

旧写法（每小时轮询，状态没变也会唤醒 Bot）：

```json
{"action":"create","name":"ci-watch","content":"检查 CI 是否变绿并汇报","triggerAt":"in 1 hour","repeat":"hourly","condition":"test -f /tmp/ci-green"}
```

新写法（事件成立即时唤醒 + 3 小时兜底巡查）：

```json
{"action":"create","kind":"task","name":"ci-green-wake","content":"CI 已通过：继续合并并汇报","condition":"probe:file-present /tmp/ci-green"}
{"action":"create","kind":"task","name":"ci-watch-fallback","content":"3 小时兜底巡查 CI 状态","triggerAt":"in 3 hours","repeat":"hourly","condition":"test -f /tmp/ci-green"}
```

说明：第一条是边沿触发的事件型规则——文件出现即唤醒（`file-present` 首次观察即成立），不会每小时重复打扰；第二条保留为低频兜底。
