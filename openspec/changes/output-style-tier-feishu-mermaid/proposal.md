# 输出体验分档与飞书 mermaid 渲染

## 变更与理由

外部微信好友反馈「同样的指令，分析比作者的回复简略得多」。根因是根 agent 的 `## Voice` 节只有一档
文案：100 字硬上限 + 过程折叠，对作者本人是对的（他要在微信里扫一眼），对**没有上下文的外部好友**
就是砍掉了推理。作者拍板（2026-12-12）本批只做两件事，且**模型换档（对话链换 deepseek）不在本批**：

1. 提示词 **Voice 分档**：作者本人（画像 `kai` / 维度 `K4` 命中）→ terse 档（100 字上限原样保留）；
   其他对话对象（外部好友 / 无画像用户）→ detailed 档（结论先行 + 200~500 字完整解释，允许完整分析）。
   并加两条配套：问题类型分流（解释/分析/教学型 → 推导写全且写进 `<report>` 块内；任务型汇报维持
   terse + 过程折叠）、纯文本渠道适配（微信/飞书 detailed 档禁用 GFM 表格与 mermaid 围栏，改短段落 +
   编号列表，避免退化成管道符/裸代码乱码）。
2. 飞书腿 **mermaid 围栏渲染成图**：出站正文里的 ` ```mermaid ` 围栏渲染成 PNG 随文发送（飞书聊天
   不渲染 mermaid 围栏，收件人今天看到的是一段裸代码）。

## 要求与验收

- 两档文案单源在 `PromptCatalog.Shared`，由 `BuiltinAgents` 装配进根提示词；100 字上限只约束 terse 档。
- `<report>` 块闸与「无块不回退发全文」两条红线零改动；作者本人的 100 字上限逐字保留。
- 飞书出站含 mermaid 围栏的回复：围栏被渲染成 PNG 图片并随文字发出，文字部分完整不丢。
- 渲染或上传失败一律降级为现状裸文本（围栏原文逐字留在正文里），绝不吞消息、绝不抛未捕获异常。
- 离线可判：拆解、渲染（超时/非 200/非 PNG）、接线（渲染失败/上传被拒/上限/非 mermaid 代码块）
  全部由 `FeishuMermaidSpec` 覆盖；`NebulaPromptOutputStyleSpec` 覆盖两档与装配。

## 范围

`src/main/scala/nebflow/prompts/PromptCatalog.scala`、`core/entity/BuiltinAgents.scala`、
`social/FeishuBridgePlugin.scala` 与新增 `social/outbound/{MermaidDiagram,MermaidRender}.scala`；
不改 `/model` 链、不改 `<report>` 闸（`social/outbound/OutputBlock.scala`）、不改微信腿的文本形态。
