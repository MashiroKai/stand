# computer-use

桌面观测与操控包。节点在本机（macOS 与 Windows 两条腿）观测桌面（应用/窗口/屏幕截图/剪贴板）并操控桌面应用；写类动作（点击/键入/按键/滚轮/聚焦/录制）全部过门控（开关缺省关 → 宿主名单 → 禁区 → 逐条确认卡 → 熔断/急停 → 审计）。

## Skills

- `skills/computer-use/SKILL.md` — 桌面观测与操控纪律：两腿能力面真相表、观测—动作—复核主循环、权限引导卡、L1-L3 分级与写类门控六步、fail-closed 收口。

## 工具面

- 经 `extensions["org.nebflow/engine-tools"]` 声明引擎侧桌面动词（观测六动词与写类七动词）；挂载本插件即授权，不进 agent 默认工具面。
- 宿主进程与宿主应用窗口永不可入观测面与动作面；宿主名单命中一律 `HOST-PROTECTED`。

## 两腿状态

- Windows 腿观测与写类均已实机核过；macOS 腿观测可用、写类已实现但尚未实机核过（在 macOS 上请报「写类已实现、待实机确认」）。

## 文档

- 包根使用指导：`Plugin.md`
- 逐 skill 指令与配套件：`skills/computer-use/SKILL.md`、`skills/computer-use/references/`、`skills/computer-use/scripts/`、`skills/computer-use/assets/`
