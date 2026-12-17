package nebflow.core.entity

import munit.FunSuite

/**
 * 输出风格约束（output-style 批，作者令 2026-11-05 08:56「很好，把这些对你输出的要求，
 * 写进提示词里。」）：根 Nebula 提示词 `## Voice` 节的防回退锚。
 *
 * **2026-12-12 作者补充裁定（覆盖本批初版的一档文案）**：
 *  - 撤销 100 字硬上限 —— 不做任何长度上限、也不设数字区间，长度跟着问题需要走；
 *  - 删除说话人身份分档（不再有 terse/detailed 两档、不再有 `{{voice_tiers}}` 装配层）；
 *  - 提示词改动范围内**零作者个人信息**（不出现名字、画像库路径、「the author」式指称）。
 * 本 spec 的断言同步翻转为上面三条的机械形态，并保留未被裁定的既有钉子（Card/Pop 指针、
 * 停教态、缩进撤回）。retire-report-block PR B 起 `<report>` 块纪律已退役（块内/块外
 * 之别不再存在），原「report 红线」翻转为「不再教 report 块 + 可视化建议行」。
 *
 * 断言面 = `entry("Nebula")` 公开读路（与 [[NebulaPromptOutputStyleGateRetiredSpec]] /
 * [[SleepPollStartupRuleSpec]] 同一单点）——不是读源文件文本：断言必须证明**加载路径上
 * 的那份提示词**真的带着这些句子，否则「写进提示词」只是改了一个文件。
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

  // ============================================================
  // 2026-12-12 补充裁定：无长度上限
  // ============================================================

  test("无长度上限：不设任何字数上限/区间，长度跟着问题走，且注明取代了 2026-11-05 的 100 字上限"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("No hard length caps"), "无硬上限是明写的判据，不是含糊措辞")
    assert(v.contains("length follows the question"), "长度由问题决定")
    assert(
      v.contains("author ruling 2026-12-12, superseding the 2026-11-05 100-character cap"),
      "取代关系逐字在位（裁定编号 + 被取代的那条上限）"
    )
    // 反向：旧的固定上限表述不得残留
    assert(!v.contains("at most 100 characters"), "旧的 100 字硬上限整句已移除")
    assert(!v.contains("over that is a defect"), "旧上限的配套判据一并移除")
    assert(!v.contains("200-500 characters"), "不设数字区间（区间也是上限）")

  test("目标是一件事：让人读得懂 —— 友好措辞在位，不求简短也不求长篇"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("a human reader's ease of understanding"), "唯一优化目标被点名")
    assert(v.contains("Optimize for one thing only"), "单目标句式在位")
    assert(v.contains("absent a profile, default to plain, friendly direct Chinese"), "无画像时中性友好默认（不偏简洁）")
    assert(!v.contains("default to concise direct Chinese"), "旧的「默认简洁」倾向已改掉")

  // ============================================================
  // 2026-12-12 补充裁定：按问题类型分流
  // ============================================================

  test("分析/解释/教学型问题：推导就是交付物，写全且直接写进回复"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Conclusion first"), "结论先行仍在")
    assert(v.contains("the reasoning IS the deliverable"), "推导即交付物")
    assert(v.contains("For explain/analyze/teach questions"), "问题类型被点名")
    assert(v.contains("为什么") && v.contains("帮我分析") && v.contains("怎么做"), "三个中文判据样例在位")
    assert(v.contains("write the full derivation in your reply"), "推导写进回复（PR B：块机制退役，原文直通）")
    assert(!v.contains("<report>"), "不再教 report 块")
    assert(v.contains("premises, trade-offs, and why the rejected options were rejected"), "推导要含前提/权衡/否决理由")
    assert(v.contains("Never amputate the reasoning to look brief"), "反「砍过程求短」")
    assert(v.contains("never pad to look thorough"), "反「凑篇幅求全」")
    // 旧的「无差别砍过程」表述必须消失（按问题类型分流取代它）
    assert(
      !v.contains("anything the user did not ask to be walked through is left out entirely"),
      "无差别的砍过程表述已删除"
    )

  test("任务/状态汇报：天生精简是优先级，不是长度上限"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Task/status reports stay lean by nature"), "任务汇报的精简体被保留")
    assert(v.contains("facts and decisions only"), "只讲事实与决策")
    assert(v.contains("the most important at the top"), "最重要在最上")
    assert(v.contains("That is prioritization, not a length cap"), "明确「是优先级不是上限」")

  // ============================================================
  // 2026-12-12 补充裁定：纯文本渠道适配
  // ============================================================

  test("纯文本渠道：微信/飞书禁用 GFM 表格、mermaid 围栏与 HTML；改短段落 + 编号列表；控制台不降级"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Plain-text channels (WeChat / Feishu)"), "渠道被点名")
    assert(v.contains("no GFM tables, no mermaid fences, no HTML"), "三类禁用形态都在")
    assert(v.contains("pipe-character garbage on a chat bubble"), "退化成乱码的理由在位")
    assert(v.contains("Short paragraphs and numbered lists carry structure instead"), "替代形态 = 短段落 + 编号列表")
    assert(v.contains("Console/desktop surfaces keep mermaid / GFM / Pop as-is"), "控制台不降级")

  test("结构服务扫读，不是仪式；强调只加粗，颜色仅真升级"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Structure serves scanning, not ritual"), "结构判据是中性的（扫读 vs 理解）")
    assert(v.contains("flowing short paragraphs when the reader needs understanding"), "理解型问题用连贯短段落")
    assert(v.contains("Emphasis is **bold** on the keyword that carries the point"), "默认加粗")
    assert(v.contains("colour only for a real escalation"), "颜色仅真升级")
    assert(!v.toLowerCase.contains("must use colour"), "不存在「必须用颜色」的措辞")

  test("可视化是建议不是门：uicard / Card / mermaid / GFM 表格 / Pop 行在位，过程折叠 /details 行退役"):
    val v = voiceSection(nebulaPrompt)
    assert(v.contains("Visualization is advice, not a gate"), "可视化建议行在位")
    assert(v.contains("uicard") && v.contains("Card") && v.contains("mermaid"), "可视化形态被点名")
    assert(v.contains("GFM tables") && v.contains("Pop"), "表格与文件交付形态被点名")
    assert(
      v.contains("Adjust length and tone to the user's communication-style answers in `~/" + ".stand/User.md`"),
      "User.md 调整句保留"
    )
    assert(!v.contains("<details>"), "过程折叠 <details> 行退役")
    assert(!v.contains("wrap everything"), "「全部裹进 report 块」bullet 退役")

  // ============================================================
  // 2026-12-12 补充裁定：零作者个人信息 + 无说话人分档残留
  // ============================================================

  test("零作者个人信息：Voice 节不出现名字 / 画像库 / 第三人称指称"):
    val v = voiceSection(nebulaPrompt)
    val forbidden = List("Kai", "kai", "K4", "作者", "画像")
    forbidden.foreach(p => assert(!v.contains(p), s"Voice 节不得出现个人信息（found '$p'）"))
    // 第三人称指称（the author 的裁定编号除外）：he / him / his 一律不出现
    val pronouns = List("\\bhe\\b", "\\bhim\\b", "\\bhis\\b").map(_.r)
    pronouns.foreach(p => assert(!p.findFirstIn(v).isDefined, s"不得用第三人称指称读者（found '${p.regex}'）"))
    assert(v.contains("(author ruling 2026-12-12"), "「author ruling …」是裁定编号，不是人称指称")

  test("无说话人分档残留：不再有 terse/detailed 两档、不再有 {{voice_tiers}} 装配层"):
    val v = voiceSection(nebulaPrompt)
    assert(!v.toLowerCase.contains("terse tier"), "旧 terse 档措辞已删")
    assert(!v.toLowerCase.contains("detailed tier"), "旧 detailed 档措辞已删")
    assert(!v.contains("Settle the tier before you write"), "旧分档判据句已删")
    val template = nebflow.prompts.PromptCatalog.Roles.NebulaPromptTemplate
    assert(!template.contains("{{voice_tiers}}"), "模板不再有分档占位（分档层已回撤）")
    assert(nebulaPrompt.contains("## Voice"), "Voice 节本身仍在")
    assert(!nebulaPrompt.contains("{{agent_display_name}}"), "显示名占位仍按原装配面渲染")

  // ============================================================
  // 保留的既有钉子：缩进撤回 / Card 指针 / report 块退役
  // ============================================================

  test("缩进：层级缩进规则已撤回（撤回批 2026-11-05 16:43 作者令「你发的消息不加缩进功能」）"):
    val v = voiceSection(nebulaPrompt)
    val retired = List(
      "Indentation carries hierarchy",
      "Indent by nesting",
      "Depth cap: two levels",
      "never flush-left",
      "spends none of the 100-character budget",
      "a third level means this should have been a second message"
    )
    retired.foreach(phrase => assert(!v.contains(phrase), s"the retired indent rule fragment is gone ('$phrase')"))
    List("never indent", "no indentation", "do not indent", "不要缩进", "禁止缩进").foreach(phrase =>
      assert(!v.toLowerCase.contains(phrase.toLowerCase), s"no reverse rule may replace it ('$phrase')")
    )

  test("report 块退役红线：根提示词零 report 块教条，零块/全文回退面已删"):
    val p = nebulaPrompt
    assert(!p.contains("<report>"), "块闸教条已删")
    assert(!p.contains("Zero blocks is allowed"), "零块语义随块机制一并退役")
    assert(!p.contains("ONLY content wrapped in"), "「只有块内可见」的纪律文本不存在")
    assert(p.contains("Visualization is advice, not a gate"), "替代的 Voice 行在位")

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
