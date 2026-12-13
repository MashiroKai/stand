---
name: computer-use
description: 观测并操控本机桌面（macOS 与 Windows 两条腿）。观测走引擎内置工具或系统自带命令读取应用/窗口/屏幕截图/剪贴板；写类动作走引擎内置的点击/键入/按键/滚轮/录制工具——逐条确认卡、熔断、急停与审计全套门控（开关缺省关）。按「观测一次—动作一次—复核」纪律执行，权限缺失时呈引导卡后收口。当需要桌面自动化、操控鼠标键盘、点击、输入、截图、窗口与界面元素读取、剪贴板读写、本机 app 自动化、GUI 验收时使用。
---

# Desktop Control — 本机桌面观测与操控

本 skill 教节点**在 Stand 真实能力面内**去观测和操控桌面：哪些动作今天就走得通（给命令原文或工具名）、哪些需要平台能力（如实登记，不假装）、哪些永不许可（机械拒绝）。

**两条腿的分工（先读，别把 macOS 的经验套到 Windows 上）**：

| 腿 | 观测 | 写类动作 | 今天的状态 |
|---|---|---|---|
| Windows | 引擎内置工具 `desktop_list_apps` / `desktop_list_windows` / `desktop_screenshot` / `desktop_clipboard_read` / `desktop_open` / `desktop_displays`（PowerShell + UIA） | 引擎内置工具 `desktop_click` / `desktop_type` / `desktop_key` / `desktop_scroll` / `desktop_focus` / `desktop_record` / `desktop_record_stop` | **可跑通并已在实机核过**（本批取证即 Windows 腿） |
| macOS | 引擎内置同名六动词（osascript 族）或 §3 的自带命令 | 同一套七动词，执行体 = osascript + System Events（语义面）／Quartz CGEvent（坐标面） | 观测**可用**；写类**已实现、单测与脚本红线已过，但尚未在实机核过**（Mac 腿离线期间写的）——结果里请照实说「macOS 写类待实机确认」 |

**写类动作永远不是「直接执行」**：它要先过引擎的门控（全局开关 → 宿主名单 → 禁区 → 逐条确认卡 → 熔断/急停 → 审计），开关**缺省关**，关着时写类动词一律回 `WRITE-SWITCH-OFF`。

## 0 · 能力面真相（先读；避免把「暂缺」当「已有」）

| 能力 | Windows 腿的载体 | macOS 腿的载体 | 状态 |
|---|---|---|---|
| 已安装应用清单 | `desktop_list_apps` | Bash（文件系统 / Spotlight）或 `desktop_list_apps` | **可用** |
| 运行中应用、窗口清单 | `desktop_list_windows` | Bash(`osascript` System Events) / `desktop_list_windows` | **可用**（macOS 需辅助功能授权） |
| 屏幕截图（全屏 / 区域 / 窗口） | `desktop_screenshot`（region / window） | Bash(`screencapture`) / `desktop_screenshot`，配 `Read`（视觉） | **可用**（macOS 需屏幕录制授权） |
| 剪贴板读 | `desktop_clipboard_read` | Bash(`pbpaste`) / `desktop_clipboard_read` | **可用** |
| 剪贴板写 | `desktop_type` 前请先确认焦点（无独立剪贴板写动词） | Bash(`pbcopy`) | **可用** |
| 打开 / 激活应用 | `desktop_open`（`Start-Process`，可能带焦点变化） | Bash(`open -a` / `open -b`) / `desktop_open`（后台启动不抢前台） | **可用** |
| 显示与分辨率清单 | `desktop_displays` | Bash(`system_profiler`) / `desktop_displays` | **可用** |
| 辅助功能元素树读取 | `desktop_click/type` 内部按 UIA 元素寻址（`app`/`window`/`control`） | 窗内 `control` 寻址；整树外露仍未提供 | **部分可用**（元素树不再需要单独读：语义动作自带寻址） |
| 元素级语义动作、像素事件注入（点击/键入/按键/滚轮） | `desktop_click` / `desktop_type` / `desktop_key` / `desktop_scroll` / `desktop_focus` | 同左（osascript + System Events／Quartz CGEvent） | **Windows 可用（实机核过）；macOS 已实现待实机确认**——两者都**必须过门控**（见 §6） |
| 桌面录制（帧序列） | `desktop_record` / `desktop_record_stop` | 同左（全屏帧序列，`screencapture` 族） | **可用**（纯观测，但**写类同门**：卡/审计/熔断/开关/急停全套） |
| 控制会话（会话级放行、停止开关、审计流） | 引擎侧等价物：`desktop.write` 开关、每会话上限与熔断、全局/会话急停、全部放行、`nebflow.audit` 行 | 同左（同一套引擎面，不分腿） | **可用**（形态是引擎面，不是「会话对象」；面板在设置页） |
| 对宿主进程 / 宿主应用窗口的任何观测或动作 | —— | —— | **永不**（引擎侧机械拒绝 `HOST-PROTECTED`，本包脚本同源） |

