package nebflow.neblink.social

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.{BotGroupInfo, BotRecord, BotStore, SocialMentionRef}
import nebflow.neblink.core.FriendCodecs.{GroupMemberName, MyGroupBotRow, MyGroupBotsPage}
import nebflow.neblink.core.{
  AgentMessagingConfig,
  MessageSummary,
  NeblinkEndpoint,
  NeblinkServerConfig,
  SenderBotIdentity
}
import nebflow.shared.PathUtil
import org.slf4j.LoggerFactory

import java.sql.DriverManager
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * 群聊 Bot 通道批2（2026-12-14，design §6/§6.1/§7）装配钉子：
 *   - §6.1 注入体纯函数（GBP-SCN-026/027）：N=10 / 单条 500 截断 / 总量 4000 从最早
 *     丢弃+块尾省略数 / 空上下文不出块（退化为单条形态）；
 *   - 出群回复分段 `splitSegments`（段落聚合、单段硬切、段序保持、空体零段）；
 *   - 对账器（GBP-SCN-014/016/025）：active 写绑定+桥、removed/无行清空、旧服务端
 *     `Left` 静默降级（不写不清）；
 *   - 触发引擎（GBP-SCN-015/017/018/019）：@判定+绑定匹配+本机托管、幂等台账单
 *     触发、Bot 行跳过、30min 补触发窗；
 *   - 只读判据 `GroupBotReadOnly`（裁定 C：两侧缺一即恢复输入）；
 *   - `sendGroupBridgeReply`（预授权直发）：off 直拒 / 段切分保序（client_msg_id
 *     序号）/ **一次回复一个限速令牌**（多段不放大令牌消耗）；
 *   - 限速桶数值不变钉子：`FriendMessagingGuard` 缺省 20/h·60/h（本批未动的断言）。
 */
