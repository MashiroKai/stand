# 设计：Voice 分档与飞书 mermaid 渲染

## 1. Voice 分档为什么把判据写进提示词，而不是装配期二选一

根 agent 的系统提示词是**按会话**组装一次；**说话人按消息变**——同一个根会话既服务作者本人，
也服务从微信/飞书进来的外部好友。装配期不存在"这一条消息的说话人"这个事实，所以在装配期二选一
必然选错一半。因此：

- 两档文案 + 判据（作者画像 `kai` / 维度 `K4` 命中 vs 其他人）作为**一个块**
  `PromptCatalog.Shared.VoiceTierBlock` 存在；
- `Roles.NebulaPromptTemplate` 的 `## Voice` 节留 `{{voice_tiers}}` 占位；
- `BuiltinAgents.NebulaPrompt` 在渲染显示名的同一装配面替换该占位 ⇒ "分档"是可验证的装配步骤，
  而不是模板里的一段散文（spec 断言模板本体不含 detailed 档文案、装配结果逐字携带该块）。

被否掉的替代方案：`PromptContext` 加一个 `outputStyle` 字段按说话人分档——会话级的 ctx 同样拿不到
"当条消息的说话人"，只会在下游多一层仍需模型自判的间接。

## 2. 飞书 mermaid 渲染：选型与降级链

选型（依赖最少优先，先核查仓内既有面）：

| 方案 | 结论 |
|---|---|
| `RichRenderer.ChromeRenderer`（仓内既有） | 它是"HTML → 截图"；渲 mermaid 要先套 HTML，且本机 Chrome 154 渲完不退出的实测见该文件注释，收益低 |
| 本地 `mmdc` | 本机未安装（`which mmdc` 空）⇒ 引入 node 依赖链 |
| **`mermaid.ink` 在线渲染（采用）** | 零新增依赖（走仓内已有的 sttp + `HttpFaces` 统一出站网络层），本机实测可达：URL-safe base64 + `?type=png` 返回 200 与真 PNG（`\x89PNG` magic） |

复用面：图片上传与发图**不新写**——直接走既有 [[nebflow.social.outbound.RichFeishuAdapter]] 的
image 腿（大小闸 → `im/v1/images` 上传取 `image_key` → `im/v1/messages` `msg_type=image`），
与 Pop 出图同一条通路。

降级链（每一环都落到"现状裸文本"，没有一条吞消息）：

1. 渲染失败 / 超时（10 s 预算）/ HTTP 非 200 / 非 PNG 内容 ⇒ `Left(原因)`，**不落盘**；
2. 图没送出去（上传被拒 / 发图被拒 / adapter 抛异常）⇒ 该块**不消费**；
3. 消费判据是**投递结果**而不是"渲染成功"：只有 `RichCall.UploadImage` 且 `ok` 的块才从正文里摘掉
   围栏；其余一律把**围栏原文逐字**留在正文里；
4. 一条消息最多渲 `MermaidBlocksPerMessage = 4` 块（同步网络往返会占住 pacer 队列），超出的块按
   裸文本出网；同源重复只渲一次；
5. 正文被图整条取代（消息只有围栏）⇒ 文字腿熄灭，图已出网，不是吞消息。

未闭合的围栏按原文留在正文里：流式分段推送时 ` ```mermaid ` 可能还没收尾，此刻切走就是丢内容。

## 3. 红线

- `<report>` 块闸（`social/outbound/OutputBlock.scala`）与本批零接触；
- 「无块不回退发全文」不动（`FeishuBridgePlugin` 的 `done` 腿与 `flushSegment` 原样）；
- 作者本人的 100 字上限逐字保留在 terse 档（原句搬进分档块，不是新规则）；
- 微信腿本批不接 mermaid 渲染（它的文本形态照旧，仅受第 1 部分的渠道提示词约束）。
