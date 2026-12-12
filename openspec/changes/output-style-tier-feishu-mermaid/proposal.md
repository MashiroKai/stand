# 输出体验改进批：Voice 定稿 + 飞书 mermaid 渲染

## 变更与理由

外部微信好友反馈「同样的指令，分析比作者的回复简略得多」。根因是根 agent 的 `## Voice` 节写成了
一档压缩文案：100 字硬上限 + 无差别砍过程 —— 对作者本人在微信里扫一眼是对的，对没有上下文的外部
好友就是砍掉了推理。

作者裁定（2026-12-12）本批只做两件事，**「模型换档」（对话链换 deepseek）不在本批**。其中任务 1 的
文案经 **2026-12-12 19:52 补充裁定**修定（初版实现的「说话人 terse/detailed 分档 + `kai/K4` 画像判据 +
保留 100 字上限」被整体推翻）：

1. **Voice 节定稿**（撤销一切长度上限与身份分档）：
   - **无长度上限**：不设字数上限、也不设数字区间，长度跟着问题需要走（文案内注明
     `author ruling 2026-12-12, superseding the 2026-11-05 100-character cap`）；
   - **删除说话人身份分档**：没有 terse/detailed 两档，没有 `{{voice_tiers}}` 装配层；
   - **提示词改动范围内零作者个人信息**：不出现名字、画像库路径、「the author」式人称指称；
   - 按**问题类型**分流：解释/分析/教学型问题推导即交付物（写进 `<report>` 块，含前提、权衡与否决
     理由）；任务/状态汇报天生精简（是优先级，不是上限）；
   - **纯文本渠道适配**：微信/飞书禁用 GFM 表格、mermaid 围栏与 HTML，改短段落 + 编号列表；控制台面
     形态不变。
2. **飞书腿 mermaid 渲染**：出站正文里的 ` ```mermaid ` 围栏渲染成 PNG 随文发送（飞书聊天不渲染
   mermaid 围栏，收件人今天看到的是一段裸代码）。

## 要求与验收

- Voice 节九条文案逐字落进 `PromptCatalog.Roles.NebulaPromptTemplate`；`Shared.VoiceTierBlock` 与
  `{{voice_tiers}}` 占位删除，`BuiltinAgents.NebulaPrompt` 回到只渲染显示名。
- 三条冲突表述清理：「anything the user did not ask to be walked through is left out entirely」删除、
  「absent a profile, default to concise direct Chinese」改为中性友好默认、100 字上限整句移除。
- 红线零改动：`<report>` 块闸（`social/outbound/OutputBlock.scala`）与「无块不回退发全文」。
- 飞书出站含 mermaid 围栏的回复：围栏渲染成 PNG 随文发出，文字部分完整不丢。
- 渲染或上传失败一律降级为现状裸文本（围栏原文逐字留在正文），绝不吞消息、绝不抛未捕获异常。
- 离线可判：`NebulaPromptOutputStyleSpec` 覆盖无上限/无分档/零个人信息/问题类型分流/渠道适配；
  `FeishuMermaidSpec` 覆盖拆解、渲染三条降级与接线（成功/渲染失败/上传被拒/去重/非 mermaid/上限）。

## 范围

`src/main/scala/nebflow/prompts/PromptCatalog.scala`、`core/entity/BuiltinAgents.scala`（回到仅显示名
装配）、`social/FeishuBridgePlugin.scala` 与新增 `social/outbound/{MermaidDiagram,MermaidRender}.scala`；
不改 `/model` 链、不改 `<report>` 闸、不改微信腿的文本形态。
