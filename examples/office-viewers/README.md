# office-viewers（Canvas 查看器插件示例）

示例插件：把 Office 文档（`.pptx` / `.docx` / `.xlsx`）做成 **Canvas 插件查看器**（插件系统 SPEC §3，M1 协议）。只读、禁网、自包含：

- `plugin.json`：`kind: ["canvas"]`，`extensions["org.nebflow/viewers"] = "viewers.json"`。
- `org.nebflow/viewers.json`：三个二进制 viewer 贡献（`binary: true`、`permissions: ["file.read"]`、`priority: 100`），入口 HTML 均 ≤ 2MB。
- `viewers/pptx.html`：纯前端 OOXML 解析（zip + XML），幻灯片目录 / 上下页 / 演讲备注只读展示。
- `viewers/docx.html`：`viewers/vendor/mammoth.min.js` 经 `readAsset` 载入，`convertToHtml` 后渲染 `.word-paper`。
- `viewers/xlsx.html`：`viewers/vendor/xlsx.full.min.js` 经 `readAsset` 载入，SheetJS 解析多工作表并渲染 `.excel-table`。
- `viewers/vendor/`：从 `src/main/resources/web/vendor/` 复制的渲染库副本（插件包必须自包含；沙箱 CSP `connect-src 'none'`，不能回源取 `/vendor/*`）。

## 宿主契约（pluginViewerHost.js）

- 文件内容只经 Host RPC 读取：`api.getFileInfo()`、`api.readFullFile()`（>16MB 回 `FILE_TOO_LARGE` 时改走 `readFileChunk` 1MB 循环）。
- 渲染库只经 `api.readAsset('viewers/vendor/<file>')` 取回 `ArrayBuffer`，在帧内生成 `blob:` URL 加载（CSP `script-src` 允许 `blob:`）。
- 安全区：宿主注入 `--cv-safe-{top,right,bottom,left}` 并给 `body` 默认安全内边距；插件 UI 在安全区内滚动，不盖顶栏/底浮钮。
- 生命周期：`api.ready()` → `api.onInit(loadAndRender)` → 成功 `api.rendered(...)` / 失败 `api.error({ message })`。
- 不声明 `network`，不发任何外部请求；样式消费宿主主题令牌（`--surface/--box/--line/--text/--text-sub/--accent`）。

## 安装试用

把本目录作为插件包安装（`stand plugin add <本目录>` → `stand plugin mount office-viewers`）后，Canvas 打开 `.pptx` / `.docx` / `.xlsx` 即默认走此插件；在插件面板关闭查看器开关或「使用内置打开」即回落到内置 Office 查看器（可编辑版本）。
