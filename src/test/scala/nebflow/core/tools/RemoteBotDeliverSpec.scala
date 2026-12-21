package nebflow.core.tools

import cats.effect.IO
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import munit.CatsEffectSuite
import nebflow.core.*
import nebflow.core.device.{DeviceEntry, DeviceHmac, DeviceRegistry, RemoteBotDeliver}
import nebflow.shared.{PathUtil, PeerInfo}

import java.lang.reflect.{InvocationHandler, Method, Proxy}
import java.nio.file.Files
import scala.collection.mutable.ListBuffer

/**
 * 跨设备 Bot 交办（RemoteBotDeliver + SendMessage bot 腿远端地址）承重断言：
 * 对端收件（未配对拒 / 开关关拒 / 验签失败拒 / 重放拒 / 幂等 / 注入到位 / ack）、
 * 发起端解析（合法 / 缺设备段 / 设备不存在 / 不许回落本机）、信封含发件方地址、
 * 回执卡远端段与两段式、ack 超时报错文案、文案边界。
 */
class RemoteBotDeliverSpec extends CatsEffectSuite:

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-remote-bot-"))
    PathUtil.setDataRoot(tmp)

  override def afterEach(context: munit.AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(tmp)
    HandoffToBotPort.clear()
    sys.props.remove("stand.remoteBotDeliver.ackTimeoutMs")

  private val remoteId = "remote-dev-1"
  private val remoteName = "RemotePC"
  private val sharedKey = "pair-secret-remote"

  private def pairRemote(allowBotDeliver: Boolean = true, key: String = sharedKey): Unit =
    val _ = DeviceRegistry.upsertSync(
      DeviceEntry(
        remoteId,
        remoteName,
        key,
        allowSpawn = true,
        createdAt = 1L,
        allowBotDeliver = allowBotDeliver
      )
    )

  private def makeBotStore(botNames: List[String], defaultName: Option[String] = None): (BotStore, List[BotRecord]) =
    val store = new BotStore(tmp / "bots.json")
    val bots = botNames.map { n =>
      store.create(n, isDefault = defaultName.contains(n)).unsafeRunSync().toOption.get
    }
    (store, bots)

  private def frame(
    deliveryId: String,
    toBot: String = "Alpha",
    fromDeviceId: String = remoteId,
    fromDeviceName: String = "SenderPC",
    fromBotName: String = "SenderBot",
    fromSessionId: String = "sender-session-1",
    taskTitle: String = "Do the task",
    taskDetail: String = "Please do the task",
    contextRefs: List[Json] = Nil,
    key: String = sharedKey,
    nowMs: Long = System.currentTimeMillis(),
    nonce: String = DeviceHmac.newNonce()
  ): Json =
    RemoteBotDeliver.buildDeliverPayload(
      sharedKey = key,
      fromDeviceId = fromDeviceId,
      fromDeviceName = fromDeviceName,
      fromBotName = fromBotName,
      fromSessionId = fromSessionId,
      deliveryId = deliveryId,
      toBot = toBot,
      taskTitle = taskTitle,
      taskDetail = taskDetail,
      contextRefs = contextRefs,
      nowMs = nowMs,
      nonce = nonce
    )

  private def ackCapture(): (ListBuffer[Json], (String, Json) => IO[Either[String, Json]]) =
    val acks = ListBuffer.empty[Json]
    val sendAck: (String, Json) => IO[Either[String, Json]] = (_, ack) =>
      IO {
        acks += ack
        Right(ack)
      }
    (acks, sendAck)

  private def installDeliverCapture(): ListBuffer[HandoffToBotPort.Request] =
    val reqs = ListBuffer.empty[HandoffToBotPort.Request]
    HandoffToBotPort.install { req =>
      IO {
        reqs += req
        Right("delivered")
      }
    }
    reqs

  private def ackError(acks: ListBuffer[Json]): String =
    acks.lastOption.flatMap(_.hcursor.downField("error").as[String].toOption).getOrElse("")

  private def auditLines: List[String] =
    val p = RelayExecAudit.auditFile
    if !Files.exists(p) then Nil
    else
      import scala.jdk.CollectionConverters.*
      Files.readAllLines(p).asScala.toList

  // ── 对端收件 ────────────────────────────────────────────────────────────

  test("receiver: missing required fields rejected (MALFORMED_PAYLOAD), no injection"):
    val (store, bots) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    val bad = Json.obj(
      "kind" -> RemoteBotDeliver.KindDeliver.asJson,
      "deliveryId" -> "d-missing".asJson,
      "fromDeviceId" -> remoteId.asJson,
      "toBot" -> "Alpha".asJson
      // no taskTitle/taskDetail/ts/nonce/sig
    )
    for
      _ <- RemoteBotDeliver.handlePayload(null, bad, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 0)
      _ = assert(ackError(acks).contains("MALFORMED_PAYLOAD"), clue(acks))
    yield ()

  test("receiver: unpaired device rejected (DEVICE_NOT_PAIRED), no injection"):
    val (store, _) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    val f = frame("d-unpaired", fromDeviceId = "stranger")
    for
      _ <- RemoteBotDeliver.handlePayload(null, f, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 0)
      _ = assert(ackError(acks).contains("DEVICE_NOT_PAIRED"), clue(acks))
    yield ()

  test("receiver: device-level allowBotDeliver=false rejected (BOT_DELIVER_DISABLED)"):
    pairRemote(allowBotDeliver = false)
    val (store, _) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    for
      _ <- RemoteBotDeliver.handlePayload(null, frame("d-disabled"), Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 0)
      _ = assert(ackError(acks).contains("BOT_DELIVER_DISABLED"), clue(acks))
    yield ()

  test("receiver: legacy devices.json without allowBotDeliver key defaults to true (accepted)"):
    os.makeDir.all(tmp / "neblink")
    os.write.over(
      tmp / "neblink" / "devices.json",
      s"""[{"deviceId":"$remoteId","deviceName":"$remoteName","sharedKey":"$sharedKey","createdAt":1}]"""
    )
    val (store, bots) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    for
      _ <- RemoteBotDeliver.handlePayload(null, frame("d-legacy"), Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 1)
      _ = assert(acks.last.hcursor.downField("ok").as[Boolean].toOption.contains(true), clue(acks))
      _ = assertEquals(acks.last.hcursor.downField("sessionId").as[String].toOption, Some(bots.head.sessionId))
    yield ()

  test("receiver: bad signature rejected (BAD_SIGNATURE)"):
    pairRemote()
    val (store, _) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    // 用错误密钥签名（与 devices.json 的 sharedKey 不一致）。
    val f = frame("d-badsig", key = "wrong-key")
    for
      _ <- RemoteBotDeliver.handlePayload(null, f, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 0)
      _ = assert(ackError(acks).contains("BAD_SIGNATURE"), clue(acks))
    yield ()

  test("receiver: stale ts rejected (STALE_TS)"):
    pairRemote()
    val (store, _) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    val f = frame("d-stale", nowMs = System.currentTimeMillis() - 120_000L)
    for
      _ <- RemoteBotDeliver.handlePayload(null, f, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 0)
      _ = assert(ackError(acks).contains("STALE_TS"), clue(acks))
    yield ()

  test("receiver: replayed nonce rejected (REPLAY) even with a fresh deliveryId"):
    pairRemote()
    val (store, bots) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    val nonce = DeviceHmac.newNonce()
    for
      _ <- RemoteBotDeliver.handlePayload(null, frame("d-nonce-1", nonce = nonce), Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 1)
      _ <- RemoteBotDeliver.handlePayload(null, frame("d-nonce-2", nonce = nonce), Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 1)
      _ = assert(ackError(acks).contains("REPLAY"), clue(acks))
    yield ()

  test("receiver: idempotent by deliveryId (persisted ledger survives restart, no double injection)"):
    pairRemote()
    val (store, bots) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    val f = frame("d-idem")
    for
      _ <- RemoteBotDeliver.handlePayload(null, f, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 1)
      _ = assert(acks.last.hcursor.downField("ok").as[Boolean].toOption.contains(true))
      // 重放同一帧（重投/重启后）：不再注入，仅重发 ack（duplicate=true，带同 sessionId）。
      _ <- RemoteBotDeliver.handlePayload(null, f, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 1)
      _ = assertEquals(acks.size, 2)
      _ = assertEquals(acks.last.hcursor.downField("duplicate").as[Boolean].toOption, Some(true))
      _ = assertEquals(acks.last.hcursor.downField("ok").as[Boolean].toOption, Some(true))
      _ = assertEquals(acks.last.hcursor.downField("sessionId").as[String].toOption, Some(bots.head.sessionId))
      ledgerExists = os.exists(tmp / "device" / "bot-deliver-ledger.json")
      _ = assert(ledgerExists, "deliveryId ledger must be persisted on disk")
    yield ()

  test("receiver: resolves Bot, injects via HandoffToBotPort, acks peer sessionId, audits one line"):
    pairRemote()
    val (store, bots) = makeBotStore(List("Alpha"))
    val bot = bots.head
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    val f = frame(
      "d-inject",
      contextRefs = List("docs/spec.md".asJson)
    )
    for
      _ <- RemoteBotDeliver.handlePayload(null, f, Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 1)
      req = reqs.head
      _ = assertEquals(req.targetBotId, bot.id)
      _ = assertEquals(req.targetBotName, bot.name)
      _ = assertEquals(req.targetSessionId, bot.sessionId)
      _ = assertEquals(req.sourceSessionId, "sender-session-1")
      _ = assertEquals(req.sourceBotName, "SenderBot")
      _ = assertEquals(req.sourceDeviceName, "SenderPC")
      _ = assertEquals(req.taskTitle, "Do the task")
      _ = assertEquals(req.contextRefs.size, 1)
      // 对端 ack：带对端 sessionId / botId / botName，ok=true。
      ack = acks.last
      _ = assertEquals(ack.hcursor.downField("kind").as[String].toOption, Some(RemoteBotDeliver.KindAck))
      _ = assertEquals(ack.hcursor.downField("ok").as[Boolean].toOption, Some(true))
      _ = assertEquals(ack.hcursor.downField("sessionId").as[String].toOption, Some(bot.sessionId))
      _ = assertEquals(ack.hcursor.downField("botId").as[String].toOption, Some(bot.id))
      _ = assertEquals(ack.hcursor.downField("botName").as[String].toOption, Some(bot.name))
      // 收端审计一行。
      lines <- IO.blocking(auditLines)
      _ = assert(
        lines.exists(l => l.contains("RemoteBotDeliver.inject") && l.contains("d-inject")),
        lines.mkString("\n")
      )
    yield ()

  test("receiver: unknown Bot returns explicit TARGET_BOT_NOT_FOUND error (negative ack)"):
    pairRemote()
    val (store, _) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (acks, sendAck) = ackCapture()
    for
      _ <- RemoteBotDeliver.handlePayload(null, frame("d-nobot", toBot = "NoSuchBot"), Some(sendAck), Some(store))
      _ = assertEquals(reqs.size, 0)
      _ = assert(ackError(acks).contains("TARGET_BOT_NOT_FOUND"), clue(acks))
    yield ()

  // ── 发件方地址（信封） ──────────────────────────────────────────────────

  test("envelope carries sender address bot:<senderBot>@<device> and keeps reply address line"):
    val (store, bots) = makeBotStore(List("Alpha", "Stand"), defaultName = Some("Stand"))
    val alpha = bots.head
    os.write.over(
      tmp / "device.json",
      """{"deviceId":"self-id","deviceName":"LocalPC","platform":"windows"}"""
    )
    val captured = installDeliverCapture()
    val ctx = ToolContext(projectRoot = tmp.toString, sessionId = Some("main"))
    for
      res <- BotHandoff.executeHandoff(
        targetBotId = Some(alpha.id),
        targetBotName = None,
        taskTitle = "Envelope task",
        taskDetail = "Check sender address",
        contextRefs = Nil,
        ctx = ctx,
        botStoreOverride = Some(store)
      )
      _ = assert(res.isRight, clue(res))
      req = captured.head
      _ = assertEquals(req.sourceBotName, "Stand", "root session falls back to default Bot")
      _ = assertEquals(req.sourceDeviceName, "LocalPC")
      (rendered, metadata) = BotHandoff.renderHandoffEnvelope(req)
      _ = assert(rendered.contains("发件方地址：bot:Stand@LocalPC"), rendered)
      _ = assert(rendered.contains("""回报地址：Mail(address="main")"""), rendered)
      _ = assertEquals(metadata("sourceAddress").flatMap(_.asString), Some("bot:Stand@LocalPC"))
      // 发件会话属于具体 Bot 时用该 Bot（sessionId 命中 Alpha）。
      res2 <- BotHandoff.executeHandoff(
        targetBotId = Some(alpha.id),
        targetBotName = None,
        taskTitle = "Owned session",
        taskDetail = "Sender bot is Alpha",
        contextRefs = Nil,
        ctx = ToolContext(projectRoot = tmp.toString, sessionId = Some(alpha.sessionId)),
        botStoreOverride = Some(store)
      )
      _ = assert(res2.isRight, clue(res2))
      _ = assertEquals(captured.last.sourceBotName, "Alpha")
      (rendered2, _) = BotHandoff.renderHandoffEnvelope(captured.last)
      _ = assert(rendered2.contains("发件方地址：bot:Alpha@LocalPC"), rendered2)
    yield ()

  test("receiver envelope (remote) carries sender's bot@device address too"):
    pairRemote()
    val (store, bots) = makeBotStore(List("Alpha"))
    val reqs = installDeliverCapture()
    val (_, sendAck) = ackCapture()
    for
      _ <- RemoteBotDeliver.handlePayload(null, frame("d-envelope"), Some(sendAck), Some(store))
      req = reqs.head
      (rendered, _) = BotHandoff.renderHandoffEnvelope(req)
      _ = assert(rendered.contains("发件方地址：bot:SenderBot@SenderPC"), rendered)
    yield ()

  // ── 发起端解析 ──────────────────────────────────────────────────────────

  test("sender parse: bot:<name>@<device> / missing device segment / missing bot segment"):
    assertEquals(
      RemoteBotDeliver.parseBotTarget("Alpha@RemotePC"),
      Right(RemoteBotDeliver.BotTarget("Alpha", Some("RemotePC")))
    )
    assertEquals(
      RemoteBotDeliver.parseBotTarget("Alpha"),
      Right(RemoteBotDeliver.BotTarget("Alpha", None))
    )
    val missingDev = RemoteBotDeliver.parseBotTarget("Alpha@")
    assert(missingDev.isLeft && missingDev.left.exists(_.message.contains("DEVICE_MISSING")), clue(missingDev))
    val missingBot = RemoteBotDeliver.parseBotTarget("@RemotePC")
    assert(missingBot.isLeft && missingBot.left.exists(_.message.contains("INVALID_BOT_TARGET")), clue(missingBot))

  test("sender resolveDevice: paired exact name / discovered peer / not found / ambiguous"):
    pairRemote()
    val paired = DeviceRegistry.loadSync
    val peers = List(PeerInfo("found-1", "DiscoveredPC", "windows", "http://x"))
    assertEquals(
      RemoteBotDeliver.resolveDevice("RemotePC", paired, peers).map(_.deviceId),
      Right(remoteId)
    )
    assertEquals(
      RemoteBotDeliver.resolveDevice("remote-dev-1", paired, peers).map(_.deviceId),
      Right(remoteId)
    )
    assertEquals(
      RemoteBotDeliver.resolveDevice("DiscoveredPC", paired, peers).map(_.deviceId),
      Right("found-1")
    )
    val missing = RemoteBotDeliver.resolveDevice("NoSuchPC", paired, peers)
    assert(missing.isLeft && missing.left.exists(_.message.contains("no fallback to a local Bot")), clue(missing))
    val ambiguous = RemoteBotDeliver.resolveDevice("PC", paired, peers)
    assert(ambiguous.isLeft && ambiguous.left.exists(_.message.contains("ambiguous")), clue(ambiguous))

  test("sender: unknown @device errors explicitly and NEVER falls back to a local Bot of the same name"):
    val reqs = installDeliverCapture()
    val ctx = ToolContext(projectRoot = tmp.toString, sessionId = Some("main"))
    for
      res <- FriendMessageTool.call(
        JsonObject("to" -> "bot:Alpha@NoSuchPC".asJson, "message" -> "hi".asJson),
        ctx
      )
      _ = assert(res.isLeft, clue(res))
      msg = res.left.toOption.map(_.message).getOrElse("")
      _ = assert(msg.contains("Device 'NoSuchPC' not found"), msg)
      _ = assert(msg.contains("no fallback to a local Bot"), msg)
      _ = assertEquals(reqs.size, 0, "must not hand off to a local Bot")
    yield ()

  test("sender: discovered-but-unpaired device errors explicitly (DEVICE_NOT_PAIRED)"):
    val stubNs = new StubNs(
      "self-id",
      "LocalPC",
      List(PeerInfo("unpaired-1", "UnpairedPC", "windows", "http://x"))
    )
    val resources = runtimeWithNs(stubNs)
    val ctx = ToolContext(projectRoot = tmp.toString, sessionId = Some("main"), sharedResources = Some(resources))
    for
      res <- FriendMessageTool.call(
        JsonObject("to" -> "bot:Alpha@UnpairedPC".asJson, "message" -> "hi".asJson),
        ctx
      )
      _ = assert(res.isLeft, clue(res))
      _ = assert(res.left.exists(_.message.contains("DEVICE_NOT_PAIRED")), clue(res))
    yield ()

  // ── 发起端全链路（stub 设备通道 + ack）──────────────────────────────────

  private final class StubNs(
    selfId: String,
    selfName: String,
    peerList: List[PeerInfo],
    onSend: (String, String, Json) => IO[Boolean] = (_, _, _) => IO.pure(true)
  ) extends NeblinkServicePort:

    def identity: IO[DeviceIdentityView] = IO.pure(new DeviceIdentityView:
      def deviceId: String = selfId
      def deviceName: String = selfName
      def userDescription: String = ""
      def platform: String = "windows"
      def capabilities: Map[String, String] = Map.empty)
    def peers: IO[List[PeerInfo]] = IO.pure(peerList)
    def scanNow: IO[List[PeerInfo]] = peers
    def addDataHandler(handler: Json => IO[Unit]): IO[Unit] = IO.unit
    def sendData(deviceId: String, channel: String, payload: Json): IO[Boolean] = onSend(deviceId, channel, payload)
    def relayClientOpt: Option[NeblinkClientPort] = None
    private[nebflow] def httpBackend: sttp.client4.SyncBackend = null
    def relayTunnelOpt: Option[RelayTunnelPort] = None
    def presenceServiceOpt: Option[PresenceServicePort] = None
    def syncIntervalSec: IO[Int] = IO.pure(30)

  private def runtimeWithNs(ns: NeblinkServicePort): AgentRuntimePort =
    Proxy
      .newProxyInstance(
        classOf[AgentRuntimePort].getClassLoader,
        Array(classOf[AgentRuntimePort]),
        new InvocationHandler:
          override def invoke(proxy: Any, method: Method, args: Array[AnyRef]): AnyRef =
            method.getName match
              case "neblinkService" => Some(ns)
              case "friendService" => None
              case "dropboxService" => None
              case _ => null
      )
      .asInstanceOf[AgentRuntimePort]

  test("sender remote delivery: two-stage receipt, remote section, ack sessionId, audit line"):
    pairRemote()
    val frames = ListBuffer.empty[Json]
    var sentPayload: Option[Json] = None
    val stubNs = new StubNs(
      "self-id",
      "LocalPC",
      List(PeerInfo(remoteId, remoteName, "windows", "http://x")),
      onSend = (_, _, payload) =>
        val did = payload.hcursor.downField("deliveryId").as[String].getOrElse("")
        // 模拟对端收件成功后回 bot-deliver-ack
        RemoteBotDeliver
          .completeAck(
            Json.obj(
              "kind" -> RemoteBotDeliver.KindAck.asJson,
              "deliveryId" -> did.asJson,
              "ok" -> true.asJson,
              "sessionId" -> "remote-bot-session".asJson,
              "botId" -> "bot-remote-alpha".asJson,
              "botName" -> "AlphaRemote".asJson
            )
          )
          .as(true)
          .map { ok =>
            sentPayload = Some(payload)
            ok
          }
    )
    val resources = runtimeWithNs(stubNs)
    val ctx = ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some("main"),
      wsSend = Some(j => IO { frames += j }),
      sharedResources = Some(resources)
    )
    for
      res <- FriendMessageTool.call(
        JsonObject(
          "to" -> s"bot:Coder@$remoteName".asJson,
          "message" -> "do the cross-device task".asJson,
          "taskTitle" -> "Remote handoff".asJson,
          "contextRefs" -> Json.arr("docs/a.md".asJson)
        ),
        ctx
      )
      _ = assert(res.isRight, clue(res))
      raw = res.toOption.get
      _ = assert(raw.startsWith(BotHandoff.ReceiptSentinel), raw)
      json = parse(raw.stripPrefix(BotHandoff.ReceiptSentinel)).toOption.get
      receipt = json.hcursor.downField("handoffReceipt")
      remote = receipt.downField("remote")
      _ = assertEquals(receipt.downField("targetKind").as[String].toOption, Some("bot"))
      _ = assertEquals(receipt.downField("botId").as[String].toOption, Some("bot-remote-alpha"))
      _ = assertEquals(receipt.downField("botName").as[String].toOption, Some("AlphaRemote"))
      _ = assertEquals(receipt.downField("targetSessionId").as[String].toOption, Some("remote-bot-session"))
      _ = assertEquals(remote.downField("deviceId").as[String].toOption, Some(remoteId))
      _ = assertEquals(remote.downField("deviceName").as[String].toOption, Some(remoteName))
      _ = assertEquals(remote.downField("peerSessionId").as[String].toOption, Some("remote-bot-session"))
      _ = assertEquals(remote.downField("status").as[String].toOption, Some("injected"))
      _ = assertEquals(remote.downField("statusLabel").as[String].toOption, Some("已注入"))
      _ = assert(remote.downField("deliveryId").as[String].toOption.exists(_.nonEmpty))
      // 两段式 WS 回执：先「对端已接受」，后「已注入」。
      _ = assertEquals(frames.size, 2)
      firstRemote = frames.head.hcursor.downField("receipt").downField("remote")
      secondRemote = frames.last.hcursor.downField("receipt").downField("remote")
      _ = assertEquals(firstRemote.downField("status").as[String].toOption, Some("frame_accepted"))
      _ = assertEquals(firstRemote.downField("statusLabel").as[String].toOption, Some("对端已接受"))
      _ = assertEquals(secondRemote.downField("status").as[String].toOption, Some("injected"))
      _ = assertEquals(secondRemote.downField("statusLabel").as[String].toOption, Some("已注入"))
      // 线上帧形状。
      payload = sentPayload.get
      _ = assertEquals(payload.hcursor.downField("kind").as[String].toOption, Some(RemoteBotDeliver.KindDeliver))
      _ = assertEquals(payload.hcursor.downField("toBot").as[String].toOption, Some("Coder"))
      _ = assertEquals(payload.hcursor.downField("fromDeviceId").as[String].toOption, Some("self-id"))
      _ = assertEquals(payload.hcursor.downField("fromDeviceName").as[String].toOption, Some("LocalPC"))
      _ = assertEquals(payload.hcursor.downField("fromSessionId").as[String].toOption, Some("main"))
      _ = assert(payload.hcursor.downField("fromBotName").as[String].toOption.exists(_.nonEmpty))
      _ = assert(payload.hcursor.downField("sig").as[String].toOption.exists(_.nonEmpty))
      lines <- IO.blocking(auditLines)
      _ = assert(
        lines.exists(l => l.contains("SendMessage.remoteBot") && l.contains("status=injected")),
        lines.mkString("\n")
      )
    yield ()

  test("sender remote delivery: negative ack surfaces explicit rejection (no queue)"):
    pairRemote()
    val stubNs = new StubNs(
      "self-id",
      "LocalPC",
      List(PeerInfo(remoteId, remoteName, "windows", "http://x")),
      onSend = (_, _, payload) =>
        val did = payload.hcursor.downField("deliveryId").as[String].getOrElse("")
        RemoteBotDeliver
          .completeAck(
            Json.obj(
              "kind" -> RemoteBotDeliver.KindAck.asJson,
              "deliveryId" -> did.asJson,
              "ok" -> false.asJson,
              "error" -> "BOT_DELIVER_DISABLED: device has allowBotDeliver=false".asJson
            )
          )
          .as(true)
    )
    val ctx = ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some("main"),
      sharedResources = Some(runtimeWithNs(stubNs))
    )
    for
      res <- FriendMessageTool.call(
        JsonObject("to" -> s"bot:Coder@$remoteName".asJson, "message" -> "hi".asJson),
        ctx
      )
      _ = assert(res.isLeft, clue(res))
      msg = res.left.toOption.map(_.message).getOrElse("")
      _ = assert(msg.contains("rejected by device"), msg)
      _ = assert(msg.contains("BOT_DELIVER_DISABLED"), msg)
    yield ()

  test("sender remote delivery: ack timeout is an explicit error naming bot-deliver-ack / device / deliveryId"):
    pairRemote()
    sys.props.put("stand.remoteBotDeliver.ackTimeoutMs", "150")
    val stubNs = new StubNs(
      "self-id",
      "LocalPC",
      List(PeerInfo(remoteId, remoteName, "windows", "http://x")),
      onSend = (_, _, _) => IO.pure(true) // frame accepted, but peer never acks (old version / dropped)
    )
    val frames = ListBuffer.empty[Json]
    val ctx = ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some("main"),
      wsSend = Some(j => IO { frames += j }),
      sharedResources = Some(runtimeWithNs(stubNs))
    )
    for
      res <- FriendMessageTool.call(
        JsonObject("to" -> s"bot:Coder@$remoteName".asJson, "message" -> "hi".asJson),
        ctx
      )
      _ = assert(res.isLeft, clue(res))
      msg = res.left.toOption.map(_.message).getOrElse("")
      _ = assert(msg.contains("timed out"), msg)
      _ = assert(msg.contains("bot-deliver-ack"), msg)
      _ = assert(msg.contains(remoteName), msg)
      _ = assert(msg.contains("deliveryId=bd-"), msg)
      _ = assert(msg.contains("nothing was queued"), msg)
      // 帧已被对端接受 ⇒ 第一段回执「对端已接受」已经推送；超时无第二段。
      _ = assertEquals(frames.size, 1)
      _ = assertEquals(
        frames.head.hcursor.downField("receipt").downField("remote").downField("status").as[String].toOption,
        Some("frame_accepted")
      )
    yield ()

  test("sender remote delivery: transport failure (both legs down) is explicit failure, no queue"):
    pairRemote()
    val stubNs = new StubNs(
      "self-id",
      "LocalPC",
      List(PeerInfo(remoteId, remoteName, "windows", "http://x")),
      onSend = (_, _, _) => IO.pure(false) // presence false, relayClientOpt=None → DeviceDelegate Left
    )
    val ctx = ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some("main"),
      sharedResources = Some(runtimeWithNs(stubNs))
    )
    for
      res <- FriendMessageTool.call(
        JsonObject("to" -> s"bot:Coder@$remoteName".asJson, "message" -> "hi".asJson),
        ctx
      )
      _ = assert(res.isLeft, clue(res))
      msg = res.left.toOption.map(_.message).getOrElse("")
      _ = assert(msg.contains("could not reach device"), msg)
      _ = assert(msg.contains("nothing was sent"), msg)
    yield ()

  // ── 文案边界 ────────────────────────────────────────────────────────────

  test("tool description/schema spell out device: pure transport vs bot:...@device handoff boundary"):
    val d = FriendMessageTool.description
    assert(d.contains("`bot:<name|botId>@<deviceName|deviceId>`"), "remote bot syntax documented")
    assert(d.contains("PURE TRANSPORT"), "device leg pure transport")
    assert(
      d.contains("peer's AGENT is NOT aware") || d.contains("peer's agent is NOT aware"),
      "device leg unaware peer agent"
    )
    assert(d.contains("peer Bot is aware and starts a turn"), "remote bot handoff aware peer Bot")
    val toDesc = FriendMessageTool
      .inputSchema("properties")
      .flatMap(_.asObject)
      .flatMap(_("to"))
      .flatMap(_.hcursor.get[String]("description").toOption)
      .getOrElse("")
    assert(toDesc.contains("`bot:<name|botId>@<deviceName|deviceId>`"), toDesc)
    assert(toDesc.contains("peer Bot IS aware and starts a turn"), toDesc)
    assert(toDesc.contains("PURE TRANSPORT"), toDesc)
    assert(toDesc.contains("NOT aware"), toDesc)

end RemoteBotDeliverSpec
