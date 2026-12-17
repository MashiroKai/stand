package nebflow.social

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.social.outbound.{MermaidDiagram, MermaidRender, RichFeishuAdapter, RichRenderer}

import java.nio.file.Files

/**
 * 飞书腿 mermaid 渲染批（作者令 2026-12-12）的机械判据。
 *
 * 三层面，逐层可红：
 *
 *  1. **拆解**（[[MermaidDiagram]]，纯函数）：单/多围栏切分、非 mermaid 代码块零改动、
 *     未闭合围栏按原文留在正文里、回拼逐字保真。
 *  2. **渲染**（[[MermaidRender]]，exchange 缝）：200 + PNG magic 才落盘；超时 / 非 200 /
 *     非 PNG 内容一律 `Left` 且**不落盘**；URL 用 URL-safe base64。
 *  3. **接线**（[[FeishuBridgePlugin]] 出站文字腿）：图**真的发出去**才从正文摘掉围栏；
 *     渲染失败 / 上传被拒 ⇒ 围栏原文逐字留在正文里（降级 = 现状裸文本），且整条
 *     回复照常出网——绝不吞消息、绝不抛异常打断发送。
 *
 * 🔴 零网络、零凭据：渲染缝与 rich adapter 的四个出站缝全部是假的，凭据是钉死的假值。
 */
