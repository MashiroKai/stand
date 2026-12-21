package nebflow.neblink.social

import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.{BotGroupInfo, BotStore}
import nebflow.neblink.core.{
  AgentMessagingConfig,
  NeblinkClient,
  NeblinkEndpoint,
  NeblinkServerConfig,
  SenderBotIdentity,
  TransportReply
}
import nebflow.shared.PathUtil
import nebflow.social.GroupBotReplyBridge

import scala.concurrent.duration.*

/**
 * group-pop-card 批（2026-12-20）：Pop → neblink-group 群渠道出站腿。
 *
 * 缺陷回放（群 grp-6fdfae60，2026-12-20 10:29）：文件 Pop 与图片 Pop 工具侧都返回
 * `pop:"displayed"`、无 warning，但群里**零卡片**；同群 uicard 与 AskUserQuestion
 * 正常。根因 = GroupBotReplyBridge 无 `toolEnd` 臂（飞书/微信桥 2026-10-08 起都有
 * 的富产物腿，neblink-group 桥缺位）。
 *
 * 本 spec 两层钉子：
 *   - 桥层（GroupBotReplyBridge 富产物腿）：toolEnd 分类（Pop 哨兵载荷全量携带、
 *     payload 序、errored 不出群、URL 零可携带件不出群）、done 富腿先行（媒体先行、
 *     正文殿后）、富腿失败不抑制文本、interrupted 清记忆、一轮多卡全投递
 *     （pop multi-group fix 同律）、旧装配（richReply=None）兼容。
 *   - FriendService 层（sendGroupBridgeAttachments）：能力探测先于上传（fail-closed）、
 *     E1+E2 上传 → 带 `attachments` 的群消息（origin=agent、body 空 = 服务端占位、
 *     clientMsgId `pop-` 前缀）、off 直拒零上游、>9 件拆条一次令牌、旧服务端
 *     （探测 404）显式拒绝零字节白传、空列表零操作。
 */
