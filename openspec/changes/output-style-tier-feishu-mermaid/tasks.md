# Tasks

## 任务 1：Voice 节定稿（作者令 2026-12-12，19:52 补充裁定覆盖初版）

- [x] 撤销 100 字硬上限：不设上限、不设数字区间，长度跟着问题需要走；文案内注明
      `author ruling 2026-12-12, superseding the 2026-11-05 100-character cap`。
- [x] 删除说话人身份分档：回撤 `Shared.VoiceTierBlock`、`{{voice_tiers}}` 占位与 `BuiltinAgents` 里的分档装配。
- [x] 提示词改动范围内零作者个人信息：无名字、无 `kai/K4` 画像路径、无第三人称指称。
- [x] 按问题类型分流：解释/分析/教学型问题推导即交付物（`<report>` 块内，含前提/权衡/否决理由）；
      任务/状态汇报天生精简（优先级，不是上限）。
- [x] 纯文本渠道适配：微信/飞书禁用 GFM 表格、mermaid 围栏与 HTML；改短段落 + 编号列表；控制台形态不变。
- [x] 三处冲突表述清理：无差别砍过程句删除、「默认简洁」改中性友好默认、100 字上限整句移除。
- [x] `NebulaPromptOutputStyleSpec` 换成新机械断言（无上限/无分档/零个人信息/分流/渠道/结构/折叠），
      并同步两个相邻锚点 spec（`NebulaPromptOutputStyleGateRetiredSpec`、`SleepPollStartupRuleSpec`）。
- [x] 红线零接触：`OutputBlock` 块闸、「无块不回退发全文」。

## 任务 2：飞书腿 mermaid 渲染（成果原样保留）

- [x] 核查既有面后选型：`mermaid.ink` 在线渲染（零新增依赖，本机实测 200 + 真 PNG），复用 `RichFeishuAdapter` 的 image 腿发图。
- [x] `MermaidDiagram`：围栏拆解/回拼（纯函数，未闭合围栏按原文保留，非 mermaid 代码块零改动）。
- [x] `MermaidRender`：exchange 缝 + 生产 sttp 实现；PNG magic 与字节下限判据；超时/非 200/非 PNG 一律 `Left` 且不落盘。
- [x] `FeishuBridgePlugin` 接线：渲染缝注入、按**投递结果**逐块消费、每消息 4 块上限、同源去重、异常一律收成"围栏保留"。
- [x] `FeishuMermaidSpec`：拆解、渲染三条降级、接线（成功/渲染失败/上传被拒/去重/非 mermaid/只有围栏/上限）。

## 验证

- [x] `sbt compile` / `Test/compile` / `scalafmtCheckAll` 通过。
- [x] `NebulaPromptOutputStyleSpec`、`FeishuMermaidSpec` 与相关回归全绿。
- [x] 真实 mermaid.ink 渲染产物 PNG 抽检（`NEBFLOW_LIVE_MERMAID=1`）。
- [ ] 合入 `feat/base`、push、发版：本批只交付分支，交由主控串行合入。
