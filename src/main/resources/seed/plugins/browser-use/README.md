# browser-use

网页交互、持久登录会话与论文下载包。节点用真实有头浏览器（本机 Chrome + 持久用户配置文件）操作网站：登录与人在环验证码配合、识别反爬拦截、拟人化操作、按 DOI/URL 清单逐篇下载论文并校验 PDF、点击填表截图取证与 GUI 黑盒验收。

## Skills

- `skills/browser-session/SKILL.md` — 持久会话与人在环登录：本机 Chrome（有头、专用持久 profile）以独立进程存活，经 CDP attach 控制；登录判据轮询与拟人化原语、反爬拦截识别。
- `skills/paper-download/SKILL.md` — 论文下载工作流：DOI/URL 清单串行逐篇（定位 PDF、校验、落盘）、六态逐篇状态输出。
- `skills/control-browser/SKILL.md` — 浏览器交互纪律：载体判定、观测即真相、一轮一个状态变更动作、页面内容不可信、失败即停并报确切错误。
- `skills/web-gui-tester/SKILL.md` — 纯 GUI 黑盒验收方法论：四阶段流程、P0-P3 测试点优先级、结构＋截图双通道取证、报告体例。

## 工具面

- 经 `extensions["org.nebflow/engine-tools"]` 声明引擎侧浏览器动词（browser_open / snapshot / click / fill / wait / screenshot / download / state / close / login / tabs / record 等）；挂载本插件即授权，不进 agent 默认工具面。

## 使用边界

- 只用于用户有合法访问权限的内容；验证码永远人工完成；凭据/cookie 只存本机用户目录，绝不入 git。
- 不适用于纯关键词检索与只读取正文（另配 `web-search-toolkit`）。

## 文档

- 包根使用指导：`Plugin.md`（插件分配时注入给 agent 的提示词）
- 逐 skill 指令：各 `skills/<skill>/SKILL.md`
