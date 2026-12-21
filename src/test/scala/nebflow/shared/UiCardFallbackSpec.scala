package nebflow.shared

import nebflow.social.outbound.OutboundText

final class UiCardFallbackSpec extends munit.FunSuite:

  test("flow-v and flow-h downgrade to ordered lists with title and cap"):
    val md =
      """Intro text
        |```uicard
        |{
        |  "type": "flow-v",
        |  "title": "消息流转",
        |  "steps": [
        |    {"t": "输入接收", "s": "WS / 渠道接入", "icon": "search"},
        |    {"t": "语义路由", "s": "模型生成 uicard", "icon": "cpu"},
        |    {"t": "客户端渲染", "icon": "code"}
        |  ],
        |  "cap": "结构化消息流转完成"
        |}
        |```
        |Outro text""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("**消息流转**"))
    assert(out.contains("1. **输入接收** — WS / 渠道接入"))
    assert(out.contains("2. **语义路由** — 模型生成 uicard"))
    assert(out.contains("3. **客户端渲染**"))
    assert(out.contains("> 结构化消息流转完成"))
    assert(!out.contains("```uicard"))
    assert(out.contains("Intro text") && out.contains("Outro text"))

  test("tree downgrades to 2-level indented list"):
    val md =
      """```uicard
        |{
        |  "type": "tree",
        |  "title": "会话矩阵",
        |  "root": {"t": "uicard 协议", "icon": "box"},
        |  "children": [
        |    {"t": "Ask 会话", "s": "uicard + Card"},
        |    {"t": "Bot 会话", "s": "uicard + Pop"},
        |    {"t": "临时会话", "s": "uicard + Pop"}
        |  ]
        |}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("- **uicard 协议**"))
    assert(out.contains("  - Ask 会话 — uicard + Card"))
    assert(out.contains("  - Bot 会话 — uicard + Pop"))
    assert(out.contains("  - 临时会话 — uicard + Pop"))

  test("compare downgrades to two-column markdown table"):
    val md =
      """```uicard
        |{
        |  "type": "compare",
        |  "title": "FPGA vs SoC",
        |  "left": {"t": "FPGA", "points": ["可编程逻辑", "超低确定性延迟"]},
        |  "right": {"t": "SoC", "points": ["通用算力强", "生态工具链完善"]},
        |  "cap": "按延迟与吞吐权衡选型"
        |}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("| FPGA | SoC |"))
    assert(out.contains("|---|---|"))
    assert(out.contains("| 可编程逻辑 | 通用算力强 |"))
    assert(out.contains("| 超低确定性延迟 | 生态工具链完善 |"))
    assert(out.contains("> 按延迟与吞吐权衡选型"))

  test("kv downgrades to Key/Value markdown table"):
    val md =
      """```uicard
        |{
        |  "type": "kv",
        |  "items": [
        |    {"k": "Spacing", "v": "8pt grid", "s": "s1..s4"},
        |    {"k": "Radius", "v": "16px / 12px"}
        |  ]
        |}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("| Key | Value |"))
    assert(out.contains("| Spacing | 8pt grid (s1..s4) |"))
    assert(out.contains("| Radius | 16px / 12px |"))

  test("chart (bar, values shorthand) downgrades to 类别/值 table with unit, title and cap"):
    val md =
      """```uicard
        |{
        |  "type": "chart",
        |  "kind": "bar",
        |  "title": "接口延迟",
        |  "labels": ["读", "写", "删"],
        |  "values": [120, 80, 45.5],
        |  "unit": "ms",
        |  "cap": "读路径最慢"
        |}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("**接口延迟**"))
    assert(out.contains("| 类别 | 值 |"))
    assert(out.contains("|---|---|"))
    assert(out.contains("| 读 | 120ms |"))
    assert(out.contains("| 写 | 80ms |"))
    assert(out.contains("| 删 | 45.5ms |"))
    assert(out.contains("> 读路径最慢"))
    assert(!out.contains("```uicard"))

  test("chart (line, multi-series) downgrades to category x series table with fallback series names"):
    val md =
      """```uicard
        |{
        |  "type": "chart",
        |  "kind": "line",
        |  "labels": ["周一", "周二", "周三"],
        |  "series": [
        |    {"label": "主会话", "values": [10, 22.25, -1.8]},
        |    {"values": [5, 0, 3.25]},
        |    {"label": "Ask", "values": [1000000, 1500000, -2000000]}
        |  ]
        |}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("| 类别 | 主会话 | 系列 2 | Ask |"))
    assert(out.contains("| 周一 | 10 | 5 | 1M |"))
    assert(out.contains("| 周二 | 22.25 | 0 | 1.5M |"))
    assert(out.contains("| 周三 | -1.8 | 3.25 | -2M |"))

  test(
    "chart hard rules: bad kind, bad lengths/numbers, both/neither forms, beyond degrade bounds preserve code block"
  ):
    // #5672: 9–20 labels / 4–6 series degrade to a readable table (see the
    // degrade-ladder test below); only beyond those bounds the code block stays.
    val overLabels =
      """```uicard
        |{"type":"chart","kind":"bar","labels":["1","2","3","4","5","6","7","8","9","10","11","12","13","14","15","16","17","18","19","20","21"],"values":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(overLabels), overLabels)

    val overSeries =
      """```uicard
        |{"type":"chart","kind":"line","labels":["a"],"series":[{"values":[1]},{"values":[2]},{"values":[3]},{"values":[4]},{"values":[5]},{"values":[6]},{"values":[7]}]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(overSeries), overSeries)

    val badKind =
      """```uicard
        |{"type":"chart","kind":"pie","labels":["a"],"values":[1]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(badKind), badKind)

    val lengthMismatch =
      """```uicard
        |{"type":"chart","kind":"bar","labels":["a","b"],"values":[1]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(lengthMismatch), lengthMismatch)

    val nonNumber =
      """```uicard
        |{"type":"chart","kind":"bar","labels":["a","b"],"values":[1,"2"]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(nonNumber), nonNumber)

    val bothForms =
      """```uicard
        |{"type":"chart","kind":"bar","labels":["a"],"values":[1],"series":[{"values":[1]}]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(bothForms), bothForms)

    val neitherForm =
      """```uicard
        |{"type":"chart","kind":"bar","labels":["a"]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(neitherForm), neitherForm)

  // ── Flow auto-vertical (2026-12-21 author order) + ladder narrowing ───
  // Production regression: the 2026-12-21 01:50 PsCube weekly-digest reply sent
  // a 7-day flow-h with a trailing empty placeholder step; the whole block
  // stayed a raw code block. Flow left the degrade ladder: 7–15 steps are a
  // supported card (auto-vertical on web) → the text form is the plain ordered
  // list with no degrade note; only >15 steps preserves the code block.

  test("7-step flow with trailing empty placeholder downgrades to the plain list (no degrade note)"):
    val md =
      """```uicard
        |{"type":"flow-h","title":"这一周的主线","steps":[{"t":"12-14 剂量优化四项","s":"找误差大头","icon":"search"},{"t":"12-15 修链·重导账本","s":"参考链定基准","icon":"shield"},{"t":"12-16 按硬件事实重跑","s":"参考链 v2","icon":"chip"},{"t":"12-17 归因·参数·几何","s":"盲区/衰减长度/条几何","icon":"cpu"},{"t":"12-18 源谱修复·转向","s":"n/γ 判别为主矛盾","icon":"database"},{"t":"12-19 工程样机选型","s":"28×28 领先","icon":"box"},{"t":"12-20 选型闭合收口","s":"nz17_m17 定工作几何","icon":"check"},{"t":"","s":"","icon":""}]}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(!out.contains("```uicard"), "no longer preserved as raw code block")
    assert(out.contains("1. **12-14 剂量优化四项** — 找误差大头"))
    assert(out.contains("7. **12-20 选型闭合收口**"))
    assert(!out.contains("卡片降级显示"), "7–15 steps are supported, not a degrade case")

  test("degrade ladder: entry noise tolerated (scalar steps, untitled promotion, empty items dropped)"):
    val scalarSteps =
      """```uicard
        |{"type":"flow-h","steps":["甲","乙",{"t":"","s":"只有正文"},{}]}
        |```""".stripMargin
    val out = UiCardFallback.downgrade(scalarSteps)
    assert(out.contains("1. **甲**"))
    assert(out.contains("2. **乙**"))
    assert(out.contains("3. **只有正文**"))

    val kvHalfEmpty =
      """```uicard
        |{"type":"kv","items":[{"k":"a","v":"1"},{"k":"","v":"ghost"},{"k":"b","v":""}]}
        |```""".stripMargin
    val kvOut = UiCardFallback.downgrade(kvHalfEmpty)
    assert(kvOut.contains("| a | 1 |"))
    assert(!kvOut.contains("ghost"))
    assert(!kvOut.contains("| b |"))

  test("flow boundaries: 15 steps list plainly, 16 preserves code block; compare 12/13; chart 9/21 labels"):
    val steps15 = (1 to 15).map(i => s"""{"t":"s$i"}""").mkString(",")
    val flow15 =
      s"""```uicard
         |{"type":"flow-h","steps":[$steps15]}
         |```""".stripMargin
    val flow15Out = UiCardFallback.downgrade(flow15)
    assert(flow15Out.contains("15. **s15**"))
    assert(!flow15Out.contains("卡片降级显示"), "15 steps are inside the card cap, not a degrade case")

    val steps16 = (1 to 16).map(i => s"""{"t":"s$i"}""").mkString(",")
    val flow16 =
      s"""```uicard
         |{"type":"flow-h","steps":[$steps16]}
         |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(flow16), flow16)

    val pts12 = (1 to 12).map(i => s""""p$i"""").mkString(",")
    val cmp12 =
      s"""```uicard
         |{"type":"compare","left":{"t":"L","points":[$pts12]},"right":{"t":"R","points":[$pts12]}}
         |```""".stripMargin
    val cmp12Out = UiCardFallback.downgrade(cmp12)
    assert(cmp12Out.contains("卡片降级显示：对比每列 12 点 > 4 点上限，已改为表格"))

    val pts13 = (1 to 13).map(i => s""""p$i"""").mkString(",")
    val cmp13 =
      s"""```uicard
         |{"type":"compare","left":{"t":"L","points":[$pts13]},"right":{"t":"R","points":[$pts13]}}
         |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(cmp13), cmp13)

    val chart9 =
      """```uicard
        |{"type":"chart","kind":"bar","labels":["1","2","3","4","5","6","7","8","9"],"values":[1,2,3,4,5,6,7,8,9]}
        |```""".stripMargin
    val chart9Out = UiCardFallback.downgrade(chart9)
    assert(chart9Out.contains("| 类别 | 值 |"))
    assert(chart9Out.contains("卡片降级显示：类目 9 个 > 8 个上限，已改为表格"))

  test("hard rules: unknown type, >2 tree levels, invalid JSON preserve code block"):
    val deepTree =
      """```uicard
        |{"type":"tree","root":{"t":"r"},"children":[{"t":"c1","children":[{"t":"grand"}]}]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(deepTree), deepTree)

    val unknownType =
      """```uicard
        |{"type":"timeline","items":[]}
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(unknownType), unknownType)

    val invalidJson =
      """```uicard
        |{not valid json
        |```""".stripMargin
    assertEquals(UiCardFallback.downgrade(invalidJson), invalidJson)

  test("OutboundText.toPlain downgrades uicard before stripping markdown"):
    val md =
      """```uicard
        |{"type":"flow-h","title":"引牌生命周期","steps":[{"t":"生成"},{"t":"引用"},{"t":"归档"}]}
        |```""".stripMargin
    val plain = OutboundText.toPlain(md)
    assert(!plain.contains("```uicard"))
    assert(plain.contains("引牌生命周期"))
    assert(plain.contains("生成"))
    assert(plain.contains("归档"))

  test(
    "link layer downgrade: inline bare URL -> [title](url), standalone URL -> title + link line, Sources -> markdown list"
  ):
    val md =
      """刚看了 https://xiaohu.ai/article/chatgpt-intelligent-ui 这篇文章。
        |
        |https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt
        |
        |Sources:
        |https://xiaohu.ai/article/chatgpt-intelligent-ui
        |https://www.openui.com/blog/how-chatgpt-intelligent-ui-works""".stripMargin
    val out = UiCardFallback.downgrade(md)
    assert(out.contains("[xiaohu.ai](https://xiaohu.ai/article/chatgpt-intelligent-ui)"))
    assert(out.contains("**help.openai.com**\nhttps://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt"))
    assert(out.contains("- [xiaohu.ai](https://xiaohu.ai/article/chatgpt-intelligent-ui)"))
    assert(out.contains("- [openui.com](https://www.openui.com/blog/how-chatgpt-intelligent-ui-works)"))

  test("link layer downgrade with known titles preserves code blocks and existing markdown links"):
    val md =
      """参见 [官方FAQ](https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt) 与 https://xiaohu.ai/article/chatgpt-intelligent-ui
        |```
        |https://raw-in-code.example.com/keep-literal
        |```""".stripMargin
    val out = UiCardFallback.downgradeLinks(
      md,
      Map("https://xiaohu.ai/article/chatgpt-intelligent-ui" -> "ChatGPT Intelligent UI 技术拆解")
    )
    assert(out.contains("[官方FAQ](https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt)"))
    assert(out.contains("[ChatGPT Intelligent UI 技术拆解](https://xiaohu.ai/article/chatgpt-intelligent-ui)"))
    assert(out.contains("https://raw-in-code.example.com/keep-literal"))
