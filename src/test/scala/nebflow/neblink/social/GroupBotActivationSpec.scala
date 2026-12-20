package nebflow.neblink.social

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.BotStore
import nebflow.neblink.core.FriendCodecs.{MyGroupBotRow, MyGroupBotsPage}
import org.slf4j.LoggerFactory

import scala.jdk.CollectionConverters.*

/**
 * 群聊 Bot 批4 项5（入群链路收口，GBP-REQ-012 / GBP-SCN-031 / GBP-SCN-032）引擎侧装配钉子：
 *   - [[GroupBotActivationEngine]]：approved + 本机有 Bot ⇒ 预绑定并自动 activate，成功保留
 *     绑定转 active；失败回滚预绑定 + 可读原因 + 可 retry；非本机/非本人/pending/过期不调用；
 *   - [[GroupBotSyncCycle]]：拍序 = 对账 → 取名册页 → 激活 → 有激活成功再对账；状态帧外推；
 *     CAS 防并发（拍内再次 runOnce 跳过）；降级页零广播；
 *   - `readMine`：三态 + 7 天失效（本地相位 expired）+ 本机 Bot + 激活错误/重试面；
 *   - 状态文件读写 fail-safe（缺文件/坏文件 ⇒ 空表；写后读回）。
 */
class GroupBotActivationSpec extends munit.FunSuite:

  private val Day = 24L * 3600L * 1000L
  private val Now = 1_700_000_000_000L

  private def withTempRoot(test: os.Path => Unit): Unit =
    val tmp = os.temp.dir(prefix = "group-bot-activation-spec-")
    try test(tmp)
    finally os.remove.all(tmp)

  private def newBot(bots: BotStore, name: String, sid: String) =
    bots.create(name, sessionId = Some(sid)).unsafeRunSync() match
      case Right(b) => b
      case Left(e) => fail(s"bot create failed: $e")

  private def capturedGroupBotLogs[A](body: => A): (A, List[String]) =
    val lg = LoggerFactory.getLogger("stand.group-bot").asInstanceOf[LogbackLogger]
    val app = new ListAppender[ILoggingEvent]()
    app.start()
    lg.addAppender(app)
    try
      val out = body
      (out, app.list.asScala.toList.map(_.getFormattedMessage))
    finally lg.detachAppender(app)

  test("GBP-SCN-031：approved 且本机有该 Bot ⇒ 预绑定并自动 activate，成功转 active；失败回滚绑定且带可读原因可重试") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val bot = newBot(bots, "群Bot", "sid-1")
      val selfRef = Ref.unsafe[IO, Option[String]](Some("self-u"))
      val bridges = Ref.unsafe[IO, Map[String, Option[Json]]](Map.empty)
      val calls = Ref.unsafe[IO, List[(String, String, String, Option[String])]](Nil)
      val attempt = Ref.unsafe[IO, Int](0)
      val activateApi = (conv: String, owner: String, botId: String, host: Option[String]) =>
        calls.update(_ :+ ((conv, owner, botId, host))) *>
          attempt.modify(n => (n + 1, n + 1)).flatMap { n =>
            if n == 1 then IO.pure(Right((409, """{"error":"invalid_bot_state"}""")))
            else IO.pure(Right((200, """{"ok":true,"state":"active","selfUserId":"self-u"}""")))
          }
      val rows = List(MyGroupBotRow("conv-1", "self-u", bot.id, "Bot甲", "approved", Some("dev-A"), Now - 1000L))
      store.upsertRosterGroupBots(rows).unsafeRunSync().fold(e => fail(s"seed roster failed: $e"), identity)
      val engine = new GroupBotActivationEngine(
        historyStore = store,
        botStore = bots,
        setBridge = (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        titleOf = _ => IO.pure("群A"),
        activateApi = activateApi,
        localDeviceId = Some("dev-A"),
        selfUserIdRef = selfRef,
        statePath = Some(root / "group-bot-activate.json"),
        nowMs = () => Now
      )

      // 第一次：服务端 409 invalid_bot_state ⇒ 回滚本地预绑定 + 可读原因 + attempts=1
      val (states, logs1) =
        capturedGroupBotLogs(engine.activateApproved(MyGroupBotsPage(rows, "self-u")).unsafeRunSync())
      assertEquals(states.size, 1)
      val failed = states.head
      assertEquals(failed.status, "failed")
      assertEquals(failed.attempts, 1)
      assert(
        failed.error.exists(e => e.contains("invalid_bot_state") && e.contains("approved")),
        s"可读原因应含 invalid_bot_state 语义：${failed.error}"
      )
      assertEquals(bots.get(bot.id).unsafeRunSync().get.group, None, "失败必须回滚本地绑定")
      assertEquals(bridges.get.unsafeRunSync().get(bot.sessionId).flatten, None, "失败必须回滚桥配置")
      assert(logs1.exists(_.contains("group_bot_activate_failed")), s"失败必须留日志：$logs1")
      // 预绑定确实发生过：调用顺序 = 先写绑定（此时同名群写入）再 activate；此处检查 activate 被调用一次且参数正确
      assertEquals(calls.get.unsafeRunSync(), List(("conv-1", "self-u", bot.id, Some("dev-A"))))

      // 手动重试：第二次 200 ⇒ active、本地绑定与桥保留、attempts=2、无错误
      val (retried, logs2) = capturedGroupBotLogs(engine.retry("conv-1", bot.id).unsafeRunSync())
      retried match
        case Left(err) => fail(s"重试应成功：$err")
        case Right(st) =>
          assertEquals(st.status, "active")
          assertEquals(st.attempts, 2)
          assertEquals(st.error, None)
      val bound = bots.get(bot.id).unsafeRunSync().get.group.getOrElse(fail("成功必须保留本地绑定"))
      assertEquals(bound.conversationId, "conv-1")
      assertEquals(bound.title, "群A")
      assertEquals(bound.displayName, "Bot甲")
      assertEquals(bound.hostDeviceId, Some("dev-A"))
      val bridgeCfg = bridges.get.unsafeRunSync().get(bot.sessionId).flatten.getOrElse(fail("成功必须保留桥配置"))
      assertEquals(bridgeCfg.hcursor.downField("conversationId").as[String].toOption, Some("conv-1"))
      assert(logs2.exists(_.contains("group_bot_activated")), s"成功必须留日志：$logs2")
      assertEquals(calls.get.unsafeRunSync().size, 2)
      // 持久化：激活状态文件已落盘并可读回
      val saved = GroupBotActivationEngine.loadState(root / "group-bot-activate.json").unsafeRunSync()
      assert(saved.values.exists(s => s.botId == bot.id && s.status == "active"), s"状态文件应留 active：$saved")
    }

    // 首次即成功路径：预绑定 → activate 一次 → 保留绑定、attempts=1、error=None
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val bot = newBot(bots, "群Bot", "sid-2")
      val selfRef = Ref.unsafe[IO, Option[String]](Some("self-u"))
      val bridges = Ref.unsafe[IO, Map[String, Option[Json]]](Map.empty)
      val calls = Ref.unsafe[IO, Int](0)
      val rows = List(MyGroupBotRow("conv-2", "self-u", bot.id, "Bot乙", "approved", None, Now - 1000L))
      val engine = new GroupBotActivationEngine(
        store,
        bots,
        (sid, cfg) => bridges.update(_ + (sid -> cfg)),
        _ => IO.pure("群B"),
        (_, _, _, _) => calls.update(_ + 1).as(Right((200, """{"ok":true}"""))),
        Some("dev-A"),
        selfRef,
        nowMs = () => Now
      )
      val states = engine.activateApproved(MyGroupBotsPage(rows, "self-u")).unsafeRunSync()
      assertEquals(states.map(_.status), List("active"))
      assertEquals(states.head.attempts, 1)
      assertEquals(states.head.error, None)
      assertEquals(calls.get.unsafeRunSync(), 1)
      assertEquals(bots.get(bot.id).unsafeRunSync().get.group.map(_.conversationId), Some("conv-2"))
      assertEquals(
        bridges.get.unsafeRunSync().get(bot.sessionId).flatten.get.hcursor.downField("title").as[String].toOption,
        Some("群B")
      )
    }
  }

  test("GBP-SCN-031b：非本机 Bot / 非本人 owner / pending / 过期 ⇒ 不调用 activate；错误码映射可读原因") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val localBot = newBot(bots, "本机Bot", "sid-1")
      val selfRef = Ref.unsafe[IO, Option[String]](Some("self-u"))
      val calls = Ref.unsafe[IO, Int](0)
      val rows = List(
        // 非本人 owner（即使本机有同名 Bot）⇒ 不进入候选
        MyGroupBotRow("conv-x", "other-u", localBot.id, "他人Bot", "approved", None, Now - 1000L),
        // 本人 approved 但本机没有该 botId ⇒ 不调用 activate（非托管设备）
        MyGroupBotRow("conv-y", "self-u", "bot-not-here", "缺席Bot", "approved", None, Now - 1000L),
        // pending ⇒ 不调用
        MyGroupBotRow("conv-p", "self-u", localBot.id, "待批Bot", "pending", None, Now - 1000L),
        // 超过 7 天 ⇒ 本地失效，不调用
        MyGroupBotRow("conv-e", "self-u", localBot.id, "过期Bot", "approved", None, Now - 8 * Day),
        // 服务端已标 system:expired 的 removed ⇒ 不调用
        MyGroupBotRow(
          "conv-r",
          "self-u",
          localBot.id,
          "服务端过期",
          "removed",
          None,
          Now - 1000L,
          removedBy = Some("system:expired")
        )
      )
      val engine = new GroupBotActivationEngine(
        store,
        bots,
        (_, _) => IO.unit,
        _ => IO.pure("群"),
        (_, _, _, _) => calls.update(_ + 1).as(Right((200, "{}"))),
        Some("dev-A"),
        selfRef,
        nowMs = () => Now
      )
      val states = engine.activateApproved(MyGroupBotsPage(rows, "self-u")).unsafeRunSync()
      assertEquals(states, Nil, "无候选 ⇒ 零状态变化")
      assertEquals(calls.get.unsafeRunSync(), 0, "非本机/非本人/pending/过期均不得调用 activate")
      assertEquals(bots.get(localBot.id).unsafeRunSync().get.group, None, "零本地绑定写入")

      // 错误码 → 可读原因映射（GBP-SCN-031 可读原因）
      assert(GroupBotActivationEngine.readableReason(403, """{"error":"forbidden"}""").contains("创建者本人"))
      assert(GroupBotActivationEngine.readableReason(409, """{"error":"invalid_bot_state"}""").contains("approved"))
      assert(GroupBotActivationEngine.readableReason(410, """{"error":"bot_invite_expired"}""").contains("7 天"))
      assert(GroupBotActivationEngine.readableReason(404, """{"error":"bot_not_found"}""").contains("bot_not_found"))
      assert(GroupBotActivationEngine.readableReason(403, """{"error":"not_member"}""").contains("不在该群"))
      assert(GroupBotActivationEngine.readableReason(500, """{"error":"boom"}""").contains("boom"))
      assert(GroupBotActivationEngine.readableReason(502, "not-json").contains("HTTP 502"))
    }
  }

  test("GBP-SCN-032：本地名册视图对创建者可见 pending/approved/active 三态，过期同步为 expired") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val bApproved = newBot(bots, "approved-bot", "sid-a")
      val bActive = newBot(bots, "active-bot", "sid-b")
      val selfRef = Ref.unsafe[IO, Option[String]](Some("self-u"))
      val calls = Ref.unsafe[IO, Int](0)
      val rows = List(
        MyGroupBotRow("conv-p", "self-u", "bot-pending", "待批Bot", "pending", None, Now - 1000L),
        MyGroupBotRow("conv-a", "self-u", bApproved.id, "已批Bot", "approved", Some("dev-A"), Now - 1000L),
        MyGroupBotRow("conv-act", "self-u", bActive.id, "活跃Bot", "active", Some("dev-A"), Now - 1000L),
        MyGroupBotRow("conv-exp", "self-u", "bot-expired", "过期Bot", "approved", None, Now - 8 * Day),
        MyGroupBotRow(
          "conv-rm",
          "self-u",
          "bot-rm",
          "移除Bot",
          "removed",
          None,
          Now - 1000L,
          removedBy = Some("system:expired")
        )
      )
      store.upsertRosterGroupBots(rows).unsafeRunSync().fold(e => fail(s"seed failed: $e"), identity)
      val engine = new GroupBotActivationEngine(
        store,
        bots,
        (_, _) => IO.unit,
        c => IO.pure(s"群-$c"),
        (_, _, _, _) => calls.update(_ + 1).as(Right((200, """{"ok":true}"""))),
        Some("dev-A"),
        selfRef,
        nowMs = () => Now
      )
      val json = engine.readMine().unsafeRunSync().fold(e => fail(s"readMine 失败：$e"), identity)
      assertEquals(json.hcursor.downField("selfUserId").as[String].toOption, Some("self-u"))
      val items = json.hcursor.downField("bots").as[List[Json]].toOption.getOrElse(fail("bots 数组缺失"))
      assertEquals(items.size, 5)
      def item(botId: String): Json =
        items.find(_.hcursor.downField("botId").as[String].toOption.contains(botId)).getOrElse(fail(s"缺行 $botId"))
      def str(o: Json, k: String): String = o.hcursor.downField(k).as[String].toOption.getOrElse(fail(s"缺字段 $k"))
      def bool(o: Json, k: String): Boolean = o.hcursor.downField(k).as[Boolean].toOption.getOrElse(fail(s"缺布尔 $k"))

      // 三态对创建者可见
      assertEquals(str(item("bot-pending"), "state"), "pending")
      assertEquals(str(item("bot-pending"), "phase"), "pending")
      assertEquals(str(item(bApproved.id), "state"), "approved")
      assertEquals(str(item(bApproved.id), "phase"), "approved")
      assertEquals(str(item(bActive.id), "state"), "active")
      assertEquals(str(item(bActive.id), "phase"), "active")
      // 7 天失效同步为 expired（本地相位；服务端行仍是 approved），system:expired removed 也归 expired
      assertEquals(str(item("bot-expired"), "state"), "approved")
      assertEquals(str(item("bot-expired"), "phase"), "expired")
      assertEquals(str(item("bot-rm"), "phase"), "expired")
      assertEquals(str(item("bot-rm"), "removedBy"), "system:expired")
      // 本机 Bot 信息 + canActivate（仅 approved ∧ 本机有该 Bot）
      assert(bool(item(bApproved.id), "canActivate"), "approved + 本机有该 Bot ⇒ 可激活")
      assert(
        item(bApproved.id).hcursor.downField("localBot").downField("exists").as[Boolean].toOption.contains(true),
        "localBot.exists 应 true"
      )
      assert(
        item("bot-pending").hcursor.downField("localBot").downField("exists").as[Boolean].toOption.contains(false),
        "本机无该 Bot ⇒ localBot.exists=false"
      )
      assert(!bool(item("bot-pending"), "canActivate"), "pending 不可激活")
      assert(!bool(item("bot-expired"), "canActivate"), "过期不可激活")
      assertEquals(str(item(bActive.id), "title"), s"群-conv-act")

      // 失效 / pending / 本机无 Bot 的候选集 ⇒ 不调用 activate
      val nonActivatable = MyGroupBotsPage(
        rows.filterNot(_.botId == bApproved.id).filterNot(_.botId == bActive.id),
        "self-u"
      )
      assertEquals(engine.activateApproved(nonActivatable).unsafeRunSync(), Nil)
      assertEquals(calls.get.unsafeRunSync(), 0, "pending/过期/本机无 Bot 不得调用 activate")

      // 激活 approved 行后视图给出 activation.status=active 且 canActivate 翻 false（直至下拍对账刷 state）
      val states = engine.activateApproved(MyGroupBotsPage(rows, "self-u")).unsafeRunSync()
      assertEquals(states.map(_.status), List("active"))
      assertEquals(calls.get.unsafeRunSync(), 1)
      val after = engine.readMine().unsafeRunSync().fold(e => fail(s"readMine 失败：$e"), identity)
      val afterItems = after.hcursor.downField("bots").as[List[Json]].toOption.get
      val approvedAfter = afterItems
        .find(_.hcursor.downField("botId").as[String].toOption.contains(bApproved.id))
        .getOrElse(fail("缺 approved 行"))
      assertEquals(
        approvedAfter.hcursor.downField("activation").downField("status").as[String].toOption,
        Some("active")
      )
      assert(
        approvedAfter.hcursor.downField("canActivate").as[Boolean].toOption.contains(false),
        "已激活成功 ⇒ 不再显示可激活"
      )
    }
  }

  test("GBP-SCN-031c：GroupBotSyncCycle 顺序=对账→取名册页→激活→再对账；有激活成功才广播状态帧；并发拍跳过") {
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      val bots = new BotStore(root / "bots" / "bots.json")
      val bot = newBot(bots, "同步Bot", "sid-s")
      val selfRef = Ref.unsafe[IO, Option[String]](Some("self-u"))
      val apiCalls = Ref.unsafe[IO, Int](0)
      val rows = List(MyGroupBotRow("conv-s", "self-u", bot.id, "同步Bot", "approved", None, Now - 1000L))
      val page = MyGroupBotsPage(rows, "self-u")
      val engine = new GroupBotActivationEngine(
        store,
        bots,
        (_, _) => IO.unit,
        _ => IO.pure("群S"),
        (_, _, _, _) => apiCalls.update(_ + 1).as(Right((200, """{"ok":true}"""))),
        Some("dev-A"),
        selfRef,
        nowMs = () => Now
      )
      val reconciles = Ref.unsafe[IO, Int](0)
      val broadcasts = Ref.unsafe[IO, List[Json]](Nil)

      // 正常拍：对账 1 → 取页 → 激活 1 次 → 再对账 1（共 2）→ 广播 1 帧 active
      val cycle = new GroupBotSyncCycle(
        reconcileOnce = reconciles.update(_ + 1),
        fetchPage = IO.pure(Right(page)),
        activation = engine,
        broadcast = j => broadcasts.update(_ :+ j)
      )
      cycle.runOnce.unsafeRunSync()
      assertEquals(reconciles.get.unsafeRunSync(), 2, "激活成功后必须再对账一次")
      assertEquals(apiCalls.get.unsafeRunSync(), 1)
      val frames = broadcasts.get.unsafeRunSync()
      assertEquals(frames.size, 1)
      assertEquals(frames.head.hcursor.get[String]("type").toOption, Some("groupBotStateChanged"))
      assertEquals(frames.head.hcursor.get[String]("status").toOption, Some("active"))
      assertEquals(frames.head.hcursor.get[String]("botId").toOption, Some(bot.id))

      // 降级页（Left）⇒ 只对账一次、零广播
      reconciles.set(0).unsafeRunSync()
      broadcasts.set(Nil).unsafeRunSync()
      val degraded = new GroupBotSyncCycle(
        reconcileOnce = reconciles.update(_ + 1),
        fetchPage = IO.pure(Left("my-group-bots unavailable: 404")),
        activation = engine,
        broadcast = j => broadcasts.update(_ :+ j)
      )
      degraded.runOnce.unsafeRunSync()
      assertEquals(reconciles.get.unsafeRunSync(), 1, "降级拍仍先做一次对账")
      assertEquals(broadcasts.get.unsafeRunSync(), Nil, "降级拍零广播")

      // 并发拍：拍内再次 runOnce ⇒ 跳过（不递归、不叠加对账/激活）
      withTempRoot { root2 =>
        val store2 = new SocialHistoryStore(() => root2)
        val bots2 = new BotStore(root2 / "bots" / "bots.json")
        val bot2 = newBot(bots2, "并发Bot", "sid-c")
        val calls2 = Ref.unsafe[IO, Int](0)
        val rows2 = List(MyGroupBotRow("conv-c", "self-u", bot2.id, "并发Bot", "approved", None, Now - 1000L))
        val page2 = MyGroupBotsPage(rows2, "self-u")
        val engine2 = new GroupBotActivationEngine(
          store2,
          bots2,
          (_, _) => IO.unit,
          _ => IO.pure("群C"),
          (_, _, _, _) => calls2.update(_ + 1).as(Right((200, "{}"))),
          Some("dev-A"),
          selfRef,
          nowMs = () => Now
        )
        val rec2 = Ref.unsafe[IO, Int](0)
        // 拍内自触发：fetchPage 里再调一次同一 cycle 的 runOnce（CAS 应将其跳过）。
        val fetchRef = Ref.unsafe[IO, IO[Either[String, MyGroupBotsPage]]](IO.pure(Right(page2)))
        val cyc2 = new GroupBotSyncCycle(
          reconcileOnce = rec2.update(_ + 1),
          fetchPage = fetchRef.get.flatten,
          activation = engine2,
          broadcast = _ => IO.unit
        )
        fetchRef.set(cyc2.runOnce.as(Right(page2))).unsafeRunSync()
        cyc2.runOnce.unsafeRunSync()
        assertEquals(rec2.get.unsafeRunSync(), 2, "并发第二拍被 CAS 跳过（仅 对账+再对账 两次）")
        assertEquals(calls2.get.unsafeRunSync(), 1, "activate 仍只调用一次")
      }
    }
  }

  test("GBP-SCN-031d：激活状态文件 fail-safe（缺文件空表 / 坏文件空表 / 写后读回）") {
    withTempRoot { root =>
      val p = root / "group-bot-activate.json"
      assertEquals(GroupBotActivationEngine.loadState(p).unsafeRunSync(), Map.empty)
      os.write.over(p, "{not json", createFolders = true)
      assertEquals(GroupBotActivationEngine.loadState(p).unsafeRunSync(), Map.empty)
      val st = GroupBotActivateState("conv-1", "self-u", "bot-1", "failed", Some("原因"), 2, Now)
      val key = GroupBotActivationEngine.stateKey("conv-1", "self-u", "bot-1")
      GroupBotActivationEngine.saveState(p, Map(key -> st)).unsafeRunSync()
      assertEquals(GroupBotActivationEngine.loadState(p).unsafeRunSync(), Map(key -> st))
    }
  }
