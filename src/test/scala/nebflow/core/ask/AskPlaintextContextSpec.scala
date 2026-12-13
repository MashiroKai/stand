package nebflow.core.ask

import cats.effect.IO
import cats.effect.unsafe.implicits.global

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/* ═══════════════════════════════════════════════════════════════════════════
 * Canvas ask 明文上下文档（2026-12-13，作者报障「canvas ask 会话有缺陷：会话反馈
 * 无法读取明文、需要自行调用 Read、误导会话」）。
 *
 * 根因两面（都在提示词/上下文块的措辞面，不在读取能力面）：
 *   ① 人格章写着「文件原文可随时用 Read 工具重读（…被问细节/原文引用时优先用它）」
 *      ⇒ 模型把「已注入的明文快照」当成不可信/不完整的副本，先调 Read 再说，
 *      用户侧表现 = 会话自称「需要读取文件明文 / 读不到明文」；
 *   ② 上下文块的范围标注不客观：截断只写「…（超预算截断）」（不说全文总长、
 *      不说其余仍可 Read），缺文件写「文件暂不可读——回答时如实说明无法读取原文」
 *      （直接命令模型宣告读不到，而 Read 往往读得到）。
 *
 * 本 spec 钉死修复后的四个面（正控 + 反控，任一被改回旧措辞即转红）：
 *   P1 真源读盘：小/中文件**完整**进上下文 + 明写「以上为目标文件全文…无截断」；
 *   P2 超预算：客观给「已附前 N 字符 / 全文共 M 字符 / 其余用 Read 取」，禁旧字样；
 *   P3 文件腿失败：说「本轮未附正文，可 Read 取」，**不得**命令模型宣告读不到；
 *   P4 PDF：身份行不是全文 ⇒ 不得错报「全文无截断」（范围由 PDF 补章承担）；
 *   P5 单路预算 32000（作者 2026-12-13 12:29 裁定）+ 总上下文上界不变式；
 *   P5b 实盘 20k 字符级文档在 32000 下完整注入；P5c 预算边界（=32000 不截断，
 *   +1 字符即客观标注未附起点）。
 * ═══════════════════════════════════════════════════════════════════════════ */

