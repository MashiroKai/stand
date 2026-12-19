# web-search-toolkit

网络搜索工具包。向节点授予 `WebSearch`（实时检索）与 `WebFetch`（取指定 URL 正文）两件联网工具，并配联网检索与抓取纪律 skill。

## Skills

- `skills/web-search/SKILL.md` — 联网检索与抓取纪律：先判必要、查询式写法、抓取与引用纪律、能力边界。

## 工具面

- 经 `org.nebflow/tools.json` 声明授予 `WebSearch` / `WebFetch` 两件工具；无 `mcp.json`。

## 使用边界

- 检索结果是线索不是结论，最终结论必须落在能引用的原文上；需登录态/验证码/页面交互的取数拿不到即如实报能力缺口。
- 仓库内检索用 Grep/Glob/Read，不联网；页面交互与截图取证另配 `browser-use` 插件。

## 文档

- 包根使用指导：`Plugin.md`
- 逐 skill 指令：`skills/web-search/SKILL.md`
