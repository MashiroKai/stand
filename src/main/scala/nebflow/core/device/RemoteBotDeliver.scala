package nebflow.core.device

import cats.effect.{Deferred, IO}
import cats.effect.unsafe.implicits.global
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.{AgentRuntimePort, AtomicJson, BotRecord, BotStore, HandoffToBotPort, NeblinkServicePort}
import nebflow.core.delegate.DeviceDelegate
import nebflow.core.tools.{BotHandoff, FriendMessageTool, RelayExecAudit, ToolError}
import nebflow.shared.{NebflowLogger, PathUtil, PeerInfo}

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import scala.concurrent.duration.*

/**
 * 跨设备 Bot 交办（`SendMessage(to="bot:<名字|botId>@<设备名|deviceId>")`）的对端收件腿。
 *
 * 帧（数据通道 `kind` 判别，presence `sendData` + relay `relayNotify` 双腿同入口）：
 *   - `bot-deliver`：发起端 → 对端设备。载荷带 deliveryId、发件方身份/会话、目标 Bot 查询串、
 *     任务标题/详情/contextRefs、ts/nonce/sig（DeviceHmac，canonical 见 [[canonical]]）。
 *   - `bot-deliver-ack`：对端 → 发起端。带 deliveryId、ok、对端 sessionId（成功）/ error（失败）。
 *
 * 收件校验顺序（作者裁定 2026-12-19，本批实现）：必填字段 → deliveryId 去重（落盘幂等，
 * 重启不丢）→ 已配对（[[DeviceRegistry]]）→ 设备级开关 `allowBotDeliver`（缺省 true）→
 * 时间窗 + nonce → HMAC 验签 → 解析 Bot（复用 [[BotHandoff]]）→ 经唯一投递端口
 * [[HandoffToBotPort.deliver]] 注入 → 回 `bot-deliver-ack`（带对端 sessionId）→ 双方各记一行审计。
 *
 * 旧对端不识别的新帧会被 Dropbox handler 的 `case _ => IO.unit` 静默吞掉 ⇒ 发起端必须靠
 * 显式 ack 判定结果；ack 超时 = 显式失败，不排队（与 `device:` 纯传输腿语义相同：失败不重试）。
 */
