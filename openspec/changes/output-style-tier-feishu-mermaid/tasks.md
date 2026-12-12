# Tasks

## 任务 1：提示词 Voice 分档（作者裁定 2026-12-12）

- [x] 两档文案（terse / detailed）+ 问题类型分流 + 纯文本渠道适配上收为 `PromptCatalog.Shared.VoiceTierBlock` 单源。
- [x] `Roles.NebulaPromptTemplate` 留 `{{voice_tiers}}` 占位；`BuiltinAgents.NebulaPrompt` 与显示名同一装配面替换。
- [x] 100 字上限原样搬进 terse 档（只约束作者本人），detailed 档显式声明无该上限、200~500 字、允许完整分析。
- [x] 分析/教学型问题的推导写全且写进 `<report>` 块内；任务型汇报维持 terse + 过程折叠。
- [x] 微信/飞书 detailed 档禁用 GFM 表格与 mermaid 围栏，改短段落 + 编号列表。
- [x] `NebulaPromptOutputStyleSpec` 增机械断言（两档、判据、分流、渠道限制、装配路径与占位消费）。
- [x] 红线零接触：`OutputBlock` 块闸、「无块不回退发全文」、作者 100 字上限。

## 任务 2：飞书腿 mermaid 渲染

- [x] 核查既有面后选型：`mermaid.ink` 在线渲染（零新增依赖，本机实测 200 + 真 PNG），复用 `RichFeishuAdapter` 的 image 腿发图。
- [x] `MermaidDiagram`：围栏拆解/回拼（纯函数，未闭合围栏按原文保留，非 mermaid 代码块零改动）。
- [x] `MermaidRender`：exchange 缝 + 生产 sttp 实现；PNG magic 与字节下限判据；超时/非 200/非 PNG 一律 `Left` 且不落盘。
- [x] `FeishuBridgePlugin` 接线：渲染缝注入、按**投递结果**逐块消费、每消息 4 块上限、同源去重、异常一律收成"围栏保留"。
- [x] `FeishuMermaidSpec`：拆解、渲染三条降级、接线（成功/渲染失败/上传被拒/去重/非 mermaid/只有围栏/上限）。

## 验证

- [x] `sbt compile` / `Test/compile` 通过。
- [x] `testOnly nebflow.social.FeishuMermaidSpec nebflow.core.entity.NebulaPromptOutputStyleSpec` 全绿。
- [x] 相关回归（`FeishuBridgePluginSpec` 等出站腿既有钉子）与本批改动同面，跑过。
- [ ] 合入 `feat/base`、push、发版：本批只交付分支，交由主控串行合入。
