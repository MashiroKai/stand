package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.*
import io.circe.parser.*
import io.circe.syntax.*
import nebflow.core.*
import nebflow.neblink.core.MessageSummary
import nebflow.neblink.social.SocialHistoryStore
import nebflow.shared.*
import nebflow.neblink.core.SenderBotIdentity

import java.lang.reflect.{InvocationHandler, Method, Proxy}
import scala.collection.mutable.ListBuffer

/**
 * 群聊 Bot 批2 补令（tasks.md 批2 第9条，design D3「避免读到不在的群」）：
 * SocialRead 三 action 的群绑定硬闸（GBP-SCN-014）——
 *   1. 已群绑定 Bot 会话：读取面收窄到绑定群（read 绑定群 Right / 其它群与好友会话
 *      Left GROUP_READ_OUT_OF_BINDING / list 只见绑定群行 / search 下沉 scope=group
 *      + targetId=绑定群，scope=friend·device 与 targetId 越界显式拒绝）；
 *   2. 非群绑定会话（无 Bot 行会话、无绑定 Bot 会话）：读取面逐字现状，零收窄。
 * 闸落在工具执行面（executeCall 之后的三 handler），不靠提示词约束。
 */
final class SocialReadGroupBindingSpec extends munit.FunSuite:

  private def withTempDir(prefix: String)(fn: os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = prefix)
    try fn(dir)
    finally os.remove.all(dir)

  /** 会话 id（bot-sess-* 不在 BackgroundAgentPrefixes ⇒ 过 SocialRead 授权面）。 */
  private val BoundSid = "bot-sess-x"
  private val UnboundBotSid = "bot-sess-y"
  private val PlainSid = "root-sess-z"

  private def seedStore(root: os.Path): SocialHistoryStore =
    val store = new SocialHistoryStore(() => root)
    val g1 = (10L to 12L).map { i =>
      MessageSummary(
        id = i,
        senderId = "u-bob",
        kind = "text",
        body = s"g1 message #$i${if i == 11L then " needle" else ""}",
        createdAt = 1000L * i
      )
    }.toList
    val g2 = (20L to 21L).map { i =>
      MessageSummary(
        id = i,
        senderId = "u-carol",
        kind = "text",
        body = s"g2 message #$i${if i == 21L then " needle" else ""}",
        createdAt = 1000L * i
      )
    }.toList
    val fr = (1L to 2L).map { i =>
      MessageSummary(
        id = i,
        senderId = "u-alice",
        kind = "text",
        body = s"friend message #$i${if i == 2L then " needle" else ""}",
        createdAt = 1000L * i
      )
    }.toList
    assert(store.upsertMessages("conv-g1", "group", "conv-g1", "群A", g1).unsafeRunSync().isRight)
    assert(store.upsertMessages("conv-g2", "group", "conv-g2", "群B", g2).unsafeRunSync().isRight)
    assert(store.upsertMessages("conv-alice", "friend", "u-alice", "Alice", fr).unsafeRunSync().isRight)
    store

  /** 绑定 bot-sess-x ⇒ conv-g1；bot-sess-y 建 Bot 行但零绑定（读 BotStore 命中、group=None 支路）。 */
  private def seedBots(root: os.Path): Unit =
    val bots = new BotStore(root / "bots" / "bots.json")
    val bound = bots.create("群Bot", sessionId = Some(BoundSid)).unsafeRunSync().getOrElse(fail("create bound failed"))
    assert(
      bots.setGroupBinding(bound.id, Some(BotGroupInfo("conv-g1", "群A", "Bot甲", 11000L, None))).unsafeRunSync().isRight
    )
    val unbound = bots.create("普通Bot", sessionId = Some(UnboundBotSid)).unsafeRunSync().getOrElse(fail("create failed"))
    assertEquals(unbound.group, None)

  private final class SearchProbe:
    val calls = ListBuffer.empty[(String, String, Option[String], Option[String])]

  private def mkRuntime(
    store: SocialHistoryStore,
    probe: SearchProbe,
    remarks: Map[String, String]
  ): AgentRuntimePort =
    val fs = new FriendServicePort:
      override def searchUser(q: String): IO[Either[String, Json]] = IO.pure(Right(Json.Null))
      override def sendAsAgent(
        friendUserId: String,
        body: String,
        attachments: List[os.Path],
        senderBot: Option[SenderBotIdentity]
      ): IO[Either[String, String]] = IO.pure(Right("ok"))
      override def refreshFriends(): IO[FriendListResponse] = IO.pure(FriendListResponse(Nil, Nil, Nil))
      override def listGroups: IO[Either[String, List[GroupSummary]]] = IO.pure(Right(Nil))
      override def sendGroupAsAgent(
        groupId: String,
        body: String,
        senderBot: Option[SenderBotIdentity]
      ): IO[Either[String, String]] = IO.pure(Right("ok"))
      override def listFriends: IO[Either[String, FriendListResponse]] =
        IO.pure(Right(FriendListResponse(Nil, Nil, Nil)))
      override def listConversationEntries: IO[Either[String, List[SocialConversationEntry]]] =
        store.listOfflineConversations().map {
          case Left(err) => Left(err.message)
          case Right(convs) =>
            Right(convs.map { c =>
              val kind = c.kind
                .filter(SocialMessageLocator.ValidKinds.contains)
                .getOrElse(if c.conversationId.startsWith("grp-") then "group" else "friend")
              val r = remarks.get(c.friend.userId).filter(_.nonEmpty)
              val disp = r.orElse(Option(c.friend.displayName).filter(_.nonEmpty)).getOrElse(c.conversationId)
              SocialConversationEntry(
                conversationId = c.conversationId,
                kind = kind,
                displayName = disp,
                remark = r,
                peerId = c.friend.userId,
                unreadCount = c.unreadCount,
                lastMessageId = c.lastMessage.map(_.id),
                lastMessageAt = c.lastMessage.map(_.createdAt).getOrElse(0L),
                lastMessagePreview = c.lastMessage.map(_.body)
              )
            })
        }
      override def listMessagesWindow(
        conversationId: String,
        around: Option[Long],
        before: Option[Long],
        after: Option[Long],
        limit: Int
      ): IO[Either[String, SocialMessageWindow]] =
        store
          .listMessagesWindow(conversationId, around = around, before = before, after = after, limit = limit)
          .map(_.left.map(_.message))
      override def searchSocialByScope(
        query: String,
        scope: String,
        targetId: Option[String],
        targetName: Option[String]
      ): IO[Either[String, SocialSearchScanOutcome]] =
        IO { probe.calls.append((query, scope, targetId, targetName)); () }.flatMap { _ =>
          store.searchMessages(query, scope = scope, targetId = targetId, targetName = None, limit = 100).map {
            case Left(err) => Left(err.message)
            case Right(hits) =>
              val enriched = hits.map { h =>
                val key = if h.peerId.nonEmpty then h.peerId else h.conversationId
                val remarked =
                  remarks.get(key).orElse(remarks.get(h.conversationId)).filter(_.nonEmpty).getOrElse(h.sourceName)
                h.copy(sourceName = remarked)
              }
              val filtered = targetName match
                case None => enriched
                case Some(needle) =>
                  val low = needle.toLowerCase
                  enriched
                    .filter(h => h.sourceName.toLowerCase.contains(low) || h.conversationId.toLowerCase.contains(low))
              Right(SocialSearchScanOutcome(filtered, pages = 1, truncated = false, failed = false))
          }
        }
    val ns = new NeblinkServicePort:
      override def identity: IO[DeviceIdentityView] = IO.raiseError(new UnsupportedOperationException("unused"))
      override def peers: IO[List[PeerInfo]] =
        IO.pure(
          List(
            PeerInfo(deviceId = "dev-win", deviceName = "WinPC", platform = "windows", address = "", deviceSecret = "")
          )
        )
      override def scanNow: IO[List[PeerInfo]] = IO.pure(Nil)
      override def addDataHandler(handler: Json => IO[Unit]): IO[Unit] = IO.unit
      override def sendData(deviceId: String, channel: String, payload: Json): IO[Boolean] = IO.pure(true)
      override def relayClientOpt: Option[NeblinkClientPort] = None
      override private[nebflow] def httpBackend: sttp.client4.SyncBackend = null
      override def relayTunnelOpt: Option[RelayTunnelPort] = None
      override def presenceServiceOpt: Option[PresenceServicePort] = None
      override def syncIntervalSec: IO[Int] = IO.pure(30)
    val dbx = new DropboxServicePort[Unit]:
      override def sendText(
        deviceId: String,
        text: String,
        origin: String,
        senderBot: Option[nebflow.neblink.core.SenderBotIdentity]
      ): IO[Boolean] = IO.pure(true)
      override def sendLocalFiles(
        deviceId: String,
        files: List[os.Path],
        targetDir: Option[String],
        transportOverride: Option[Unit],
        acceptWait: scala.concurrent.duration.FiniteDuration,
        uploadWait: scala.concurrent.duration.FiniteDuration,
        origin: String,
        senderBot: Option[nebflow.neblink.core.SenderBotIdentity]
      ): IO[Either[AttachContract.AttachError, List[LocalFileOutcome]]] = IO.pure(Right(Nil))
      override def getHistory(deviceId: String): IO[List[DropboxMessage]] =
        IO.pure(
          if deviceId == "dev-win" then
            List(
              DropboxMessage(msgId = "d-1", direction = "out", kind = "text", ts = 500L, text = "device plain"),
              DropboxMessage(msgId = "d-2", direction = "in", kind = "text", ts = 1500L, text = "device needle")
            )
          else Nil
        )
      override def listDeviceIds: IO[List[String]] = IO.pure(List("dev-win"))
    Proxy
      .newProxyInstance(
        classOf[AgentRuntimePort].getClassLoader,
        Array(classOf[AgentRuntimePort]),
        new InvocationHandler:
          override def invoke(proxy: Any, method: Method, args: Array[AnyRef]): AnyRef =
            method.getName match
              case "friendService" => Some(fs)
              case "neblinkService" => Some(ns)
              case "dropboxService" => Some(dbx)
              case _ => null
      )
      .asInstanceOf[AgentRuntimePort]

  private def ctxFor(root: os.Path, sessionId: String, runtime: AgentRuntimePort): ToolContext =
    ToolContext(
      projectRoot = root.toString,
      sessionId = Some(sessionId),
      sessionName = Some("bot-helper"),
      sharedResources = Some(runtime)
    )

  private def call(input: JsonObject, ctx: ToolContext, root: os.Path) =
    SocialReadCore.executeCall(input, ctx, dataRootOverride = Some(root)).unsafeRunSync()

  test("群绑定 Bot 会话：read 绑定群可读（conversationId / 显式 kind=group / locator 三态）"):
    withTempDir("social-read-bind-") { root =>
      val store = seedStore(root)
      seedBots(root)
      val ctx = ctxFor(root, BoundSid, mkRuntime(store, SearchProbe(), Map.empty))
      val byConvId =
        call(
          JsonObject(
            "action" -> "read_messages".asJson,
            "conversationId" -> "conv-g1".asJson,
            "before" -> "12".asJson,
            "limit" -> 5.asJson
          ),
          ctx,
          root
        )
      assert(byConvId.isRight, clue(byConvId))
      val ids = parse(byConvId.toOption.get).toOption.get.hcursor.downField("messages").as[List[Json]].toOption.get
      assertEquals(ids.map(_.hcursor.get[String]("messageId").toOption.get), List("10", "11"))

      val byKind = call(
        JsonObject(
          "action" -> "read_messages".asJson,
          "conversationId" -> "conv-g1".asJson,
          "kind" -> "group".asJson,
          "before" -> "12".asJson,
          "limit" -> 5.asJson
        ),
        ctx,
        root
      )
      assert(byKind.isRight, clue(byKind))

      val byLocator =
        call(
          JsonObject(
            "action" -> "read_messages".asJson,
            "locator" -> "nfmsg://group/conv-g1?m=11".asJson,
            "limit" -> 10.asJson
          ),
          ctx,
          root
        )
      assert(byLocator.isRight, clue(byLocator))
      val locIds = parse(byLocator.toOption.get).toOption.get.hcursor.downField("messages").as[List[Json]].toOption.get
      assertEquals(locIds.map(_.hcursor.get[String]("messageId").toOption.get), List("10", "11", "12"))
    }

  test("群绑定 Bot 会话：read 绑定外群 / 好友会话 / 显式 kind≠group ⇒ Left GROUP_READ_OUT_OF_BINDING"):
    withTempDir("social-read-bind-") { root =>
      val store = seedStore(root)
      seedBots(root)
      val ctx = ctxFor(root, BoundSid, mkRuntime(store, SearchProbe(), Map.empty))
      val otherGroup =
        call(JsonObject("action" -> "read_messages".asJson, "conversationId" -> "conv-g2".asJson), ctx, root)
      assert(otherGroup.isLeft, clue(otherGroup))
      assert(otherGroup.left.toOption.exists(_.message.contains("GROUP_READ_OUT_OF_BINDING")), clue(otherGroup))

      val friendConv =
        call(
          JsonObject("action" -> "read_messages".asJson, "locator" -> "nfmsg://friend/conv-alice?m=1".asJson),
          ctx,
          root
        )
      assert(friendConv.isLeft, clue(friendConv))
      assert(friendConv.left.toOption.exists(_.message.contains("GROUP_READ_OUT_OF_BINDING")), clue(friendConv))

      val kindMismatch = call(
        JsonObject("action" -> "read_messages".asJson, "conversationId" -> "conv-g1".asJson, "kind" -> "friend".asJson),
        ctx,
        root
      )
      assert(kindMismatch.isLeft, clue(kindMismatch))
      assert(kindMismatch.left.toOption.exists(_.message.contains("GROUP_READ_OUT_OF_BINDING")), clue(kindMismatch))
    }

  test("群绑定 Bot 会话：list 只见已绑定群行——kind=all 单行 conv-g1；kind=friend/device 空且无 device 行"):
    withTempDir("social-read-bind-") { root =>
      val store = seedStore(root)
      seedBots(root)
      val ctx = ctxFor(root, BoundSid, mkRuntime(store, SearchProbe(), Map.empty))
      val all = call(JsonObject("action" -> "list_conversations".asJson), ctx, root)
      assert(all.isRight, clue(all))
      val convs = parse(all.toOption.get).toOption.get.hcursor.downField("conversations").as[List[Json]].toOption.get
      assertEquals(convs.size, 1)
      assertEquals(convs.head.hcursor.get[String]("conversationId").toOption, Some("conv-g1"))
      assertEquals(convs.head.hcursor.get[String]("kind").toOption, Some("group"))

      val byGroup = call(JsonObject("action" -> "list_conversations".asJson, "kind" -> "group".asJson), ctx, root)
      val groupConvs =
        parse(byGroup.toOption.get).toOption.get.hcursor.downField("conversations").as[List[Json]].toOption.get
      assertEquals(groupConvs.map(_.hcursor.get[String]("conversationId").toOption.get), List("conv-g1"))

      val byFriend = call(JsonObject("action" -> "list_conversations".asJson, "kind" -> "friend".asJson), ctx, root)
      val friendConvs =
        parse(byFriend.toOption.get).toOption.get.hcursor.downField("conversations").as[List[Json]].toOption.get
      assertEquals(friendConvs, Nil)

      val byDevice = call(JsonObject("action" -> "list_conversations".asJson, "kind" -> "device".asJson), ctx, root)
      val deviceConvs =
        parse(byDevice.toOption.get).toOption.get.hcursor.downField("conversations").as[List[Json]].toOption.get
      assertEquals(deviceConvs, Nil)
    }

  test("群绑定 Bot 会话：search 收窄到绑定群——scope=all 只回绑定群命中（device 腿短路），下沉 args=(group,Some(conv-g1)) 钉死"):
    withTempDir("social-read-bind-") { root =>
      val store = seedStore(root)
      seedBots(root)
      val probe = SearchProbe()
      val ctx = ctxFor(root, BoundSid, mkRuntime(store, probe, Map.empty))
      val res = call(JsonObject("action" -> "search_messages".asJson, "query" -> "needle".asJson), ctx, root)
      assert(res.isRight, clue(res))
      val hits = parse(res.toOption.get).toOption.get.hcursor.downField("results").as[List[Json]].toOption.get
      assertEquals(hits.map(_.hcursor.get[String]("conversationId").toOption.get), List("conv-g1"))
      assert(hits.forall(_.hcursor.get[String]("kind").toOption.contains("group")), clue(hits))
      assertEquals(probe.calls.toList.map(_._2), List("group"), clue(probe.calls))
      assertEquals(probe.calls.toList.map(_._3), List(Some("conv-g1")), clue(probe.calls))
    }

  test("群绑定 Bot 会话：search scope=friend/device、targetId 越界 ⇒ Left GROUP_READ_OUT_OF_BINDING；targetId=绑定群 Right"):
    withTempDir("social-read-bind-") { root =>
      val store = seedStore(root)
      seedBots(root)
      val ctx = ctxFor(root, BoundSid, mkRuntime(store, SearchProbe(), Map.empty))
      val scopeFriend =
        call(
          JsonObject("action" -> "search_messages".asJson, "query" -> "needle".asJson, "scope" -> "friend".asJson),
          ctx,
          root
        )
      assert(scopeFriend.isLeft, clue(scopeFriend))
      assert(scopeFriend.left.toOption.exists(_.message.contains("GROUP_READ_OUT_OF_BINDING")), clue(scopeFriend))

      val scopeDevice =
        call(
          JsonObject("action" -> "search_messages".asJson, "query" -> "needle".asJson, "scope" -> "device".asJson),
          ctx,
          root
        )
      assert(scopeDevice.isLeft, clue(scopeDevice))
      assert(scopeDevice.left.toOption.exists(_.message.contains("GROUP_READ_OUT_OF_BINDING")), clue(scopeDevice))

      val targetOutside = call(
        JsonObject(
          "action" -> "search_messages".asJson,
          "query" -> "needle".asJson,
          "scope" -> "group".asJson,
          "targetId" -> "conv-g2".asJson
        ),
        ctx,
        root
      )
      assert(targetOutside.isLeft, clue(targetOutside))
      assert(targetOutside.left.toOption.exists(_.message.contains("GROUP_READ_OUT_OF_BINDING")), clue(targetOutside))

      val targetBound = call(
        JsonObject(
          "action" -> "search_messages".asJson,
          "query" -> "needle".asJson,
          "scope" -> "group".asJson,
          "targetId" -> "conv-g1".asJson
        ),
        ctx,
        root
      )
      assert(targetBound.isRight, clue(targetBound))
      val boundHits =
        parse(targetBound.toOption.get).toOption.get.hcursor.downField("results").as[List[Json]].toOption.get
      assertEquals(boundHits.map(_.hcursor.get[String]("conversationId").toOption.get), List("conv-g1"))
    }

  test(
    "非群绑定会话（无绑定 Bot 行 bot-sess-y / 无 Bot 行 root-sess-z）：读取面逐字现状——list 全集、read 好友与任一群 Right、search scope=friend Right"
  ):
    withTempDir("social-read-bind-") { root =>
      val store = seedStore(root)
      seedBots(root)
      List(UnboundBotSid, PlainSid).foreach { sid =>
        val probe = SearchProbe()
        val ctx = ctxFor(root, sid, mkRuntime(store, probe, Map.empty))
        val all = call(JsonObject("action" -> "list_conversations".asJson), ctx, root)
        assert(all.isRight, clue(all))
        val convs = parse(all.toOption.get).toOption.get.hcursor.downField("conversations").as[List[Json]].toOption.get
        val convIds = convs.map(_.hcursor.get[String]("conversationId").toOption.get).sorted
        assertEquals(convIds, List("conv-alice", "conv-g1", "conv-g2", "dev-win"), clue(convIds))

        val readFriend =
          call(JsonObject("action" -> "read_messages".asJson, "conversationId" -> "conv-alice".asJson), ctx, root)
        assert(readFriend.isRight, clue(readFriend))
        val readOtherGroup =
          call(JsonObject("action" -> "read_messages".asJson, "conversationId" -> "conv-g2".asJson), ctx, root)
        assert(readOtherGroup.isRight, clue(readOtherGroup))
        val readDevice = call(
          JsonObject(
            "action" -> "read_messages".asJson,
            "conversationId" -> "dev-win".asJson,
            "kind" -> "device".asJson
          ),
          ctx,
          root
        )
        assert(readDevice.isRight, clue(readDevice))

        val searchFriend = call(
          JsonObject("action" -> "search_messages".asJson, "query" -> "needle".asJson, "scope" -> "friend".asJson),
          ctx,
          root
        )
        assert(searchFriend.isRight, clue(searchFriend))
        val friendHits =
          parse(searchFriend.toOption.get).toOption.get.hcursor.downField("results").as[List[Json]].toOption.get
        assertEquals(friendHits.map(_.hcursor.get[String]("conversationId").toOption.get), List("conv-alice"))

        val searchAll = call(JsonObject("action" -> "search_messages".asJson, "query" -> "needle".asJson), ctx, root)
        val allHits =
          parse(searchAll.toOption.get).toOption.get.hcursor.downField("results").as[List[Json]].toOption.get
        assertEquals(
          allHits.map(_.hcursor.get[String]("conversationId").toOption.get).distinct.sorted,
          List("conv-alice", "conv-g1", "conv-g2", "dev-win"),
          clue(allHits)
        )
      }
    }