逐项到工具名的对账表见 `references/tool-surface.md`（原 30 项外部工具面 → 本平台载体逐项对账，含只读/写类分级与今天可用性）。

**读这条表的方式**：可用 = 有可直接调用的工具或可直接执行的命令（命令原文在 §3/§4，工具参数见工具描述）；**部分可用 / 待实机确认** = 实现已在、但有一条腿或一条路径没被真机核过，报的时候要说清是哪一条。**禁把没核过的写成「已适配」**：在结果里报「macOS 写类已实现待实机确认」是正确姿态；假装已支持是错误姿态。仍然缺的能力、缺到什么程度可用，写在 `references/host-dependencies.md`（必读，禁模糊搁置）。

## 1 · 主循环：观测一次 → 动作一次 → 复核

1. 需要 UI 状态就先观测，不要凭记忆猜当前状态。
2. 一次只发一个动作。
3. 动作之后，需要新状态就重新观测（不是凭动作返回码推断界面已变）。

**跨步不复用标识**：Stand 侧没有持久的元素句柄 / `state_id` 概念——上一步拿到的窗口号、元素序号、坐标一律不得直接搬到下一步；每一步重新观测、重新定位。
**同一次动作里不要既走语义路径又走像素路径**：二者只选一条。
**不要为了让某个动作成立而先去激活/抢焦点**——抢焦点本身是一次对使用者的干扰，属 L2 级动作（§6）。
**桌面子任务不得委派**：桌面观测 / 操控子任务**必须由当前节点自己执行，不得交给子代理**——本平台的委派体是脱离插件面的内核（`DelegateTool` 的 kernel「无插件面、无项目上下文」），它挂载不到本 skill、也拿不到 `scripts/` 里的宿主守卫与 dry-run 默认 ⇒ 守卫与演练纪律会随委派一起丢失（子代理既读不到 §4.2 的停手条款，也绕过了 `HOST-PROTECTED` 的机械拒绝）。同理，**不要把桌面动作外包给另一个节点**：本 skill 的纪律只对本节点自己的执行生效。

## 2 · 权限（macOS：两类，授权只能由使用者完成）

| 授权 | 管住什么 | 使用者在哪开 |
|---|---|---|
| 辅助功能（Accessibility） | `osascript` 经 System Events 读进程/窗口、发按键 | 系统设置 → 隐私与安全性 → 辅助功能 |
| 屏幕录制（Screen Recording） | `screencapture`、任何屏幕像素读取 | 系统设置 → 隐私与安全性 → 屏幕录制 |

**平台事实**：macOS 不提供第三方程序化的授权通道——**没有**「调一个接口就把权限拿到」的做法；授权只能由使用者在系统设置里完成，或由系统在首次真实调用时弹窗。因此本 skill 的权限策略是「**引导 + 收口**」，不是「申请 + 重试」。