class GroupPopCardSpec extends munit.FunSuite:

  private def withTempRoot(test: os.Path => Unit): Unit =
    val tmp = os.temp.dir(prefix = "group-pop-spec-")
    try test(tmp)
    finally os.remove.all(tmp)

  // ═══════════ Part A：GroupBotReplyBridge 富产物腿 ═══════════

  /** 真实 Pop 载荷形态（PopTool itemJson：kind/name/path…）。 */
  private def popPayload(items: Json*): String =
    "___POP_JSON___" + Json
      .obj("pop" -> "displayed".asJson, "items" -> Json.fromValues(items))
      .noSpaces

  private def popItem(kind: String, name: String, path: String): Json =
    Json.obj("kind" -> kind.asJson, "name" -> name.asJson, "path" -> path.asJson, "size" -> 3.asJson)

  private def toolEndEvent(content: String, isError: Boolean = false, label: String = "Pop"): Json =
    Json.obj(
      "type" -> "toolEnd".asJson,
      "sessionId" -> "sid-1".asJson,
      "label" -> label.asJson,
      "summary" -> "".asJson,
      "content" -> content.asJson,
      "isError" -> isError.asJson
    )

  private def textDeltaEvent(text: String): Json =
    Json.obj("type" -> "textDelta".asJson, "sessionId" -> "sid-1".asJson, "delta" -> text.asJson)

  private def doneEvent: Json =
    Json.obj("type" -> "done".asJson, "sessionId" -> "sid-1".asJson)

  private def interruptedEvent: Json =
    Json.obj("type" -> "interrupted".asJson, "sessionId" -> "sid-1".asJson)

  /** 富/文本两条腿的统一时序记录（媒体先行 ⇒ rich 条目必须在 text 条目之前）。 */
  private class Legs:
    val seq: Ref[IO, Int] = Ref.unsafe[IO, Int](0)
    val calls: Ref[IO, List[String]] = Ref.unsafe[IO, List[String]](Nil)

    val richGroups: Ref[IO, List[(String, List[os.Path], Option[SenderBotIdentity])]] =
      Ref.unsafe[IO, List[(String, List[os.Path], Option[SenderBotIdentity])]](Nil)

    // 群聊 Bot 批2（台账 #5768）：Card 富腿记录（conv, 卡文件, 卡标题, senderBot）。
    val cardCalls: Ref[IO, List[(String, os.Path, String, Option[SenderBotIdentity])]] =
      Ref.unsafe[IO, List[(String, os.Path, String, Option[SenderBotIdentity])]](Nil)

    def logRich(conv: String, files: List[os.Path], sb: Option[SenderBotIdentity]): IO[Unit] =
      seq.updateAndGet(_ + 1).flatMap { n =>
        calls.update(_ :+ s"$n:rich:${files.map(_.toString).mkString("|")}") *>
          richGroups.update(_ :+ ((conv, files, sb)))
      }

    def logCard(conv: String, file: os.Path, title: String, sb: Option[SenderBotIdentity]): IO[Unit] =
      seq.updateAndGet(_ + 1).flatMap { n =>
        calls.update(_ :+ s"$n:card:$conv:$title:${file.toString}") *>
          cardCalls.update(_ :+ ((conv, file, title, sb)))
      }

    def logText(conv: String, body: String): IO[Unit] =
      seq.updateAndGet(_ + 1).flatMap(n => calls.update(_ :+ s"$n:text:$conv:$body"))
    def read: IO[List[String]] = calls.get
    def textCount: IO[Int] = calls.get.map(_.count(_.contains(":text:")))
    def richLog: IO[List[(String, List[os.Path], Option[SenderBotIdentity])]] = richGroups.get
    def cardLog: IO[List[(String, os.Path, String, Option[SenderBotIdentity])]] = cardCalls.get

  private def newBridge(root: os.Path, legs: Legs)(
    rich: (String, List[os.Path], Option[SenderBotIdentity]) => IO[Either[String, Unit]],
    card: Option[(String, os.Path, String, Option[SenderBotIdentity]) => IO[Either[String, Unit]]] = None
  ): (GroupBotReplyBridge, String) =
    val bots = new BotStore(root / "bots" / "bots.json")
    val created = bots.create("群Bot", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
    bots
      .setGroupBinding(created.id, Some(BotGroupInfo("conv-1", "群A", "群Bot", 0L, None)))
      .unsafeRunSync()
    val bridge = new GroupBotReplyBridge(
      botStore = bots,
      localDeviceId = Some("dev-A"),
      sendReply = (conv, body, _) => legs.logText(conv, body) *> IO.pure(Right(())),
      richReply = Some(rich),
      cardReply = card
    )
    (bridge, created.id)

  /** Card 工具结果形态（CardTool 哨兵 JSON：rendered/title/persist{ok,path}/html）。 */
  private def cardPayload(title: String, path: String, rendered: Boolean = true, ok: Boolean = true): String =
    "___CARD_HTML___" + Json
      .obj(
        "rendered" -> rendered.asJson,
        "title" -> title.asJson,
        "persist" -> Json.obj("ok" -> ok.asJson, "path" -> path.asJson, "draft" -> false.asJson),
        "html" -> "<div>card</div>".asJson
      )
      .noSpaces

  test("Pop 载荷 toolEnd ⇒ done 富腿先行（图片+文件全量、payload 序、senderBot 身份）、正文殿后") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, botId) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      bridge
        .onAgentEvent(
          "sid-1",
          toolEndEvent(popPayload(popItem("image", "a.png", "/x/a.png"), popItem("file", "b.md", "/x/b.md")))
        )
        .unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      val log = legs.read.unsafeRunSync()
      assertEquals(log.size, 2, s"一次富投递 + 一次文本：$log")
      assert(log.head.startsWith("1:rich:"), s"富腿必须先行：$log")
      assert(log(1).startsWith("2:text:"), s"正文殿后：$log")
      val groups = legs.richLog.unsafeRunSync()
      assertEquals(groups.map(_._1), List("conv-1"))
      // Windows 上 os.Path("/x/a.png") 按当前盘符根解析（D:\x\a.png）——期望值同构构造
      assertEquals(groups.head._2, List(os.Path("/x/a.png"), os.Path("/x/b.md")), "payload 序全量携带")
      assertEquals(groups.head._3.map(_.id), Some(botId), "senderBot 身份必须随行")
    }
  }

  test("errored toolEnd ⇒ 不出群（错误串不是产物），文本照旧") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      bridge.onAgentEvent("sid-1", toolEndEvent("boom", isError = true)).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.richLog.unsafeRunSync(), Nil, "errored 工具结果永不是 artifact")
      assertEquals(legs.textCount.unsafeRunSync(), 1, "文本腿不受影响")
    }
  }

  test("toolEnd 后 interrupted ⇒ 富记忆清空（残轮绝不投递），文本也不发") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(popItem("image", "a.png", "/x/a.png")))).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("残轮文本")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", interruptedEvent).unsafeRunSync()
      // 中断后无新 textDelta ⇒ done 不再有任何投递（残轮的半截产物/文本都不可见）
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.richLog.unsafeRunSync(), Nil, "interrupted ⇒ 富记忆清空")
      assertEquals(legs.textCount.unsafeRunSync(), 0, "interrupted ⇒ 文本缓冲同清")
    }
  }

  test("普通工具 toolEnd（无哨兵、无富路径入参）⇒ 零富腿，文本不变（回归钉）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      val plain = Json.obj(
        "type" -> "toolEnd".asJson,
        "sessionId" -> "sid-1".asJson,
        "label" -> "Bash".asJson,
        "content" -> "ok".asJson,
        "isError" -> false.asJson,
        "input" -> Json.obj("command" -> "ls".asJson)
      )
      bridge.onAgentEvent("sid-1", plain).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.richLog.unsafeRunSync(), Nil, "普通工具不触发富腿")
      assertEquals(legs.textCount.unsafeRunSync(), 1)
    }
  }

  test("URL-only Pop 载荷（无可携带件）⇒ 零富腿，文本照旧") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      val urlOnly = Json.obj("kind" -> "url".asJson, "name" -> "example".asJson, "url" -> "https://example.com".asJson)
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(urlOnly))).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.richLog.unsafeRunSync(), Nil, "无可携带件（url）不出富腿")
      assertEquals(legs.textCount.unsafeRunSync(), 1)
    }
  }

  test("Card 结果 toolEnd ⇒ done 卡腿（persist.path + title + senderBot 身份）、正文殿后（批2 #5768）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, botId) = newBridge(root, legs)(
        (c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())),
        Some((c, file, title, s) => legs.logCard(c, file, title, s) *> IO.pure(Right(())))
      )
      bridge
        .onAgentEvent("sid-1", toolEndEvent(cardPayload("Demo 卡", "/cards/demo.html"), label = "Card"))
        .unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      val log = legs.read.unsafeRunSync()
      assertEquals(log.size, 2, s"一次卡投递 + 一次文本：$log")
      assert(log.head.startsWith("1:card:"), s"卡腿先行（富腿同位）：$log")
      assert(log(1).startsWith("2:text:"), s"正文殿后：$log")
      val cards = legs.cardLog.unsafeRunSync()
      assertEquals(cards.map(_._1), List("conv-1"))
      assertEquals(cards.head._2, os.Path("/cards/demo.html"), "persist.path 同构构造")
      assertEquals(cards.head._3, "Demo 卡")
      assertEquals(cards.head._4.map(_.id), Some(botId), "senderBot 身份必须随行")
    }
  }

  test("Card rendered:false / persist.ok:false / 畸形 JSON ⇒ 不出卡，文本照旧（批2 #5768）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)(
        (c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())),
        Some((c, file, title, s) => legs.logCard(c, file, title, s) *> IO.pure(Right(())))
      )
      bridge
        .onAgentEvent("sid-1", toolEndEvent(cardPayload("A", "/cards/a.html", rendered = false), label = "Card"))
        .unsafeRunSync()
      bridge
        .onAgentEvent("sid-1", toolEndEvent(cardPayload("B", "/cards/b.html", ok = false), label = "Card"))
        .unsafeRunSync()
      bridge.onAgentEvent("sid-1", toolEndEvent("___CARD_HTML___{not-json", label = "Card")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.cardLog.unsafeRunSync(), Nil, "没落盘的卡没有可上传物，绝不出卡")
      assertEquals(legs.textCount.unsafeRunSync(), 1, "文本腿照旧")
    }
  }

  test("errored Card toolEnd ⇒ 不出卡（错误串不是产物），文本照旧") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)(
        (c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())),
        Some((c, file, title, s) => legs.logCard(c, file, title, s) *> IO.pure(Right(())))
      )
      bridge
        .onAgentEvent("sid-1", toolEndEvent(cardPayload("X", "/cards/x.html"), isError = true, label = "Card"))
        .unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.cardLog.unsafeRunSync(), Nil, "errored 工具结果永不是 artifact")
      assertEquals(legs.textCount.unsafeRunSync(), 1)
    }
  }

  test("Card + Pop 同轮全投递（组序 = toolEnd 序），正文殿后（批2 #5768）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)(
        (c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())),
        Some((c, file, title, s) => legs.logCard(c, file, title, s) *> IO.pure(Right(())))
      )
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(popItem("image", "a.png", "/x/a.png")))).unsafeRunSync()
      bridge
        .onAgentEvent("sid-1", toolEndEvent(cardPayload("Demo 卡", "/cards/demo.html"), label = "Card"))
        .unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      val log = legs.read.unsafeRunSync()
      assertEquals(log.size, 3, s"rich → card → text：$log")
      assert(log.head.startsWith("1:rich:"), s"Pop 组卡按 toolEnd 序先行：$log")
      assert(log(1).startsWith("2:card:"), s"Card 组卡随序：$log")
      assert(log(2).startsWith("3:text:"), s"正文殿后：$log")
    }
  }

  test("cardReply=None（旧装配缺省）⇒ Card 结果零出群不抛，文本照旧（兼容钉）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      bridge
        .onAgentEvent("sid-1", toolEndEvent(cardPayload("Demo 卡", "/cards/demo.html"), label = "Card"))
        .unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.cardLog.unsafeRunSync(), Nil, "旧装配无卡腿")
      assertEquals(legs.textCount.unsafeRunSync(), 1, "文本腿不受影响")
    }
  }

  test("一轮两张 Pop 组卡 ⇒ 两次富投递，组序 = toolEnd 序（pop multi-group fix 同律）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) = newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Right(())))
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(popItem("image", "a.png", "/x/a.png")))).unsafeRunSync()
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(popItem("image", "b.png", "/x/b.png")))).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      val groups = legs.richLog.unsafeRunSync()
      assertEquals(groups.size, 2, "两张组卡都投递（旧单槽会丢第一张）")
      assertEquals(groups.map(_._2), List(List(os.Path("/x/a.png")), List(os.Path("/x/b.png"))), "组序 = toolEnd 序")
    }
  }

  test("富腿失败 ⇒ 显式失败但绝不抑制文本回复（飞书桥同律）") {
    withTempRoot { root =>
      val legs = Legs()
      val (bridge, _) =
        newBridge(root, legs)((c, f, s) => legs.logRich(c, f, s) *> IO.pure(Left("rate limited: bucket")))
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(popItem("image", "a.png", "/x/a.png")))).unsafeRunSync()
      bridge.onAgentEvent("sid-1", textDeltaEvent("正文")).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync()
      assertEquals(legs.richLog.unsafeRunSync().size, 1, "富腿被调用（失败由实现返回）")
      assertEquals(legs.textCount.unsafeRunSync(), 1, "富腿失败不抑制文本")
    }
  }

  test("richReply=None（旧装配缺省）⇒ 富载荷零操作不抛，文本照旧（兼容钉）") {
    withTempRoot { root =>
      val bots = new BotStore(root / "bots" / "bots.json")
      val created = bots.create("群Bot", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      bots
        .setGroupBinding(created.id, Some(BotGroupInfo("conv-1", "群A", "群Bot", 0L, None)))
        .unsafeRunSync()
      val bridge = new GroupBotReplyBridge(
        botStore = bots,
        localDeviceId = Some("dev-A"),
        sendReply = (_, _, _) => IO.pure(Right(()))
      )
      bridge.onAgentEvent("sid-1", toolEndEvent(popPayload(popItem("image", "a.png", "/x/a.png")))).unsafeRunSync()
      bridge.onAgentEvent("sid-1", doneEvent).unsafeRunSync() // 零富腿不抛即可
    }
  }

  // ═══════════ Part B：FriendService.sendGroupBridgeAttachments ═══════════

  private class RichStubClient
      extends NeblinkClient(
        NeblinkServerConfig(url = "http://stub.local", networkId = "n1", secret = "s"),
        serverPort = 1
      ):
    val e1s = scala.collection.mutable.ListBuffer.empty[(String, String)]
    val e2s = scala.collection.mutable.ListBuffer.empty[String]
    val groupSends = scala.collection.mutable.ListBuffer.empty[(String, String)]
    @volatile var probeReply: Either[String, String] = Left("""HTTP 422: {"error":"invalid_argument"}""")

    override protected def sendRequest(
      method: String,
      url: String,
      body: String,
      token: Option[String]
    ): IO[Either[String, String]] =
      if url.endsWith("/api/device/login") then
        IO.pure(Right("""{"token":"tok-1","networkId":"n1","deviceId":"d1","peers":[]}"""))
      else if url.contains("/api/friends/") && url.endsWith("/attachments") then
        IO.pure(probeReply) // 能力探测（ProbeBody 故意非法）——路由在 ⇒ 422
      else if url.contains("/api/conversations/") && url.contains("/messages") then IO.pure(Right("[]"))
      else IO.pure(Left(s"unexpected request: $method $url"))

    override protected def sendRequestWithHeaders(
      method: String,
      url: String,
      body: String,
      token: Option[String],
      extraHeaders: Map[String, String] = Map.empty
    ): IO[Either[String, TransportReply]] =
      val n = e1s.size + 1
      IO(e1s += ((url, body))) *> IO.pure(
        Right(TransportReply(201, s"""{"attachmentId":"att-$n","state":"staged"}""", Map.empty))
      )

    override protected def sendRequestBytes(
      method: String,
      url: String,
      body: Array[Byte],
      token: Option[String],
      headers: Map[String, String]
    ): IO[Either[String, String]] =
      IO(e2s += url) *> IO.pure(Right("{}"))

    override protected def sendRequestJsonWithStatus(
      method: String,
      url: String,
      body: String,
      token: Option[String],
      timeout: FiniteDuration
    ): IO[Either[String, (Int, String)]] =
      IO(groupSends += ((url, body))) *> IO.pure(
        Right((201, """{"messageId":5,"conversationId":"conv-1","createdAt":1,"createdAtMs":1,"existing":false}"""))
      )

    def login(): Unit =
      login("dev-1", "TestMac", "macos", List(NeblinkEndpoint("10.0.0.5", 1, "lan"))).unsafeRunSync()

  private def withRichFs[A](mode: String, guard: FriendMessagingGuard)(use: (FriendService, RichStubClient) => A): A =
    val prevRoot = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "group-pop-fs-")
    try
      PathUtil.setDataRoot(tmp)
      val stub = RichStubClient()
      stub.login()
      val fs = new FriendService(
        IO.pure(Some(stub)),
        AgentMessagingConfig(mode = mode),
        guard = guard
      )
      use(fs, stub)
    finally
      PathUtil.setDataRoot(prevRoot)
      os.remove.all(tmp)

  test("sendGroupBridgeAttachments：探测→上传→带 attachments 的群消息（origin=agent、body 空、clientMsgId pop- 前缀）") {
    withRichFs("auto", new FriendMessagingGuard()) { (fs, stub) =>
      val img = os.temp(suffix = ".png", prefix = "grouppop-")
      val doc = os.temp(suffix = ".md", prefix = "grouppop-")
      os.write.over(img, "PNG")
      os.write.over(doc, "hello")
      try
        val res = fs.sendGroupBridgeAttachments("conv-1", List(img, doc)).unsafeRunSync()
        assertEquals(res, Right(()))
        // E1：两件各一次，寻址 = 群会话 id（E-A 群支同一路由）
        assertEquals(stub.e1s.size, 2, "两件各一次 E1 申报")
        assert(
          stub.e1s.forall(_._1.endsWith("/api/friends/conv-1/attachments")),
          s"E1 必须对群会话 id 暂存：${stub.e1s.map(_._1)}"
        )
        // E2：小件各一块
        assertEquals(stub.e2s.size, 2)
        // 群消息：一条带 attachments 的消息，body 空（服务端占位），origin=agent
        assertEquals(stub.groupSends.size, 1)
        val (url, body) = stub.groupSends.head
        assert(url.endsWith("/api/groups/conv-1/messages"), s"群寻址：$url")
        val json = io.circe.parser.parse(body).getOrElse(fail(s"非法 JSON: $body"))
        assertEquals(json.hcursor.get[String]("body").toOption, Some(""), "正文空 = 服务端占位（旧客户端可读降级）")
        assertEquals(
          json.hcursor.get[List[String]]("attachments").toOption,
          Some(List("att-1", "att-2")),
          "附件 id 顺序 = 上传序"
        )
        assertEquals(json.hcursor.get[String]("origin").toOption, Some("agent"), "群桥富产物 = agent 代发")
        assert(json.hcursor.get[String]("clientMsgId").toOption.exists(_.startsWith("pop-")), "clientMsgId pop- 前缀")
        assertEquals(json.hcursor.get[String]("kind").toOption, None, "kind 缺键（text 缺省）")
      finally
        os.remove(img)
        os.remove(doc)
    }
  }

  test("sendGroupBridgeAttachments：off 档直拒（总闸优先于预授权，零上游）") {
    withRichFs("off", new FriendMessagingGuard()) { (fs, stub) =>
      val f = os.temp(prefix = "grouppop-off-")
      os.write.over(f, "x")
      try
        val res = fs.sendGroupBridgeAttachments("conv-1", List(f)).unsafeRunSync()
        assert(res.isLeft, s"off 必须直拒：$res")
        assert(res.left.toOption.get.toLowerCase.contains("disabled"))
        assertEquals(stub.e1s.size, 0)
        assertEquals(stub.groupSends.size, 0)
      finally os.remove(f)
    }
  }

  test("sendGroupBridgeAttachments：>9 件拆条（9+1 两条消息），一次令牌（下一笔被同桶拒）") {
    withRichFs("auto", new FriendMessagingGuard(perFriendPerHour = 1)) { (fs, stub) =>
      val files = (1 to 10).map { i =>
        val f = os.temp(prefix = s"grouppop-$i-")
        os.write.over(f, s"content-$i")
        f
      }.toList
      try
        val res = fs.sendGroupBridgeAttachments("conv-1", files).unsafeRunSync()
        assertEquals(res, Right(()))
        assertEquals(stub.e1s.size, 10, "10 件各一次 E1")
        assertEquals(stub.groupSends.size, 2, s"9+1 拆条成两条消息：${stub.groupSends.size}")
        val atts = stub.groupSends.map { case (_, body) =>
          io.circe.parser.parse(body).toOption.flatMap(_.hcursor.get[List[String]]("attachments").toOption)
        }.toList
        assertEquals(atts.flatten.map(_.size), List(9, 1), "第一条 9 件、第二条 1 件")
        // 第二次调用 ⇒ 同桶令牌已耗尽（一次 Pop 调用只占一个令牌的对照面）
        val second = fs.sendGroupBridgeAttachments("conv-1", files).unsafeRunSync()
        assert(second.isLeft, "第二笔必须被限速拒（一次调用一个令牌）")
        assert(second.left.toOption.get.contains("rate limited"))
        assertEquals(stub.groupSends.size, 2, "被拒调用零上游")
      finally files.foreach(os.remove)
    }
  }

  test("sendGroupBridgeAttachments：旧服务端（探测 404）⇒ 显式拒绝，零上传零发送（fail-closed）") {
    withRichFs("auto", new FriendMessagingGuard()) { (fs, stub) =>
      stub.probeReply = Left("""HTTP 404: {"error":"not_found"}""")
      val f = os.temp(prefix = "grouppop-404-")
      os.write.over(f, "x")
      try
        val res = fs.sendGroupBridgeAttachments("conv-1", List(f)).unsafeRunSync()
        assert(res.isLeft, s"旧服务端必须显式拒绝：$res")
        assert(res.left.toOption.get.contains("NOT sent"), s"拒绝文案必须可判读：${res.left.toOption.get}")
        assertEquals(stub.e1s.size, 0, "零字节白传")
        assertEquals(stub.groupSends.size, 0, "零发送")
      finally os.remove(f)
    }
  }

  test("sendGroupBridgeAttachments：空列表 ⇒ Right(()) 零上游（纯函数面）") {
    withRichFs("auto", new FriendMessagingGuard()) { (fs, stub) =>
      assertEquals(fs.sendGroupBridgeAttachments("conv-1", Nil).unsafeRunSync(), Right(()))
      assertEquals(stub.groupSends.size, 0)
    }
  }
end GroupPopCardSpec