final class AskPlaintextContextSpec extends munit.FunSuite:

  /** 受控文件腿（三路里的文件路；图谱/记忆恒空 ⇒ 断言只落在明文面）。 */
  private final class FakeSources(file: Option[(String, Long, Long)]) extends AskContextSources:
    override def fileStat(absPath: String): IO[Option[(Long, Long)]] = IO.pure(file.map(f => (f._2, f._3)))
    override def fileText(absPath: String): IO[Option[(String, Long, Long)]] = IO.pure(file)
    override def graphNeighbors(absPath: String): IO[List[AskNeighbor]] = IO.pure(Nil)
    override def recallHits(query: String): IO[List[AskRecallHit]] = IO.pure(Nil)
    override def recallDbMtime: IO[Long] = IO.pure(0L)
    override def graphVersion: IO[String] = IO.pure("")

  private def blockFor(text: Option[String], fileName: String = "design.md"): String =
    val file = text.map(t => (t, 1L, t.getBytes(StandardCharsets.UTF_8).length.toLong))
    AskContextAssembler
      .assemble(new FakeSources(file), "/vault/design.md", fileName, 0L)
      .unsafeRunSync()
      .block

  private def promptFor(block: String, fileName: String = "design.md"): String =
    AskContextAssembler.promptFor(fileName, "/vault/design.md", block)

  // ── P1 完整注入（真源：AskLiveSources 直读盘上文件）────────────────────────

  test("P1 真源读盘：中文件明文完整进上下文，并明写「全文无截断」（不必再 Read 校验）") {
    val dir = Files.createTempDirectory("ask-plaintext")
    val doc = dir.resolve("design.md")
    val body =
      """---
        |type: design
        |status: draft
        |---
        |
        |# 分区设计
        |
        |第一节：明文必须直接可用（PLAINTEXT-SENTINEL-1）。
        |
        |第二节：结论与依据同源（PLAINTEXT-SENTINEL-2）。
        |""".stripMargin
    Files.write(doc, body.getBytes(StandardCharsets.UTF_8))
    val root = os.Path(dir)
    val live = AskLiveSources.make(None, root)
    val abs = doc.toAbsolutePath.toString
    val direct = live.fileText(abs).attempt.unsafeRunSync()
    assertEquals(
      direct.map(_.map(_._1)),
      Right(Some(body)),
      s"真源文件腿必须读回原文（路径 $abs，诊断 $direct）——返回 None 即「明文未注入」"
    )
    val ctx = AskContextAssembler
      .assemble(live, abs, "design.md", 0L)
      .unsafeRunSync()
    try
      assert(ctx.sources.contains("文件"), clue(ctx.sources))
      assert(ctx.block.contains("PLAINTEXT-SENTINEL-1"), ctx.block)
      assert(ctx.block.contains("PLAINTEXT-SENTINEL-2"), "全文两节都必须在上下文块里")
      assert(ctx.block.contains("以上为目标文件全文"), ctx.block)
      assert(ctx.block.contains("无截断"), "完整注入时必须客观说明没有截断（否则模型会怀疑快照不全）")
      assert(!ctx.block.contains("超预算截断"), "旧的无信息截断标记不得再出现")
      // 提示词与上下文块一致：明文已在手 ⇒ 不以 Read 为前置动作
      val prompt = AskContextAssembler.promptFor("design.md", doc.toAbsolutePath.toString, ctx.block)
      assert(prompt.contains(ctx.block), "上下文块必须原样进系统提示")
      assert(prompt.contains("它就是原文"), "人格章必须点明注入的明文即原文")
      assert(
        prompt.contains("不要为了确认「能不能读到」先去调 Read"),
        "必须明确禁止「先 Read 再答」的默认动作"
      )
      assert(
        !prompt.contains("文件原文可随时用 Read 工具重读"),
        "旧的「优先用 Read 重读」措辞是误导线，必须消失"
      )
      assert(
        prompt.indexOf("它就是原文") < prompt.indexOf(ctx.block),
        "上下文纪律必须在上下文块之前（模型先读纪律再读明文）"
      )
    finally
      Files.deleteIfExists(doc)
      try Files.deleteIfExists(dir)
      catch case _: java.io.IOException => () // Windows 上刚删完文件的目录偶发「非空」，临时目录不承重
  }

  // ── P2 超预算截断：客观范围 + 其余可取 ────────────────────────────────────

  test("P2 超预算：客观给「前 N 字符 / 全文共 M 字符 / 其余用 Read 取」，禁旧字样") {
    val total = AskBudgets.FileMaxChars + 4321
    val text = "甲" * AskBudgets.FileMaxChars + "乙" * 4321
    val block = blockFor(Some(text))
    assert(block.contains(s"本段为前 ${AskBudgets.FileMaxChars} 字符"), block.takeRight(300))
    assert(block.contains(s"全文共 $total 字符"), "截断时必须给出全文总长（模型据此判断缺多少）")
    assert(block.contains(s"第 ${AskBudgets.FileMaxChars + 1} 字符之后未附"), "必须点明未附范围从哪开始")
    assert(block.contains("用 Read 读取其余部分"), "必须说明其余部分拿得到")
    assert(block.contains("不要答「读不到文件」"), "截断 ≠ 读不到，必须当场排除这种误读")
    assert(!block.contains("无截断"), "截断时不得声称无截断")
    assert(!block.contains("超预算截断"), "旧标记不得再出现")
    assert(block.contains("甲" * 200), "已附文本必须仍是原文前段（不得换成省略号）")
    assert(!block.contains("乙"), "超出预算的尾部不附上（预算语义不变，只改说明）")
  }

  // ── P5 单路预算 = 32000（作者裁定 2026-12-13 12:29，产品参数变更硬钉）──────

  test("P5 单路预算 FileMaxChars = 32000（作者裁定值；改动须同看总上下文上界）") {
    assertEquals(AskBudgets.FileMaxChars, 32000, "作者 2026-12-13 12:29 裁定「调大到 32000 字符」")
    // 总上下文不变式：文件路 + 图谱路 + 记忆路的最坏上界（改动任一路都要重算）。
    val worst =
      AskBudgets.FileMaxChars + AskBudgets.NeighborMax * AskBudgets.NeighborSnippetMax +
        AskBudgets.RecallMax * AskBudgets.RecallExcerptMax
    assertEquals(worst, 38600, "最坏总上下文上界 = 32000 + 6×600 + 5×600")
  }

  test("P5b 实盘中大型文档（≈20,000 字符）在 32000 预算下**完整**注入，不再要求 Read 补读") {
    // 实盘口径：这台开发机上 ask 目标文档最大约 60 KB（中文 ≈ 20k 字符）——正是
    // 本次上调要覆盖的尺寸；16000 时代这类文档一律被截断。
    val marker = "PLAINTEXT-MID-MARK"
    val text = "甲" * 10000 + marker + "乙" * 9982
    assert(text.length > 16000, "该样例必须超过旧预算（否则测不到本次上调）")
    assert(text.length < 32000, "该样例必须落在新预算内")
    val block = blockFor(Some(text))
    assert(block.contains(marker), "中段内容必须在上下文块里（完整注入）")
    assert(block.contains(s"以上为目标文件全文，共 ${text.length} 字符"), block.takeRight(200))
    assert(block.contains("无截断"), "新预算内必须客观声明无截断")
  }

  test("P5c 32000 边界：恰好等于预算不截断；超出 1 字符即按客观范围标注") {
    val exact = "丁" * AskBudgets.FileMaxChars
    val exactBlock = blockFor(Some(exact))
    assert(exactBlock.contains(s"以上为目标文件全文，共 ${AskBudgets.FileMaxChars} 字符"), exactBlock.takeRight(200))
    assert(exactBlock.contains("无截断"), "恰好等于预算 ⇒ 仍是完整注入")
    val over = "丁" * AskBudgets.FileMaxChars + "戊"
    val overBlock = blockFor(Some(over))
    assert(
      overBlock.contains(s"本段为前 ${AskBudgets.FileMaxChars} 字符，全文共 ${AskBudgets.FileMaxChars + 1} 字符"),
      overBlock.takeRight(240)
    )
    assert(!overBlock.contains("无截断"), "超出 1 字符即不得声称无截断")
    assert(overBlock.contains(s"第 ${AskBudgets.FileMaxChars + 1} 字符之后未附"), "未附起点必须精确到字符")
  }

  // ── P3 文件腿失败：不命令模型宣告读不到 ───────────────────────────────────

  test("P3 文件腿失败：说明「本轮未附正文，可 Read 取」，不命令模型宣告读不到") {
    val block = blockFor(None)
    assert(block.contains("本轮未附文件正文"), block)
    assert(block.contains("可用 Read 工具"), "缺文件时把 Read 指成补救路径")
    assert(block.contains("Read 也取不到时才说读不到原文"), "只有 Read 也失败才允许声称读不到")
    assert(!block.contains("如实说明无法读取原文"), "旧文案直接命令模型宣告读不到，必须消失")
    val prompt = promptFor(block)
    assert(prompt.contains(block), "上下文块必须原样进系统提示")
  }

  // ── P4 PDF：身份行 ≠ 全文，不得错报「全文无截断」──────────────────────────

  test("P4 PDF：文件腿只有身份行 ⇒ 不标注「全文无截断」，改由 PDF 补章承担取文口径") {
    val identity = "（PDF 文档《report.pdf》——按懒解析契约不整篇载入；问答按页取用 PdfPage 工具，见 PDF 模式补章。）"
    val block = blockFor(Some(identity), "report.pdf")
    assert(block.contains(identity), block)
    assert(!block.contains("以上为目标文件全文"), "身份行不是全文，不能错报无截断")
    val prompt = promptFor(block, "report.pdf")
    assert(prompt.contains("PDF 模式"), "PDF 补章必须在场（取页唯一入口 = PdfPage）")
  }
