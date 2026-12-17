# office-viewers（Canvas 查看器插件示例）

示例插件：把 Office 文档（`.pptx` / `.docx` / `.xlsx`）做成 **Canvas 插件查看器**（插件系统 SPEC §3，M1 协议）。只读、禁网、自包含：

- `plugin.json`：`kind: ["canvas"]`，`extensions["org.nebflow/viewers"] = "viewers.json"`。
- `org.nebflow/viewers.json`：三个二进制 viewer 贡献（`binary: true`、`permissions: ["file.read"]`、`priority: 100`），入口 HTML 均 ≤ 2MB。
- `viewers/pptx.html`：纯前端 OOXML 解析（zip + XML），幻灯片目录 / 上下页 / 演讲备注只读展示。
- `viewers/docx.html`：`viewers/vendor/mammoth.min.js` 经 `readAsset` 载入，`convertToHtml` 后渲染 `.word-paper`。
- `viewers/xlsx.html`：`viewers/vendor/xlsx.full.min.js` 经 `readAsset` 载入，SheetJS 解析多工作表并渲染 `.excel-table`。
- `viewers/vendor/`：从 `src/main/resources/web/vendor/` 复制的渲染库副本（插件包必须自包含；沙箱 CSP `connect-src 'none'`，不能回源取 `/vendor/*`），随包附完整许可证原文（见下表）。

## 第三方渲染库与许可证

`viewers/vendor/` 内的压缩渲染库为第三方代码，随包保留其许可证与版权声明；许可证原文逐字节取自上游仓库对应 tag 的 `LICENSE`，且与 npm 对应版本发行件内的 `LICENSE` 逐字节一致：

| 库名 | 随包文件 | 版本 | 许可证 | 上游地址 | 许可证原文 |
|---|---|---|---|---|---|
| mammoth.js | `viewers/vendor/mammoth.min.js` | 1.8.0 | BSD-2-Clause（Copyright (c) 2013, Michael Williamson） | https://github.com/mwilliamson/mammoth.js （tag `1.8.0`） | `viewers/vendor/LICENSE-mammoth.txt` |
| SheetJS Community Edition | `viewers/vendor/xlsx.full.min.js` | 0.18.5 | Apache-2.0 | https://github.com/SheetJS/sheetjs （tag `v0.18.5`） | `viewers/vendor/LICENSE-xlsx.txt` |

版本按随包文件与上游发行件 sha256 逐字节核对确定：
- `mammoth.min.js` = npm `mammoth@1.8.0` 的 `mammoth.browser.min.js`（sha256 `deb07bf230d1cb3e190bc5adc6743f35c6531b6571d1e5469b24f452a7f0f4ab`）。
- `xlsx.full.min.js` = npm `xlsx@0.18.5` 的 `dist/xlsx.full.min.js`（sha256 `c9506197caf809a075b6dee1da0d36fb19da7158ffe8a88e7b0c96c5d8623c99`）。

## 宿主契约（pluginViewerHost.js）

- 文件内容只经 Host RPC 读取：`api.getFileInfo()`、`api.readFullFile()`（>16MB 回 `FILE_TOO_LARGE` 时改走 `readFileChunk` 1MB 循环）。
- 渲染库只经 `api.readAsset('viewers/vendor/<file>')` 取回 `ArrayBuffer`，在帧内生成 `blob:` URL 加载（CSP `script-src` 允许 `blob:`）。
- 安全区：宿主注入 `--cv-safe-{top,right,bottom,left}` 并给 `body` 默认安全内边距；插件 UI 在安全区内滚动，不盖顶栏/底浮钮。
- 生命周期：`api.ready()` → `api.onInit(loadAndRender)` → 成功 `api.rendered(...)` / 失败 `api.error({ message })`。
- 不声明 `network`，不发任何外部请求；样式消费宿主主题令牌（`--surface/--box/--line/--text/--text-sub/--accent`）。

## 安装试用

把本目录作为插件包安装（`stand plugin add <本目录>` → `stand plugin mount office-viewers`）后，Canvas 打开 `.pptx` / `.docx` / `.xlsx` 即默认走此插件；在插件面板关闭查看器开关或「使用内置打开」即回落到内置 Office 查看器（可编辑版本）。
