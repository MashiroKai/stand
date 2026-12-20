# 工具面逐项对账（外部 30 项 → 本平台 13 个引擎动词）

本文件是**本包工具面的真源**：把外部工具面的 30 项逐条映射到 Stand 的真实载体（引擎内置动词 / Bash 命令 / 引导卡），并逐项给出今天的可用性。
**口径变化（cu-bu-gaps-20261213，2026-12-13）**：写类动作已不再是「暂缺」——它们是**引擎内置工具**（挂载本插件才进工具面，共 13 个动词，见 §A′），过门控后逐条执行。「暂缺」现在只剩少数外部能力（双击/拖拽/移动/按住键/切换显示等），逐项登记在 `host-dependencies.md`。

## A · 逐项表

「源分级」= 外部工具面自带的分级（`read_only` / `t1_input` / `safety_control`），**不是本包新造的档位**；它与本文 §C 的平台分级（L1/L2/L3）是两套正交口径：前者定「只读还是写」，后者定「作用于哪一层」。
「只读注解」= 工具面对外声明的 MCP 注解（`readOnlyHint` / `destructiveHint`），按分级机械派生。
**写类可用性按腿分写**：Windows 腿已实机核过；macOS 腿执行体已实现（单测 + 脚本红线），**尚未实机核过**。

| # | 外部工具名 | 源分级 | 只读注解 | 本平台载体 | 今天可用性 |
|---|---|---|---|---|---|
| 1 | `list_apps` | read_only | 只读 | `desktop_list_apps` | **可用**（两腿） |
| 2 | `open_application` | t1_input | 破坏性 | `desktop_open` | **可用**（写类门控照走；抢焦点属 L2，需理由） |
| 3 | `list_windows` | read_only | 只读 | `desktop_list_windows` | **可用**（macOS 需辅助功能授权） |
| 4 | `get_app_state` | read_only | 只读 | `desktop_click`/`desktop_type` 的 `control`（UIA 名／窗内控件名）寻址 | **部分可用**（不再整树外露；语义动作自带寻址） |
| 5 | `screenshot` | read_only | 只读 | `desktop_screenshot`（`region` / `window`）+ `Read`（视觉）；对端 = `Bash(device=)` + `NEBFLOW_PULL:` | **可用**（`mode=full` 仍缺：等遮罩机制；macOS 需屏幕录制授权） |
| 6 | `zoom` | read_only | 只读 | `desktop_screenshot` `mode=region`（替代形态：区域而非子图） | **可用** |
| 7 | `list_displays` | read_only | 只读 | `desktop_displays` | **可用**（两腿） |
| 8 | `switch_display` | t1_input | 破坏性 | 无独立动词 | **暂缺**（引擎未暴露显示切换） |
| 9 | `cursor_position` | read_only | 只读 | 无独立动词 | **暂缺**（坐标点击不需要它；要精确落点请用 `control` 或区域截图） |
| 10 | `left_click` | t1_input | 破坏性 | `desktop_click`（`control` 语义 / `x,y` 坐标） | **Windows 可用；macOS 待实机确认** |
| 11 | `double_click` | t1_input | 破坏性 | 无 `clickCount` 参数 | **暂缺**（两次 `desktop_click` 不等于真双击；需要双击语义时如实报缺） |
| 12 | `triple_click` | t1_input | 破坏性 | 同上 | **暂缺** |
| 13 | `right_click` | t1_input | 破坏性 | `desktop_click` `button=right` | **Windows 可用；macOS 待实机确认** |
| 14 | `middle_click` | t1_input | 破坏性 | `button` 只认 left/right | **暂缺** |
| 15 | `scroll` | t1_input | 破坏性 | `desktop_scroll`（`direction` up\|down + `amount` 齿） | **Windows 可用；macOS 待实机确认** |
| 16 | `left_click_drag` | t1_input | 破坏性 | 无拖拽动词 | **暂缺** |
| 17 | `mouse_move` | t1_input | 破坏性 | 无独立动词（点击里内含移动） | **暂缺** |
| 18 | `left_mouse_down` | t1_input | 破坏性 | 无按下/抬起分离 | **暂缺** |
| 19 | `left_mouse_up` | safety_control | 只读 | 同上 | **暂缺** |
| 20 | `type` | t1_input | 破坏性 | `desktop_type`（可 `secret:<name>` 引用；密码框拒绝） | **Windows 可用；macOS 待实机确认** |
| 21 | `set_value` | t1_input | 破坏性 | `desktop_type`（UIA `ValuePattern` 整写覆盖等价） | **部分可用**（等价形态） |
| 22 | `select_text` | t1_input | 破坏性 | 无选区动词 | **暂缺** |
| 23 | `key` | t1_input | 破坏性 | `desktop_key`（命名键 + `+` 组合；自由文本走 `desktop_type`） | **Windows 可用；macOS 待实机确认** |
| 24 | `hold_key` | t1_input | 破坏性 | 无按住时长参数 | **暂缺** |
| 25 | `perform_action` | t1_input | 破坏性 | `desktop_click` 的 `control`（Invoke／AXPress 语义动作） | **部分可用**（等价形态） |
| 26 | `request_access` | read_only | 只读 | `AskUserQuestion` 引导卡（`assets/permission-card.json`） | **可用**（形态已变，见 §B） |
| 27 | `stop_computer_control` | safety_control | 只读 | 引擎急停（`WRITE-KILL-ALL` / 会话停手）+ 收口纪律（SKILL §8） | **可用**（形态已变） |
| 28 | `wait` | read_only | 只读 | Bash(`sleep <秒>`) | **可用** |
| 29 | `read_clipboard` | read_only | 只读 | `desktop_clipboard_read` | **可用**（两腿） |
| 30 | `write_clipboard` | t1_input | 破坏性 | macOS = Bash(`pbcopy`)；Windows = 无独立动词（要写就 `desktop_type` 到焦点控件） | **可跑但非对称**（Windows 腿缺独立剪贴板写动词，见 `host-dependencies.md` B-8） |