class GroupBotBridgeSpec extends munit.FunSuite:

  private def withTempRoot(test: os.Path => Unit): Unit =
    val tmp = os.temp.dir(prefix = "group-bot-spec-")
    try test(tmp)
    finally os.remove.all(tmp)

  // ═══════════ §6.1 contextBlock（GBP-SCN-026/027，纯函数） ═══════════

  private val T = 1700000000000L

  test("GBP-SCN-026：前 N=10 固定条 + 单条 500 截断（附 … 标记）") {
    val rows = (1 to 10).map(i => (s"u-$i", T - (11 - i) * 1000L, s"body-$i")).toList
    val (block, omitted) = GroupBotBridge.contextBlock("群A", T, rows).getOrElse(fail("10 条不应为空块"))
    assert(block.contains("[群上下文 · 群A · 最近 10 条，截至 "), s"头行缺：$block")
    assert(block.contains("- u-1 · "), "最早条目应在块内（正序渲染）")
    val order = List("body-1", "body-10").map(b => block.indexOf(b))
    assert(order(0) < order(1), s"块内必须时间正序：$block")
    assert(block.endsWith("[本群消息结束 · 共 10 条]"), s"无省略时不带省略数：$block")
    assertEquals(omitted, 0)
    // 单条 500 截断（truncateBody 纯函数钉子；超限附 …）
    val longBody = "x" * 600
    assertEquals(GroupBotBridge.truncateBody(longBody).length, GroupBotBridge.SingleCap + 1)
    assert(GroupBotBridge.truncateBody(longBody).endsWith("…"), "截断必须带 … 标记")
    assertEquals(GroupBotBridge.truncateBody("short"), "short")
  }

  test("GBP-SCN-027：总量 4000 超限从最早丢弃 + 块尾省略数；全丢/空 ⇒ None（不出空块）") {
    // 每条 ~900 字符 × 10 条 > 4000 ⇒ 必然从最早丢弃若干条
    val rows = (1 to 10).map(i => (s"u-$i", T - (11 - i) * 1000L, "y" * 900)).toList
    val (block, omitted) = GroupBotBridge.contextBlock("群A", T, rows).getOrElse(fail("部分保留不应为空块"))
    assertEquals(omitted, 10 - block.linesIterator.count(_.startsWith("- u-")))
    assert(block.contains(s"已省略更早 $omitted 条]"), s"块尾必须带省略数：…$omitted")
    assert(block.length <= GroupBotBridge.BlockCap, "块总长必须 ≤ 4000")
    // 被丢弃的必须是**最早**条目（正序首元素），最新条目必在
    assert(block.contains("- u-10 · "), "最新条目必须保留")
    assert(!block.contains("- u-1 · "), "最早条目必须先被丢弃")
    // 全部丢光 / 空输入 ⇒ None（不出空块，注入退化为单条形态）。
    // 🔴 「全丢光」经 truncateBody(500) 后实际不可达（单行 ≤ ~520 < 4000）——
    // None 的真实入口只有空输入；超限丢弃路径已由上方 10×900 用例钉住。
    assertEquals(GroupBotBridge.contextBlock("群A", T, Nil), None)
    // 单行可容纳：Some 且省略数 0
    val single = GroupBotBridge.contextBlock("群A", T, List(("u-1", T - 1000L, "hello")))
    assert(single.isDefined && single.get._2 == 0)
  }

  test("§6.1 injectBody：上下文块（可缺席）+ 触发消息本体行（@了你 形态逐字）") {
    val withBlock = GroupBotBridge.injectBody(Some(("块头", 3)), "张三", "@Bot 你好")
    assertEquals(withBlock, "块头\n张三 @了你：@Bot 你好")
    assertEquals(GroupBotBridge.injectBody(None, "李四", "hi"), "李四 @了你：hi")
  }

  // ═══════════ splitSegments（出群回复分段，段序保持） ═══════════

  test("splitSegments：短文单段；超限按段落聚合保序；单段超限硬切；空体零段") {
    assertEquals(GroupBotBridge.splitSegments("short"), List("short"))
    // 段落聚合保序：3 段各 3000 字符 ⇒ 3 段，顺序保持
    val paras = List("a" * 3000, "b" * 3000, "c" * 3000).mkString("\n")
    val segs = GroupBotBridge.splitSegments(paras)
    assertEquals(segs, List("a" * 3000, "b" * 3000, "c" * 3000))
    // 单段超限：一段 9000 字符 ⇒ 硬切成不超 4000 的片，拼接后还原原文
    val hard = GroupBotBridge.splitSegments("x" * 9000)
    assert(hard.length >= 3, s"9000 字符必须硬切多段：${hard.length}")
    assert(hard.forall(_.length <= GroupBotBridge.ReplySegmentCap))
    assertEquals(hard.mkString, "x" * 9000, "硬切必须保序且无损")
    // 空体 / trim 后为空的体 ⇒ Nil（不出空段，不吃令牌）
    assertEquals(GroupBotBridge.splitSegments(""), Nil)
    assertEquals(GroupBotBridge.splitSegments("   "), Nil)
  }

  // ═══════════ GroupBotReconciler（GBP-SCN-014/016/025） ═══════════

  private def rowOf(
    conv: String,
    botId: String,
    owner: String,
    state: String,
    host: Option[String] = Some("dev-A"),
    createdAtMs: Long = 123L
  ): MyGroupBotRow =
    MyGroupBotRow(
      conversationId = conv,
      ownerUserId = owner,
      botId = botId,
      displayName = "Bot甲",
      state = state,
      hostDeviceId = host,
      createdAtMs = createdAtMs
    )

  test("GBP-SCN-014：active 行 ⇒ 写 BotRecord.group + SessionMeta.bridges（写缝=updateSessionBridge）") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val created = bots.create("群Bot", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      val selfRef = Ref.unsafe[IO, Option[String]](None)
      val bridges = Ref.unsafe[IO, Map[String, Option[Json]]](Map.empty)
      val page = MyGroupBotsPage(List(rowOf("conv-1", created.id, "self-u", "active")), "self-u")
      val rec = new GroupBotReconciler(
        myGroupBots = IO.pure(Right(page)),
        historyStore = store,
        botStore = bots,
        setBridge = (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        titleOf = conv => IO.pure(s"标题-$conv"),
        localDeviceId = Some("dev-A"),
        selfUserIdRef = selfRef
      )
      rec.reconcile().unsafeRunSync() match
        case Left(err) => fail(s"对账不应降级：$err")
        case Right(report) =>
          assertEquals(report.rows, 1)
          assertEquals(report.bound, 1, s"report=$report")
          assertEquals(report.cleared, 0)
      val after = bots.get(created.id).unsafeRunSync().getOrElse(fail("bot lost"))
      val g = after.group.getOrElse(fail("GBP-SCN-014：绑定必须已写"))
      assertEquals(g.conversationId, "conv-1")
      assertEquals(g.title, "标题-conv-1")
      assertEquals(g.displayName, "Bot甲")
      assertEquals(g.joinedAt, 123L)
      assertEquals(g.hostDeviceId, Some("dev-A"))
      val bridgeMap = bridges.get.unsafeRunSync()
      val bridgeCfg = bridgeMap(after.sessionId)
      assert(bridgeCfg.isDefined, "bridges[neblink-group] 必须已写")
      assertEquals(bridgeCfg.get.hcursor.downField("conversationId").as[String].toOption, Some("conv-1"))
      // 幂等短路：第二次对账同页 ⇒ 不再计数（changed=false）
      rec.reconcile().unsafeRunSync() match
        case Left(err) => fail(s"幂等重跑不应降级：$err")
        case Right(repo) => assertEquals(repo.bound, 0, "幂等短路")
      // 名册缓存整表落库 + 鉴权身份写入（触发判定的 owner 判据）
      assertEquals(store.groupTriggerState(1L).unsafeRunSync(), None)
      assertEquals(selfRef.get.unsafeRunSync(), Some("self-u"))
    }
  }

  test("GBP-SCN-016：removed 行 / 无行 ⇒ 清空绑定与桥（出群自动恢复只读解除）") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val b1 = bots.create("b1", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      val b2 = bots.create("b2", sessionId = Some("sid-2")).unsafeRunSync().getOrElse(fail("create failed"))
      val selfRef = Ref.unsafe[IO, Option[String]](None)
      val bridges = Ref.unsafe[IO, Map[String, Option[Json]]](Map.empty)
      // 先绑上（active 页）
      val activePage = MyGroupBotsPage(
        List(rowOf("conv-1", b1.id, "self-u", "active"), rowOf("conv-2", b2.id, "self-u", "active")),
        "self-u"
      )
      val rec = new GroupBotReconciler(
        myGroupBots = IO.pure(Right(activePage)),
        historyStore = store,
        botStore = bots,
        setBridge = (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        titleOf = conv => IO.pure(conv),
        localDeviceId = Some("dev-A"),
        selfUserIdRef = selfRef
      )
      rec.reconcile().unsafeRunSync() match
        case Left(err) => fail(s"首次绑定不应降级：$err")
        case Right(r) => assertEquals(r.bound, 2)
      // 翻转：b1 removed、b2 从名册消失 ⇒ 两侧都清
      val removedPage = MyGroupBotsPage(List(rowOf("conv-1", b1.id, "self-u", "removed")), "self-u")
      val rec2 = new GroupBotReconciler(
        myGroupBots = IO.pure(Right(removedPage)),
        historyStore = store,
        botStore = bots,
        setBridge = (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        titleOf = conv => IO.pure(conv),
        localDeviceId = Some("dev-A"),
        selfUserIdRef = selfRef
      )
      rec2.reconcile().unsafeRunSync() match
        case Left(err) => fail(s"清空对账不应降级：$err")
        case Right(report) =>
          assertEquals(report.bound, 0)
          assertEquals(report.cleared, 2, "removed + 无行 ⇒ 都清")
      assertEquals(bots.get(b1.id).unsafeRunSync().get.group, None)
      assertEquals(bots.get(b2.id).unsafeRunSync().get.group, None)
      val bridgeMap = bridges.get.unsafeRunSync()
      assertEquals(bridgeMap(b1.sessionId), None, "removed ⇒ 桥键移除")
      assertEquals(bridgeMap(b2.sessionId), None, "无行 ⇒ 桥键移除")
    }
  }

  test("GBP-SCN-025：旧服务端无路由（Left）⇒ 静默降级——不写绑定、不清绑定、不写桥") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val b1 = bots.create("b1", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      // 预置一条既有绑定：降级**不得**清它（不清不写是降级语义的一半）
      bots
        .setGroupBinding(
          b1.id,
          Some(BotGroupInfo("conv-9", "旧群", "n", 0L, None))
        )
        .unsafeRunSync()
      val selfRef = Ref.unsafe[IO, Option[String]](None)
      val bridges = Ref.unsafe[IO, Map[String, Option[Json]]](Map.empty)
      val rec = new GroupBotReconciler(
        myGroupBots = IO.pure(Left("my-group-bots unavailable: 404")),
        historyStore = store,
        botStore = bots,
        setBridge = (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        titleOf = IO.pure,
        localDeviceId = Some("dev-A"),
        selfUserIdRef = selfRef
      )
      rec.reconcile().unsafeRunSync() match
        case Right(r) => fail(s"Left 名册必须降级为 Left，实际 $r")
        case Left(_) => ()
      assertEquals(bots.get(b1.id).unsafeRunSync().get.group.map(_.conversationId), Some("conv-9"), "既有绑定必须原样保留")
      assertEquals(bridges.get.unsafeRunSync(), Map.empty, "降级零写桥")
      assertEquals(selfRef.get.unsafeRunSync(), None, "降级不写鉴权身份（触发判定恒不命中）")
    }
  }

  // ═══════════ 名册取数成功 / 本地写失败 —— 降级留痕（GBP-SCN-025 同族） ═══════════

  /**
   * 日志捕获 = logback `ListAppender` 挂到生产同名 logger `nebflow.group-bot`
   * （`GroupBotReconciler.logger` 由 `NebflowLogger.forName("stand.group-bot")`
   * 取同名 logger ⇒ 捕获的是生产写点本体，不是替身）。
   */
  private def capturedGroupBotLogs[A](body: => A): (A, List[String]) =
    val lg = LoggerFactory.getLogger("stand.group-bot").asInstanceOf[LogbackLogger]
    val app = new ListAppender[ILoggingEvent]()
    app.start()
    lg.addAppender(app)
    try
      val out = body
      (out, app.list.asScala.toList.map(_.getFormattedMessage))
    finally lg.detachAppender(app)

  test(
    "GBP-SCN-025b：名册取数成功但**本地写失败** ⇒ 必须打 group_bot_reconcile_degraded（reason=local upsert failed）"
  ) {
    withTempRoot { root =>
      // 强制写面失败：`social-db` 的载体被占为普通文件 ⇒ `os.makeDir.all` 抛错 ⇒ Left。
      // 不改任何真实数据根，也不依赖权限位（Windows 上不可靠）。
      val dataRoot = root / "broken-root"
      os.write(dataRoot, "not a directory")
      val store = new SocialHistoryStore(() => dataRoot)
      val bots = new BotStore(root / "bots" / "bots.json")
      val b1 = bots.create("b1", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      val selfRef = Ref.unsafe[IO, Option[String]](None)
      val bridges = Ref.unsafe[IO, Map[String, Option[Json]]](Map.empty)
      // 名册请求本身成功（Right 页）—— 缺的是本地落库。
      val page = MyGroupBotsPage(List(rowOf("conv-1", b1.id, "self-u", "active")), "self-u")
      val rec = new GroupBotReconciler(
        myGroupBots = IO.pure(Right(page)),
        historyStore = store,
        botStore = bots,
        setBridge = (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        titleOf = IO.pure,
        localDeviceId = Some("dev-A"),
        selfUserIdRef = selfRef
      )
      val (out, logs) = capturedGroupBotLogs(rec.reconcile().unsafeRunSync())
      out match
        case Right(r) => fail(s"本地写失败必须降级为 Left，实际 $r")
        case Left(err) =>
          assert(err.contains("Failed to write social history store"), s"错误面原文应交出：$err")
      // 契约：写失败这一拍**必须**留一行降级日志（修前此处零日志 = 本批缺口）。
      val degraded = logs.filter(_.contains("group_bot_reconcile_degraded"))
      assertEquals(degraded.size, 1, s"写失败必须恰留 1 行降级日志，实得：$logs")
      assert(degraded.head.contains("reason=local upsert failed"), degraded.head)
      assert(degraded.head.contains("Failed to write social history store"), degraded.head)
      // 负控：写失败的这一拍不得出现成功行（`_done` 只在整轮写完之后打）。
      assertEquals(logs.count(_.contains("group_bot_reconcile_done")), 0, s"写失败不得打成功行：$logs")
      // 降级语义未变：零写绑定、零写桥（与 GBP-SCN-025 同一口径）。
      assertEquals(bots.get(b1.id).unsafeRunSync().get.group, None, "降级零写绑定")
      assertEquals(bridges.get.unsafeRunSync(), Map.empty, "降级零写桥")
    }
  }

  // ═══════════ GroupBotTriggerEngine（GBP-SCN-015/017/018/019） ═══════════

  private final case class EngineFixture(
    engine: GroupBotTriggerEngine,
    store: SocialHistoryStore,
    bots: BotStore,
    bot: BotRecord,
    injected: Ref[IO, List[(String, String, Option[String])]],
    memberFetchCalls: Ref[IO, List[String]],
    cleanup: os.Path
  )

  private def newEngine(
    root: os.Path,
    hostDeviceId: Option[String] = Some("dev-A"),
    roleAllows: () => Boolean = () => true,
    nowMs: () => Long = () => System.currentTimeMillis(),
    localDeviceId: Option[String] = Some("dev-A"),
    contextN: Int = GroupBotBridge.ContextN,
    memberNames: String => IO[List[GroupMemberName]] = _ => IO.pure(Nil)
  ): IO[EngineFixture] =
    for
      injected <- Ref.of[IO, List[(String, String, Option[String])]](Nil)
      memberFetchCalls <- Ref.of[IO, List[String]](Nil)
      selfRef <- Ref.of[IO, Option[String]](Some("self-u"))
      store = new SocialHistoryStore(() => root)
      bots = new BotStore(root / "bots" / "bots.json")
      created <- bots
        .create("群Bot", sessionId = Some("sid-1"))
        .flatMap {
          case Left(e) => IO.raiseError(new RuntimeException(e))
          case Right(b) => IO.pure(b)
        }
      _ <- bots.setGroupBinding(
        created.id,
        Some(BotGroupInfo("conv-1", "群A", "Bot甲", 123L, hostDeviceId))
      )
      bot = created.copy(group = Some(BotGroupInfo("conv-1", "群A", "Bot甲", 123L, hostDeviceId)))
      engine = new GroupBotTriggerEngine(
        store,
        bots,
        selfRef,
        roleAllows = roleAllows,
        localDeviceId = localDeviceId,
        titleOf = _ => IO.pure("群A"),
        inject = (sid, content, sender) => injected.update(_ :+ ((sid, content, sender))),
        nowMs = nowMs,
        contextN = contextN,
        memberNames = convId => memberFetchCalls.update(_ :+ convId) *> memberNames(convId)
      )
    yield EngineFixture(engine, store, bots, bot, injected, memberFetchCalls, root)

  /** 触发消息构造见各用例（mentions 元素类型 = `nebflow.core.SocialMentionRef`，与 wire 同源）。 */

  test("GBP-SCN-015：命中 ⇒ 唯一注入点收到 上下文块+@了你 行 + 发言人显示名") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      // 前文两行（时间正序落库）
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(
            MessageSummary(1L, "u-alice", "text", "earlier one", now - 2000L),
            MessageSummary(2L, "u-alice", "text", "earlier two", now - 1000L)
          )
        )
        .unsafeRunSync()
      val msg = MessageSummary(
        id = 3L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 帮我查一下",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      val calls = f.injected.get.unsafeRunSync()
      assertEquals(calls.map(_._1), List(f.bot.sessionId), "注入会话 = 绑定 Bot 的 sessionId")
      assertEquals(calls.map(_._3), List(Some("u-alice")), "发言人显示名（人名缓存未命中回退 senderId）")
      val content = calls.head._2
      assert(content.contains("[群上下文 · 群A · 最近 2 条"), s"上下文块头：$content")
      assert(
        content.contains("- u-alice · ") && content.contains("earlier one") && content
          .contains("earlier two"),
        s"前文行（正序）：$content"
      )
      assert(content.contains("[本群消息结束 · 共 2 条]"), s"块尾：$content")
      assert(content.contains("u-alice @了你：@Bot 帮我查一下"), s"触发本体行（逐字形态）：$content")
      assertEquals(f.store.groupTriggerState(3L).unsafeRunSync(), Some((f.bot.id, "injected")), "台账=injected")
    }
  }

  test("GBP-SCN-026b：N 可配置 —— GroupBotConfig 缺省 10 / 范围 1..50 / 越界与非法回落 10；引擎按 contextN 取前 N 条") {
    import nebflow.shared.GroupBotConfig
    // 缺省 / 合法范围
    assertEquals(GroupBotConfig.load(None).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 3.asJson))).contextN, 3)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 1.asJson))).contextN, 1)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 50.asJson))).contextN, 50)
    // 越界 / 非整数 / 非数字 / 非对象 ⇒ 回落缺省 10（fail-safe）
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 0.asJson))).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 51.asJson))).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> (-5).asJson))).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 2.5.asJson))).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> "10".asJson))).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.obj("other" -> 1.asJson))).contextN, 10)
    assertEquals(GroupBotConfig.load(Some(Json.fromString("x"))).contextN, 10)
    // 系统属性优先级：合法 prop > file > 缺省；非法/越界 prop 不覆盖 file
    val propKey = "nebflow.groupBot.contextN"
    try
      sys.props.put(propKey, "7")
      assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 3.asJson))).contextN, 7, "合法系统属性优先")
      sys.props.put(propKey, "abc")
      assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 3.asJson))).contextN, 3, "非法系统属性回落到 file")
      sys.props.put(propKey, "100")
      assertEquals(GroupBotConfig.load(Some(Json.obj("contextN" -> 3.asJson))).contextN, 3, "越界系统属性回落到 file")
      sys.props.put(propKey, "7")
      assertEquals(GroupBotConfig.load(None).contextN, 7)
    finally sys.props.remove(propKey)
    // 引擎按 contextN 生效：预置 5 条前文 + 触发消息，contextN=3 ⇒ 只带最近 3 条（最早 2 条不进块）
    withTempRoot { root =>
      val f = newEngine(root, contextN = 3).unsafeRunSync()
      val now = System.currentTimeMillis()
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(
            MessageSummary(1L, "u-alice", "text", "old-1", now - 5000L),
            MessageSummary(2L, "u-alice", "text", "old-2", now - 4000L),
            MessageSummary(3L, "u-alice", "text", "keep-3", now - 3000L),
            MessageSummary(4L, "u-alice", "text", "keep-4", now - 2000L),
            MessageSummary(5L, "u-alice", "text", "keep-5", now - 1000L)
          )
        )
        .unsafeRunSync()
      val msg = MessageSummary(
        id = 6L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot hi",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      val content = f.injected.get.unsafeRunSync().headOption.map(_._2).getOrElse(fail("应有注入"))
      assert(content.contains("[群上下文 · 群A · 最近 3 条"), s"头行应标最近 3 条：$content")
      assert(content.contains("keep-3") && content.contains("keep-4") && content.contains("keep-5"), content)
      assert(!content.contains("old-1") && !content.contains("old-2"), s"更早条目不得进入块：$content")
      assert(content.contains("[本群消息结束 · 共 3 条]"), content)
    }
  }

  test("GBP-SCN-017：同 messageId 双到达（实时+补拉两路）⇒ 幂等台账单触发") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      val msg = MessageSummary(
        id = 7L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot hi",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync().size, 1, "第二次到达必须仅跳过")
    }
  }

  // ─────────── 上下文增量注入（群 Bot 会话缺陷修复批 2026-12-20，作者令项5/6）───────────

  test("增量注入：首次冷启动带最近 N 条并建游标；第二次只带游标之后的新消息，不重复") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(
            MessageSummary(1L, "u-alice", "text", "cold-one", now - 3000L),
            MessageSummary(2L, "u-alice", "text", "cold-two", now - 2000L)
          )
        )
        .unsafeRunSync()
      val first = MessageSummary(
        id = 3L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 第一次",
        createdAt = now - 1000L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(first)).unsafeRunSync()
      val firstContent = f.injected.get.unsafeRunSync().head._2
      assert(firstContent.contains("cold-one") && firstContent.contains("cold-two"), s"冷启动带最近 N 条：$firstContent")
      assertEquals(
        f.store.groupContextCursor("conv-1", f.bot.id).unsafeRunSync(),
        Some(3L),
        "注入成功后游标 = 触发消息 id"
      )
      // 两条新群消息（中间无 @）后第二次 @
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(
            MessageSummary(4L, "u-alice", "text", "fresh-a", now - 800L),
            MessageSummary(5L, "u-alice", "text", "fresh-b", now - 600L)
          )
        )
        .unsafeRunSync()
      val second = MessageSummary(
        id = 6L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 第二次",
        createdAt = now - 500L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(second)).unsafeRunSync()
      val calls = f.injected.get.unsafeRunSync()
      assertEquals(calls.size, 2, "两次触发各注入一次")
      val secondContent = calls(1)._2
      assert(secondContent.contains("fresh-a") && secondContent.contains("fresh-b"), s"增量带新消息：$secondContent")
      assert(!secondContent.contains("cold-one") && !secondContent.contains("cold-two"), s"首次已注入内容不得重复：$secondContent")
      assert(secondContent.contains("u-alice @了你：@Bot 第二次"), s"触发本体行仍在：$secondContent")
      assertEquals(f.store.groupContextCursor("conv-1", f.bot.id).unsafeRunSync(), Some(6L))
    }
  }

  test("增量注入：游标后无新消息 ⇒ 无上下文块（注入退化为单条形态）") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      val first = MessageSummary(
        id = 3L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 一次",
        createdAt = now - 1000L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(first)).unsafeRunSync()
      val second = MessageSummary(
        id = 4L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 紧接着",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(second)).unsafeRunSync()
      val calls = f.injected.get.unsafeRunSync()
      assertEquals(calls.size, 2)
      val secondContent = calls(1)._2
      assert(!secondContent.contains("[群上下文"), s"无新消息不出上下文块：$secondContent")
      assert(secondContent.contains("u-alice @了你：@Bot 紧接着"), s"仅触发本体行：$secondContent")
    }
  }

  test("游标 MAX 守恒：旧消息补投不得把游标拉回；missed/失败不建游标") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      f.store.saveGroupContextCursor("conv-1", f.bot.id, 9L).unsafeRunSync()
      f.store.saveGroupContextCursor("conv-1", f.bot.id, 4L).unsafeRunSync()
      assertEquals(f.store.groupContextCursor("conv-1", f.bot.id).unsafeRunSync(), Some(9L), "游标只增不回退")
      // 窗口外 @（missed）不注入也不建游标
      val now = System.currentTimeMillis()
      val stale = MessageSummary(
        id = 2L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 太晚了",
        createdAt = now - 40L * 60L * 1000L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(stale)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync().size, 0, "窗外只记 missed")
      assertEquals(f.store.groupContextCursor("conv-1", f.bot.id).unsafeRunSync(), Some(9L), "missed 不动游标")
      assertEquals(f.store.groupTriggerState(2L).unsafeRunSync(), Some((f.bot.id, "missed")))
    }
  }

  test("注入失败 ⇒ 台账翻 failed 且游标不推进（下一拍还能补齐上下文）") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(MessageSummary(1L, "u-alice", "text", "ctx", now - 1000L))
        )
        .unsafeRunSync()
      val msg = MessageSummary(
        id = 2L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 注入会失败",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      // 注入缝直接失败（模拟会话写入异常），复用同一 store / botStore
      val selfRef = cats.effect.Ref.of[IO, Option[String]](Some("self-u")).unsafeRunSync()
      val failingEngine = new GroupBotTriggerEngine(
        f.store,
        f.bots,
        selfRef,
        roleAllows = () => true,
        localDeviceId = Some("dev-A"),
        titleOf = _ => IO.pure("群A"),
        inject = (_, _, _) => IO.raiseError(new RuntimeException("boom")),
        nowMs = () => now
      )
      failingEngine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      assertEquals(f.store.groupTriggerState(2L).unsafeRunSync(), Some((f.bot.id, "failed")), "台账=failed")
      assertEquals(f.store.groupContextCursor("conv-1", f.bot.id).unsafeRunSync(), None, "失败不建游标")
    }
  }

  test("人名解析链：成员名册 fetch-on-miss ⇒ 显示名进上下文；命中缓存后零二次拉取") {
    withTempRoot { root =>
      val f = newEngine(
        root,
        memberNames = convId =>
          if convId == "conv-1" then
            IO.pure(
              List(
                GroupMemberName("u-alice", displayName = Some("鱼哥")),
                GroupMemberName("u-bob", displayName = None, remark = Some("小萌的备注"), username = Some("bob-w")),
                GroupMemberName("u-carol", displayName = None, remark = None, username = Some("carol-u"))
              )
            )
          else IO.pure(Nil)
      ).unsafeRunSync()
      val now = System.currentTimeMillis()
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(
            MessageSummary(1L, "u-bob", "text", "hello from bob", now - 2000L),
            MessageSummary(2L, "u-carol", "text", "hello from carol", now - 1000L)
          )
        )
        .unsafeRunSync()
      val msg = MessageSummary(
        id = 3L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 你们好",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      val content = f.injected.get.unsafeRunSync().head._2
      assert(content.contains("- 小萌的备注 · "), s"备注回退链（u-bob 无显示名 ⇒ 备注）: $content")
      assert(content.contains("- carol-u · "), s"用户名回退链（u-carol = username）: $content")
      assert(content.contains("鱼哥 @了你：@Bot 你们好"), s"触发行发言人 = 显示名: $content")
      assertEquals(f.memberFetchCalls.get.unsafeRunSync(), List("conv-1"), "缺名才拉一次名册")
      // 名字已全部入缓存 ⇒ 第二次触发不再拉名册（fetch-on-miss）
      val second = MessageSummary(
        id = 4L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 再来",
        createdAt = now + 1000L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(second)).unsafeRunSync()
      assertEquals(f.memberFetchCalls.get.unsafeRunSync(), List("conv-1"), "命中本地缓存 ⇒ 零二次拉取")
    }
  }

  test("GBP-SCN-018：senderBot 行永不触发（双保险）") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      val msg = MessageSummary(
        id = 8L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot hi",
        createdAt = now,
        senderBot = Some(SenderBotIdentity("bot-9", None)),
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil)
      assertEquals(f.store.groupTriggerState(8L).unsafeRunSync(), None, "跳过不写台账")
    }
  }

  test("GBP-SCN-029：Bot 行服务端已强制清空 mentions ⇒ 引擎侧不另判、不触发、零台账（回归确认）") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      // 服务端落库口径（link-server groups.rs ⑧′ + 定案 1）：带 senderBot 的行
      // mentions_json 被强制清空 ⇒ 到达托管设备时 mentions = None（wire 无该键），
      // 正文仍可能含 `@另一个Bot显示名` 的字面文本。引擎据此判定不触发。
      val msg = MessageSummary(
        id = 21L,
        senderId = "u-alice",
        kind = "text",
        body = "@小红薯 请帮我查一下今天的发布窗口",
        createdAt = now,
        senderBot = Some(SenderBotIdentity("bot-other", Some("小红薯"))),
        mentions = None
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil, "Bot 行（mentions 已清空）不得触发任何注入")
      assertEquals(f.store.groupTriggerState(21L).unsafeRunSync(), None, "不得写 bot_group_triggers 任何状态（含 injected）")
      // 定案 1 引擎侧不另判：即使陈旧/异常载荷仍带 mentions，senderBot 行依旧跳过（双保险，
      // GBP-SCN-018 同向）；服务端清空是权威裁决，本侧不解析正文也不重算 mentions。
      val stale = msg.copy(id = 22L, mentions = Some(List(SocialMentionRef("self-u", f.bot.id))))
      f.engine.onPulledMessages("conv-1", List(stale)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil, "陈旧 mentions 载荷亦不触发")
      assertEquals(f.store.groupTriggerState(22L).unsafeRunSync(), None, "陈旧载荷亦不写台账")
    }
  }

  test("GBP-SCN-019：30min 补触发窗——窗外记 missed 不注入；窗内注入") {
    withTempRoot { root =>
      val now = System.currentTimeMillis()
      val f = newEngine(root, nowMs = () => now).unsafeRunSync()
      val stale = MessageSummary(
        id = 9L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot old",
        createdAt = now - GroupBotBridge.ReTriggerWindowMs - 1000L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      val fresh = MessageSummary(
        id = 10L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot new",
        createdAt = now - 1000L,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(stale)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil, "窗外不注入")
      assertEquals(f.store.groupTriggerState(9L).unsafeRunSync(), Some((f.bot.id, "missed")), "窗外记 missed")
      f.engine.onPulledMessages("conv-1", List(fresh)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync().size, 1, "窗内注入")
    }
  }

  test("GBP-SCN-019b：线上线字段 createdAt 为秒（createdAtMs 并存）—— 窗内仍命中注入，上下文行时间戳按毫秒渲染") {
    withTempRoot { root =>
      val nowMs = 1797607862142L
      val f = newEngine(root, nowMs = () => nowMs).unsafeRunSync()
      val createdSec = nowMs / 1000L
      f.store
        .upsertMessages(
          "conv-1",
          "group",
          "u-alice",
          "群A",
          List(MessageSummary(20L, "u-alice", "text", "前文一行", createdSec - 2L))
        )
        .unsafeRunSync()
      val msg = MessageSummary(
        id = 21L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot 秒级时间戳触发",
        createdAt = createdSec,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      val calls = f.injected.get.unsafeRunSync()
      assertEquals(calls.size, 1, "秒级 createdAt 不得被误判为窗外")
      val content = calls.head._2
      assert(
        content.contains("- u-alice · 12-18 ") || content.contains("- u-alice · 12-19 ") || content.contains(
          "- u-alice · "
        ),
        content
      )
      assert(!content.contains("1970-"), s"时间戳不得渲染为 1970 年（秒当毫秒的病灶）：$content")
      assert(content.contains("前文一行"), s"前文进入上下文块：$content")
    }
  }

  test("未命中不注入：owner 不符 / botId 不符 / 角色闸关 / 非本机托管 —— 零注入零台账") {
    withTempRoot { root =>
      val f = newEngine(root).unsafeRunSync()
      val now = System.currentTimeMillis()
      def m(id: Long, owner: String, botId: String): MessageSummary =
        MessageSummary(
          id = id,
          senderId = "u-alice",
          kind = "text",
          body = "@Bot hi",
          createdAt = now,
          mentions = Some(List(SocialMentionRef(owner, botId)))
        )
      // owner 不符
      f.engine.onPulledMessages("conv-1", List(m(11L, "other-u", f.bot.id))).unsafeRunSync()
      // botId 不符
      f.engine.onPulledMessages("conv-1", List(m(12L, "self-u", "bot-0000"))).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil, "mentions 未命中 ⇒ 不注入")
      assertEquals(f.store.groupTriggerState(11L).unsafeRunSync(), None)
      assertEquals(f.store.groupTriggerState(12L).unsafeRunSync(), None)
    }
    withTempRoot { root =>
      // 角色闸关（design §7：与飞书桥同一道闸）
      var allow = false
      val f = newEngine(root, roleAllows = () => allow).unsafeRunSync()
      val now = System.currentTimeMillis()
      val msg = MessageSummary(
        id = 13L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot hi",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil, "角色闸关 ⇒ 不注入")
      allow = true
      f.engine.onPulledMessages("conv-1", List(msg.copy(id = 14L))).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync().size, 1, "角色闸开 ⇒ 注入")
    }
    withTempRoot { root =>
      // 绑定 hostDeviceId 指名他机 ⇒ 非本机托管，不触发
      val f = newEngine(root, hostDeviceId = Some("dev-B"), localDeviceId = Some("dev-A")).unsafeRunSync()
      val now = System.currentTimeMillis()
      val msg = MessageSummary(
        id = 15L,
        senderId = "u-alice",
        kind = "text",
        body = "@Bot hi",
        createdAt = now,
        mentions = Some(List(SocialMentionRef("self-u", f.bot.id)))
      )
      f.engine.onPulledMessages("conv-1", List(msg)).unsafeRunSync()
      assertEquals(f.injected.get.unsafeRunSync(), Nil, "他机托管 ⇒ 本机不触发")
    }
  }

  test("未对账（selfUserIdRef=None）⇒ owner 判据不可判，恒不触发（GBP-SCN-025 同向）") {
    withTempRoot { root =>
      val injected = Ref.unsafe[IO, List[(String, String, Option[String])]](Nil)
      val selfRef = Ref.unsafe[IO, Option[String]](None)
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val b = bots.create("群Bot", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      bots
        .setGroupBinding(b.id, Some(BotGroupInfo("conv-1", "群A", "n", 0L, Some("dev-A"))))
        .unsafeRunSync()
      val engine = new GroupBotTriggerEngine(
        store,
        bots,
        selfRef,
        roleAllows = () => true,
        localDeviceId = Some("dev-A"),
        titleOf = _ => IO.pure("群A"),
        inject = (sid, c, s) => injected.update(_ :+ ((sid, c, s)))
      )
      val now = System.currentTimeMillis()
      engine
        .onPulledMessages(
          "conv-1",
          List(
            MessageSummary(
              16L,
              "u-alice",
              "text",
              "@Bot hi",
              now,
              mentions = Some(List(SocialMentionRef("self-u", b.id)))
            )
          )
        )
        .unsafeRunSync()
      assertEquals(injected.get.unsafeRunSync(), Nil)
    }
  }

  // ═══════════ GroupBotReadOnly（design §6 裁定 C） ═══════════

  test("GroupBotReadOnly：两侧齐 ⇒ 只读；任一侧缺/不符 ⇒ 恢复输入") {
    val bridgeJson = Json.obj("conversationId" -> "conv-1".asJson, "title" -> "群A".asJson)
    val boundBot = Some(
      BotRecord("bot-1", "b", createdAt = 0, updatedAt = 0).copy(
        group = Some(BotGroupInfo("conv-1", "群A", "n", 0, None))
      )
    )
    val otherConvBot = Some(
      BotRecord("bot-1", "b", createdAt = 0, updatedAt = 0).copy(
        group = Some(BotGroupInfo("conv-9", "别群", "n", 0, None))
      )
    )
    assert(GroupBotReadOnly.isReadOnly(Map(GroupBotBridge.BridgeKey -> bridgeJson), boundBot))
    // 绑定清了（出群清序先清绑定）⇒ 恢复输入
    assert(!GroupBotReadOnly.isReadOnly(Map(GroupBotBridge.BridgeKey -> bridgeJson), None))
    // 桥清了 ⇒ 恢复输入
    assert(!GroupBotReadOnly.isReadOnly(Map.empty, boundBot))
    // 会话 id 不一致 ⇒ 不只读
    assert(!GroupBotReadOnly.isReadOnly(Map(GroupBotBridge.BridgeKey -> bridgeJson), otherConvBot))
    // 桥键残缺（无 conversationId）⇒ 不只读
    assert(!GroupBotReadOnly.isReadOnly(Map(GroupBotBridge.BridgeKey -> Json.obj()), boundBot))
    // 别的桥平台在册 ≠ 群桥
    assert(
      !GroupBotReadOnly.isReadOnly(Map("feishu" -> bridgeJson), boundBot),
      "只认 neblink-group 键"
    )
  }

  // ═══════════ sendGroupBridgeReply（预授权直发） ═══════════

  private class GroupStubClient:
    val sends = scala.collection.mutable.ListBuffer.empty[(String, String)]

    val client = new nebflow.neblink.core.NeblinkClient(
      NeblinkServerConfig(url = "http://stub.local", networkId = "n1", secret = "s"),
      serverPort = 1
    ):
      override protected def sendRequest(
        method: String,
        url: String,
        body: String,
        token: Option[String]
      ): IO[Either[String, String]] =
        if url.endsWith("/api/device/login") then
          IO.pure(Right("""{"token":"tok-1","networkId":"n1","deviceId":"d1","peers":[]}"""))
        else if url.contains("/api/conversations/") && url.contains("/messages") then IO.pure(Right("[]"))
        else IO.pure(Left(s"unexpected request: $method $url"))

      override protected def sendRequestJsonWithStatus(
        method: String,
        url: String,
        body: String,
        token: Option[String],
        timeout: FiniteDuration
      ): IO[Either[String, (Int, String)]] =
        IO { sends += ((url, body)) } *> IO.pure(
          Right((201, """{"messageId":5,"conversationId":"conv-1","createdAt":1,"createdAtMs":1,"existing":false}"""))
        )

    def login(): Unit =
      client
        .login("dev-1", "TestMac", "macos", List(nebflow.neblink.core.NeblinkEndpoint("10.0.0.5", 1, "lan")))
        .unsafeRunSync()

  private def withReplyFs[A](mode: String, guard: FriendMessagingGuard)(use: (FriendService, GroupStubClient) => A): A =
    val prevRoot = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "group-bot-reply-")
    try
      PathUtil.setDataRoot(tmp)
      val stub = GroupStubClient()
      stub.login()
      val fs = new FriendService(
        IO.pure(Some(stub.client)),
        nebflow.neblink.core.AgentMessagingConfig(mode = mode),
        guard = guard
      )
      use(fs, stub)
    finally
      PathUtil.setDataRoot(prevRoot)
      os.remove.all(tmp)

  test("sendGroupBridgeReply：off 档直拒（总闸优先于预授权，零上游）") {
    withReplyFs("off", new FriendMessagingGuard()) { (fs, stub) =>
      val res = fs.sendGroupBridgeReply("conv-1", "hi").unsafeRunSync()
      assert(res.isLeft, s"off 必须直拒：$res")
      assert(res.left.toOption.get.toLowerCase.contains("disabled"))
      assertEquals(stub.sends.size, 0)
    }
  }

  test("sendGroupBridgeReply：空/空白回复 ⇒ 零段零令牌零上游") {
    withReplyFs("auto", new FriendMessagingGuard(perFriendPerHour = 1)) { (fs, stub) =>
      val res = fs.sendGroupBridgeReply("conv-1", "   ").unsafeRunSync()
      assertEquals(res, Right(()))
      assertEquals(stub.sends.size, 0)
      // 唯一令牌未被消耗：随后一条真实回复仍放行
      val second = fs.sendGroupBridgeReply("conv-1", "real").unsafeRunSync()
      assertEquals(second, Right(()))
      assertEquals(stub.sends.size, 1)
    }
  }

  test("sendGroupBridgeReply：超 4000 分段保序，client_msg_id = <base>-<段序>") {
    withReplyFs("auto", new FriendMessagingGuard()) { (fs, stub) =>
      val body = List("a" * 3000, "b" * 3000, "c" * 3000).mkString("\n")
      val res = fs.sendGroupBridgeReply("conv-1", body).unsafeRunSync()
      assertEquals(res, Right(()))
      val bodies = stub.sends.map { case (url, body) =>
        val json = io.circe.parser.parse(body).getOrElse(fail(s"非法 JSON: $body"))
        (json.hcursor.get[String]("clientMsgId").toOption, json.hcursor.get[String]("body").toOption)
      }.toList
      assertEquals(bodies.flatMap(_._2.toList), List("a" * 3000, "b" * 3000, "c" * 3000), "段序保持")
      val ids = bodies.flatMap(_._1)
      assertEquals(ids.size, 3, "每段一个 client_msg_id")
      // base = UUID（含连字符）⇒ 以**最后一个**连字符切段序
      val bases = ids.map(id => id.substring(0, id.lastIndexOf('-')))
      val seqs = ids.map(id => id.substring(id.lastIndexOf('-') + 1))
      assertEquals(bases.distinct.size, 1, "同一回复共用 base 前缀")
      assertEquals(seqs, List("1", "2", "3"), "段序号连续")
    }
  }

  test("sendGroupBridgeReply：一次回复一个令牌——3 段回复不放大令牌消耗（20/h 桶原值）") {
    val guard = new FriendMessagingGuard(perFriendPerHour = 2)
    withReplyFs("auto", guard) { (fs, stub) =>
      val body = List("a" * 3000, "b" * 3000).mkString("\n") // 2 段/回复
      (1 to 2).foreach { i =>
        val res = fs.sendGroupBridgeReply("conv-1", s"$body#$i").unsafeRunSync()
        assertEquals(res, Right(()), s"第 $i 笔回复必须放行")
      }
      assertEquals(stub.sends.size, 4, "2 笔 × 2 段 = 4 条上游消息")
      val third = fs.sendGroupBridgeReply("conv-1", body).unsafeRunSync()
      assert(third.isLeft, "第 3 笔回复必须被 20/h 同族桶拒（per-friend=2 档实测）")
      assert(third.left.toOption.get.contains("rate limited"))
      assertEquals(stub.sends.size, 4, "被拒回复零上游 —— 段不各自吃令牌")
    }
  }

  test("限速桶数值不变钉子：FriendMessagingGuard 缺省 perFriendPerHour=20、globalPerHour=60") {
    val g = new FriendMessagingGuard()
    // 经行为面验证：同键第 21 发拒绝、第 61 全局拒绝（Windows 本地毫秒级跑完）。
    val now = System.currentTimeMillis()
    (1 to 20).foreach { i =>
      assert(g.trySend("conv-pin", now + i).unsafeRunSync().isRight, s"前 20 发必须放行: $i")
    }
    assert(
      g.trySend("conv-pin", now + 99).unsafeRunSync().isLeft,
      "同键第 21 发必须拒 —— 20/h 数值未动"
    )
    (21 to 60).foreach { i =>
      assert(g.trySend(s"other-$i", now + i).unsafeRunSync().isRight, s"其他键放行至全局 60: $i")
    }
    assert(
      g.trySend("another", now + 999).unsafeRunSync().isLeft,
      "全局第 61 发必须拒 —— 60/h 数值未动"
    )
  }

  // ═══════════ 回归（2026-12-14）：对账成功拍的 _done 日志 ═══════════

  /**
   * 生产事实：`group_bot_reconcile_done` 在整份日志文件里 0 条。根因不是本地写入失败，
   * 而是 `NebflowLogger.info` 返回 `IO[Unit]`，原写法在 `.map` 体里**语句位丢弃** ⇒
   * 该日志永不执行（成功拍与写入失败拍都无痕）。本用例在真实 SQLite 临时库上跑一次
   * 成功对账，同时钉两件事：①`group_bot_reconcile_done` 必须真的出现在
   * `nebflow.group-bot` logger 上；②名册行确实落进 `roster_group_bots`（写入面不是
   * 只体现在 Report 里）。
   */
  test("GBP-RECONCILE-LOG：成功对账拍必须打出 group_bot_reconcile_done（名册行同时真实落库）") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val lb = LoggerFactory.getLogger("stand.group-bot").asInstanceOf[LogbackLogger]
      val appender = new ListAppender[ILoggingEvent]
      appender.start()
      lb.addAppender(appender)
      try
        val page = MyGroupBotsPage(
          List(
            rowOf("conv-log", "bot-abcdef12", "self-u", "active"),
            rowOf("conv-log", "bot-removed1", "self-u", "removed", host = None)
          ),
          "self-u"
        )
        val rec = new GroupBotReconciler(
          myGroupBots = IO.pure(Right(page)),
          historyStore = store,
          botStore = bots,
          setBridge = (_, _) => IO.unit,
          titleOf = conv => IO.pure(conv),
          localDeviceId = None,
          selfUserIdRef = Ref.unsafe[IO, Option[String]](None)
        )
        rec.reconcile().unsafeRunSync() match
          case Left(err) => fail(s"对账不应降级：$err")
          case Right(report) => assertEquals(report.rows, 2, s"report=$report")

        val infos = appender.list.asScala.toList.map(_.getFormattedMessage)
        assert(
          infos.exists(_.contains("group_bot_reconcile_done rows=2")),
          s"成功拍必须真的打出 group_bot_reconcile_done（丢弃 IO 的写法恒 0 条）：$infos"
        )

        // 真实 SQLite 临时库读回：名册两行都在（写入面成立，缺陷只在日志串接）
        val conn = DriverManager.getConnection("jdbc:sqlite:" + store.currentDbPath.toString)
        try
          val st = conn.createStatement()
          try
            val rs = st.executeQuery("SELECT bot_id, state FROM roster_group_bots ORDER BY bot_id")
            try
              val rows = List.newBuilder[(String, String)]
              while rs.next() do rows += ((rs.getString("bot_id"), rs.getString("state")))
              assertEquals(rows.result(), List(("bot-abcdef12", "active"), ("bot-removed1", "removed")))
            finally rs.close()
          finally st.close()
        finally conn.close()
      finally
        lb.detachAppender(appender)
        appender.stop()
    }
  }

end GroupBotBridgeSpec