**Windows 腿没有这套授权面**：UIA／`Start-Process`／屏幕像素读取都不需要 TCC 授权，因此进度卡在本腿只在「目标窗口被提权（UAC）拦在同一个桌面会话之外」时才是必要的——那类失败要照原文报出（例如 `ACCESS-DENIED` / 目标窗口不可见），不要硬套 macOS 的辅助功能话术。Guided 卡（`assets/permission-card.json`）在 Windows 上仍可用于引导使用者「去看一眼那个窗口是不是最小化了/被提权了」，但它不是授权申请。

引导四条纪律（逐条硬）：

1. **只在失败信息显式点名时引导一次**。失败文本里出现 Accessibility / 辅助功能 / Screen Recording / 屏幕录制 才引导；不要从通用失败（超时、找不到窗口、前台限制、能力不支持）反推权限丢失。
2. **引导用 `AskUserQuestion` 呈卡**：本包 `assets/permission-card.json` 就是可直接传参的卡体（问题 + 选项 + 打开哪个设置面板），照它发，不要让使用者在纯文本里找答案。
3. **`denied` / 已失效 ⇒ 结束本回合**：不重试、不再调下一个动作、不承诺「授权后会自动续跑」。
4. **不要为「预检」主动触发授权**：主动探测会弹系统窗打断使用者——这本身就是一次副作用。就绪判断按 §9 的被动探测做（零副作用）。

## 3 · 观测路径（命令原文；`--run` 语义见 §9）

**本节给的是 macOS 腿的命令原文**。Windows 腿不要照抄这些命令：同一件事由引擎内置工具承载（`desktop_list_apps` / `desktop_list_windows` / `desktop_screenshot` / `desktop_clipboard_read` / `desktop_displays` / `desktop_open`，参数见工具描述），出问题时报工具回的原文，不要回退到手搓 PowerShell 等价物。

所有观测命令都可经 `scripts/desktop-observe.sh <子命令>` 封装调用（macOS 腿）；脚本**默认只打印将要执行的命令（dry-run）**，加 `--run` 才真执行。直接写命令也行——纪律一样。

### 3.1 已安装应用（零授权）

```bash
ls /Applications
mdfind -onlyin /Applications "kMDItemContentType == 'com.apple.application-bundle'"
```

### 3.2 运行中的应用与窗口（需辅助功能）

```bash
osascript -e 'tell application "System Events" to get name of every application process whose background only is false'
osascript -e 'tell application "System Events" to tell process "Safari" to get name of every window'
```

注意：`System Events` 只给到进程/窗口这一层；**控件层的整棵元素树读不到**——要语义定位就用 `desktop_click` / `desktop_type` 的 `control`（窗内控件名），不要硬要一棵树。窗口几何（position/size）可以要。

### 3.3 屏幕截图（需屏幕录制）

```bash
screencapture -x -t png /abs/path/shot.png            # 全屏（-x 静音）
screencapture -x -R 100,200,640,480 /abs/path/crop.png # 区域（x,y,w,h）= 局部放大的替代手段
```

拿到 PNG 后用 `Read` 读它——`Read` 直接把图片作为视觉内容交给模型，这就是本平台的「看一眼」通道。

**截图纪律**：① 有明确目的才截，不做例行截屏；② 屏幕内容可能含凭据 / 隐私 ⇒ 落盘路径要落在本次任务的临时目录，用完即删并在结果里申报（临时件条款）；③ 不要用截图代替结构化读取——能用窗口清单回答的问题不要截图。

### 3.4 对端设备的截图（跨端面，Stand 已有机制）

当目标屏幕在**另一台已配对设备**上时，不要手工搬运文件，用 Stand 的既有约定：

```bash
# Bash(device=<对端设备名>) 里执行
screencapture -x -t png "$HOME/shot.png" && echo "NEBFLOW_PULL:$HOME/shot.png"
```