**读表口径**：`可用` = 今天就有可调用的工具（或可直接跑的命令）；`部分可用` = 有等价形态但语义不完全一致，报的时候要说清替代形态；`暂缺` = 如实登记，**不得**在结果里当作已适配。

## A′ · 引擎内置动词全表（本平台真实工具面，13 个）

挂载本插件后进节点工具面；**写类动词一律过门控**（开关缺省关 → 宿主名单 → 禁区 → 逐条确认卡 → 熔断/急停 → 审计，六步顺序见 SKILL §4.2）。

| 动词 | 类 | 主要参数 | 备注 |
|---|---|---|---|
| `desktop_list_apps` | 读 | — | 两腿 |
| `desktop_list_windows` | 读 | `app`? | 两腿 |
| `desktop_screenshot` | 读 | `mode`=region\|window, `region`, `app` | `full` 待遮罩机制 |
| `desktop_clipboard_read` | 读 | — | 64 KB 截断标记；可能含凭据，别复述 |
| `desktop_open` | 写（L2） | `app` | Windows `Start-Process` 可能带焦点变化 |
| `desktop_displays` | 读 | — | 两腿 |
| `desktop_click` | 写 | `app`/`window`, `control` \| `x`,`y`, `button` | 先置前，focus 失败即中止 |
| `desktop_type` | 写 | `app`/`window`, `text`（可 `secret:`） | 落到当前焦点控件；密码框拒绝 |
| `desktop_key` | 写 | `keys` | 不是自由文本通道 |
| `desktop_scroll` | 写 | `app`/`window`, `direction`, `amount` | — |
| `desktop_focus` | 写（前置） | `app`/`window` | 单独验证可聚焦性 |
| `desktop_record` | 写（同门） | `frameMs` 200–5000（缺省 1000）, `maxDurationSec` 10–300（缺省 120） | 单路在录，重复 start=`RECORD-BUSY` |
| `desktop_record_stop` | 安全（自动放行） | — | 无在录=`RECORD-INACTIVE`；落 `manifest.json` |

## B · 形态变化（换了载体，不是删了能力）