class FeishuMermaidSpec extends FunSuite:

  // ───────────────────────────── fixtures ─────────────────────────────

  private val PngMagic: Array[Byte] =
    Array[Byte](0x89.toByte, 'P'.toByte, 'N'.toByte, 'G'.toByte, 0x0d, 0x0a, 0x1a, 0x0a)

  /** 一份"像样"的 PNG 字节（真 magic + 填充）：判据只读 magic 与大小。 */
  private def pngBytes(size: Int = 512): Array[Byte] =
    PngMagic ++ Array.fill[Byte](size - PngMagic.length)(0x42)

  private def writePng(dir: os.Path, name: String): os.Path =
    Files.createDirectories(dir.toNIO)
    val p = dir / name
    Files.write(p.toNIO, pngBytes())
    p

  private val OneBlock: String =
    """结论先行。
      |```mermaid
      |graph TD
      |  A[开始] --> B{判断}
      |  B -->|是| C[发送]
      |```
      |后面的说明文字。
      |""".stripMargin

  // ─────────────────────── 1. 拆解（纯函数） ───────────────────────

  test("单个 mermaid 围栏被切出来：正文两段 + 一块图，围栏原文完整保留") {
    val diagrams = MermaidDiagram.diagrams(MermaidDiagram.split(OneBlock))
    assertEquals(diagrams.size, 1)
    assert(diagrams.head._2.source.contains("A[开始] --> B{判断}"), "围栏内的源码（含中文标签）逐字可取")
    assert(diagrams.head._2.fence.startsWith("```mermaid"))
    assert(diagrams.head._2.fence.trim.endsWith("```"), "围栏原文含收尾围栏")
  }

  test("零消费回拼 == 原文（一个字都不丢）") {
    assertEquals(MermaidDiagram.textWith(MermaidDiagram.split(OneBlock), Set.empty), OneBlock)
  }

  test("多块：按原文顺序切出，序号从 0 起，回拼仍逐字等于原文") {
    val text =
      "开头\n```mermaid\ngraph TD\n A-->B\n```\n中间\n```mermaid\nsequenceDiagram\n X->>Y: hi\n```\n结尾\n"
    val parts = MermaidDiagram.split(text)
    val ds = MermaidDiagram.diagrams(parts)
    assertEquals(ds.map(_._1), List(0, 1))
    assert(ds(0)._2.source.contains("A-->B"))
    assert(ds(1)._2.source.contains("X->>Y"))
    assertEquals(MermaidDiagram.textWith(parts, Set.empty), text)
  }

  test("非 mermaid 代码块不受影响：不切、不上图、内容逐字保留") {
    val text = "说明\n```scala\nval x = 1\n```\n收尾\n"
    val parts = MermaidDiagram.split(text)
    assertEquals(MermaidDiagram.diagrams(parts), Nil)
    assertEquals(MermaidDiagram.textWith(parts, Set.empty), text)
  }

  test("未闭合的围栏按原文留在正文里（流式中间态不得被吃掉）") {
    val text = "开头\n```mermaid\ngraph TD\n A-->B\n"
    val parts = MermaidDiagram.split(text)
    assertEquals(MermaidDiagram.diagrams(parts), Nil)
    assertEquals(MermaidDiagram.textWith(parts, Set.empty), text)
  }

  test("只摘掉已送达那几块：未送达块的围栏原文仍在正文里") {
    val text = "A\n```mermaid\none\n```\nB\n```mermaid\ntwo\n```\nC\n"
    val afterFirstOnly = MermaidDiagram.textWith(MermaidDiagram.split(text), Set(0))
    assert(!afterFirstOnly.contains("one"), "已送达的块从正文摘掉")
    assert(afterFirstOnly.contains("two"), "未送达的块围栏原文保留")
    assert(afterFirstOnly.contains("A") && afterFirstOnly.contains("B") && afterFirstOnly.contains("C"))
  }

  // ─────────────────────── 2. 渲染（exchange 缝） ───────────────────────

  private def renderInto(dir: os.Path, exchange: MermaidRender.Exchange, timeoutMs: Long = 2000L) =
    MermaidRender.renderer("https://mermaid.ink.example", exchange, () => dir, timeoutMs)

  test("200 + PNG magic ⇒ 落盘并返回路径；URL 用 URL-safe base64 且要 PNG") {
    val dir = os.temp.dir(prefix = "nb-mermaid-ok-")
    val urls = scala.collection.mutable.ListBuffer.empty[String]
    val render = renderInto(
      dir,
      url =>
        IO {
          urls += url
          Right((200, pngBytes()))
        }
    )
    val out = render("graph TD\n A-->B").unsafeRunSync()
    val p = out.getOrElse(fail(s"expected a rendered PNG, got $out"))
    assert(Files.exists(p.toNIO), "产物落盘")
    assertEquals(Files.readAllBytes(p.toNIO).take(4).toList, PngMagic.take(4).toList, "内容是 PNG")
    assertEquals(urls.size, 1)
    assert(urls.head.startsWith("https://mermaid.ink.example/img/"), "端点正确")
    assert(urls.head.endsWith("?type=png"), "要 PNG 而不是 mermaid.ink 默认的 JPEG")
    val encoded = urls.head.stripPrefix("https://mermaid.ink.example/img/").stripSuffix("?type=png")
    assert(!encoded.contains('/'), "URL-safe：'/' 必须已替换，否则会被当路径分隔符")
    assert(!encoded.contains('+') && !encoded.contains('='), "URL-safe：无 '+' 无 '=' 填充")
  }

  test("HTTP 非 200 ⇒ Left，且不落盘") {
    val dir = os.temp.dir(prefix = "nb-mermaid-404-")
    val out = renderInto(dir, _ => IO.pure(Right((404, Array.emptyByteArray))))("graph TD").unsafeRunSync()
    assert(out.isLeft, s"404 must degrade, got $out")
    assert(out.left.exists(_.contains("404")), s"reason names the status: $out")
    assert(os.list(dir).isEmpty, "非 200 不留产物")
  }

  test("200 但不是 PNG（错误页 / JPEG）⇒ Left，且不落盘") {
    val dir = os.temp.dir(prefix = "nb-mermaid-notpng-")
    val notPng = ("<html>error</html>" * 20).getBytes("UTF-8")
    val out = renderInto(dir, _ => IO.pure(Right((200, notPng))))("graph TD").unsafeRunSync()
    assert(out.isLeft, s"non-PNG body must degrade, got $out")
    assert(os.list(dir).isEmpty, "非 PNG 不留产物")
  }

  test("渲染超时 ⇒ Left（有界，不抛、不挂）") {
    val dir = os.temp.dir(prefix = "nb-mermaid-timeout-")
    val started = System.currentTimeMillis()
    val out = renderInto(dir, _ => IO.never, timeoutMs = 300L)("graph TD").unsafeRunSync()
    val elapsed = System.currentTimeMillis() - started
    assert(out.isLeft, s"timeout must degrade, got $out")
    assert(elapsed < 5000L, s"bounded by the timeout budget (took ${elapsed}ms)")
  }

  test("交换层抛异常 ⇒ Left（异常类别进原因，不外抛）") {
    val dir = os.temp.dir(prefix = "nb-mermaid-raise-")
    val out = renderInto(dir, _ => IO.raiseError(new java.io.IOException("boom")))("graph TD").unsafeRunSync()
    assert(out.isLeft, s"raise must degrade, got $out")
  }

  test("空源码 ⇒ Left，零请求") {
    val dir = os.temp.dir(prefix = "nb-mermaid-empty-")
    val calls = Ref.unsafe[IO, Int](0)
    val render = renderInto(dir, _ => calls.update(_ + 1).as(Right((200, pngBytes()))))
    assertEquals(render("   ").unsafeRunSync().isLeft, true)
    assertEquals(calls.get.unsafeRunSync(), 0, "空源码不发请求")
  }

  // ─────────────────────── 3. 接线（出站文字腿） ───────────────────────

  /** 一条桥的可观测面：出站文字、图片消息、降级文字、render 缝收到的源码。 */
  private final class Bridge(
    val dir: os.Path,
    val wire: Ref[IO, List[String]],
    val images: Ref[IO, List[String]],
    val degrade: Ref[IO, List[String]],
    val rendered: Ref[IO, List[String]],
    val plugin: FeishuBridgePlugin,
    val chatId: String
  ):

    def reply(text: String): Unit =
      (plugin.routesRef.set(Map(chatId -> "s1")) *> plugin.reply("s1", text)).unsafeRunSync()

  private def bridge(render: String => Either[String, os.Path], uploadOk: Boolean = true): Bridge =
    val dir = os.temp.dir(prefix = "nb-feishu-mermaid-art-")
    val wire = Ref.unsafe[IO, List[String]](Nil)
    val images = Ref.unsafe[IO, List[String]](Nil)
    val degrade = Ref.unsafe[IO, List[String]](Nil)
    val rendered = Ref.unsafe[IO, List[String]](Nil)
    val adapter = new RichFeishuAdapter(
      uploadImageFn = _ =>
        IO.pure(
          if uploadOk then RichFeishuAdapter.UploadResult(true, "img_key", 0, "image uploaded")
          else RichFeishuAdapter.UploadResult(false, "", 400, "image upload rejected")
        ),
      uploadFileFn = (_, _) => IO.pure(RichFeishuAdapter.UploadResult(true, "file_key", 0, "file uploaded")),
      sendMsgFn = (msgType, content) =>
        images.update(_ :+ s"$msgType:$content").as(RichFeishuAdapter.SendResult(true, Some("om_1"), 0, "ok")),
      sendTextFn = t => degrade.update(_ :+ t).as(RichFeishuAdapter.SendResult(true, Some("om_2"), 0, "ok")),
      renderer = RichRenderer.Unavailable,
      renderOutputDir = () => dir
    )
    val plugin = new FeishuBridgePlugin(
      os.temp.dir(prefix = "nb-feishu-mermaid-root-"),
      send = (_, _, _, _, text) =>
        wire.update(_ :+ text).as(FeishuChannel.SendResult(true, Some("om_text"), 0, "ok", "", "chat_id")),
      pinnedCreds = Some(FeishuCredentials.Credential("cli_app", "sec", "spec")),
      readBinding = _ => Right(InstanceRoleStore.DeviceBinding("spec-device", None)),
      buildRichAdapter = (_, _, _) => adapter,
      renderMermaid = source => rendered.update(_ :+ source).as(render(source))
    )
    new Bridge(dir, wire, images, degrade, rendered, plugin, "oc_chat")

  test("接线：单块 mermaid 渲成图发出，正文完整、围栏被摘掉") {
    val b = bridge(_ => Right(writePng(os.temp.dir(prefix = "nb-mm-ok-"), "one.png")))
    b.reply(OneBlock)
    val imgs = b.images.get.unsafeRunSync()
    assertEquals(imgs.size, 1, "一张图发出")
    assert(imgs.head.startsWith("image:"), "走 im/v1 messages 的 image 消息")
    assert(imgs.head.contains("img_key"), "content 是该 image_key")
    val sent = b.wire.get.unsafeRunSync()
    assertEquals(sent.size, 1, "文字腿照常出网一条")
    assert(sent.head.contains("结论先行") && sent.head.contains("后面的说明文字"), s"正文两段都在: ${sent.head}")
    assert(!sent.head.contains("graph TD"), s"围栏已被摘掉: ${sent.head}")
    assertEquals(b.rendered.get.unsafeRunSync().size, 1)
    assertEquals(b.degrade.get.unsafeRunSync(), Nil, "成功路径零降级噪音")
  }

  test("接线：渲染失败 ⇒ 不吞消息、围栏原文留在正文、零图片零异常") {
    val b = bridge(_ => Left("mermaid render HTTP 503"))
    b.reply(OneBlock)
    assertEquals(b.images.get.unsafeRunSync(), Nil, "渲染失败 ⇒ 不发图")
    val sent = b.wire.get.unsafeRunSync()
    assertEquals(sent.size, 1, "回复照常出网（绝不吞消息）")
    assert(sent.head.contains("graph TD"), s"围栏原文降级留在正文: ${sent.head}")
    assert(sent.head.contains("结论先行") && sent.head.contains("后面的说明文字"), "正文其它部分不丢")
    assertEquals(b.rendered.get.unsafeRunSync().size, 1)
  }

  test("接线：上传被拒 ⇒ 围栏原文留在正文（图未送达就不能摘）") {
    val b = bridge(_ => Right(writePng(os.temp.dir(prefix = "nb-mm-up-"), "one.png")), uploadOk = false)
    b.reply(OneBlock)
    assertEquals(b.images.get.unsafeRunSync(), Nil, "上传被拒 ⇒ 没有 image 消息")
    val sent = b.wire.get.unsafeRunSync()
    assertEquals(sent.size, 1, "文字照常出网")
    assert(sent.head.contains("graph TD"), s"围栏原文保留: ${sent.head}")
    assert(b.degrade.get.unsafeRunSync().nonEmpty, "上传失败仍有可见降级说明（既有 rich 腿行为）")
  }

  test("接线：同一段源码出现两次只渲一次，两处围栏都摘掉") {
    val b = bridge(_ => Right(writePng(os.temp.dir(prefix = "nb-mm-dup-"), "dup.png")))
    b.reply("A\n```mermaid\ngraph TD\n X-->Y\n```\nB\n```mermaid\ngraph TD\n X-->Y\n```\nC\n")
    assertEquals(b.rendered.get.unsafeRunSync().size, 1, "同源复用一次渲染")
    assertEquals(b.images.get.unsafeRunSync().size, 1, "一张图")
    val sent = b.wire.get.unsafeRunSync().head
    assert(!sent.contains("X-->Y"), s"两处围栏都摘掉: $sent")
    assert(sent.contains("A") && sent.contains("B") && sent.contains("C"))
  }

  test("接线：非 mermaid 代码块完全不经渲染腿，正文照旧出网") {
    val b = bridge(_ => Right(writePng(os.temp.dir(prefix = "nb-mm-scala-"), "x.png")))
    b.reply("说明\n```scala\nval x = 1\n```\n收尾\n")
    assertEquals(b.rendered.get.unsafeRunSync(), Nil, "非 mermaid 围栏不进渲染腿")
    assertEquals(b.images.get.unsafeRunSync(), Nil)
    val sent = b.wire.get.unsafeRunSync()
    assertEquals(sent.size, 1)
    assert(sent.head.contains("val x = 1"), s"代码内容不丢: ${sent.head}")
  }

  test("接线：只有围栏、没有正文 ⇒ 文字腿熄灭（图已出网，不是吞消息）") {
    val b = bridge(_ => Right(writePng(os.temp.dir(prefix = "nb-mm-only-"), "only.png")))
    b.reply("```mermaid\ngraph TD\n A-->B\n```\n")
    assertEquals(b.images.get.unsafeRunSync().size, 1)
    assertEquals(b.wire.get.unsafeRunSync(), Nil, "正文被图整条取代 ⇒ 不发空文字消息")
  }

  test("接线：超过每条上限的图块按裸文本出网（内容不丢）") {
    val b = bridge(src => Right(writePng(os.temp.dir(prefix = "nb-mm-cap-"), s"c${src.hashCode.abs}.png")))
    val blocks = (1 to 6).map(i => s"```mermaid\ngraph TD\n N$i-->M$i\n```\n").mkString("头\n", "", "尾\n")
    b.reply(blocks)
    assertEquals(b.rendered.get.unsafeRunSync().size, FeishuBridgePlugin.MermaidBlocksPerMessage, "渲染调用被上限截住")
    assertEquals(b.images.get.unsafeRunSync().size, FeishuBridgePlugin.MermaidBlocksPerMessage)
    val sent = b.wire.get.unsafeRunSync().head
    assert(sent.contains("N6-->M6"), s"超限的块以裸文本出网: $sent")
    assert(!sent.contains("N1-->M1"), "上限内的块已上图")
  }

  // ─────────────────────── 4. 真实渲染抽检（可选，联网） ───────────────────────

  /**
   * 真一次 mermaid.ink 渲染（本机可达实测过）。默认跳过，避免离线环境/CI 红：
   * 需要时 `sbt -Dnebflow.live.mermaid=1 "testOnly *FeishuMermaidSpec"`；产物路径
   * 打印出来供人工抽检，判据只读 PNG magic 与大小。
   */
  test("live: 真实渲染产物是 PNG（-Dnebflow.live.mermaid=1 才跑）") {
    assume(
      sys.props.get("nebflow.live.mermaid").contains("1"),
      "live mermaid render skipped (set -Dnebflow.live.mermaid=1)"
    )
    val dir = os.pwd / "target" / "mermaid-live-probe"
    val render = MermaidRender.live(outputDir = () => dir)
    render("flowchart TD\n  A[开始] --> B{判断}\n  B -->|是| C[发送]").unsafeRunSync() match
      case Left(reason) => fail(s"live mermaid render failed: $reason")
      case Right(p) =>
        assert(Files.exists(p.toNIO), s"产物在盘: $p")
        assertEquals(Files.readAllBytes(p.toNIO).take(4).toList, PngMagic.take(4).toList, "真 PNG magic")
        assert(Files.size(p.toNIO) > 1000L, "不是占位小图")
        println(s"[mermaid-live] rendered PNG: $p")
  }

end FeishuMermaidSpec