打印 `NEBFLOW_PULL:<绝对路径>` 标记行后，引擎会把该文件回拉到本地 captures 目录，节点在那里 `Read` 它。`# Devices` 段里带 `capture: screenshot via Bash(device=...) ...` 提示的设备就是已被探明可截图的设备。注意：`Bash(device=...)` 只对真远端生效；本机执行不需要它。

### 3.5 剪贴板

```bash
pbpaste                                  # 读
printf '%s' "<文本>" | pbcopy            # 写（写类动作，见 §6 分级）
```

读剪贴板前先想一下：剪贴板里可能有密码。**不为探索而读剪贴板**，只为完成任务的必需项读。

### 3.6 显示与分辨率

```bash
system_profiler SPDisplaysDataType
```

## 4 · 动作路径

### 4.1 可用：打开 / 激活应用（零授权）

```bash
open -a "Safari"                 # 按名字
open -b com.apple.Safari         # 按 bundle id（更稳，避免同名歧义）
```

这条**不需要任何 TCC 授权**。但它会**改变使用者的前台应用** ⇒ 属 L2 级动作（§6）：任务确实需要才做，不要顺手做。激活类动作不得用于「让别的动作成立」（§1）。

### 4.2 写类动作：可用，但**必须过门控**（七动词，引擎内置）

本平台的写类动作**不是** Bash 拼出来的系统脚本，而是引擎内置工具（挂载本插件才进工具面）：

| 动词 | 参数形态 | 语义 |
|---|---|---|
| `desktop_click` | `app`/`window` + `control`（语义，首选）或 `x`,`y`；`button`=left\|right | 先置前（focus 失败即中止），UIA Invoke 优先、坐标注入兜底 |
| `desktop_type` | `app`/`window` + `text`（可写 `secret:<name>` 引用，值不出引擎） | 键入落到当前焦点控件；密码框拒绝；只能输入文本，字符数才是落账的事实 |
| `desktop_key` | `keys`（`Ctrl+C` / `Alt+F4` / `Enter` / `F1-F12` / `Shift+Tab` …；`+` 连接） | **不是自由文本通道**：未知多字符段直接 `INVALID-PARAM`（要打文本请用 `desktop_type`） |
| `desktop_scroll` | `app`/`window` + `direction`=up\|down + `amount`（缺省 3 齿） | 先置后滚 |
| `desktop_focus` | `app`/`window` | 写类前置动词：单独验证「这窗口能不能吃焦点」 |
| `desktop_record` | `frameMs`（200–5000，缺省 1000）+ `maxDurationSec`（10–300，缺省 120） | 全屏帧序列；纯观测但**写类同门**；引擎单路在录，重复 start = `RECORD-BUSY` |
| `desktop_record_stop` | — | 安全动词：自动放行 + 审计，杀帧循环并落 `manifest.json`；无在录 = `RECORD-INACTIVE` |

**执行前必须依次通过**（顺序即防线，不可调换）：

1. **全局开关**（`desktop.write.enabled`，**缺省关**）——关着时写类动词一律 `WRITE-SWITCH-OFF`，**不出卡**；
2. **宿主名单**——宿主进程／宿主应用窗口在审批流之前就被 `HOST-PROTECTED` 拒绝（使用者不该看到一张可以伤害宿主的卡）；
3. **禁区**——系统管理面（系统设置／控制面板／任务管理器／regedit／mmc）、凭据形状的键入（`password=` / `token=` / `api_key=` / PEM 头）、密码框（Windows `IsPassword`／macOS `AXSecureTextField`，卡前只读探针）整类拒绝；
4. **逐条确认卡**——每一条写动作一张卡（最高审，无「总是允许」）；卡未决超时引擎侧自动拒绝并落账（实现缺省 **300 秒**，可用环境变量覆盖；设计稿写的是 120 秒，口径差在此明示，以实现值为准）；
5. **熔断与急停**——每会话执行上限（缺省 3 次，作者可在设置页配 1–50）、连败 2 次停 10 分钟、全局/会话急停（`WRITE-KILL-ALL`）、`unlock` 解除停手并清计数；
6. **审计**——每条动作一行 `nebflow.audit`（`verb` / `session` / `result` / `code` / `ms` / 计数），**键入内容永不落账**（只记字符数；`secret:` 引用只记引用名）。