object RemoteBotDeliver:

  private val logger = NebflowLogger.forName("stand.remote-bot-deliver")

  val KindDeliver = "bot-deliver"
  val KindAck = "bot-deliver-ack"
  val ChannelName = "bot-deliver"

  private val DeliverDomain = "BOT-DELIVER"
  private val DeliverPath = "/neblink/bot-deliver"

  val DefaultAckTimeout: FiniteDuration = 15.seconds

  /** 测试/诊断可经系统属性覆盖 ack 超时（缺省 15s）。 */
  def configuredAckTimeout: FiniteDuration =
    sys.props
      .get("stand.remoteBotDeliver.ackTimeoutMs")
      .flatMap(_.trim.toLongOption)
      .filter(_ > 0L)
      .map(_.millis)
      .getOrElse(DefaultAckTimeout)

  // ── 寻址解析（发起端，纯函数）──────────────────────────────────────────

  /** `bot:<botQuery>` 或 `bot:<botQuery>@<deviceQuery>`（`@` 只在 bot 腿切分）。 */
  final case class BotTarget(botQuery: String, deviceQuery: Option[String])

  def parseBotTarget(raw: String): Either[ToolError, BotTarget] =
    val q = Option(raw).getOrElse("").trim
    if q.isEmpty then Left(ToolError("SendMessage: bot target after `bot:` must be non-empty. (TARGET_BOT_NOT_FOUND)"))
    else
      val at = q.lastIndexOf('@')
      if at < 0 then Right(BotTarget(q, None))
      else
        val botPart = q.take(at).trim
        val devPart = q.drop(at + 1).trim
        if botPart.isEmpty then
          Left(ToolError(s"SendMessage: bot target '$q' is missing the Bot name/id before `@` (INVALID_BOT_TARGET)"))
        else if devPart.isEmpty then
          Left(
            ToolError(
              s"SendMessage: bot target '$q' is missing the device after `@` — use `bot:<name|botId>@<deviceName|deviceId>` (DEVICE_MISSING)"
            )
          )
        else Right(BotTarget(botPart, Some(devPart)))

  final case class ResolvedDevice(deviceId: String, deviceName: String, paired: Boolean)

  /**
   * 右段设备解析：命中已配对（[[DeviceRegistry]]）或已发现（Neblink peers）设备。
   * 解析不到 = 显式错误（列出可用设备），**绝不回落本机同名 Bot**。歧义同样显式列候选。
   */
  def resolveDevice(
    query: String,
    paired: List[DeviceEntry],
    peers: List[PeerInfo]
  ): Either[ToolError, ResolvedDevice] =
    val q = Option(query).getOrElse("").trim
    if q.isEmpty then Left(ToolError("SendMessage: device target after `@` is empty (DEVICE_MISSING)."))
    else
      val byId = scala.collection.mutable.LinkedHashMap[String, (String, String, Boolean)]()
      peers.foreach { p =>
        val id = Option(p.deviceId).getOrElse("").trim
        if id.nonEmpty then
          val name = Option(p.deviceName).getOrElse("").trim
          byId.update(id, (id, name, paired.exists(_.deviceId == id)))
      }
      paired.foreach { e =>
        val id = Option(e.deviceId).getOrElse("").trim
        if id.nonEmpty then
          val peerName = byId.get(id).map(_._2).getOrElse("")
          val name = Option(e.deviceName).map(_.trim).filter(_.nonEmpty).getOrElse(peerName)
          byId.update(id, (id, name, true))
      }
      val ql = q.toLowerCase
      val matches = byId.values.toList.flatMap { case (id, name, isPaired) =>
        val nl = name.toLowerCase
        if id.equalsIgnoreCase(q) then Some(ResolvedDevice(id, name, isPaired) -> "exact deviceId")
        else if nl.nonEmpty && nl == ql then Some(ResolvedDevice(id, name, isPaired) -> "exact deviceName")
        else if id.toLowerCase.startsWith(ql) then Some(ResolvedDevice(id, name, isPaired) -> s"deviceId prefix '$q'")
        else if nl.startsWith(ql) then Some(ResolvedDevice(id, name, isPaired) -> s"deviceName prefix '$q'")
        else if nl.contains(ql) then Some(ResolvedDevice(id, name, isPaired) -> s"deviceName contains '$q'")
        else None
      }
      matches match
        case Nil =>
          val avail = byId.values.toList.map { case (id, name, _) => s"$name [deviceId $id]" }
          val availText =
            if avail.isEmpty then "Available devices: none (no paired or discovered device)."
            else s"Available devices: ${avail.mkString(", ")}."
          Left(
            ToolError(
              s"Device '${q}' not found — no fallback to a local Bot of the same name. $availText"
            )
          )
        case (single, _) :: Nil => Right(single)
        case many =>
          val details = many.map { case (d, why) => s"${d.deviceName} [deviceId ${d.deviceId}] — matched by $why" }
          Left(ToolError(FriendMessageTool.deviceAmbiguousMessage(q, details)))

  // ── 载荷构造 / 验签 ────────────────────────────────────────────────────

  /** 规范化 JSON 串（对象键递归排序——签名不依赖对象键序）。 */
  private def canonicalJson(j: Json): String =
    if j.isArray then j.asArray.getOrElse(Vector.empty).map(canonicalJson).mkString("[", ",", "]")
    else if j.isObject then
      j.asObject
        .getOrElse(JsonObject.empty)
        .toList
        .sortBy(_._1)
        .map { case (k, v) => Json.fromString(k).noSpaces + ":" + canonicalJson(v) }
        .mkString("{", ",", "}")
    else j.noSpaces

  /** bot-deliver 规范串（签名与验签唯一拼装点）。 */
  def canonical(
    fromDeviceId: String,
    ts: Long,
    nonce: String,
    deliveryId: String,
    toBot: String,
    taskTitle: String,
    taskDetail: String,
    contextRefs: List[Json],
    fromBotName: String,
    fromSessionId: String,
    fromDeviceName: String
  ): String =
    val refsJson = contextRefs.map(canonicalJson).mkString("[", ",", "]")
    List(
      fromDeviceId,
      ts.toString,
      nonce,
      DeliverDomain,
      DeliverPath,
      deliveryId,
      toBot,
      taskTitle,
      DeviceHmac.bodySha256(taskDetail),
      refsJson,
      fromBotName,
      fromSessionId,
      fromDeviceName
    ).mkString("|")

  /** 组 bot-deliver 帧并签名（发起端单点）。 */
  def buildDeliverPayload(
    sharedKey: String,
    fromDeviceId: String,
    fromDeviceName: String,
    fromBotName: String,
    fromSessionId: String,
    deliveryId: String,
    toBot: String,
    taskTitle: String,
    taskDetail: String,
    contextRefs: List[Json],
    nowMs: Long = System.currentTimeMillis(),
    nonce: String = DeviceHmac.newNonce()
  ): Json =
    val tsSec = nowMs / 1000
    val cFromDeviceId = fromDeviceId.trim
    val cFromDeviceName = fromDeviceName.trim
    val cFromBotName = fromBotName.trim
    val cFromSessionId = fromSessionId.trim
    val cDeliveryId = deliveryId.trim
    val cToBot = toBot.trim
    val cTaskTitle = taskTitle.trim
    val cTaskDetail = taskDetail.trim
    val cNonce = nonce.trim
    val sig = DeviceHmac.sign(
      sharedKey,
      canonical(
        cFromDeviceId,
        tsSec,
        cNonce,
        cDeliveryId,
        cToBot,
        cTaskTitle,
        cTaskDetail,
        contextRefs,
        cFromBotName,
        cFromSessionId,
        cFromDeviceName
      )
    )
    Json.obj(
      "kind" -> KindDeliver.asJson,
      "deliveryId" -> cDeliveryId.asJson,
      "fromDeviceId" -> cFromDeviceId.asJson,
      "fromDeviceName" -> cFromDeviceName.asJson,
      "fromBotName" -> cFromBotName.asJson,
      "fromSessionId" -> cFromSessionId.asJson,
      "toBot" -> cToBot.asJson,
      "taskTitle" -> cTaskTitle.asJson,
      "taskDetail" -> cTaskDetail.asJson,
      "contextRefs" -> Json.arr(contextRefs*),
      "ts" -> tsSec.asJson,
      "nonce" -> cNonce.asJson,
      "sig" -> sig.asJson
    )

  def newDeliveryId(): String = s"bd-${UUID.randomUUID().toString.replace("-", "").take(16)}"

  // ── 发起端：发送 + 等 ack ──────────────────────────────────────────────

  private val pendingAcks = new ConcurrentHashMap[String, Deferred[IO, Json]]()

  /** 收件侧/测试把 ack 帧交回发起端的唯一入口（kind 判别已在 handlePayload 前置）。 */
  def completeAck(payload: Json): IO[Boolean] =
    val deliveryId = payload.hcursor.downField("deliveryId").as[String].getOrElse("").trim
    if deliveryId.isEmpty then IO.pure(false)
    else
      Option(pendingAcks.get(deliveryId)) match
        case None => IO.pure(false)
        case Some(deferred) => deferred.complete(payload)

  def timeoutMessage(deviceName: String, deliveryId: String, timeout: FiniteDuration): String =
    val wait =
      if timeout.toMillis < 1000L then s"${timeout.toMillis}ms" else s"${timeout.toSeconds}s"
    s"Remote bot delivery timed out after $wait waiting for bot-deliver-ack from device '$deviceName' " +
      s"(deliveryId=$deliveryId) — the peer may be offline midway or an older version that drops unknown frames; " +
      "nothing was queued on this side."

  /**
   * 发 `bot-deliver` 帧并等 `bot-deliver-ack`：
   *   - 双腿全败 / 帧发不出 ⇒ Left（显式失败，不排队）；
   *   - 帧被对端接受（sendData/relay 成功）⇒ 调 `onFrameAccepted`（两段式回执第一段），再等 ack；
   *   - ack 到达 ⇒ Right(ackJson)；ack 超时 ⇒ Left([[timeoutMessage]])。
   */
  def sendAndAwait(
    resources: AgentRuntimePort,
    deviceId: String,
    deviceName: String,
    payload: Json,
    deliveryId: String,
    timeout: FiniteDuration = configuredAckTimeout,
    onFrameAccepted: IO[Unit] = IO.unit,
    sendOverride: Option[(String, Json) => IO[Either[String, Json]]] = None
  ): IO[Either[String, Json]] =
    val run =
      for
        deferred <- Deferred[IO, Json]
        _ <- IO(pendingAcks.put(deliveryId, deferred))
        sendRes <- (sendOverride match
          case Some(send) => send(deviceId, payload)
          case None => DeviceDelegate.sendToDevice(resources, deviceId, payload)
        ).handleErrorWith(e => IO.pure(Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))))
        out <- sendRes match
          case Left(err) =>
            IO.pure(
              Left(
                s"Remote bot delivery could not reach device '$deviceName': $err — nothing was sent, nothing queued."
              )
            )
          case Right(_) =>
            onFrameAccepted.handleErrorWith(e =>
              logger.warn(s"[remote-bot-deliver] frame-accepted hook failed for $deliveryId: ${e.getMessage}")
            ) *>
              IO.race(deferred.get, IO.sleep(timeout)).map {
                case Left(ack) => Right(ack)
                case Right(_) => Left(timeoutMessage(deviceName, deliveryId, timeout))
              }
      yield out
    run.guarantee(IO(pendingAcks.remove(deliveryId)).void)

  // ── 本地设备身份（信封发件方地址 / 审计 target）────────────────────────

  private def deviceJson: Option[Json] =
    try
      val p = PathUtil.machineRoot / "device.json"
      if os.exists(p) then parse(os.read(p)).toOption else None
    catch case _: Throwable => None

  private def deviceJsonField(field: String): Option[String] =
    deviceJson.flatMap { j =>
      val direct = j.hcursor.downField(field).as[String].toOption.map(_.trim).filter(_.nonEmpty)
      direct.orElse {
        val regs = j.hcursor.downField("registrations")
        val active = j.hcursor.downField("activeSlot").as[String].toOption
        val keys = regs.focus.flatMap(_.asObject).map(_.keys.toList).getOrElse(Nil)
        (active.toList ++ keys).iterator
          .map(k => regs.downField(k).downField(field).as[String].toOption.map(_.trim).filter(_.nonEmpty))
          .collectFirst { case Some(v) => v }
      }
    }

  private def hostFallback: String =
    Option(System.getenv("COMPUTERNAME"))
      .orElse(Option(System.getenv("HOSTNAME")))
      .orElse(
        try Some(java.net.InetAddress.getLocalHost.getHostName)
        catch case _: Exception => None
      )
      .map(_.stripSuffix(".local"))
      .filter(_.trim.nonEmpty)
      .getOrElse("unknown")

  /** 本机设备显示名（只读 device.json；无则主机名兜底——零写盘零铸造）。 */
  def localDeviceName: String = deviceJsonField("deviceName").getOrElse(hostFallback)

  /** 本机 deviceId（只读 device.json；无则空串）。 */
  def localDeviceId: String = deviceJsonField("deviceId").getOrElse("")

  private def safeNs(resources: AgentRuntimePort): Option[NeblinkServicePort] =
    try Option(resources).flatMap(r => r.neblinkService)
    catch case _: Throwable => None

  /** 本机身份（Neblink identity 优先；未配置/失败回落 device.json）。 */
  def resolveLocalIdentity(resources: Option[AgentRuntimePort]): IO[(String, String)] =
    resources match
      case None => IO.pure(localDeviceId -> localDeviceName)
      case Some(r) =>
        IO.delay(r.neblinkService).attempt.flatMap {
          case Right(Some(ns)) =>
            ns.identity
              .map { i =>
                val id = Option(i.deviceId).getOrElse("").trim
                val name = Option(i.deviceName).getOrElse("").trim
                (if id.nonEmpty then id else localDeviceId) -> (if name.nonEmpty then name else localDeviceName)
              }
              .handleError(_ => localDeviceId -> localDeviceName)
          case _ => IO.pure(localDeviceId -> localDeviceName)
        }

  def resolveLocalDeviceName(resources: Option[AgentRuntimePort]): IO[String] =
    resolveLocalIdentity(resources).map(_._2)

  private def selfIdentity(resources: AgentRuntimePort): IO[(String, String)] =
    resolveLocalIdentity(Option(resources))

  // ── 频幂等（deliveryId 落盘台账，重启不丢）────────────────────────────

  private final case class DeliveryRecord(
    deliveryId: String,
    fromDeviceId: String,
    botId: String,
    botName: String,
    sessionId: String,
    ts: Long
  )

  private object DeliveryLedger:
    private val lock = new Object
    val MaxEntries = 256

    private def path: os.Path = PathUtil.dataRoot / "device" / "bot-deliver-ledger.json"

    private def encode(r: DeliveryRecord): Json =
      Json.obj(
        "deliveryId" -> r.deliveryId.asJson,
        "fromDeviceId" -> r.fromDeviceId.asJson,
        "botId" -> r.botId.asJson,
        "botName" -> r.botName.asJson,
        "sessionId" -> r.sessionId.asJson,
        "ts" -> r.ts.asJson
      )

    private def decode(j: Json): Option[DeliveryRecord] =
      val c = j.hcursor
      for
        id <- c.downField("deliveryId").as[String].toOption
        from <- c.downField("fromDeviceId").as[String].toOption
        botId <- c.downField("botId").as[String].toOption
        botName <- c.downField("botName").as[String].toOption
        sid <- c.downField("sessionId").as[String].toOption
        ts <- c.downField("ts").as[Long].toOption
      yield DeliveryRecord(id, from, botId, botName, sid, ts)

    private def loadSync: List[DeliveryRecord] =
      try
        val p = path
        if !os.exists(p) then Nil
        else
          parse(os.read(p)).toOption
            .flatMap(_.hcursor.downField("deliveries").as[List[Json]].toOption)
            .getOrElse(Nil)
            .flatMap(decode)
      catch case _: Throwable => Nil

    def find(deliveryId: String): IO[Option[DeliveryRecord]] =
      IO.blocking(lock.synchronized(loadSync.find(_.deliveryId == deliveryId)))

    def record(rec: DeliveryRecord): IO[Unit] =
      IO.blocking {
        lock.synchronized {
          val existing = loadSync
          if !existing.exists(_.deliveryId == rec.deliveryId) then
            val merged = (existing :+ rec).takeRight(MaxEntries)
            val p = path
            os.makeDir.all(p / os.up)
            AtomicJson.writeSync(p, Json.obj("v" -> 1.asJson, "deliveries" -> merged.map(encode).asJson).noSpaces)
        }
      }.handleErrorWith(e =>
        logger.warn(s"[remote-bot-deliver] ledger write failed for ${rec.deliveryId}: ${e.getMessage}")
      )

  // ── 收件装配 ───────────────────────────────────────────────────────────

  private val nonces = new NonceCache(1024)

  /** 收端装配（GatewayMain 启动单点，与 DeviceDelegate.initialize 同缝同序）。 */
  def initialize(resources: AgentRuntimePort): Unit =
    safeNs(resources) match
      case None =>
        logger.warnSync("[remote-bot-deliver] initialize skipped: NebLink is not configured (no device network)")
      case Some(ns) =>
        ns.addDataHandler(payload => handlePayload(resources, payload))
          .unsafeRunSync()
        logger.infoSync(
          s"[remote-bot-deliver] receive face armed (channel: bot-deliver/bot-deliver-ack) ns=${System.identityHashCode(ns)}"
        )

  /** 数据通道入口分派（kind 判别；ack 帧交回 pending waiter）。 */
  def handlePayload(
    resources: AgentRuntimePort,
    payload: Json,
    sendAckOverride: Option[(String, Json) => IO[Either[String, Json]]] = None,
    botStoreOverride: Option[BotStore] = None
  ): IO[Unit] =
    payload.hcursor.downField("kind").as[String].getOrElse("") match
      case KindDeliver => handleDeliver(resources, payload, sendAckOverride, botStoreOverride)
      case KindAck => completeAck(payload).void
      case _ => IO.unit

  private def str(hc: io.circe.HCursor, field: String): String =
    hc.downField(field).as[String].toOption.map(_.trim).getOrElse("")

  private def sendAck(
    resources: AgentRuntimePort,
    targetDeviceId: String,
    ack: Json,
    overrideSend: Option[(String, Json) => IO[Either[String, Json]]]
  ): IO[Unit] =
    val deliveryId = ack.hcursor.downField("deliveryId").as[String].getOrElse("?")
    val sendIo: IO[Either[String, Json]] = overrideSend match
      case Some(f) => f(targetDeviceId, ack)
      case None =>
        safeNs(resources) match
          case Some(_) =>
            IO.defer(DeviceDelegate.sendToDevice(resources, targetDeviceId, ack))
              .handleErrorWith(e => IO.pure(Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))))
          case None => IO.pure(Left("NebLink is not configured on this device"))
    sendIo
      .flatMap {
        case Left(err) =>
          logger.warn(s"[remote-bot-deliver] ack send failed (device=$targetDeviceId, deliveryId=$deliveryId): $err")
        case Right(_) => IO.unit
      }
      .handleErrorWith(e =>
        logger.warn(
          s"[remote-bot-deliver] ack send errored (device=$targetDeviceId, deliveryId=$deliveryId): ${e.getMessage}"
        )
      )

  private def reject(
    resources: AgentRuntimePort,
    fromDeviceId: String,
    deliveryId: String,
    code: String,
    reason: String,
    sendAckOverride: Option[(String, Json) => IO[Either[String, Json]]]
  ): IO[Unit] =
    logger.warn(
      s"[remote-bot-deliver] REJECTED (deliveryId=${
          if deliveryId.isEmpty then "?" else deliveryId
        } from=${if fromDeviceId.isEmpty then "?" else fromDeviceId}): $code — $reason"
    ) *>
      (if fromDeviceId.isEmpty then IO.unit
       else
         selfIdentity(resources).flatMap { case (selfId, _) =>
           sendAck(
             resources,
             fromDeviceId,
             Json.obj(
               "kind" -> KindAck.asJson,
               "deliveryId" -> deliveryId.asJson,
               "ok" -> false.asJson,
               "error" -> s"$code: $reason".asJson,
               "deviceId" -> selfId.asJson
             ),
             sendAckOverride
           )
         })

  private def auditReceiver(
    resources: AgentRuntimePort,
    fromDeviceId: String,
    fromBotName: String,
    fromDeviceName: String,
    deliveryId: String,
    botId: String,
    botName: String,
    sessionId: String,
    duplicate: Boolean
  ): IO[Unit] =
    selfIdentity(resources).flatMap { case (selfId, _) =>
      val srcBot = if fromBotName.nonEmpty then fromBotName else fromDeviceId
      val srcDev = if fromDeviceName.nonEmpty then fromDeviceName else fromDeviceId
      RelayExecAudit
        .record(
          sourceDeviceId = fromDeviceId,
          targetDeviceId = selfId,
          via = "device-data",
          action = "RemoteBotDeliver.inject",
          command = s"← bot:$srcBot@$srcDev → $botName($botId); deliveryId=$deliveryId; sessionId=$sessionId${
              if duplicate then "; duplicate=true" else ""
            }",
          projectRoot = "",
          cwd = Option(System.getProperty("user.dir")).getOrElse(""),
          kind = "remote-bot-deliver"
        )
        .handleErrorWith(_ => IO.unit)
    }

  private def handleDeliver(
    resources: AgentRuntimePort,
    payload: Json,
    sendAckOverride: Option[(String, Json) => IO[Either[String, Json]]],
    botStoreOverride: Option[BotStore]
  ): IO[Unit] =
    val hc = payload.hcursor
    val deliveryId = str(hc, "deliveryId")
    val fromDeviceId = str(hc, "fromDeviceId")
    val fromDeviceName = str(hc, "fromDeviceName")
    val fromBotName = str(hc, "fromBotName")
    val fromSessionId = str(hc, "fromSessionId")
    val toBot = str(hc, "toBot")
    val taskTitle = hc.downField("taskTitle").as[String].toOption.getOrElse("").trim
    val taskDetail = hc.downField("taskDetail").as[String].toOption.getOrElse("").trim
    val contextRefs = hc.downField("contextRefs").as[List[Json]].toOption.getOrElse(Nil)
    val tsOpt = hc
      .downField("ts")
      .as[Long]
      .toOption
      .orElse(hc.downField("ts").as[String].toOption.flatMap(_.trim.toLongOption))
    val nonce = str(hc, "nonce")
    val sig = str(hc, "sig")

    val missing = List(
      if deliveryId.isEmpty then "deliveryId" else "",
      if fromDeviceId.isEmpty then "fromDeviceId" else "",
      if toBot.isEmpty then "toBot" else "",
      if taskTitle.isEmpty then "taskTitle" else "",
      if taskDetail.isEmpty then "taskDetail" else "",
      if tsOpt.isEmpty then "ts" else "",
      if nonce.isEmpty then "nonce" else "",
      if sig.isEmpty then "sig" else ""
    ).filter(_.nonEmpty)

    if missing.nonEmpty then
      reject(
        resources,
        fromDeviceId,
        deliveryId,
        "MALFORMED_PAYLOAD",
        s"missing required field(s): ${missing.mkString(", ")}",
        sendAckOverride
      )
    else
      DeliveryLedger.find(deliveryId).flatMap {
        case Some(rec) =>
          // 幂等：同 deliveryId 再次到达（重投/重启后重放）⇒ 不再注入，仅重发 ack。
          // 未配对发件方不给 ack 反射面（dedupe 先于配对检查，但回执仍需配对）。
          DeviceRegistry.entrySync(fromDeviceId) match
            case None =>
              logger.warn(
                s"[remote-bot-deliver] duplicate deliveryId=$deliveryId from unpaired device=$fromDeviceId — suppressed (no ack)"
              )
            case Some(_) =>
              logger.info(
                s"[remote-bot-deliver] duplicate deliveryId=$deliveryId from=$fromDeviceId — injection suppressed, re-acking (sessionId=${rec.sessionId})"
              ) *>
                selfIdentity(resources).flatMap { case (selfId, _) =>
                  sendAck(
                    resources,
                    fromDeviceId,
                    Json.obj(
                      "kind" -> KindAck.asJson,
                      "deliveryId" -> deliveryId.asJson,
                      "ok" -> true.asJson,
                      "sessionId" -> rec.sessionId.asJson,
                      "botId" -> rec.botId.asJson,
                      "botName" -> rec.botName.asJson,
                      "duplicate" -> true.asJson,
                      "deviceId" -> selfId.asJson
                    ),
                    sendAckOverride
                  ) *>
                    auditReceiver(
                      resources,
                      fromDeviceId,
                      fromBotName,
                      fromDeviceName,
                      deliveryId,
                      rec.botId,
                      rec.botName,
                      rec.sessionId,
                      duplicate = true
                    )
                }
        case None =>
          DeviceRegistry.entrySync(fromDeviceId) match
            case None =>
              reject(
                resources,
                fromDeviceId,
                deliveryId,
                "DEVICE_NOT_PAIRED",
                s"device $fromDeviceId is not paired with this device (neblink/devices.json) — pairing is required for bot-deliver",
                sendAckOverride
              )
            case Some(entry) if !entry.allowBotDeliver =>
              reject(
                resources,
                fromDeviceId,
                deliveryId,
                "BOT_DELIVER_DISABLED",
                s"device ${entry.deviceName} has allowBotDeliver=false in the pairing registry",
                sendAckOverride
              )
            case Some(entry) =>
              val tsSec = tsOpt.get
              val canonicalStr = canonical(
                fromDeviceId,
                tsSec,
                nonce,
                deliveryId,
                toBot,
                taskTitle,
                taskDetail,
                contextRefs,
                fromBotName,
                fromSessionId,
                fromDeviceName
              )
              val verify: Either[(String, String), Unit] =
                if !DeviceHmac.tsFresh(tsSec.toString, System.currentTimeMillis()) then
                  Left("STALE_TS" -> s"stale ts ($tsSec) outside ±${DeviceHmac.TsWindowMs / 1000}s window")
                else if !nonces.firstSeen(fromDeviceId, nonce) then Left("REPLAY" -> "replayed nonce")
                else if !DeviceHmac.verify(entry.sharedKey, canonicalStr, sig) then
                  Left("BAD_SIGNATURE" -> "signature mismatch")
                else Right(())
              verify match
                case Left((code, reason)) => reject(resources, fromDeviceId, deliveryId, code, reason, sendAckOverride)
                case Right(()) =>
                  val botStore = botStoreOverride.getOrElse(BotStore.default)
                  botStore.list.handleError(_ => Nil).flatMap { bots =>
                    BotHandoff.resolveTargetBotForQuery(toBot, bots) match
                      case Left(err) =>
                        reject(
                          resources,
                          fromDeviceId,
                          deliveryId,
                          "TARGET_BOT_NOT_FOUND",
                          err.message,
                          sendAckOverride
                        )
                      case Right(Left(candidates)) =>
                        val names = candidates.map(b => s"${b.name} [${b.id}]").mkString(", ")
                        reject(
                          resources,
                          fromDeviceId,
                          deliveryId,
                          "TARGET_BOT_AMBIGUOUS",
                          s"target Bot '$toBot' matches ${candidates.size} Bots: $names — use the exact botId",
                          sendAckOverride
                        )
                      case Right(Right(bot)) =>
                        val effFromBotName = if fromBotName.nonEmpty then fromBotName else fromDeviceId
                        val effFromDeviceName = if fromDeviceName.nonEmpty then fromDeviceName else entry.deviceName
                        val req = HandoffToBotPort.Request(
                          sourceSessionId = fromSessionId,
                          targetBotId = bot.id,
                          targetBotName = bot.name,
                          targetSessionId = bot.sessionId,
                          taskTitle = taskTitle,
                          taskDetail = taskDetail,
                          contextRefs = contextRefs,
                          sourceBotName = effFromBotName,
                          sourceDeviceName = effFromDeviceName
                        )
                        HandoffToBotPort.deliver(req).flatMap {
                          case Left(err) =>
                            reject(resources, fromDeviceId, deliveryId, "INJECT_FAILED", err.message, sendAckOverride)
                          case Right(_) =>
                            val nowMs = System.currentTimeMillis()
                            DeliveryLedger.record(
                              DeliveryRecord(deliveryId, fromDeviceId, bot.id, bot.name, bot.sessionId, nowMs)
                            ) *>
                              selfIdentity(resources).flatMap { case (selfId, _) =>
                                sendAck(
                                  resources,
                                  fromDeviceId,
                                  Json.obj(
                                    "kind" -> KindAck.asJson,
                                    "deliveryId" -> deliveryId.asJson,
                                    "ok" -> true.asJson,
                                    "sessionId" -> bot.sessionId.asJson,
                                    "botId" -> bot.id.asJson,
                                    "botName" -> bot.name.asJson,
                                    "deviceId" -> selfId.asJson
                                  ),
                                  sendAckOverride
                                ) *>
                                  auditReceiver(
                                    resources,
                                    fromDeviceId,
                                    effFromBotName,
                                    effFromDeviceName,
                                    deliveryId,
                                    bot.id,
                                    bot.name,
                                    bot.sessionId,
                                    duplicate = false
                                  )
                              }
                        }
                  }
              end match
      }

end RemoteBotDeliver
