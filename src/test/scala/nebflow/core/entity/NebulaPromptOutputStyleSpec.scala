package nebflow.core.entity

import munit.FunSuite

/**
 * 输出风格约束（output-style 批，作者令 2026-11-05 08:56「很好，把这些对你输出的要求，
 * 写进提示词里。」＋ 09:01 修正令「不是强制要求每个都有过程……也不是必须要都用带颜色的
 * 字体」；09:13 追加令「对段落内容，要有缩进。」段落缩进条目已由**撤回批**
 * 2026-11-05 16:43 作者令「你发的消息不加缩进功能……把缩进的优化撤回吧。效果并不好」
 * 整条删除 —— 本 spec 对应的断言同步翻转为「撤回锚」）：根 Nebula 提示词 `## Voice`
 * 节的防回退锚。
 *
 * 断言面 = `entry("Nebula")` 公开读路（与 [[NebulaPromptVoiceRoutingSpec]] /
 * [[NebulaPromptOutputStyleGateRetiredSpec]] 同一单点）——不是读源文件文本：断言必须证明**加载
 * 路径上的那份提示词**真的带着这些句子，否则「写进提示词」只是改了一个文件。
 *
 * 两处刻意的**反向**断言（作者 09:01 修正令的机械形态）：
 *  - 过程折叠 = **触发式**，不是每条消息必做 ⇒ 断言「短消息不得强制」子句在位，且
 *    过程相关行里不出现 every message / must always 这类普遍强制措辞；
 *  - 颜色 = 仅在情绪/强强调场景，默认加粗 ⇒ 断言「bold by default」与「不是满篇彩色」
 *    两句子在位，且不存在「必须用颜色」措辞。
 */