1. **`request_access` → `AskUserQuestion` 引导卡。** 原形态是「工具内申请权限」；macOS 不提供程序化授权通道，本平台也不允许节点自行提权 ⇒ 换成**引导卡 + 使用者手动授权 + 失败即收口**。这不是弱化：原形态最关键的纪律（只在失败点名时申请一次、`denied`/已失效即终止、不承诺自动续跑）逐条保留。**Windows 腿没有 TCC 面**：本腿的卡用于「请人看一眼目标窗口是不是被提权拦住了」，不是授权申请（SKILL §2）。
2. **`stop_computer_control` → 引擎急停 + 收口纪律。** 原形态停的是一个常驻控制会话；本平台节点是一次性、无跨回合会话的，但**急停面已经落地**（引擎 `desktop-write/kill`：全局 `WRITE-KILL-ALL` / 会话停手，设置页「桌面操作（CU）」一键急停），等价语义 = 引擎急停（人或作者触发）+ 命中 SKILL §8 任一收口条件即停手且不重试。
3. **`zoom` → 区域截图。** 原形态返回子图坐标空间；本平台用 `desktop_screenshot mode=region` 取区域，坐标直接来自该区域图像，纪律不变：坐标只能来自最新一帧、只提交 `x`/`y`、不带任何附加变换。
4. **写类动词从「没路径」变成「有路径但必须过门控」。** 外部工具面 30 项里的 `t1_input` 族，本平台由 13 个引擎动词承接（§A′）；**门控不是可选装饰**：开关缺省关、宿主在卡前被拒、每条动作一张卡、熔断与急停兜底、键入内容永不落账。跳过门控去手搓 Bash 等价命令 = 把卡/审计/熔断一起丢掉。

## C · 平台分级映射（L1/L2/L3）

| 平台级 | 面 | 本工具面落点（本平台动词） |
|---|---|---|
| L1 | 应用级 | `desktop_list_apps` `desktop_open` `desktop_screenshot` `desktop_displays` `desktop_clipboard_read` |
| L2 | 窗口级 | `desktop_list_windows` `desktop_focus` `desktop_scroll` `desktop_type`（窗内）`desktop_record`（全屏录制按同门处理）；抢焦点 |
| L3 | 桌面级 | `desktop_click` 坐标档、跨应用动作；`switch_display` 仍缺 |

**写类一律逐条确认，不设会话级放行**（SKILL §6）。

## D · 工具面 schema 的登记（如实）

- **本平台的 13 个引擎动词有真实 schema**（引擎侧 `inputSchema` 随工具描述一起下发，见 §A′；参数形状就是模型看到的那份），这是本平台工具面的权威形态。
- **外部 30 项的逐工具入参 schema 仍不在本包内**：源件自陈「工具 schema 是权威」，但包里没有可分离的 schema 文件——schema 存在于其构建产物中，而构建产物依赖一套取不到的私有运行库（见 `host-dependencies.md` A-1/B-1）。
- ⇒ 对外部工具面，本包提交的形态仍 = **登记表**（名称 + 分级 + 注解 + 载体 + 可用性）；**MCP server 与那 30 份 schema 的落点还是延后项**（`host-dependencies.md` B-4），因为本平台今天不需要 server：动词已经是引擎内置工具。
- 🔴 **不写指向不存在实现的文件**：没有 server 就不写「指向某个 server」的声明文件——声明一个取不到的入口等于把一个坏引用交给使用者；本包用 `plugin.json` 的 `extensions["org.nebflow/engine-tools"]` 声明引擎动词，那是真实存在的挂载面。

## E · 宿主保护（永不开放项）

以下目标**不在本工具面的任何一条里**，且由**引擎侧**机械拒绝（`HOST-PROTECTED`，早于审批卡），本包脚本同源复核（退出码 `3`）：

- 宿主进程自身（服务端口监听进程、进程号经现读确认）；
- 宿主应用窗口；
- 调用者自身及其祖先链上的进程。

理由：平台已裁「对宿主操作 100% 被拒」是任何桌面操控实现批的**合并前置**，且这道拦截必须在审批流**之前**发生——使用者永远不该看到一张可以伤害宿主的卡。