**两腿的实现状态**：

- **Windows 腿**：实机核过（UIA 语义优先、SendInput 兜底）。
- **macOS 腿**：执行体已实现（System Events 语义面 + Quartz CGEvent 坐标面），单测与脚本红线静态断言已过，**尚未在实机核过** ⇒ 在 macOS 上的结果里请写「写类已实现，待实机确认」，不要写「已适配」。

**开关关着是缺省态，不是故障**：需要写类动作而开关关着时，先请使用者在设置页「桌面操作（CU）」打开，或如实报「开关关着（WRITE-SWITCH-OFF）」，不要用 Bash 手搓一条等价命令绕过——绕过等于把卡／审计／熔断一起丢掉，那不是适配。

**放行口的唯一两个例外**（都是既有显式开关，本包不新造）：全局档位「全部放行」（`SafetyMode.AutoAll`）与 CU 自有「全部放行」（面板可开全局或单会话）。两者开启后写类跳过**确认卡**，但总开关、急停、宿主名单、密码框探针与熔断**仍然优先**。

## 5 · 定位纪律（写类动作也照此）

两类权威目标形态，**不得混用**：

- **元素**：来自辅助功能树的语义定位（应用 + 窗口 + 控件角色/名字）。
- **坐标**：只能来自**最新一帧**截图上的点，且只提交 `x` / `y`。

规则：

1. 能用元素定位就用元素定位：语义化、精确、不抢焦点。只在语义路径够不着时才回退到像素坐标。
2. **禁止把像素坐标翻译成元素目标**，也禁止把元素目标降级成坐标。
3. 回退到视觉路径时，**丢弃此前所有来源（文本、元素树）里的坐标样数字**——它们不属于这次视觉任务。
4. 局部放大只在目标太小/太模糊、无法确信点时使用；不放进常规流程（本平台的可用替代是 §3.3 的区域截图）。

## 6 · 分级与门控（对齐既有矩阵，不新造档位）

| 级 | 面 | 例子 | 门控 |
|---|---|---|---|
| L1 | 应用级 | 读应用清单、打开应用、截图 | 检查类可自动；写类逐条确认 |
| L2 | 窗口级 | 读窗口清单、抢焦点、切窗口 | 逐条确认 |
| L3 | 桌面级 | 跨应用、显示切换、坐标级注入 | 逐条确认 + 倒计时确认 |

- **检查类 vs 写类**是分级之上更粗的一刀：**读**（清单/树/截图/剪贴板读）与**写**（点击/按键/输入/滚轮/抢焦点/录制）——写类动作**一律逐条确认**，不设会话级放行。
- **四层防线已由引擎侧落地**（验身 → 白名单 → 审批卡 → 审计，细节见 §4.2 的六步顺序）；**本 skill 保留自己能承担的那一层**：目标的机械拒绝（脚本退出码 `3` / `HOST-PROTECTED`，见 §9 与 `references/host-dependencies.md`），与引擎侧同源、可被独立复核。**纪律段不因门控就绪而放松**：卡在前面，不等于可以先动手再解释。
- **宿主永拒**：宿主进程自身、宿主应用窗口、以及本机服务端口的监听进程——**观测与动作都不许可**，且在审批流之前就被拒（使用者不该看到一张可以伤害宿主的审批卡）。
- **熔断两层，都要尊重**：引擎侧＝每会话执行上限（缺省 3，可配 1–50）+ 连败 2 次停 10 分钟 + 全局/会话急停；节点侧＝同一目标连续 3 次失败 ⇒ 停手报因，不要换姿势重试。撞上引擎熔断不要自己「再试一次」，报 `BREAKER-SESSION-LIMIT` / `BREAKER-PAUSED`，需要继续就请作者在设置页「桌面操作（CU）」解锁（解锁会顺带清该会话的熔断计数）。