class NebulaPromptOutputStyleSpec extends FunSuite:

  private def nebulaPrompt: String =
    nebflow.core.entity.BuiltinAgents
      .entry("Nebula")
      .map(_.systemPrompt)
      .getOrElse(fail("BuiltinAgents must carry a code-defined 'Nebula' entry"))

  /** `## Voice` 是模板末节 ⇒ 截到文末即整节。 */
  private def voiceSection(prompt: String): String =
    val i = prompt.indexOf("## Voice")
    assert(i >= 0, "prompt must carry the `## Voice` section")
    prompt.substring(i)

  test("长度硬上限：正文 ≤100 字在位（并与「结构是默认形态」合并进同一条 bullet）"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("at most 100 characters"), "the 100-character cap is stated")
    assert(v.contains("over that is a defect"), "an over-length body is named a defect, not a preference")
    assert(
      v.contains("Structure is the default shape of a report, not a last resort"),
      "旧「Plain flowing sentences by default」被合并改写（结构=默认形态），不是两套并存"
    )

  test("重要度顺序：三行判据 + 最重要在最上"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Order is importance"), "the ordering rule is stated")
    assert(v.contains("the most important at the top"), "most-important-first is explicit")
    assert(v.contains("what blocks him"), "criterion (1) blocking him")
    assert(v.contains("what he can see right now"), "criterion (2) a visible result")
    assert(v.contains("what needs his decision but blocks nothing yet"), "criterion (3) decision, non-blocking")
    assert(v.contains("plain progress reporting"), "criterion (4) plain progress")

  test("强调：默认加粗，颜色是情绪/强强调（非默认手段，且不得满篇彩色）"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Emphasis is **bold** by default"), "bold is the default emphasis")
    assert(v.contains("<span style=\"color:#d93025\">"), "the restrained colour form is named for escalation only")
    assert(v.contains("Ordinary content never gets colour"), "colour is not the default carrier of emphasis")
    assert(v.contains("never mostly colour"), "a message must not be page-wide colour")
    assert(!v.toLowerCase.contains("must use colour"), "no mandatory-colour wording may exist")

  test("可视化：mermaid 围栏 + GFM 表在位，ASCII 框图禁止并带理由"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("fenced block tagged `mermaid`"), "mermaid fence is the structure surface")
    assert(v.contains("GFM table"), "GFM table is the tabular surface")
    assert(v.contains("Never draw a diagram out of characters"), "ASCII art ban")
    assert(v.contains("collapses on the first narrow screen"), "the ban carries its reason (unreadable when narrow)")
    // 禁止的形态必须点名，否则模型不知道 `+---+` 也算
    assert(v.contains("`+---+`") && v.contains("├─"), "the banned glyph families are named")

  test("过程折叠：`<details>` 在最底部，且为触发式（短消息不得强制）"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("<details><summary>过程</summary>"), "the fold block form is named")
    assert(v.contains("ABSOLUTE BOTTOM"), "bottom placement is a hard constraint, not an afterthought")
    assert(v.contains("never inside the body, never mid-message"), "body/mid-message placement refused")
    // 触发式判据（作者 09:01 修正令）：长 ∧ 会顶破上限 才折；短消息零折叠块
    assert(v.contains("genuinely long"), "the trigger requires genuinely long process detail")
    assert(v.contains("push the body past the length cap"), "the trigger pairs length with the cap")
    assert(v.contains("a short message carries no process block at all"), "short messages must NOT be forced to fold")
    assert(v.contains("padding block added to look thorough is a defect"), "a ritual fold is itself a defect")
    val processLines = v.linesIterator
      .filter(l => l.toLowerCase.contains("details") || l.toLowerCase.contains("process detail"))
      .toList
    assert(processLines.nonEmpty, "the process rule must be locatable")
    val mandatory = List("every message", "always fold", "must always", "每条消息")
    mandatory.foreach { phrase =>
      assert(
        !processLines.exists(_.toLowerCase.contains(phrase)),
        s"no universal mandate may ride the process rule (found '$phrase'): ${processLines.mkString(" | ")}"
      )
    }

  test("缩进：层级缩进规则已撤回（撤回批 2026-11-05 16:43 作者令「你发的消息不加缩进功能」）"):
    val v = voiceSection(nebulaPrompt)
    // 撤回的判据 = 原文消失，且没有改写成「不要缩进」这类反向规则（作者令：删掉该条，
    // 不留解释性残留）。消息正文回到普通段落 / 单层列表形态。
    val retired = List(
      "Indentation carries hierarchy",
      "Indent by nesting",
      "Depth cap: two levels",
      "never flush-left",
      "spends none of the 100-character budget",
      "a third level means this should have been a second message"
    )
    retired.foreach(phrase => assert(!v.contains(phrase), s"the retired indent rule fragment is gone ('$phrase')"))
    // 反向堆叠也不许：不写「不要缩进」的同义规则
    val reverseWording = List("never indent", "no indentation", "do not indent", "不要缩进", "禁止缩进")
    reverseWording.foreach(phrase =>
      assert(!v.toLowerCase.contains(phrase.toLowerCase), s"no reverse rule may replace it ('$phrase')")
    )

  test("结论优先 + 只讲关键信息与决策（Terse bullet 合并而非并列）"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Terse does not mean robotic"), "the pre-existing terse bullet stays (merged, not replaced)")
    assert(v.contains("Conclusion first"), "conclusion-first is stated")
    assert(v.contains("anything the user did not ask to be walked through is left out"), "key-information-only rule")

  test("语气：像真人在微信聊天（emoji 表情绪，短不等于机器人腔）"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Sound like a real human chatting on WeChat"), "the WeChat-human tone anchor stays")
    assert(v.contains("never stiff, never templated"), "no templated voice")
    assert(v.contains("an emoji"), "emoji for mood is allowed")
    assert(v.contains("Short is not robotic"), "short ≠ robotic")

  test("Card 指针已同步为 2026-12-09 全会话恢复口径（Card = 演示，Pop = 交付）"):
    val p = nebulaPrompt
    assert(!p.contains("MUST be rendered with the Card tool"), "the old pre-retirement instruction is gone")
    assert(!p.contains("use Card for status and results"), "the second old instruction is gone")
    assert(!p.contains("the Card tool is retired"), "the retired-tool claim is gone after 2026-12-09 restore")
    assert(
      p.contains("`Card` is the surface for one-off visual/interactive demos"),
      "the restored Card demo role is stated in place"
    )
    assert(
      p.contains("`Pop` is the delivery surface for retained files, reports, and images"),
      "the Pop delivery role is stated in place"
    )

  // ============================================================
  // 停教批（2026-11-21 作者令，作者 10:08「按你推荐」）：显示/TTS 面封存期间
  // 提示词不再教 `<voice>` 块。断言面 = **组装路径**（基座 `entry("Nebula")` +
  // 条件段），与上面「读的是加载路径上的那份提示词」同一口径——段常量
  // `PromptSections.voiceSection` 仍留在源码里（可逆恢复面），但它不再进组装结果。
  // ============================================================

  private def withIsolatedDataRoot[A](body: => A): A =
    val prevRoot = nebflow.shared.PathUtil.dataRoot
    val tempRoot = os.pwd / "target" / "test-voice-teaching-parked-isolation"
    try
      os.remove.all(tempRoot)
      os.makeDir.all(tempRoot)
      nebflow.shared.PathUtil.setDataRoot(tempRoot)
      body
    finally
      nebflow.shared.PathUtil.setDataRoot(prevRoot)
      os.remove.all(tempRoot)

  // ============================================================
  // Voice 分档批（作者裁定 2026-12-12）：说话人分档（作者 terse / 其他人 detailed）+
  // 问题类型分流 + 纯文本渠道适配。断言面仍是**组装路径**（`entry("Nebula")`）——
  // 分档文案单源在 `PromptCatalog.Shared.VoiceTierBlock`，由 BuiltinAgents 替换模板
  // 的 `{{voice_tiers}}` 占位装配进正文：所以这里既断言两档文案真的进了装配结果，
  // 也断言模板本体只留占位（否则"分档"就退化成模板里的一段散文）。
  // ============================================================

  test("分档 a) 作者 terse 档：100 字上限原样保留，且全节只出现一次（不被两档共用）"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("reads the **terse tier**"), "terse 档被点名")
    assert(v.contains("the body he reads is at most 100 characters"), "对作者本人的 100 字上限逐字保留")
    assert(v.contains("over that is a defect"), "超限仍是缺陷，不是偏好")
    assertEquals(
      v.sliding("at most 100 characters".length).count(_ == "at most 100 characters"),
      1,
      "100 字上限只能出现在 terse 档：detailed 档不得被它约束"
    )

  test("分档 a) 其他对话对象 detailed 档：200~500 字、允许完整分析，且明确无 100 字上限"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("reads the **detailed tier**"), "detailed 档被点名")
    assert(v.contains("external friend on WeChat or Feishu"), "外部好友是 detailed 档的具名对象")
    assert(v.contains("a user with no profile"), "无画像用户同档")
    assert(v.contains("no 100-character cap"), "detailed 档显式声明不受 100 字上限约束")
    assert(v.contains("200-500 characters"), "200~500 字的量级被写死")
    assert(v.contains("a full analysis is allowed"), "允许完整分析（外部反馈的问题形态）")
    assert(v.contains("conclusion first"), "detailed 档仍是结论先行")

  test("分档 a) 说话人判据写进提示词：作者画像 `kai` / 维度 `K4` 命中"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("`kai`"), "画像名进提示词")
    assert(v.contains("`K4`"), "维度 K4 进提示词")
    assert(v.contains("Settle the tier before you write"), "分档是写作前的第一步，不是事后裁剪")

  test("分档 b) 问题类型分流：解释/分析/教学型问题推导写全且写进 <report> 块；任务汇报维持 terse + 过程折叠"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("The question type sets the shape"), "问题类型分流句在位")
    assert(v.contains("teaching question"), "教学型问题被点名")
    assert(v.contains("written out IN FULL"), "推导过程写全")
    assert(v.contains("INSIDE the `<report>` block"), "推导写进 report 块内")
    assert(v.contains("the conclusion opens the block, the reasoning follows it"), "结论开头、过程随后")
    assert(v.contains("A task report (what landed, what is blocked, what comes next)"), "任务型汇报的形态被点名")
    assert(v.contains("keeps the terse shape with the process folded away"), "任务型汇报维持 terse + 过程折叠")

  test("分档 c) 纯文本渠道适配：微信/飞书禁用 GFM 表格与 mermaid 围栏，改短段落 + 编号列表"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Plain-text channels render neither GFM tables nor mermaid fences"), "渠道限制句在位")
    assert(v.contains("wall of `|` characters"), "表格退化成管道符乱码的理由在位")
    assert(v.contains("mermaid fence arrives as raw code"), "围栏退化成裸代码的理由在位")
    assert(v.contains("SHORT PARAGRAPHS"), "替代形态 = 短段落")
    assert(v.contains("NUMBERED LIST"), "替代形态 = 编号列表")
    assert(v.contains("The console keeps the rich forms"), "控制台不降级（分档只作用于渠道）")

  test("装配：两档文案来自 Shared 单源，BuiltinAgents 替换占位而不是模板内联"):
    val template = nebflow.prompts.PromptCatalog.Roles.NebulaPromptTemplate
    assert(template.contains("{{voice_tiers}}"), "模板留占位（分档不在模板里内联）")
    assert(!template.contains("reads the **detailed tier**"), "模板本体不含 detailed 档文案")
    val assembled = nebulaPrompt
    assert(!assembled.contains("{{voice_tiers}}"), "装配结果不得残留占位")
    assert(!assembled.contains("{{agent_display_name}}"), "显示名占位同样已渲染")
    assert(
      assembled.contains(nebflow.prompts.PromptCatalog.Shared.VoiceTierBlock.trim),
      "装配结果逐字携带 VoiceTierBlock（分档文案的真身）"
    )
    // 红线：report 块闸与「无块不回退发全文」不因分档而变。
    assert(assembled.contains("`<report>...</report>`"), "report 块闸的教条仍在")
    assert(
      assembled.contains("Zero blocks is allowed"),
      "零块允许（闸的语义）在分档改造后原样保留"
    )

  test("组装出的 Nebula 提示词不含 `<voice>` 教段（停教态）"):
    withIsolatedDataRoot {
      val joined = nebflow.agent.PromptSections.assembleSystemPrompt(
        nebulaPrompt,
        nebflow.agent.PromptSections.buildConditionalBlocks(
          nebflow.agent.PromptSections.PromptContext(isRootAgent = true, voiceEnabled = true)
        )
      )
      assert(!joined.contains("## Voice Output"), s"order-500 教段不得进组装结果：$joined")
      assert(!joined.contains("<voice></voice>"), "不得教 `<voice></voice>` 标签")
      assert(!joined.contains("played as audio, stripped from the display"), "教段判据句不得出现")
      // 反面：段文本本体保留（恢复语音功能时重新挂载的唯一改动点 = latch 翻回）。
      assert(
        nebflow.agent.PromptSections.voiceSection.contains("<voice></voice>"),
        "段文本本体保留 —— 停教只停挂载，不删文本"
      )
    }

end NebulaPromptOutputStyleSpec