## 7 · 失败与重放安全

- **fail-closed**：读不到就说读不到。不要用默认值补齐、不要用上一次的读数充当当前状态。
- **「命令已下发」不可盲重放**：任何写类命令只要已经发出，就当作**可能已经发生**；需要确认时**重新观测**，不要原样再发一次。
- **错误原样读出**：把失败信息原文（含系统给的原因）带进结果，不要转述成「操作失败」四个字。
- **不得绕过的拒绝**：陈旧帧、目标换了属主、窗口被遮挡、权限拒绝、能力拒绝——这几种拒绝是设计的一部分，不许绕过（例如「窗口被遮挡」不要靠移动/关闭别人的窗口来消解，先确认你要操作的是哪个窗口）。

## 8 · 收口（何时必须停）

命中任一条即停手，在结果里给出**读到的原文 + 停手原因**：

1. 目标命中宿主保护区（引擎与脚本都会以 `HOST-PROTECTED` 拒绝）。
2. 权限 `denied` / 已失效。
3. 同一目标连续 3 次失败。
4. 目标不存在 / 无法观测（不要反复试探）。
5. 使用者拒绝了引导卡。
6. 写类动作被门控挡住：开关关着（`WRITE-SWITCH-OFF`）、撞上熔断/急停（`BREAKER-*` / `WRITE-KILL-ALL`）、或 macOS 腿上尚未实机核过而需要人看一眼（如实报「待实机确认」）。

停手不是失败：**如实收口比强行完成更有价值**。

## 9 · 脚本面（macOS 腿）

`scripts/desktop-observe.sh <子命令> [--run]` —— **这是 macOS 腿的观测封装**。Windows 腿不调它：那边的观测与写类都由引擎内置工具承载（§0 表、§4.2 表）。

| 子命令 | 作用 | 是否需要 `--run` |
|---|---|---|
| `readiness` | 被动就绪探测：系统/会话/工具可用性/宿主保护区读数（**零宿主副作用**） | 否（恒安全） |
| `apps` | 已安装应用清单 | 否（文件系统面） |
| `running` | 运行中应用 | 是 |
| `windows <应用名>` | 窗口清单 | 是 |
| `screen [--region x,y,w,h] <路径>` | 截图 | 是 |
| `clipboard-read` / `clipboard-write <文本>` | 剪贴板 | 是 |

**两条硬语义**：

- **默认 dry-run**：不加 `--run` 时脚本只打印将执行的命令原文，**一个宿主调用都不发**。这是「先看清再动手」的机械形式。
- **机械守卫常开**：目标命中宿主保护区（宿主进程 pid、宿主应用名）时脚本以退出码 `3` 拒绝（`HOST-PROTECTED`），与提示词纪律同源、可被独立复核。自测：`scripts/selftest.sh`（全部为零副作用断言）。

## 附 · 本包结构

```
skills/computer-use/
├── SKILL.md                        本文件
├── references/tool-surface.md      外部工具面（30 项）→ 引擎内置工具逐项对账（含分级与可用性）
├── references/host-dependencies.md 仍缺什么 + 补齐判定；门控红线；两腿差异登记
├── scripts/desktop-observe.sh      观测入口（macOS 腿；dry-run 默认 + 宿主守卫）
├── scripts/selftest.sh             守卫与 dry-run 自测（零副作用）
└── assets/permission-card.json     权限引导卡卡体（可直接传给 AskUserQuestion）
```
