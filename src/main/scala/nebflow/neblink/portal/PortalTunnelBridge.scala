package nebflow.neblink.portal

import cats.effect.IO
import cats.effect.std.{Dispatcher, Queue}
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import fs2.{Chunk, Pull, Stream}
import io.circe.Json
import io.circe.parser.parse
import nebflow.neblink.relay.*
import nebflow.shared.{LagScorecard, NebflowLogger, TunnelOriginMark}
import org.http4s.{Header, Headers, HttpApp, Method, Request, Response, Uri}
import org.typelevel.ci.CIString

import java.net.URI
import java.net.http.{HttpClient, WebSocket, WebSocketHandshakeException}
import java.nio.charset.StandardCharsets.UTF_8
import java.util.concurrent.{
  CompletableFuture,
  CompletionStage,
  ConcurrentHashMap,
  ExecutionException,
  TimeUnit,
  TimeoutException
}

import scala.concurrent.duration.*

/**
 * Portal frame bridge for ONE relay WebSocket connection (phase 3a design
 * sections 3.1-3.5): consumes the downlink contract frames
 * (`http_request` / `body_frame` / `ws_open` / `ws_frame` / `ws_close` /
 * `ConsoleTicketMint` / `BindingControl`) and produces the uplink frames
 * (`http_response` + `body_frame` streaming, `ws_open_result`, `ws_frame`,
 * `ws_close`, `ConsoleTicketResult`) through [[PortalWireCodec]] — the single
 * canonical encoding point, always carrying `proto: 1`.
 *
 * Ordering model: every inbound frame is enqueued as an IO action into an
 * unbounded FIFO mailbox (offers happen on the single relay listener thread,
 * so submission order == wire order) and executed by ONE consumer fiber.
 * The mailbox actions themselves only do O(1) state work — channel
 * registration, seq checks, queue offers — so the consumer can never be
 * head-of-line-blocked by a slow socket. All blocking work lives in
 * dedicated fibers: the per-request HTTP cycle fiber, and the per-cycle WS
 * pump PAIR (downlink relay→local, uplink local→relay, design 3.3); every
 * relay-bound send goes through [[RelayFrameSender]]'s per-socket lock, and
 * per-stream order is preserved by construction (each stream is produced by
 * exactly one fiber / one FIFO pump).
 *
 * `keep actors out of cats-effect`: this whole face is plain cats-effect IO
 * driven straight off the WS listener thread (a plain queue offer) — no
 * actor crosses the boundary.
 *
 * HTTP face (design 3.2): in-process direct call into the lifted
 * `Router(...).orNotFound` slice (INCLUDING the gzip static tree, EXCLUDING
 * the outer `ConnGuard.requestTap` — requestTap is count-only there; the
 * bridge counts tunnel requests itself via the tunnel guard port, so keeping
 * it out avoids double counting). The request body is a lazy stream pulling
 * from a per-requestId bounded queue (never fully buffered); the response
 * body streams back as `body_frame`s sliced at [[BodyChunkBytes]].
 *
 * WS face (design 3.3): the local endpoint is reached over a real loopback
 * WebSocket (`ws://127.0.0.1:<gatewayPort><path>`; the path is forwarded
 * verbatim, query string included — stage A historically passed a token in
 * the query, a rail the stage D retirement removed). v1.1: a ws_open
 * `headers` object is injected into the loopback handshake (the browser
 * session cookie crosses the bridge; absent keeps the v1 shape). Frames pump
 * both ways with kind/fin mapped 1:1; `ws_close` propagates both ways.
 */
private[neblink] final class PortalTunnelBridge(
  deps: PortalTunnelDeps,
  sender: RelayFrameSender,
  /**
   * v1.3（契约 2.15）portal-v2 能力位：本连接隧道升级时 relay 是否 echo 了
   * `neblink.portal.v2`。true ⇒ 本连接所有 ws 周期的应用消息一律走
   * `ws_data_frame`（同帧族替代，契约 2.14）；false ⇒ v1 整帧面逐字不变。
   * 连接常量（升级时判定一次，与连接同生命周期）。
   */
  val portalV2: Boolean = false,
  /**
   * 压缩毒丸回退腿（压缩降流量方案 B 批 2026-12-01）：**解压失败**（坏 gzip 流）⇒
   * 桥在丢环之外触发本腿一次——隧道侧实现为「撕本连接（abort＋幂等闩补完）⇒ 既有
   * 重连梯子重连」，且粘性毒丸位已置 ⇒ 重连连接不 offer v2 ⇒ 回退不压缩。缺省
   * IO.unit（既有构造点/spec 零改动；单测用假 socket 断言被调）。只在毒丸 CAS 落位
   * 的那一次触发——重复坏流不再重复撕连接。
   */
  onCompressionPoison: IO[Unit] = IO.unit
):

  import PortalTunnelBridge.*

  private val logger = NebflowLogger.forName("stand.neblink.relay")

  // P1-5（2026-12-16 大数据断链批）：健康面协议位与 v2-off 降级旗标随连接建立刷新。
  LagScorecard.current.setPortalProtocol(if portalV2 then "v2" else "v1")
  LagScorecard.current.setDegradedFlag("v2-off", !portalV2)

  /**
   * [2026-12-23 隧道代际丢帧口批] 本连接代际 uid：body 面死信件的 cycleId 键
   * （同代际内同帧去重、跨代际各留一件——与死信区「跨周期是两个事件」同款裁定）。
   */
  private val connUid: String = java.util.UUID.randomUUID().toString

  // [丢帧口批] 把 sender 的「已交 JDK 且未出线」观察接进死信区（写失败面，连接
  // 存续期；teardown 面走 [[preserveUnconfirmedInFlight]]，同键去重）。
  locally {
    val self = this
    sender.lossObserver = text =>
      self.deadLetterLostFrame(
        text,
        PortalUplinkDeadLetter.SourceWriteLoss,
        "relay frame write failed mid-connection (frame handed to the socket and never delivered)"
      )
  }

  /**
   * portal 请求**配对日志**的限频器（作者 2026-12-14 20:15 令「requestId 与响应的
   * 配对日志，能看出一条请求卡在哪」）。
   *
   * 修前：一个 http_request 何时进来、何时答出去、花了多久——一条都不记（只有
   * `portal http cycle failed` 与 `inbox full` 这两类异常面有痕）⇒ 记录里能看到的
   * requestId 全是「已经出事的」，答不出来的请求连痕迹都没有。
   *
   * 现在每类各一行，按 requestId 配对：
   *  - `portal cycle start: requestId=… method=… path=…`（帧到手、本地请求开跑）；
   *  - `portal cycle response: requestId=… status=… ms=…`（响应头已上行）；
   *  - 失败腿仍是既有 `portal http cycle failed`（本次补 `ms=` 读数）。
   *
   * 「卡在哪」的读法由此成立：有 start 无 response ⇒ 卡在本地处理器或上行发送；
   * 两行都在但 ms 大 ⇒ 本地慢；两行都没有 ⇒ 帧没到桥（更上游）。
   *
   * 限频：同 `method path`（start）/ `method path status`（response）一秒内最多
   * [[PortalTunnelBridge.CyclePairLinesPerKey]] 行，其余只计数（`coalesced=N` 落在
   * 下一行）——只压同因洪峰，不改配对语义（首条必在）。
   */
  private val cyclePairLimiter = new nebflow.shared.LogRateLimiter(CyclePairLinesPerKey, 1000L)

  /** 配对日志单点（限频 + 欠账读数拼装；日志侧绝不抛）。 */
  private def emitCyclePair(limiterKey: String, line: => String): Unit =
    try cyclePairLimiter.admit(limiterKey).foreach(c => logger.infoSync(s"$line coalesced=$c"))
    catch case _: Throwable => ()

  /**
   * pong-reliability 批（2026-10-22）：隧道活性 pong 的上行口——包内唯一授权
   * 访问器，供 [[PortalConnection.sendControlText]] 把控制帧路由进与本业务
   * bulk 同一把单发位锁的发送器（Send pending 重试 + 预算）。
   */
  private[neblink] def controlSender: RelayFrameSender = sender

  /**
   * 阶段 3（中继通路分离 C 批，2026-12-05）——上行 WS 切片尺寸**自适应**控制器
   * （#5848 批 2，2026-12-22 转正为**默认开**；算法与常量表见 [[WsShardAdaptive]]，
   * 回退开关 = env `NEBLINK_WS_SHARD_ADAPTIVE=0/false/off`）。
   *
   * 装配纪律：`None`（缺省）＝本连接**不**建控制器、不读任何计数、不取时间戳，
   * 切片尺寸恒为 [[PortalTunnelBridge.WsShardBytes]]（44 KiB 及
   * `NEBLINK_WS_SHARD_BYTES` 覆写——与今天逐字一致）；`Some` 只在
   * 「`portalV2`（本连接存在 v2 分片路径）且 `NEBLINK_WS_SHARD_ADAPTIVE` 打开」
   * 时构造 ⇒ v1 整帧面（`ws_frame`/`http_*`/`body_frame`）永不进入自适应。
   */
  private val shardAdaptive: Option[WsShardAdaptive.Controller] =
    if portalV2 && WsShardAdaptive.enabled then
      Some(
        new WsShardAdaptive.Controller(onDecision =
          d =>
            logger.infoSync(
              s"ws shard adaptive ${d.action}: ${d.fromBytes}B -> ${d.toBytes}B " +
                f"pressure=${d.pressure}%.3f (${d.reason})"
            )
        )
      )
    else None

  /**
   * 本连接当前生效的上行切片尺寸：灰度关闭 ⇒ 既有常量（逐字）；打开 ⇒ 控制器
   * 当前值（[8 KiB, 60 KiB] 内，见 [[WsShardAdaptive]] 的边界）。死信重放的重切
   * 判定与切片调用共用本单点，两处绝不各读一个值。
   */
  private[neblink] def currentWsShardBytes: Int =
    shardAdaptive.map(_.currentBytes).getOrElse(WsShardBytes)

  /** Per-connection state: HTTP body channels + local WS cycles, keyed by requestId. */
  private val bodyChannels = new ConcurrentHashMap[String, BodyChannel]

  /** Test seam (package-private): the self-safe-drop spec registers cycles here directly. */
  private[neblink] val wsCycles = new ConcurrentHashMap[String, WsCycle]

  /** First-body-frame backstop (test seam over [[PortalTunnelBridge.FirstBodyFrameTimeout]]). */
  @volatile private[neblink] var firstBodyFrameTimeout: scala.concurrent.duration.FiniteDuration =
    PortalTunnelBridge.FirstBodyFrameTimeout

  /**
   * Inbound mailbox. A plain JDK blocking queue (not a cats-effect Queue):
   * offers must land in CALLER order — the single relay listener thread is
   * the only producer for downlink frames, so a direct `offer` gives strict
   * wire order for free; dispatching each offer through the dispatcher pool
   * (the first cut) let two offers race and a body_frame overtake its own
   * http_request. Unbounded: the relay listener thread must never block on
   * queue pressure — backpressure here would stall ping/pong and get a live
   * tunnel killed by the 2-miss liveness check, the exact failure mode the
   * server-side design forbids on its own read loop.
   */
  private val mailbox = new java.util.concurrent.LinkedBlockingQueue[IO[Unit]]()

  /**
   * Consumer loop — started by the tunnel's connectOnce, cancelled at
   * teardown. `IO.interruptible` (not `IO.blocking`): the parked `take`
   * must respond to fiber cancellation — JDK blocking queues throw
   * InterruptedException on thread interrupt, which is what lets teardown's
   * `fiber.cancel` return instead of wedging a parked thread forever.
   */
  def run: IO[Unit] = IO.interruptible(mailbox.take()).flatten >> run

  /** Relay-listener entry: enqueue one decoded portal frame (FIFO, single consumer). */
  def enqueueFrame(frame: PortalWireCodec.PortalFrame): Unit =
    mailbox.offer(safeguard(actionFor(frame)))

  private def safeguard(action: IO[Unit]): IO[Unit] =
    action.handleErrorWith { e =>
      logger.warn(
        s"portal mailbox action failed: ${NeblinkRelayTunnel.describeErr(e)} " +
          "(the connection stays up; the affected cycle, if any, is dropped)"
      )
    }

  private def actionFor(frame: PortalWireCodec.PortalFrame): IO[Unit] =
    // The whole dispatch defers: several handlers perform their cycle-table
    // lookups/mutations EAGERLY while building the returned IO (feedBodyFrame,
    // feedWsFrame, handleWsClose). Evaluating them here — on the WS reader
    // thread, before the consumer has run the PREVIOUS frame's action — lets a
    // body_frame overtake its own http_request's registration whenever both
    // arrive in one read batch (exactly what the T-10 R1b stall was: the
    // server, post-R1, delivers http_request + body in the same millisecond).
    // Deferring puts every side effect back on the mailbox consumer fiber, in
    // wire order, which is the ordering the FIFO mailbox exists to provide.
    IO.defer {
      frame match
        case f: PortalWireCodec.HttpRequest => handleHttpRequest(f)
        case f: PortalWireCodec.BodyFrame => feedBodyFrame(f)
        case f: PortalWireCodec.WsOpen => handleWsOpen(f)
        case f: PortalWireCodec.WsFrame => feedWsFrame(f)
        case f: PortalWireCodec.WsDataFrame => feedWsDataFrame(f)
        case f: PortalWireCodec.WsClose => handleWsClose(f)
        case f: PortalWireCodec.ConsoleTicketMint => handleConsoleTicketMint(f)
        case f: PortalWireCodec.BindingControl => handleBindingControl(f)
        case f: PortalWireCodec.MigrationChunk =>
          // Explicit not-implemented case (design 3.1): the migration relay face
          // belongs to phase 5; the frame must not fall into the unknown-type
          // branch (that would read as contract drift).
          logger.warn("MigrationChunk frame dropped: migration relay face is not implemented in this phase")
        case other =>
          // Uplink frame types echoed back to the host (relay_response family:
          // http_response / ws_open_result / ConsoleTicketResult / relay_*).
          // Semantically no action; debug only so echoes stay distinguishable
          // from unknown types.
          logger.debug(s"portal frame of uplink type echoed back — ignored: ${other.getClass.getSimpleName}")
    }

  // ────────────────────────── HTTP face ──────────────────────────

  /**
   * Envelope IP: the single-value `x-forwarded-for` the ingress writes from
   * the trusted proxy-injected X-Real-IP (design 2.5). A client-supplied XFF
   * chain never survives the ingress strip, so the first (only) value IS the
   * caller address. Absent header (direct/dev shapes) = "unknown" bucket.
   */
  private def envelopeIpOf(frame: PortalWireCodec.HttpRequest): String =
    frame.headers
      .find(_._1.equalsIgnoreCase("x-forwarded-for"))
      .map(_._2.trim)
      .filter(_.nonEmpty)
      .getOrElse("unknown")

  private def handleHttpRequest(frame: PortalWireCodec.HttpRequest): IO[Unit] =
    val envelopeIp = envelopeIpOf(frame)
    // B2（契约 2.15 v1.4 扩展）：请求方的 gzip 解码声明在读帧处判一次、随后随周期
    // 传递；声明头在下方的 toRequestHeaders 处剥离（DropRequestHeaderNames），
    // 绝不进本地调用。无声明 ⇒ 响应体永不压缩（enc 缺省，逐字 v1.3 面）。
    val bodyEncWanted = PortalTunnelBridge.bodyEncDeclared(frame.headers)
    deps.faces.tunnelGuard match
      case Some(guard) =>
        guard.observe(envelopeIp, frame.path) *> guard.check(envelopeIp, frame.path).flatMap {
          case Some(reason) =>
            logger.warn(
              s"portal http_request rejected by the tunnel guard: requestId=${frame.requestId} " +
                s"envelopeIp=$envelopeIp method=${frame.method} path=${frame.path.takeWhile(_ != '?')} reason=$reason — answering 429"
            ) *>
              // One-shot answer (head + optional body): spawned OFF the mailbox —
              // the consumer never waits on the relay socket.
              respondStatus(
                frame.requestId,
                429,
                "application/json",
                s"""{"error":"rate_limited","reason":"$reason"}""",
                Vector("retry-after" -> guard.retryAfterSeconds.toString)
              ).start.void
          case None => startHttpCycle(frame, bodyEncWanted)
        }
      case None => startHttpCycle(frame, bodyEncWanted)

    end match

  end handleHttpRequest

  /** 配对日志用的路径读数：只留路径部分（查询串整段不取，令牌类参数在源头不存在）。 */
  private def loggedPath(raw: String): String =
    val head = Option(raw).getOrElse("").takeWhile(_ != '?')
    val path = if head.isEmpty then "/" else head
    if path.length > MaxLoggedPathChars then path.take(MaxLoggedPathChars) else path

  /** 帧到手即记 start（配对的前半边；「有 start 无 response」= 卡在这一发上）。 */
  private def logCycleStart(frame: PortalWireCodec.HttpRequest): Unit =
    val path = loggedPath(frame.path)
    emitCyclePair(
      s"start ${frame.method} $path",
      s"portal cycle start: requestId=${frame.requestId} method=${frame.method} path=$path"
    )

  private def startHttpCycle(frame: PortalWireCodec.HttpRequest, bodyEncWanted: Boolean): IO[Unit] =
    logCycleStart(frame)
    deps.faces.httpApp match
      case None =>
        logger.warn(
          "portal http_request dropped: the lifted HTTP app is not bound " +
            "(bridge wired before gateway server assembly)"
        ) *>
          respondStatus(frame.requestId, 503, "text/plain", "portal bridge not wired").start.void
      case Some(app) =>
        (for
          method <- Method.fromString(frame.method)
          uri <- Uri.fromString(frame.path)
        yield (method, uri)) match
          case Left(err) =>
            logger.warn(
              s"portal http_request face unparseable locally (requestId=${frame.requestId}): $err"
            ) *>
              respondStatus(frame.requestId, 502, "text/plain", "unparseable http_request face").start.void
          case Right((method, uri)) =>
            // Per-requestId body channel: opened here, INSIDE the mailbox
            // action, so a body_frame arriving right behind the http_request
            // is guaranteed to find its cycle registered. Bodyless verbs
            // (design 3.2 "GET/no body: close the tail of the queue
            // immediately") get an empty body stream — no channel, no wait.
            val channelOpt =
              if PortalTunnelBridge.mayCarryBody(method) then Some(registerBodyChannel(frame.requestId)) else None
            val body: Stream[IO, Byte] =
              channelOpt.fold(Stream.empty: Stream[IO, Byte])(channelBodyStream)
            val req = Request[IO](
              method = method,
              uri = uri,
              headers = Headers(toRequestHeaders(frame.headers)),
              body = body
            )
            // Spawned OFF the mailbox (one slow app run must not head-of-line
            // block the other cycles). The fiber is registered on the channel
            // so a dropped cycle (seq disorder / queue overflow / teardown)
            // can CANCEL it — "drop the cycle" must mean no http_response
            // leaves a poisoned request, not a truncated-body 200.
            val spawn =
              runLocalRequest(frame.requestId, app, req, bodyEncWanted).start.flatMap { fiber =>
                IO(channelOpt.foreach(_.cycle.set(Some(fiber))))
              }.void
            // Empty-body backstop on bodyful verbs: the contract allows ZERO
            // body_frames for a request whose body is empty, which would leave
            // the channel open forever (no End signal — the handler parks on
            // queue.take and the cycle hangs server-side). The ingress is
            // expected to send a terminal frame for an empty body (its batch's
            // obligation); this deadline is the host-side defense. Non-contract
            // implementation constant (transport backfills belong to T-1/v1.1).
            channelOpt.fold(spawn)(ch => armFirstBodyDeadline(frame.requestId, ch) *> spawn)

  /**
   * First-body-frame deadline: if no body_frame at all arrived within the
   * window, end the channel (the handler proceeds with an empty body) and
   * drop the registration — late frames then hit the no-open-cycle path.
   * Idempotent and self-limiting: if the body started flowing (or the cycle
   * finished first), the guard condition simply fails and the fiber ends.
   */
  private def armFirstBodyDeadline(requestId: String, ch: BodyChannel): IO[Unit] =
    (IO.sleep(firstBodyFrameTimeout) *>
      IO {
        !ch.receivedAny.get() && bodyChannels.remove(requestId, ch)
      }.flatMap { fired =>
        IO.whenA(fired)(
          logger.warn(
            s"portal body backstop fired: no body_frame within ${firstBodyFrameTimeout.toSeconds}s " +
              s"(requestId=$requestId) — proceeding with an empty body"
          ) *> ch.queue.tryOffer(BodySignal.End).void
        )
      }).start.void

  /**
   * B2（契约 2.5/2.15 v1.4/§4）资格判定在响应就位处一次完成：v2 隧道（relay echo，
   * 连接常量）∧ 请求方声明（[[PortalTunnelBridge.bodyEncDeclared]]）∧ 响应头类型面
   * 可压（[[PortalTunnelBridge.bodyCompressibleResponse]]）。三面缺一 ⇒ 资格 false ⇒
   * 原样流（enc 缺省，逐字 v1.3 字节）。
   */
  private def runLocalRequest(
    requestId: String,
    app: HttpApp[IO],
    req: Request[IO],
    bodyEncWanted: Boolean
  ): IO[Unit] =
    val headSent = new java.util.concurrent.atomic.AtomicBoolean(false)
    val startedNanos = System.nanoTime()
    val path = loggedPath(req.uri.path.renderString)
    def elapsedMs: Long = math.max(0L, (System.nanoTime() - startedNanos) / 1000000L)
    (for
      resp <- app.run(req)
      (headers, setCookies) = toResponseFaces(resp)
      _ <- sender.send(
        PortalWireCodec.encode(
          PortalWireCodec.HttpResponse(requestId, resp.status.code, headers, setCookies)
        )
      )
      _ = headSent.set(true)
      // 配对的后半边（响应头已上行）：与 start 行按 requestId 配对，ms = 本发的
      // 本地处理 + 上行耗时（作者令「能看出一条请求卡在哪」）。
      _ = emitCyclePair(
        s"response ${req.method.name} $path ${resp.status.code}",
        s"portal cycle response: requestId=$requestId status=${resp.status.code} ms=$elapsedMs"
      )
      bodyGzipEligible =
        portalV2 && bodyEncWanted && PortalTunnelBridge.bodyCompressibleResponse(headers)
      _ <- streamResponseBody(requestId, resp.body, bodyGzipEligible)
    yield ())
      .guarantee(IO { bodyChannels.remove(requestId); () })
      .handleErrorWith { e =>
        logger.warn(
          s"portal http cycle failed: requestId=$requestId error=${NeblinkRelayTunnel.describeErr(e)} " +
            s"ms=$elapsedMs path=$path headSent=${headSent.get()}"
        ) *>
          IO.whenA(!headSent.get())(
            respondStatus(requestId, 502, "text/plain", "portal http cycle failed")
          )
      }

  end runLocalRequest

  /**
   * Response body streaming: seq from 0 (+1 per frame), `more=false` only on the last chunk.
   * An EMPTY body still emits exactly one empty `more=false` terminator — the ingress
   * aggregator ends the browser's body stream only on a `more=false` frame, so a head-only
   * cycle (204/303/304) would otherwise park the browser until timeout (staging evidence
   * 2026-10-11: redemption 303 head arrived, body stream never closed).
   *
   * B2（契约 2.5/§4，v1.4）：`gzipEligible=false` ⇒ 原样流（下方 raw 面，逐字 v1.3）。
   * 资格成立 ⇒ 「资格缓冲（≤解压帽+1）→ worth 门 → 整体变换 → 切片」：缓冲打满
   * cap+1 ＝ 契约「发送端不压超帽体」⇒ 从缓冲前缀续原样流（绝不无界缓冲、绝不
   * 压缩超帽体——接收端解压帽两面同钳）；缓冲不足帽 ⇒ [[PortalTunnelBridge
   * .encodeBodyUplink]] 判 enc（worth 门：gzip 不严格更小 ⇒ none 原字节）。两种路径
   * 在 enc 缺省时的线字节与 raw 面逐字一致（同切片尺寸/同 seq/同 more）。
   */
  private def streamResponseBody(requestId: String, body: Stream[IO, Byte], gzipEligible: Boolean): IO[Unit] =
    if !gzipEligible then streamRawBody(requestId, body)
    else
      // 资格缓冲（≤解压帽+1）→ worth 门 → 整体变换 → 切片；取满帽+1 ＝ 契约
      // 「发送端不压超帽体」⇒ 从缓冲前缀续原样流（绝不无界缓冲、绝不压缩超帽体
      // ——接收端解压帽两面同钳）；帽内耗尽 ⇒ [[PortalTunnelBridge.encodeBodyUplink]]
      // 判 enc（worth 门：gzip 不严格更小 ⇒ none 原字节）。enc 缺省时线字节与
      // raw 面逐字一致（同切片尺寸/同 seq/同 more）。显式类型标注：unconsN 的
      // Option 解构需要标注让 head/rest 恢复 Chunk[Byte]/Stream[IO, Byte]
      // （fs2 3.11 的 pull.take 是「输出+余流」形状，不是取块面）。
      val capped: Pull[IO, Byte, Option[(Chunk[Byte], Stream[IO, Byte])]] =
        // 帽+1 在 Int 域内（帽 ≤ 64MiB）；unconsN 取块面即「拿到的字节」+ 余流。
        body.pull.unconsN(math.min(BodyGzipMaxBytes.toLong + 1L, Int.MaxValue.toLong).toInt, allowFewer = true)
      capped
        .flatMap {
          case Some((head, rest)) =>
            Pull.eval {
              if head.size > BodyGzipMaxBytes.toLong then
                logger.debug(
                  s"portal body over gzip cap: requestId=$requestId raw>=${head.size} — streaming uncompressed"
                )
                streamRawBody(requestId, Stream.chunk(head) ++ rest)
              else
                val (enc, payload) = PortalTunnelBridge.encodeBodyUplink(eligible = true, head.toArray)
                streamSlicedBody(requestId, enc, payload)
            }
          case None =>
            // 空体：单条空终结帧（enc 缺省），D6 面逐字。
            Pull.eval(streamSlicedBody(requestId, None, Array.emptyByteArray))
        }
        .stream
        .compile
        .drain

  /**
   * 本连接生效的 body 切片（提速批 2026-12-21）：env 覆写优先（[[PortalTunnelBridge
   * .BodyChunkBytes]] 已含解析）；未覆写时分片面已协商（frag 子协议回选）用 256 KiB，
   * 未协商用驱逐窗安全的 128 KiB（常量 doc 有全部分析）。
   */
  private def bodyChunkBytes: Int =
    if sender.isFragmentEnabled then PortalTunnelBridge.BodyChunkBytesFragmented
    else PortalTunnelBridge.BodyChunkBytes

  /**
   * 既有原样流面（enc 缺省；非资格周期与超帽回落的共同路径，字节逐字 v1.3）。
   *
   * 提速批 2026-12-21：中间帧走 [[RelayFrameSender.sendPipelined]]（有界在途窗口，
   * 入队即返回——生产者的本地读块/JSON 编码被藏进前驱帧的线面写完之后，帧间不再
   * 空转）；终结帧（more=false）走 [[RelayFrameSender.sendPipelinedAwait]] 等**本帧
   * 真实写完** ⇒ 尾帧写失败仍立即判周期失败（与修前逐帧等完成的失败语义一致，绝不
   * 退化成「等服务端 body idle 超时才知道」）。seq 单调与 FIFO 保序不变（在途窗口是
   * FIFO，见 [[RelayFrameSender.sendPipelined]] 的语义边界）。
   */
  private def streamRawBody(requestId: String, body: Stream[IO, Byte]): IO[Unit] =
    for
      seq <- cats.effect.Ref.of[IO, Int](0)
      _ <- body
        .chunkLimit(bodyChunkBytes)
        .zipWithNext
        .evalMap { (chunk, next) =>
          seq.getAndUpdate(_ + 1).flatMap { n =>
            val frame = PortalWireCodec.encode(
              PortalWireCodec.BodyFrame(requestId, n, more = next.isDefined, enc = None, chunk.toArray)
            )
            if next.isDefined then sender.sendPipelined(frame) else sender.sendPipelinedAwait(frame)
          }
        }
        .compile
        .drain
      sent <- seq.get
      _ <- IO.whenA(sent == 0)(
        sender.sendPipelinedAwait(
          PortalWireCodec.encode(
            PortalWireCodec.BodyFrame(requestId, 0, more = false, enc = None, Array.emptyByteArray)
          )
        )
      )
    yield ()

  /**
   * 已选定的 (enc, payload) 切片面（契约 2.5：切片是 raw-byte，边界与编码无关）：
   * seq 0..n-1、末片 more=false；空 payload = 单条空终结帧。enc 缺省 ⇒ 线字节与
   * raw 面逐字一致。
   */
  private def streamSlicedBody(requestId: String, enc: Option[String], payload: Array[Byte]): IO[Unit] =
    val chunkBytes = bodyChunkBytes
    val n = math.max(1, (payload.length + chunkBytes - 1) / chunkBytes)
    Vector
      .tabulate(n) { i =>
        val from = i * chunkBytes
        val to = math.min(from + chunkBytes, payload.length)
        (i, java.util.Arrays.copyOfRange(payload, from, to))
      }
      .traverse_ { (i, slice) =>
        // 提速批 2026-12-21：中间片走在途窗口（入队即返回）；末片（more=false 终结）
        // 等本片真实写完——尾帧失败语义与 [[streamRawBody]] 同注。
        val frame = PortalWireCodec.encode(PortalWireCodec.BodyFrame(requestId, i, more = i < n - 1, enc, slice))
        if i < n - 1 then sender.sendPipelined(frame) else sender.sendPipelinedAwait(frame)
      }

  private def registerBodyChannel(requestId: String): BodyChannel =
    val previous = bodyChannels.put(requestId, new BodyChannel)
    if previous != null then
      logger.warn(s"portal body channel replaced: requestId=$requestId already had an open cycle (server bug?)")
    bodyChannels.get(requestId)

  private def channelBodyStream(ch: BodyChannel): Stream[IO, Byte] =
    Stream
      .repeatEval(ch.queue.take)
      .takeWhile(_ != BodySignal.End)
      .flatMap {
        case BodySignal.Data(bytes) => Stream.chunk(Chunk.array(bytes))
        case BodySignal.End => Stream.empty
      }

  private def feedBodyFrame(frame: PortalWireCodec.BodyFrame): IO[Unit] =
    Option(bodyChannels.get(frame.requestId)) match
      case None =>
        logger.warn(
          s"portal body_frame dropped: no open cycle requestId=${frame.requestId} seq=${frame.seq}"
        )
      case Some(ch) =>
        // B2（契约 2.5 v1.4 门控）：下行 body_frame 是请求体面——本批宿主桥在该面
        // 无解压器 ⇒ enc=gzip 下行＝契约漂移信号 ⇒ 丢整个周期（fail-closed，绝不把
        // gzip 字节当请求体喂本地 face；请求体压缩属后续对称批）。
        if frame.enc.contains(BodyEncGzip) then
          dropBodyCycle(
            frame.requestId,
            "downlink body_frame carries enc=gzip (contract drift: this face has no request-body decoder)"
          )
        else
          ch.nextSeq.modify { n => (n + 1, n) }.flatMap { expected =>
            if expected != frame.seq then
              dropBodyCycle(frame.requestId, s"seq out of order (expected=$expected got=${frame.seq})")
            else
              ch.receivedAny.set(true)
              ch.queue.tryOffer(BodySignal.Data(frame.data)).flatMap {
                case true =>
                  if !frame.more then
                    ch.queue.tryOffer(BodySignal.End).flatMap {
                      case true => IO.unit
                      case false => dropBodyCycle(frame.requestId, "body queue full at End")
                    }
                  else IO.unit
                case false => dropBodyCycle(frame.requestId, "body queue full")
              }
          }

  /**
   * Drop-cycle discipline (design 2.3 analog): WARN + CANCEL the app-run
   * fiber. The dropped cycle must not answer, so the handler must be
   * interrupted mid-flight — deliberately WITHOUT offering End first: a
   * terminal signal would let the fiber complete with a spliced body and
   * race its answer past the cancel.
   */
  private def dropBodyCycle(requestId: String, reason: String): IO[Unit] =
    logger.warn(s"portal body cycle dropped: requestId=$requestId reason=$reason")
    Option(bodyChannels.remove(requestId)) match
      case None => IO.unit
      case Some(ch) => cancelCycle(ch)

  private def cancelCycle(ch: BodyChannel): IO[Unit] =
    IO(ch.cycle.get()).flatMap {
      case None => IO.unit
      case Some(f) => f.cancel.void
    }

  private def toRequestHeaders(headers: PortalWireCodec.Headers): List[Header.Raw] =
    val client = headers.toList.collect {
      case (name, value) if !DropRequestHeaderNames.contains(name.toLowerCase(java.util.Locale.ROOT)) =>
        Header.Raw(CIString(name), value)
    }
    // Stage C belt-and-suspenders: the in-process request also carries the
    // process-self-signed tunnel mark ([[nebflow.shared.TunnelOriginMark]]) as
    // the SECOND origin signal next to remote = None. A client-supplied
    // same-named header is dropped first, so the request-side value is always
    // the bridge's own (or absent when the mark is not armed).
    TunnelOriginMark.injectHeader.fold(client) { case (name, v) =>
      client.filterNot(_.name.toString.equalsIgnoreCase(name)) :+ Header.Raw(CIString(name), v)
    }

  /**
   * Response head as the contract 2.4 faces: the `headers` object (lowercased
   * name -> single string value) plus the `setCookie` array.
   *
   * Set-Cookie is the one header that must NOT be comma-joined (RFC 6265
   * cookie attributes can carry commas, and the v1.1 contract forbids joining
   * it into `headers`): each occurrence is relayed as its OWN `setCookie` array
   * element, in first-seen order, and never enters `headers` (v1.1 sender
   * obligation, contract 2.4 D8). Every OTHER multi-valued header keeps the
   * conservative comma-join (the v1 shape: one string per name). Hop-by-hop
   * artifacts of the in-process call are dropped.
   */
  private def toResponseFaces(resp: Response[IO]): (PortalWireCodec.Headers, Vector[String]) =
    val merged = new scala.collection.mutable.LinkedHashMap[String, String]()
    val setCookies = new scala.collection.mutable.ArrayBuffer[String]()
    resp.headers.headers.foreach { h =>
      val name = h.name.toString.toLowerCase(java.util.Locale.ROOT)
      if name == "set-cookie" then setCookies += h.value
      else if !DropResponseHeaderNames.contains(name) then
        merged.update(name, merged.get(name).map(prev => s"$prev, ${h.value}").getOrElse(h.value))
    }
    (merged.toVector, setCookies.toVector)

  /** Standalone status answer (429 / 502 / 503 shapes) with a one-frame plain body. */
  private def respondStatus(
    requestId: String,
    status: Int,
    contentType: String,
    body: String,
    extraHeaders: Vector[(String, String)] = Vector.empty
  ): IO[Unit] =
    sender.send(
      PortalWireCodec.encode(
        PortalWireCodec.HttpResponse(
          requestId,
          status,
          Vector("content-type" -> contentType) ++ extraHeaders,
          Vector.empty
        )
      )
    ) *>
      // Every cycle ends with a `more=false` frame — empty body included; the
      // ingress terminates the browser stream on that frame alone.
      sender.send(
        PortalWireCodec.encode(PortalWireCodec.BodyFrame(requestId, 0, more = false, enc = None, body.getBytes(UTF_8)))
      )

  // ────────────────────────── WS face ──────────────────────────

  /**
   * ws_open handling (design 3.3 "每周期 fiber 对"): connect the loopback WS,
   * register the cycle, start BOTH pump fibers, then queue the open result.
   * The whole body is spawned OFF the mailbox (connect can take up to the
   * connect timeout).
   *
   * v1.1 D9 consumption face (contract 2.6): a `headers` object on the frame
   * is injected into the loopback handshake request (the browser session
   * cookie crosses the bridge verbatim — `headers.cookie` hits the local
   * GatewayAuth session track). Absent `headers` keeps the exact v1 shape.
   *
   * ROLLOUT HARD ORDER (contract 2.6, freeze first then send): a host running
   * the pre-v1.1 codec accepts this frame but SILENTLY DROPS the `headers`
   * field (unknown extra keys), so the handshake proceeds WITHOUT the bridge
   * headers and session-cookie crossing silently degrades — the local auth
   * falls back to its remaining faces and the tunnel WS surface is not
   * promised available in that window. Tunnel WS sessionization goes live only
   * after both ends run v1.1 codecs.
   *
   * Uplink ordering without buffering: the local listener does NOT request
   * delivery in `onOpen`; the cycle is ACTIVATED only after the pumps are
   * running and the ws_open_result sits at the head of the uplink queue —
   * the JDK therefore delivers no local frame before that, so the relay sees
   * ws_open_result strictly before any ws_frame of the same cycle.
   */
  private def handleWsOpen(frame: PortalWireCodec.WsOpen): IO[Unit] =
    val requestId = frame.requestId
    val uri = s"ws://127.0.0.1:${deps.faces.gatewayPort}${frame.path}"
    val cycle = new WsCycle(requestId)
    connectLocalWs(uri, frame.subprotocol, frame.headers, cycle)
      .flatMap { local =>
        IO {
          cycle.local = local
          wsCycles.put(requestId, cycle)
        } *>
          startPumps(cycle) *>
          IO {
            cycle.queueOpenResult(accepted = true, status = 101)
            cycle.activate()
          }
      }
      .handleErrorWith { e =>
        val status = e match
          case hs: WebSocketHandshakeException => Option(hs.getResponse).map(_.statusCode()).getOrElse(0)
          case _ => 0
        logger.warn(
          s"portal ws_open failed: requestId=$requestId path=${frame.path} " +
            s"error=${NeblinkRelayTunnel.describeErr(e)} — answering accepted=false status=$status"
        ) *>
          // No cycle was registered, so nothing can follow this frame: a
          // direct send is safe (we are already off the mailbox).
          sender.send(
            PortalWireCodec.encode(PortalWireCodec.WsOpenResult(requestId, accepted = false, status = status))
          )
      }
      .start
      .void

  end handleWsOpen

  private def connectLocalWs(
    uri: String,
    subprotocol: Option[String],
    headers: Option[PortalWireCodec.Headers],
    cycle: WsCycle
  ): IO[WebSocket] =
    // 阶段 1 收编（2026-12-02）：HttpClient+WebSocketBuilder 构造进层
    // （`HttpFaces.wsConnect`——HTTP/1.1、回环直连 `of(null)`、LocalConnectTimeoutSec）。
    // 本类不再有任何拨号构造面；完成语义留腿（IO.fromCompletableFuture，无显式 .get）。
    IO(
      nebflow.net.HttpFaces.wsConnect(
        nebflow.net.WsConnectRequest(
          uri = URI.create(uri),
          listener = new LocalWsListener(cycle),
          subprotocol = subprotocol,
          // Stage C: self-signed tunnel-origin mark on the loopback handshake —
          // the WS face has no mechanical origin signal (the socket IS loopback),
          // so this header is the tunnel discriminator GatewayAuth consumes. A
          // client-supplied same-named header never survives wsHandshakeHeaders.
          headers = headers.toList.flatMap(wsHandshakeHeaders) ++ TunnelOriginMark.injectHeader.toList,
          connectTimeout = LocalConnectTimeoutSec.seconds,
          version = Some(HttpClient.Version.HTTP_1_1)
        )
      )
    ).flatMap(cf => IO.fromCompletableFuture(IO(cf)))

  private def startPumps(cycle: WsCycle): IO[Unit] =
    downPumpLoop(cycle).start.flatMap(f => IO(cycle.downPump.set(Some(f)))) *>
      upPumpLoop(cycle).start.flatMap(f => IO(cycle.upPump.set(Some(f))))

  /**
   * Downlink pump (relay → local): drains the cycle's bounded inbox into the
   * local WS, one bounded send at a time — a stalled local peer stalls ONLY
   * this cycle's pump (design 3.3 per-cycle fiber pair), never the mailbox.
   */
  private def downPumpLoop(cycle: WsCycle): IO[Unit] =
    IO.interruptible(cycle.toLocal.take()).flatMap { item =>
      LagScorecard.current.updateDownlinkDepth(cycle.requestId, cycle.toLocal.size(), WsQueueSlots)
      item match
        case WsCycle.DownlinkItem.Frame(frame) =>
          forwardToLocal(cycle, frame).flatMap { ok =>
            if ok then downPumpLoop(cycle) else IO.unit // forward failure dropped the cycle
          }
        case WsCycle.DownlinkItem.LocalClose(code, reason) =>
          // Server-initiated ws_close: drain-then-close — pending frames went
          // first, now close the local WS. Validate close code/reason per JDK
          // WebSocket.sendClose rules (1000 or 3000..4999, reason <= 123 UTF-8 bytes)
          // so invalid relay close codes don't throw IllegalArgumentException and
          // leave the local socket open; on any failure (or after sendClose),
          // abort if needed and signal Stop so upPump never leaks.
          val validCode = if code == 1000 || (code >= 3000 && code <= 4999) then code else 1000
          val safeReason = PortalTunnelBridge.truncateUtf8(Option(reason).getOrElse(""), 123)
          IO.blocking {
            try
              cycle.local.sendClose(validCode, safeReason).get(500, TimeUnit.MILLISECONDS)
              ()
            catch
              case _: Exception =>
                try cycle.local.abort()
                catch case _: Exception => ()
          } *> IO {
            cycle.offerControl(WsCycle.UplinkItem.Stop)
            cycle.uplinkSignal.release()
          }
        case WsCycle.DownlinkItem.LocalGone =>
          // The local endpoint died (onClose/onError): nothing more to forward.
          IO.unit
    }

  private def forwardToLocal(cycle: WsCycle, frame: PortalWireCodec.WsFrame): IO[Boolean] =
    val local = cycle.local
    if local == null then IO.pure(false)
    else
      val fut =
        if frame.kind == "text" then local.sendText(new String(frame.data, UTF_8), frame.fin)
        else local.sendBinary(java.nio.ByteBuffer.wrap(frame.data), frame.fin)
      IO.blocking(fut.get(LocalSendTimeoutSec.toLong, TimeUnit.SECONDS))
        .as(true)
        .handleErrorWith { e =>
          // We are ON the downlink pump's own stack: use the self-safe drop
          // (abort local first, cancel only the OTHER pump, never self).
          dropFromDownPump(cycle, s"local ws send failed (${NeblinkRelayTunnel.describeErr(e)})").as(false)
        }

  /**
   * Uplink pump (local → relay): drains the cycle's bounded inbox to the
   * relay socket (serialized through [[RelayFrameSender]]), preserving the
   * FIFO the local listener produced. Exits on the RelayClose tail marker
   * (close propagated up) or on a relay send failure (cycle dropped).
   *
   * 阶段 1（2026-12-05）：取件口改为**控制件优先**（[[takeUplinkItem]]），本周期
   * 数据件仍逐件保序；关闭帧仍在数据件之后（`nextUplinkForPump` 的保序纪律）。
   */
  private def upPumpLoop(cycle: WsCycle): IO[Unit] =
    takeUplinkItem(cycle).flatMap {
      case WsCycle.UplinkItem.OpenResult(accepted, status) =>
        sender
          .send(
            PortalWireCodec.encode(
              PortalWireCodec.WsOpenResult(cycle.requestId, accepted, status)
            )
          )
          .flatMap(_ => upPumpLoop(cycle))
          .handleErrorWith(e =>
            // We are ON the uplink pump's own stack: self-safe drop.
            dropFromUpPump(cycle, s"uplink open-result send failed (${NeblinkRelayTunnel.describeErr(e)})")
          )
      case WsCycle.UplinkItem.Frame(frame) =>
        sender
          .send(PortalWireCodec.encode(frame))
          .flatMap(_ => upPumpLoop(cycle))
          .handleErrorWith(e =>
            dropFromUpPump(cycle, s"uplink frame send failed (${NeblinkRelayTunnel.describeErr(e)})")
          )
      case WsCycle.UplinkItem.Sharded(kind, data) =>
        // v1.3（契约 2.14 同帧族替代）：portal-v2 周期的应用消息一律
        // ws_data_frame。Sharded 件由 listener 在 v2 能力下产生（消息级记账，
        // 压缩判定+切片都发生在发送位上——设计 §7）；本 pump 单 fiber 逐片等
        // 完成 ⇒ 线序 = seq 序，与既有 ws_frame 有序流同构。每片独立过
        // RelayFrameSender：不可压满片 256KiB raw → base64 ≈349K 字符 = bulk
        // 车道（与 body_frame 同档）；gzip 片更小，小片落控制车道 = 既有
        // 「尾片同口径」（设计 §7，ControlGrantCap 防洪）。
        //
        // 阶段 3（2026-12-05，灰度默认关）：切片尺寸由 [[observeShardSize]] 取——
        // 关闭态返回既有 [[WsShardBytes]]（逐字），打开态返回自适应控制器当前值。
        PortalTunnelBridge
          .encodeWsUplink(portalV2 = true, cycle.requestId, kind, data, observeShardSize(cycle))
          .traverse_(sender.send)
          .flatMap(_ => upPumpLoop(cycle))
          .handleErrorWith(e =>
            dropFromUpPump(cycle, s"uplink shard send failed (${NeblinkRelayTunnel.describeErr(e)})")
          )
      case WsCycle.UplinkItem.RelayClose(code, reason) =>
        sender
          .send(PortalWireCodec.encode(PortalWireCodec.WsClose(cycle.requestId, code, reason)))
          .flatMap(_ => cancelPump(cycle.downPump)) // tail: stop the other pump, this one returns
          .handleErrorWith(_ => IO.unit) // relay socket dying; teardown owns the rest
      case WsCycle.UplinkItem.Stop =>
        cancelPump(cycle.downPump)
    }

  /**
   * 阶段 1 取件口（2026-12-05，中继通路分离 C 批）：唤醒**只**由「入队」事件驱动
   * （`WsCycle.uplinkSignal`，数据与控制入队各释放一次），没有任何轮询节拍、没有
   * 墙钟判死——与 #949 的拍退避纪律同源（拍只用于等容量，不用于判死）。
   * 取件顺序由 [[PortalTunnelBridge.WsCycle.nextUplinkForPump]] 单点决定。
   */
  private def takeUplinkItem(cycle: WsCycle): IO[WsCycle.UplinkItem] =
    IO.interruptible(cycle.uplinkSignal.acquire()).flatMap { _ =>
      Option(cycle.nextUplinkForPump()) match
        case Some(item) =>
          LagScorecard.current.updateUplinkDepth(cycle.requestId, cycle.uplink.size(), WsQueueSlots)
          IO.pure(item)
        case None => takeUplinkItem(cycle) // 信号与件数瞬态失配：再取一拍（无自旋，信号已归零）
    }

  /**
   * 阶段 3（2026-12-05）观测点与切片尺寸取值单点：窗口内每发一条消息记一个批次
   * （[[WsShardAdaptive.Controller.observeShard]] 同时负责窗口到点的决策）。
   *
   * 灰度关闭（`shardAdaptive = None`）⇒ 直接返回既有 [[WsShardBytes]]，**不**读
   * 任何计数、不取时间戳——关闭态零行为变化也零新增开销。打开态只读四个既有
   * 只读累计量 + 两条上行队列的当前深度（`size()` 为 O(1)），无阻塞、无 IO。
   */
  private def observeShardSize(cycle: WsCycle): Int =
    shardAdaptive match
      case Some(sizer) =>
        sizer.observeShard(
          System.currentTimeMillis(),
          WsShardAdaptive.Signals(
            controlDeferredTotal = sender.controlDeferredCount,
            controlDroppedTotal = sender.controlDroppedCount,
            writeStallTotal = PortalRelayMetrics.writeStallCount,
            deadLetterTotal = PortalRelayMetrics.deadLetterEnqueuedCount,
            backlogDepth = cycle.uplink.size() + cycle.uplinkControl.size(),
            backlogCapacity = WsQueueSlots + UplinkControlSlots
          )
        )
      case None => WsShardBytes

  /**
   * P0-2（2026-12-16 大数据断链批）：下行 inbox 满时先做**有界等待/退避**再决定丢环
   * （对端已改背压时给 `toLocal` 腾位时间，不因瞬态满直接 abort 本地 WS）；超预算
   * 仍满才丢环，并计入 `queue-saturated`/`overflow` 可观测面。
   */
  private def offerDownlinkAwait(
    cycle: WsCycle,
    item: WsCycle.DownlinkItem,
    budgetMs: Long = PortalTunnelBridge.DownlinkOfferBudgetMs
  ): IO[Boolean] =
    def loop(remainingMs: Long, backoff: Long): IO[Boolean] =
      if cycle.toLocal.offer(item) then
        LagScorecard.current.updateDownlinkDepth(cycle.requestId, cycle.toLocal.size(), PortalTunnelBridge.WsQueueSlots)
        IO.pure(true)
      else
        LagScorecard.current.updateDownlinkDepth(cycle.requestId, cycle.toLocal.size(), PortalTunnelBridge.WsQueueSlots)
        LagScorecard.current.recordDegradedEvent("queue-saturated")
        if remainingMs <= 0L then
          PortalRelayMetrics.recordDownlinkOverflow()
          IO.pure(false)
        else IO.sleep(backoff.millis) *> loop(remainingMs - backoff, math.min(backoff * 2, 40L))
    loop(budgetMs, 5L)

  /** Mailbox action for ws_frame: bounded backpressure-tolerant inbox offer. */
  private def feedWsFrame(frame: PortalWireCodec.WsFrame): IO[Unit] =
    Option(wsCycles.get(frame.requestId)) match
      case None =>
        logger.warn(s"portal ws_frame dropped: no open ws cycle requestId=${frame.requestId}")
      case Some(cycle) =>
        offerDownlinkAwait(cycle, WsCycle.DownlinkItem.Frame(frame)).flatMap { ok =>
          if ok then IO.unit
          else dropWsCycle(cycle, "downlink inbox full (local peer stalled)")
        }

  /**
   * v1.3 下行重组（契约 2.14）：`ws_data_frame` 喂进该 cycle 的重组槽；
   * `more=false` 到齐 ⇒ 组装原字节按既有 `DownlinkItem.Frame` 投递（本地转发
   * 面零变化，inbox 仍按**消息**记账——设计 §7）。violation（seq 违规 / 同消息
   * enc·kind 混值 / 累计超 cap）⇒ 丢**整个** cycle（契约 2.14 流级纪律，镜像
   * body_frame 丢环——有序流上「挖洞续流」比显式断环更伤）。重组无独立计时：
   * 终结帧缺席归 cycle 撕除面（teardown / 隧道重连摘除即随 cycle 对象消亡，
   * 设计 §4.4「无新增计时器」）。enc=gzip 消息在 more=false 到齐处**一次**解压
   * （契约 2.14「解压只发生在重组完成处，绝不逐帧」）；坏流（魔数/deflate/CRC/
   * 截断）或解压输出超 cap = violation ⇒ 丢整个 cycle——fail-closed 沿袭 B0
   * 占位语义，绝不把损坏字节或未钳制载荷投给本地 face。
   */
  private def feedWsDataFrame(frame: PortalWireCodec.WsDataFrame): IO[Unit] =
    Option(wsCycles.get(frame.requestId)) match
      case None =>
        logger.warn(
          s"portal ws_data_frame dropped: no open ws cycle requestId=${frame.requestId} seq=${frame.seq}"
        )
      case Some(cycle) =>
        cycle.reasm.feed(frame) match
          case Left(reason) =>
            // 毒丸面（压缩降流量方案 B 批）：解压失败 ⇒ 粘性回退位＋撕连接重连；
            // 其余 violation（seq/kind/enc 混值、超 cap）维持契约 2.14 丢环纪律。
            // 两者都丢整个 cycle——毒丸只是额外的隧道级回退腿。
            markCompressionPoison(reason) *> dropWsCycle(cycle, s"ws_data_frame reassembly violation: $reason")
          case Right(None) => IO.unit // 已缓冲，等后续分片
          case Right(Some((kind, bytes))) =>
            offerDownlinkAwait(
              cycle,
              WsCycle.DownlinkItem.Frame(PortalWireCodec.WsFrame(frame.requestId, kind, bytes, fin = true))
            ).flatMap { ok =>
              if ok then IO.unit
              else dropWsCycle(cycle, "downlink inbox full at reassembly completion (local peer stalled)")
            }

  /**
   * 压缩毒丸判定与置位（压缩降流量方案 B 批）：violation 原因以
   * [[PortalTunnelBridge.GzipDecodeFailureMark]] 开头（[[PortalTunnelBridge.gunzipBytes]]
   * 的 decode-failure 面：非魔数/deflate 损坏/CRC 尾码错/截断）⇒ 解压失败＝对端
   * 压缩面已坏 ⇒ CAS 置粘性位 [[PortalTunnelBridge.compressionPoisoned]]；置位成功
   * 的那一次补显式 WARN 并触发 [[onCompressionPoison]]（隧道侧实现=撕本连接⇒既有
   * 重连梯子重连；粘性位 ⇒ 重连连接不 offer v2 ⇒ 回退到不压缩，直到进程重启）。
   * 位已置（重复坏流）只丢环、不重复撕连接；其它 violation 原因（seq/kind/enc 混
   * 值、解压/重组超 cap）非毒丸面——单流事故/攻击由契约 2.14 丢环纪律钳制，永久
   * 回退是把单帧事故放大成全程降级，不做。
   */
  private def markCompressionPoison(reason: String): IO[Unit] =
    if reason.startsWith(PortalTunnelBridge.GzipDecodeFailureMark)
      && PortalTunnelBridge.compressionPoisoned.compareAndSet(false, true)
    then
      PortalTunnelBridge.compressionPoisonedAtMs.set(System.currentTimeMillis())
      LagScorecard.current.setDegradedFlag("compression-poisoned", true)
      logger.warn(
        s"portal compressed frame poison pill: $reason — sticky compression fallback engaged " +
          "(tunnel abort + reconnect without the portal-v2 offer)"
      ) *> onCompressionPoison.handleErrorWith { e =>
        logger.warn(s"compression poison leg errored (${NeblinkRelayTunnel.describeErr(e)})")
      }
    else IO.unit

  /** Mailbox action for ws_close: enqueue the drain-then-close marker — never blocks the consumer. */
  private def handleWsClose(frame: PortalWireCodec.WsClose): IO[Unit] =
    Option(wsCycles.remove(frame.requestId)) match
      case None =>
        logger.debug(s"portal ws_close for unknown cycle requestId=${frame.requestId} — ignored")
      case Some(cycle) =>
        cycle.relayClosed.set(true)
        logger.info(
          s"portal ws_close from relay: requestId=${frame.requestId} code=${frame.code} reason=${frame.reason}"
        ) *> offerDownlinkAwait(cycle, WsCycle.DownlinkItem.LocalClose(frame.code, frame.reason)).flatMap { ok =>
          if ok then IO.unit else dropWsCycle(cycle, "downlink inbox full at ws_close")
        }

  /**
   * EXTERNAL drop (mailbox consumer / teardown-adjacent paths — NOT on a pump
   * stack): unregister + abort the local WS first + cancel BOTH pumps. Safe
   * to cancel both because neither fiber is the caller.
   */
  private def dropWsCycle(cycle: WsCycle, reason: String): IO[Unit] =
    logger.warn(s"portal ws cycle dropped: requestId=${cycle.requestId} reason=$reason")
    PortalRelayMetrics.recordDownlinkOverflow()
    notifyRelayCycleDrop(cycle, reason) *>
      (IO { wsCycles.remove(cycle.requestId, cycle) } *> abortLocal(cycle) *> cancelPumps(cycle))

  /**
   * P1-5（2026-12-16）：丢周期时尽力向 relay/浏览器透传 `ws_close` 关闭原因
   * （1011 + 原因文本），让前端可采集「队列满/本地停滞」档错误行；fire-and-forget
   * 不阻塞丢环路径，失败只 debug。
   */
  private def notifyRelayCycleDrop(cycle: WsCycle, reason: String): IO[Unit] =
    val safeReason = PortalTunnelBridge.truncateUtf8(reason, 100)
    sender
      .send(PortalWireCodec.encode(PortalWireCodec.WsClose(cycle.requestId, 1011, safeReason)))
      .handleErrorWith(e =>
        logger
          .debug(s"portal ws_close reason propagation failed: ${NeblinkRelayTunnel.describeErr(e)}")
          .void
      )
      .start
      .void

  /**
   * SELF-SAFE drop, called from a pump fiber's OWN failure path: a pump must
   * never cancel itself — CE3 self-cancel either suspends until the fiber's
   * own completion (everything sequenced after it in this chain would never
   * run) or terminates early, and either way the local socket would leak to
   * the gateway's idle timeout (the cycle is already out of the map, so the
   * connection teardown sweep cannot reach it either). Hence the order:
   * unregister → ABORT the local WS → cancel only the OTHER pump; the calling
   * pump then simply returns and its loop ends.
   */
  private[neblink] def dropFromDownPump(cycle: WsCycle, reason: String): IO[Unit] =
    logger.warn(s"portal ws cycle dropped: requestId=${cycle.requestId} reason=$reason")
    notifyRelayCycleDrop(cycle, reason) *>
      (IO { wsCycles.remove(cycle.requestId, cycle) } *> abortLocal(cycle) *> cancelPump(cycle.upPump))

  private[neblink] def dropFromUpPump(cycle: WsCycle, reason: String): IO[Unit] =
    logger.warn(s"portal ws cycle dropped: requestId=${cycle.requestId} reason=$reason")
    notifyRelayCycleDrop(cycle, reason) *>
      (IO { wsCycles.remove(cycle.requestId, cycle) } *> abortLocal(cycle) *> cancelPump(cycle.downPump))

  private def abortLocal(cycle: WsCycle): IO[Unit] =
    IO.blocking {
      val local = cycle.local
      if local != null then
        try local.abort()
        catch case _: Exception => ()
    }.void

  private def cancelPumps(cycle: WsCycle): IO[Unit] =
    IO {
      wsCycles.remove(cycle.requestId, cycle) // idempotent two-arg remove
      LagScorecard.current.removeUplinkCycle(cycle.requestId)
      (cycle.downPump.getAndSet(None), cycle.upPump.getAndSet(None))
    }.flatMap { (down, up) =>
      down.fold(IO.unit)(_.cancel).void *> up.fold(IO.unit)(_.cancel).void
    }

  private def cancelPump(
    ref: java.util.concurrent.atomic.AtomicReference[Option[cats.effect.Fiber[IO, Throwable, Unit]]]
  ): IO[Unit] =
    IO(ref.getAndSet(None)).flatMap(_.fold(IO.unit)(_.cancel)).void

  /**
   * JDK listener for the LOCAL side of a ws_open cycle. Every callback only
   * OFFERS into the cycle's bounded inboxes (plain Java queue offers — no IO,
   * no dispatcher, no mailbox): ordering is the queue FIFO, and blocking work
   * lives in the per-cycle pump fibers, never on the caller.
   */
  private final class LocalWsListener(val cycle: WsCycle) extends WebSocket.Listener:
    private val requestId = cycle.requestId

    override def onOpen(ws: WebSocket): Unit =
      // Activation-gated delivery: do NOT request here. The cycle activates
      // (request(1)) only after the ws_open_result is queued, pinning the
      // uplink order result-then-frames without early-frame buffering.
      ()

    private val messages = new PortalWsMessageAssembler()
    @volatile private var failed = false

    private def received(ws: WebSocket, kind: String, result: Either[String, Option[Array[Byte]]]): Unit =
      result match
        case Right(Some(bytes)) =>
          // #949：offerUp 现在排队等容量（满则拍退避，不丢）——返回即「件已收下」。
          // request(1) 因此后置到收下之后：inbox 积压时本地 peer 在这里第一次被
          // 真实背压（JDK 停发 ⇒ 本地 app 慢下来），而不是「照常放行+丢件」。
          // v1.3（契约 2.14/2.15）：portal-v2 ⇒ 消息级 Sharded 件（切片在 uplink
          // pump 的发送位上，inbox 记账保持消息粒度）；非 v2 ⇒ 原 ws_frame 路
          // 径逐字不变（回落面 golden）。
          val item =
            if portalV2 then WsCycle.UplinkItem.Sharded(kind, bytes)
            else WsCycle.UplinkItem.Frame(PortalWireCodec.WsFrame(requestId, kind, bytes, fin = true))
          offerUp(item)
          ws.request(1)
        case Right(None) => ws.request(1)
        case Left(reason) =>
          failed = true
          messages.reset()
          wsCycles.remove(requestId, cycle)
          val tooLarge = reason.startsWith("message-too-large")
          val code = if tooLarge then 1009 else 1002
          // P2（2026-12-16）：4 MiB 硬墙给出明确错误（上限值 + 原因）——日志与
          // relay_close 原因都带具体字节上限，前端可显示可采集。
          val closeReason =
            if tooLarge then s"message-too-large: exceeded ${PortalTunnelBridge.MaxWsMessageBytes} bytes limit"
            else reason
          logger.warnSync(
            s"portal local ws rejected frame: requestId=$requestId source=assembler-left code=$code reason=$closeReason"
          )
          offerUp(WsCycle.UplinkItem.RelayClose(code, truncateUtf8(closeReason, 123)))
          cycle.toLocal.offer(WsCycle.DownlinkItem.LocalGone)
          ws.abort()

    override def onText(ws: WebSocket, data: CharSequence, last: Boolean): CompletionStage[?] =
      if !failed && !cycle.relayClosed.get() then received(ws, "text", messages.text(data, last))
      null

    override def onBinary(ws: WebSocket, data: java.nio.ByteBuffer, last: Boolean): CompletionStage[?] =
      if !failed && !cycle.relayClosed.get() then received(ws, "binary", messages.binary(data, last))
      null

    override def onClose(ws: WebSocket, statusCode: Int, reason: String): CompletionStage[?] =
      messages.reset()
      if !failed then
        failed = true
        wsCycles.remove(requestId, cycle)
        if cycle.relayClosed.get() then
          logger.debugSync(
            s"portal local ws closed after relay ws_close: requestId=$requestId code=$statusCode reason=$reason"
          )
          offerUp(WsCycle.UplinkItem.Stop)
        else
          logger.infoSync(
            s"portal local ws closed: requestId=$requestId source=local-onClose code=$statusCode reason=$reason"
          )
          offerUp(WsCycle.UplinkItem.RelayClose(statusCode, reason))
        cycle.toLocal.offer(WsCycle.DownlinkItem.LocalGone)
      null

    override def onError(ws: WebSocket, error: Throwable): Unit =
      messages.reset()
      if !failed then
        failed = true
        wsCycles.remove(requestId, cycle)
        if cycle.relayClosed.get() then
          logger.debugSync(
            s"portal local ws ended after relay ws_close: requestId=$requestId err=${NeblinkRelayTunnel.describeErr(error)}"
          )
          offerUp(WsCycle.UplinkItem.Stop)
        else
          logger.warnSync(
            s"portal local ws error: requestId=$requestId source=local-onError code=1011 err=${NeblinkRelayTunnel.describeErr(error)}"
          )
          offerUp(WsCycle.UplinkItem.RelayClose(1011, error.getClass.getSimpleName))
        cycle.toLocal.offer(WsCycle.DownlinkItem.LocalGone)

    /** #949：uplink 满态处置核心在 [[offerUplinkAwaitCapacity]]（排队等容量，不丢件）。 */
    private def offerUp(item: WsCycle.UplinkItem): Unit =
      offerUplinkAwaitCapacity(cycle, item)
  end LocalWsListener

  /**
   * #949（2026-10-26）——修前这里「满了就丢 + 每次一条 WARN」：丢件=浏览器流
   * 永久缺帧，且固定 2-3 个 requestId 每秒数条刷了 2000 行（无退避无同因去重，
   * 死循环空烧 CPU）。修后 = **排队等容量**：拍退避（[[UplinkBackoff]]，翻倍封顶）
   * 等待 pump 腾位；同因 WARN 走 [[UplinkFullAlarm]] 限频（跨回合累计：首条 +
   * 每 32 事件一条，恢复行与报出行 1:1 配平）。
   *
   * 等待上限（作者 2026-12-14 20:15 令「排队容量与等待上限（超时后明确失败，不是
   * 无限等）」）：修前是零墙钟无限等 —— 实测同一 requestId 的 episode 1…N 持续
   * 数分钟。现在等待总预算 [[UplinkBackpressure.DefaultCapacityWaitMs]]（默认 5s，
   * env 可覆写），到点即**明确失败**：一条 WARN 写明 requestId/等待毫秒/预算/深度，
   * 件进 [[PortalUplinkDeadLetter]]（来源 [[PortalUplinkDeadLetter.SourceWaitTimeout]]）
   * 由后续连接按入队序补投（at-least-once 不变），调用方线程**立刻返回**。
   *
   * 退出条件因此有三个：拿到容量；周期死亡（注册表摘除，件进死信）；等待超预算
   * （件进死信 + 明确失败读数）。package-private：spec 直驱（含假时钟重载）。
   */
  private[neblink] def offerUplinkAwaitCapacity(cycle: WsCycle, item: WsCycle.UplinkItem): Unit =
    offerUplinkAwaitCapacity(
      cycle,
      item,
      UplinkBackpressure.DefaultCapacityWaitMs,
      () => System.nanoTime()
    )

  /** spec 缝：预算与单调时钟可注入（生产只有一个调用点 = 上面的默认重载）。 */
  private[neblink] def offerUplinkAwaitCapacity(
    cycle: WsCycle,
    item: WsCycle.UplinkItem,
    waitBudgetMs: Long,
    nowNanos: () => Long
  ): Unit =
    if WsCycle.isControlItem(item) then
      // 阶段 1（中继通路分离 C 批 2026-12-05）：控制件（`relay_close` /
      // `ws_open_result`）走**独立队列**，不参与数据容量等待——它按件数记账
      // （容量 [[PortalTunnelBridge.UplinkControlSlots]]），永不因数据积压而死信。
      // 修前它与数据件共用这条 64 槽 FIFO：数据打满后控制件进 capacity-wait，
      // 周期一死就落死信（实测 `kind=relay_close bytes=0
      // source=uplink-wait-cycle-death`）。
      cycle.offerControl(item)
      cycle.uplinkSignal.release()
    else
      val startedNanos = nowNanos()
      val deadlineNanos = startedNanos + math.max(0L, waitBudgetMs) * 1000000L
      // #5848 批 4（2026-12-22）：流式增量（`agentThinking` / `thinkingDelta`）的
      // 「宁丢勿塞」面。#5845 诊断现场：多 delegate 的 99–387B 增量把 64 槽上行
      // 队列灌满 ⇒ 背压 ⇒ 5s 容量预算超限 ⇒ 7 件死信全是增量——而**陈旧增量的
      // 死信重放只会制造乱序内容**（重连后按入队序补投旧 token），比丢弃更糟。
      // ① 队列 >50% ⇒ 丢旧留新（同流键陈旧增量摘除，新件直进）；② 未过压 ⇒
      // 队尾同流增量合并（除 delta 外同形才并，零语义损失）；③ 等待超预算 /
      // 周期死亡时增量**直接丢弃、不落死信**。
      val deltaKey =
        if cycle.uplink.isEmpty then None
        else cycle.itemPayload(item).flatMap(WsCycle.deltaStreamKeyOf)
      val effective: WsCycle.UplinkItem =
        deltaKey match
          case Some(key) if cycle.uplink.size() * 2 > PortalTunnelBridge.WsQueueSlots =>
            val droppedOld = cycle.dropQueuedDeltaFrames(key)
            if droppedOld > 0 then
              PortalRelayMetrics.recordUplinkDeltaDropped(droppedOld.toLong)
              logger.infoSync(
                s"portal uplink delta drop-old: requestId=${cycle.requestId} stream=$key droppedOld=$droppedOld " +
                  s"depth=${cycle.uplink.size()}/${PortalTunnelBridge.WsQueueSlots} " +
                  "(latest delta wins; stale token deltas are not worth queue slots — ledger #5848)"
              )
            item // 旧件已摘：新件沿正常路径入队
          case Some(key) =>
            // 未过压：尝试队尾合并（coalesced 机制的增量扩展——同流键 + 除 delta 外
            // 全同形才并，任何结构差异保守回退正常入队）。
            cycle.mergeTailDeltaFrame(item) match
              case Some(replacement) =>
                PortalRelayMetrics.recordUplinkCoalesced()
                LagScorecard.current.recordUplinkCoalesced()
                logger.debugSync(
                  s"portal uplink delta merged into tail: requestId=${cycle.requestId} stream=$key " +
                    s"kind=${cycle.itemKind(item)} " +
                    "(consecutive same-stream deltas concatenated — one slot, one send-position turn)"
                )
                replacement
              case None => item
          case None => item
      var accepted = cycle.uplink.offer(effective)
      // 去重/合并（D 面 2026-12-16）：队列已满且**队尾同周期同内容件**（连续重复
      // 的同帧重投）⇒ 不重复入队、不等容量、不落死信；返回即「件已收下」。只合并
      // 紧邻队尾的连续同件：不同内容、以及队列中段已有同内容件（可能是发两次的
      // 同文消息）一律保留原等容量/超时明确失败路径——既有
      // PortalUplinkBackpressureSpec 的「逐件不丢」断言不破。
      var coalesced = !accepted && cycle.tailEquivalentUplink(effective)
      LagScorecard.current.updateUplinkDepth(cycle.requestId, cycle.uplink.size(), PortalTunnelBridge.WsQueueSlots)
      var waited = false
      var timedOut = false
      while !accepted && !coalesced && !cycleDead(cycle) && !timedOut do
        if waited && nowNanos() >= deadlineNanos then timedOut = true
        else
          // inboxFull 读数 = 受影响帧数（#5379 方案 1）：每帧**首次**遇满记一次，
          // 退避拍数另记 PortalRelayMetrics.uplinkBackpressure（拍 ≠ 帧，一帧等
          // 1s 约 5–6 拍，阈值 20 若按拍计数会误报）。
          if !waited then LagScorecard.current.recordInboxFull()
          waited = true
          PortalRelayMetrics.recordUplinkBackpressure()
          LagScorecard.current.updateUplinkDepth(cycle.requestId, cycle.uplink.size(), PortalTunnelBridge.WsQueueSlots)
          cycle.alarm
            .strike(cycle.uplink.size(), PortalTunnelBridge.WsQueueSlots, cycle.itemBytes(effective))
            .foreach(logger.warnSync)
          // 拍退避：轮次 = 本回合已历满态事件数；若 sender 正处于写停顿态，额外加速退避减少无效自旋。
          val baseRound = cycle.alarm.strikeCount.toInt.max(1)
          val round = if sender.isWriteStalled then baseRound + 2 else baseRound
          UplinkBackoff.park(round = round)
          accepted = cycle.uplink.offer(effective)
          if !accepted && cycle.tailEquivalentUplink(effective) then coalesced = true
      if coalesced then
        PortalRelayMetrics.recordUplinkCoalesced()
        LagScorecard.current.recordUplinkCoalesced()
        logger.debugSync(
          s"portal uplink coalesced duplicate frame: requestId=${cycle.requestId} kind=${cycle.itemKind(effective)} " +
            s"bytes=${cycle.itemBytes(effective)} depth=${cycle.uplink.size()}/${PortalTunnelBridge.WsQueueSlots} " +
            "(equivalent payload already queued; not re-enqueued)"
        )
      else if accepted then
        cycle.uplinkSignal.release() // 数据件同样由入队事件唤醒 pump（无轮询）
        LagScorecard.current.updateUplinkDepth(cycle.requestId, cycle.uplink.size(), PortalTunnelBridge.WsQueueSlots)
        if waited then cycle.alarm.recovered().foreach(logger.infoSync)
      else if timedOut then
        if deltaKey.isDefined then
          // ③ token 增量不落死信（#5848 批 4）：陈旧增量重放 = 乱序内容，宁丢勿重；
          //   队列仍满说明同流的更新增量在持续到达（丢旧留新一直在腾位），丢这一
          //   件不丢流。INFO 一行留痕（等待时长/预算/深度/件型）。
          val waitedMs = math.max(0L, (nowNanos() - startedNanos) / 1000000L)
          PortalRelayMetrics.recordUplinkDeltaDropped(1L)
          logger.infoSync(
            s"portal uplink delta dropped (no dead-letter): requestId=${cycle.requestId} waitedMs=$waitedMs " +
              s"budgetMs=$waitBudgetMs depth=${cycle.uplink.size()}/${PortalTunnelBridge.WsQueueSlots} " +
              s"kind=${cycle.itemKind(effective)} bytes=${cycle.itemBytes(effective)} " +
              "(stale delta replay after reconnect would be worse than a gap — ledger #5848)"
          )
        else
          // 明确失败（作者 2026-12-14 20:15 令）：不再无限等。件不丢——落死信区
          // 等下一连接按入队序补投；读数一行说清「等了多久、预算多少、卡在哪」。
          val waitedMs = math.max(0L, (nowNanos() - startedNanos) / 1000000L)
          PortalRelayMetrics.recordUplinkWaitTimeout()
          logger.warnSync(
            s"portal uplink capacity wait exceeded: requestId=${cycle.requestId} waitedMs=$waitedMs " +
              s"budgetMs=$waitBudgetMs depth=${cycle.uplink.size()}/${PortalTunnelBridge.WsQueueSlots} " +
              s"kind=${cycle.itemKind(effective)} bytes=${cycle.itemBytes(effective)} — failing explicitly " +
              "(item preserved in the dead-letter ledger for in-order replay)"
          )
          PortalUplinkDeadLetter.enqueueSync(
            cycle.requestId,
            PortalUplinkDeadLetter.SourceWaitTimeout,
            cycle.itemKind(effective),
            PortalWireCodec.encode(cycle.itemFrame(effective)),
            cycle.itemBytes(effective),
            s"uplink inbox still full after ${waitedMs}ms (budget ${waitBudgetMs}ms) — explicit failure, replay later",
            cycle.uid
          )
      else if deltaKey.isDefined then
        // ③（周期死亡腿）：死周期上排队/在途的 token 增量重放毫无价值（新周期里
        // 它只会是乱序旧文）——直接丢弃，不进死信区。
        PortalRelayMetrics.recordUplinkDeltaDropped(1L)
        logger.infoSync(
          s"portal uplink delta dropped on cycle death (no dead-letter): requestId=${cycle.requestId} " +
            s"kind=${cycle.itemKind(effective)} bytes=${cycle.itemBytes(effective)} " +
            "(a dead cycle's token deltas are worthless on replay — ledger #5848)"
        )
      else
        // 周期已死而件未走（pump 死亡/周期被摘）：死信落盘，状态变化即报。
        PortalUplinkDeadLetter.enqueueSync(
          cycle.requestId,
          PortalUplinkDeadLetter.SourceWaitCycleDeath,
          cycle.itemKind(effective),
          PortalWireCodec.encode(cycle.itemFrame(effective)),
          cycle.itemBytes(effective),
          "cycle left the registry while the uplink inbox was full (pump dead / cycle dropped)",
          cycle.uid
        )
  end offerUplinkAwaitCapacity

  /** 周期死亡事件：注册表里已不是本周期（摘除即死——teardown/双 pump 失败路径都在此摘）。 */
  private def cycleDead(cycle: WsCycle): Boolean = wsCycles.get(cycle.requestId) ne cycle

  // ────────────────────────── console ticket mint ──────────────────────────

  /**
   * Policy chain lifted to [[PortalTunnelDeps.mintConsoleTicket]] (phase 3b,
   * plan §3.4 — single implementation, gate subset parameterized): the relay
   * mint point enforces the binding gate (unbound => `unbound`) plus the
   * shared budget (`rate_limited`); the local break-glass mint point shares
   * the SAME chain with the binding gate exempted. Success => ticket +
   * expiresInSec (90s TTL, plan §3.4).
   */
  private def handleConsoleTicketMint(frame: PortalWireCodec.ConsoleTicketMint): IO[Unit] =
    val result: IO[PortalWireCodec.ConsoleTicketResult] =
      deps
        .mintConsoleTicket(frame.accountSub, ConsoleTicketStore.OriginRelayMint, enforceBindingGate = true)
        .map {
          case Right(issued) =>
            PortalWireCodec.ConsoleTicketResult(
              requestId = frame.requestId,
              mintId = frame.mintId,
              ticket = Some(issued.token),
              expiresInSec = Some(issued.expiresInSec.toInt),
              error = None
            )
          case Left(err) => mintError(frame, err)
        }
    // One-shot answer: spawned OFF the mailbox (the consumer never waits on
    // the relay socket; a single result frame has no ordering dependency).
    result.flatMap(r => sender.send(PortalWireCodec.encode(r))).start.void

  end handleConsoleTicketMint

  private def mintError(frame: PortalWireCodec.ConsoleTicketMint, error: String): PortalWireCodec.ConsoleTicketResult =
    PortalWireCodec.ConsoleTicketResult(
      requestId = frame.requestId,
      mintId = frame.mintId,
      ticket = None,
      expiresInSec = None,
      error = Some(error)
    )

  // ────────────────────────── binding control ──────────────────────────

  /**
   * `revoked` (judgment-table row 1): terminal state + persist, invalidate
   * every console ticket, stop serving the relay tool face (enforced at the
   * tunnel's handleRelayRequest), short-circuit session self-heal, probe the
   * relay at low frequency until row 4 clears the state.
   *
   * Phase 3b (plan §5 row 1) fulfills the "full-session revocation" note:
   * the SAME signal additionally revokes every relay-mint gateway session
   * (via the bound faces port) and every nf path-read ticket (via the deps
   * port). `local-ticket` sessions survive ON PURPOSE — the break-glass
   * escape (v3 :290) — and cannot renew themselves (the AuthAdmin face is
   * file-token Bearer only).
   */
  private def handleBindingControl(frame: PortalWireCodec.BindingControl): IO[Unit] =
    frame.kind match
      case "revoked" =>
        deps.bindingState.markUnbound().flatMap { transitioned =>
          deps.consoleTickets.revokeAll().flatMap { dropped =>
            (
              deps.faces.sessionRevocation.getOrElse(IO.pure(0)),
              deps.faces.nfTicketRevocation.getOrElse(deps.revokeNfTickets)
            )
              .mapN((sessionsDropped, nfTicketsDropped) =>
                logger.warn(
                  "BindingControl revoked: host binding is TERMINAL — console tickets invalidated " +
                    s"(dropped=$dropped, transitioned=$transitioned, sessionsDropped=$sessionsDropped, " +
                    s"nfTicketsDropped=$nfTicketsDropped); the relay tool face stops serving " +
                    "and no session self-heal/re-login will be attempted"
                )
              )
          }
        }
      case other =>
        logger.warn(
          s"BindingControl kind=$other received — the quiesce/stand-down family is not implemented " +
            "in this phase (phase 5 migration face); frame dropped"
        )

  // ────────────────────────── teardown ──────────────────────────

  /**
   * Connection-end cleanup: cancel every open body cycle's app-run fiber,
   * stop every WS cycle's pump pair, and abort every local WS (its onClose
   * offers a final close marker whose uplink send will fail fast on the dead
   * relay socket — harmless).
   */
  def teardown(): IO[Unit] =
    IO {
      val channels = new java.util.ArrayList[(String, BodyChannel)]()
      bodyChannels.forEach((rid, ch) => channels.add((rid, ch)))
      bodyChannels.clear()
      val cycles = new java.util.ArrayList[WsCycle]()
      wsCycles.values.forEach(cycles.add)
      wsCycles.clear()
      (channels, cycles)
    }.flatMap { (channels, cycles) =>
      def drain[A](list: java.util.ArrayList[A]): List[A] =
        val out = scala.collection.mutable.ListBuffer.empty[A]
        list.forEach(out += _)
        out.toList
      // [2026-12-23 隧道代际丢帧口批 ①] 在飞 body 周期给明确终态（审计面）：修前
      // teardown 只静默 cancel——0 日志 0 死信，浏览器侧 body 流挂到 relay
      // body-idle 超时还看不出是谁把它弄丢的。每周期一行 WARN 留痕。
      drain(channels).traverse_ { (rid, _) =>
        IO(
          logger.warn(
            s"portal body cycle torn down at tunnel generation switch: requestId=$rid — mid-stream abort, " +
              "uplink remainder lost with the dead socket (unconfirmed in-flight frame goes to the dead-letter " +
              "zone for hole-fill replay; the browser end is bounded by the relay body-idle timeout)"
          )
        )
      } *>
        // [②] 已交 JDK、结局未确认的在飞帧 ⇒ 死信（宁重勿丢）。代际切换竞态口里
        // 唯一可捕的面——其后的帧从未构造，body 流源已随纤维取消。
        IO(preserveUnconfirmedInFlight()) *>
        drain(channels).traverse_ { (_, ch) => cancelCycle(ch) } *>
        drain(cycles).traverse_(cancelPumps) *>
        // #949 面二：连接收尾时仍在 uplink inbox 排队的件 ⇒ 死信落盘（带来源
        // 与 requestId），relay 恢复后按序补投——永不静默消失（#944 同款）。
        // [③] 顺带回报「队列里是否已有 close 族件」，供 [④] 判定补发终态。
        drain(cycles).traverse { c =>
          preservePendingUplink(c).flatMap(sawClose => preserveRelayCloseTerminal(c, sawClose))
        }.void *>
        IO {
          drain(cycles).foreach { c =>
            val local = c.local
            if local != null then
              try local.abort()
              catch case _: Exception => ()
          }
        }
    }

  /**
   * #949：一个周期的 uplink inbox 全量残件进死信区（同步核心，单件写失败不抛）。
   * 顺序 = 队列 FIFO（poll 序 == 入队序，死信文件名序保序补投）。
   *
   * 阶段 1（2026-12-05）起**两条队列都要收**：数据队列先落盘（远端按序补投时先见
   * 数据），控制队列随后——周期已死，其 `open_result`/`relay_close` 补投与否对
   * 远端都是「无此周期即丢」，落盘只为可审计、不为语义。
   */
  private[neblink] def preservePendingUplink(c: WsCycle): IO[Boolean] = IO {
    var sawCloseFamily = false
    def drain(queue: java.util.concurrent.BlockingQueue[WsCycle.UplinkItem]): Unit =
      var item = queue.poll()
      while item != null do
        val kind = c.itemKind(item)
        if isCloseFamilyKind(kind) then sawCloseFamily = true
        PortalUplinkDeadLetter.enqueueSync(
          c.requestId,
          PortalUplinkDeadLetter.SourceTeardown,
          kind,
          PortalWireCodec.encode(c.itemFrame(item)),
          c.itemBytes(item),
          "connection ended with the item still queued in the uplink inbox",
          c.uid
        )
        item = queue.poll()
    drain(c.uplink)
    drain(c.uplinkControl)
    // close 族件（relay_close/stop）已在队列里 ⇒ 周期本就有上行终态，无需补发。
    sawCloseFamily
  }

  /** close 族件判定（供 teardown 终态补发判定；kind 与 [[WsCycle.itemKind]] 同域）。 */
  private def isCloseFamilyKind(kind: String): Boolean = kind == "relay_close" || kind == "stop"

  /**
   * [2026-12-23 隧道代际丢帧口批 ④] WS 周期显式终态：活周期被代际切换拆掉、队列
   * 无 close 族件且 relay 未发过下行 close ⇒ 死信补发一条 `relay_close`（code=1001
   * going away），下一连接按序补投 ⇒ relay 拆槽并给浏览器发 Close——修前浏览器侧
   * WS 只能挂到自身超时。周期已有终态（队列 close 族 / relay 下行 close）则跳过。
   */
  private[neblink] def preserveRelayCloseTerminal(c: WsCycle, closeFamilySeen: Boolean): IO[Unit] = IO {
    if !closeFamilySeen && !c.relayClosed.get() then
      PortalUplinkDeadLetter.enqueueSync(
        c.requestId,
        PortalUplinkDeadLetter.SourceTeardown,
        "relay_close",
        PortalWireCodec.encode(PortalWireCodec.WsClose(c.requestId, 1001, "engine tunnel generation switch")),
        0L,
        "connection ended with the ws cycle still open — explicit terminal so the relay closes the browser side",
        c.uid
      )
  }

  /**
   * [②] teardown 竞态口：把 sender 上「已交 JDK、结局未确认」的在飞帧整帧取走
   * 并死信落盘（[[RelayFrameSender.captureUnconfirmedFrame]]）。
   */
  private def preserveUnconfirmedInFlight(): Unit =
    sender.captureUnconfirmedFrame().foreach { text =>
      deadLetterLostFrame(
        text,
        PortalUplinkDeadLetter.SourceTeardown,
        "tunnel teardown with the frame unconfirmed on the dead socket (generation switch)"
      )
    }

  /**
   * [丢帧口批] 「已交 JDK 且未出线」帧的死信路由：只收 body/ws 数据族（整帧）；
   * 控制/分片族留痕即止（分片残件补投出去也无法独立重组，pong 类无语义）。
   */
  private def deadLetterLostFrame(text: String, source: String, reason: String): Unit =
    PortalWireCodec.decode(text) match
      case Right(f: PortalWireCodec.BodyFrame) =>
        PortalUplinkDeadLetter.enqueueSync(
          f.requestId,
          source,
          "body_frame",
          text,
          f.data.length.toLong,
          reason,
          connUid
        )
      case Right(f: PortalWireCodec.WsDataFrame) =>
        PortalUplinkDeadLetter.enqueueSync(
          f.requestId,
          source,
          "ws_data_frame",
          text,
          f.data.length.toLong,
          reason,
          connUid
        )
      case Right(f: PortalWireCodec.WsFrame) =>
        PortalUplinkDeadLetter.enqueueSync(
          f.requestId,
          source,
          "ws_frame",
          text,
          f.data.length.toLong,
          reason,
          connUid
        )
      case Right(_) =>
        logger.debugSync(s"relay frame loss observer: control/fragment family not dead-lettered (${text.length} chars)")
      case Left(rej) =>
        logger.warnSync(
          s"relay frame loss observer: undecodable frame not dead-lettered (${text.length} chars): ${rej.code}"
        )

  /**
   * #949 面二·补投腿：按入队序把死信区残件经**当前连接**的 sender 补投上去
   * （成功出队、失败留盘等下一轮重连；单件炸不拖垮其余）。由
   * [[PortalConnection.armLifecycle]] 在消费纤维起来后 fire-and-forget 驱动，
   * 零墙钟——触发只认「（重）连成功」这一事件，无重试节拍（#944 outboxDrain
   * 同款装配位）。
   */
  private[neblink] def replayDeadLetters: IO[Unit] =
    replayDeadLetters(
      batchSize = PortalTunnelBridge.DeadLetterReplayBatchSize,
      batchPause = PortalTunnelBridge.DeadLetterReplayBatchPause,
      maxEntries = PortalTunnelBridge.DeadLetterReplayMaxEntriesPerConn,
      maxBytes = PortalTunnelBridge.DeadLetterReplayMaxBytesPerConn
    )

  private[neblink] def replayDeadLetters(
    batchSize: Int,
    batchPause: scala.concurrent.duration.FiniteDuration,
    maxEntries: Int = PortalTunnelBridge.DeadLetterReplayMaxEntriesPerConn,
    maxBytes: Long = PortalTunnelBridge.DeadLetterReplayMaxBytesPerConn,
    maxAttempts: Int = PortalUplinkDeadLetter.DefaultMaxAttempts,
    retryBaseMs: Long = PortalUplinkDeadLetter.DefaultRetryBaseMs,
    retryCapMs: Long = PortalUplinkDeadLetter.DefaultRetryCapMs,
    nowMs: () => Long = () => System.currentTimeMillis()
  ): IO[Unit] =
    val sendEntry: PortalUplinkDeadLetter.Entry => IO[Unit] = entry =>
      if portalV2 && (entry.kind == "ws_data_frame" || entry.kind == "ws_frame") &&
        entry.bytes > currentWsShardBytes.toLong
      then
        PortalWireCodec.decode(entry.frameText) match
          case Right(f: PortalWireCodec.WsFrame) =>
            PortalTunnelBridge
              .encodeWsUplink(portalV2 = true, f.requestId, f.kind, f.data, currentWsShardBytes)
              .traverse_(sender.send)
          case _ =>
            sender.send(entry.frameText)
      else if !portalV2 && (entry.kind == "ws_frame" || entry.kind == "body_frame") &&
        entry.frameText.getBytes(UTF_8).length > RelayFragment.RawSliceBytes
      then
        // P2（2026-12-16）：v1 整帧面且超大整帧死信**不重放**——重放会再次用
        // 一条 4 MiB 级整帧占死单发位（正是断链根因）；旧对端不认分片帧，跳过并留痕
        // 计数，让当前连接/后续周期优先恢复。2026-12-23 丢帧口批：body_frame 死信
        // 同面同判（256KiB chunk base64 ≈349K 字符，v1 无分片同样占死单发位）。
        PortalRelayMetrics.recordDeadLetterOversizeV1Skipped()
        logger.warnSync(
          s"portal uplink dead-letter replay: skipped oversized v1 ${entry.kind} id=${entry.id} " +
            s"bytes=${entry.bytes} (threshold=${RelayFragment.RawSliceBytes}, portalV2=false)"
        )
        IO.unit
      else sender.send(entry.frameText)

    PortalUplinkDeadLetter
      .drainBatched(
        batchSize = batchSize,
        batchPause = batchPause,
        maxEntries = maxEntries,
        maxBytes = maxBytes,
        maxAttempts = maxAttempts,
        retryBaseMs = retryBaseMs,
        retryCapMs = retryCapMs,
        nowMs = nowMs,
        stopOnStall = true
      )(sendEntry)
      .flatMap {
        case PortalUplinkDeadLetter.DrainReport(Nil, Nil, Nil) => IO.unit
        case report =>
          IO(
            logger.infoSync(
              s"portal uplink dead-letter replay: replayed=${report.replayed.size} " +
                s"kept=${report.kept.size} dropped=${report.dropped.size}" +
                report.kept.take(3).map { (id, err) => s" [$id: $err]" }.mkString +
                report.dropped.take(3).map { (id, err) => s" [dropped $id: $err]" }.mkString
            )
          )
      }
      .handleErrorWith(e =>
        logger.warn(s"portal uplink dead-letter replay failed (entries kept on disk): ${e.getMessage}").void
      )

end PortalTunnelBridge

/**
 * Frames sent to the relay WS, serialized per socket (JDK sendText ordering
 * contract).
 *
 * portal-cycle 批（2026-10-15，复测 W1 两个失败面的修复件）——修前
 * `send` 只是「锁跨 `future.get(15s)`」，两个邻接失败面都出自该语义的盲区：
 *
 *  - **写停摆超时**（W1 `TimeoutException` ×5）：路径停摆时 future 在写预算内
 *    不完成 ⇒ 周期失败。但 `get` 超时**不取消** future——帧仍在写、JDK 单发位
 *    （`pendingTextOrBinary`）仍被它占着；修前丢掉了这个事实，下一帧
 *    `sendText` 撞位拿到已失败的 `IllegalStateException` future ⇒ 第二个健康
 *    周期被一个误导性错误连坐。修后：在飞 future 记账（[[inFlight]]），下一发
 *    **先排空**（有界）再入队——顺序由构造保证，路径在排空窗内恢复则周期存活。
 *  - **单发位瞬态碰撞**（W1 `ISE: Send pending` ×4）：心跳 ping/pong、ack、
 *    bind_confirm、relay_response 等**绕锁直发方**（控制面不得被 bulk 顶头
 *    阻塞，绕锁是有意的）恰在本方入队瞬间占位 ⇒ 修前一发拒接就整周期失败。
 *    修后：拒接（future 已失败携 `IllegalStateException` 且出向开）按瞬态
 *    处理——小额停等重试，有界；真写失败（IOException 族 / 出向已关的 ISE）
 *    照旧立即如实传播。
 *
 * 超时语义收紧为诚实三件：本周期失败携带**可读消息**的 `TimeoutException`；
 * **不 abort** socket（写仍可能完成——停摆不是会话死亡证据，撕会话不属于
 * sender 的权限）；在飞帧保持记账，不污染后续发送。
 *
 * 双车道让位（稳定性批 2026-10-26，作者 01:09「大文件传输→登录状态失效」归因
 * 修复腿①）——修前 `send` 只有「monitored 单锁 + 逐帧等写完」一个车道，
 * `synchronized` 是**非公平**监视器：5MB+ 传输的 bulk 泵逐帧释放后可立即重夺
 * 锁（barging），控制帧发送线程在锁上排队多久没有上界。被顶在队尾的控制帧族
 * 与后果（实测归因，见 reports/20261026_*_session-stability）：
 *   · 隧道活性 pong → relay 侧 2-miss liveness 判死撕隧道 → 骑隧道的浏览器
 *     WS + HTTP 周期全体塌方（传输中「登录状态失效」的第一现场）；
 *   · ws_frame（浏览器控制台 WS 的 pong）→ 前端 3-miss 自我逐出 → 重连风暴；
 *   · http_response 头 → ingress `PORTAL_RESP_HEADER_TIMEOUT`（15s）超窗回
 *     504 → 前端把传输拥堵误读成「中继平面凭据死」→ 重登引导链被拉动。
 * 修后：**小帧走控制车道**（[[RelayFrameSender.isControlSized]]：≤64KiB 字符
 * ——pong/ack/响应头/ws_frame 小消息同族；body_frame 256KiB→base64 ≈ 349K
 * 字符、readFile 大帧至 4MiB，全都进不了控制车道），控制车道在发送位排队序上
 * **越过 bulk 等待者**（[[controlWaiters]] 在拿锁前自增，bulk 在锁内让位等待）；
 * 等待上界从「无界（非公平监视器 + 洪峰泵）」收紧为「一个在飞帧的写完」。
 * bulk 饿死防线 = [[RelayFrameSender.ControlGrantCap]] 连续控制让位信用——超
 * 过后即使仍有控制等待者，下一个 bulk 也放行（控制帧小而稀，正常流远触不到）。
 * 车道决策只影响**不同流之间**的排队序：同一周期/流的帧仍由同一 fiber 顺序发
 * 出且逐帧等完成（http 头先于本体、body seq 单调、ws_frame 有序——构造不变），
 * 跨流重排与修前非公平监视器下的实际行为同权，不属契约面。
 */
private[neblink] final class RelayFrameSender(
  ws: WebSocket,
  sendTimeoutSec: Int = RelayFrameSender.SendTimeoutSec,
  pendingRetryMillis: Long = RelayFrameSender.PendingRetryMillis,
  /** 测试缝：连续控制让位信用上限（稳定性批 2026-10-26 双车道让位）。 */
  controlGrantCap: Int = RelayFrameSender.ControlGrantCap,
  /**
   * 大帧分片阈值（假死座位批 2026-12-03 ④第二层）：**业务**文本帧超过此长度改走
   * WS 文本分片（`sendText(part,false)…(part,true)`），每片一次独立车道获取。
   * 动机：JDK 单发位上「一个在飞帧的写完」是控制车道让位的时间上界——4MiB
   * readFile 帧 / 349K 字符 body_frame 在慢上行上单帧可写 10s+，pong/ping 在
   * 片界之前毫无插队机会 ⇒ relay 侧 3-miss 判死踢隧道（2026-12-03 07:00/08:43
   * 两轮 close-1001 的本机侧诱因）。分片后上界收紧为「一片的写完」（64KiB ≈
   * 慢链路 2s 内）。线面零变化：WS 分片对接收方（tokio 自动重组）透明，portal
   * JSON 载荷逐字不变；同一发送方逐片顺序发，片间跨流重排与既有让位语义同权。
   */
  fragmentChars: Int = RelayFrameSender.FragmentChars,
  /**
   * 阶段 2（中继通路分离 C 批 2026-12-05）：控制帧在「前驱帧仍占用单发位」时的
   * **可等预算**。修前这里有 1.5s 的硬预算（`ControlDrainTimeoutMs`），一过就抛
   * 异常丢帧——而一帧数据的在飞单元（44 KiB raw ≈60 K 字符 base64）在低速上行上
   * 写完就要 3s 起，于是「越忙越丢 pong、越丢越被服务端驱逐」。修后：等到预算
   * 上限为止一直重试（前驱释放的第一刻出线），预算只作为「真的救不回来」的止损。
   */
  controlWaitBudgetMs: Long = RelayFrameSender.ControlWaitBudgetMs,
  /** 阶段 2：控制节拍窗口触发线（距上次控制帧出线 ≥ 此值 ⇒ 控制面「过旧」）。 */
  controlWindowMs: Long = RelayFrameSender.ControlWindowAfterMs,
  /** 阶段 2：控制节拍窗口让位时长（数据帧主动让出发送位的一个窗口）。 */
  controlWindowParkMs: Long = RelayFrameSender.ControlWindowParkMs,
  /**
   * P0-1/P1-3（2026-12-16 大数据断链批）：应用层 `relay_fragment` 分片开关。
   * 仅当 WS 握手回显了 [[RelayFragment.Subprotocol]] 时为 true（跨仓裁定方案 A）。
   * 缺省 false ⇒ 所有既有 spec 与旧对端逐字不变（整帧一次出线）。
   */
  fragmentEnabled: Boolean = false
):

  /**
   * 双车道让位锁（稳定性批 2026-10-26；替代修前的 `new Object` 监视器——非公平
   * 监视器允许 bulk 泵 barging，控制帧等待无上界，即「大传输饿死控制面」的
   * 机械根）。**公平模式**：锁等待 FIFO 化是车道让位的确定性基座（bulk 让位 =
   * 「取锁 → 见控制等待者 → await 重排队尾」，公平模式下让位轮转次数 = 排队
   * bulk 数，控制等待时间严格有界；非公平模式下规范无法钉出确定序列）。发送
   * 速率低（帧/百毫秒级），公平模式的吞吐代价可忽略；位置阶段（drainPrevious +
   * enqueueAndAwait）仍在锁内——与修前同构，JDK 单发位纪律零变化。
   */
  private val lock = new java.util.concurrent.locks.ReentrantLock(true)
  private val laneGate = lock.newCondition()

  /**
   * 正在等待发送位的**真正隧道控制帧**（pong / ping / ack / bind_confirm）计数。
   * 独占最高优先级车道：任何业务帧（含 ≤64 KiB 的 ws_frame 与死信重放）都不得排在它前面。
   */
  private val tunnelControlWaiters = new java.util.concurrent.atomic.AtomicInteger(0)

  /** 正在等待发送位的业务小帧（≤64 KiB）发送数。仅在无隧道控制帧等待时相对 bulk 让位。 */
  private val controlWaiters = new java.util.concurrent.atomic.AtomicInteger(0)

  /** 连续小帧让位计数（仅锁内读写）：小帧每放行一个 +1，bulk 放行即清零。 */
  private var bulkCredit: Int = 0

  /**
   * The last future this sender handed to `ws.sendText` that may still be in
   * flight — i.e. still holding the JDK single-send position. Guarded by
   * `lock`; null = position known free.
   */
  private var inFlight: CompletableFuture[WebSocket] = null

  /**
   * The frame text handed to `ws.sendText` together with [[inFlight]] — the
   * possibly-lost frame's identity for the teardown capture and the
   * predecessor-loss dead-letter（2026-12-23 隧道代际丢帧口批）. Guarded by
   * `lock`; null = no unconfirmed frame.
   */
  private var inFlightText: String = null
  @volatile private var stalledInFlight: Boolean = false
  private val lastStallAtMs = new java.util.concurrent.atomic.AtomicLong(0L)

  // ── 阶段 2（2026-12-05）：控制面欠帧与节拍窗口读数 ──────────────────────

  private val logger = NebflowLogger.forName("stand.neblink.relay")

  /**
   * [2026-12-23 隧道代际丢帧口批] 在飞帧「已交 JDK 且未出线即死」的观察者
   * （回调 = 整帧原文）。触发位：[[drainPrevious]] 前驱写失败判死 /
   * [[enqueueAndAwait]] 真写失败两处——修前这两处要么静默吞掉要么只抛给一个
   * 可能已被 cancel 吞掉的错误路径，丢帧零痕迹。由桥在构造时接线（decode +
   * 死信落盘）；sender 自身不依赖编解码面，回调绝不抛。
   */
  private[neblink] var lossObserver: String => Unit = _ => ()

  /** 最近一次**隧道控制帧**成功出线的时刻（0 = 本连接从未出线）。 */
  private val lastControlWriteAtMs = new java.util.concurrent.atomic.AtomicLong(0L)

  /** 最近一次给出「控制节拍窗口」的时刻（限频：每个窗口周期至多让位一次）。 */
  private val lastControlWindowAtMs = new java.util.concurrent.atomic.AtomicLong(0L)

  /** 控制帧因前驱占位而延后重试的次数（欠帧；出线后归零不再计入）。 */
  private val controlDeferred = new java.util.concurrent.atomic.AtomicLong(0L)

  /** 控制帧用尽可等预算仍未出线的次数（真丢弃；是告警面而非正常态）。 */
  private val controlDropped = new java.util.concurrent.atomic.AtomicLong(0L)

  private[neblink] def controlDeferredCount: Long = controlDeferred.get()

  private[neblink] def controlDroppedCount: Long = controlDropped.get()

  private[neblink] def lastTunnelControlWriteAt: Long = lastControlWriteAtMs.get()

  /** 最近一次写停顿后、或当前仍有停摆在飞帧占用单发位时返回 true（供背压与恢复决策读取，无锁）。 */
  private[neblink] def isWriteStalled: Boolean =
    stalledInFlight || {
      val t = lastStallAtMs.get()
      t > 0L && (System.currentTimeMillis() - t) <= sendTimeoutSec.toLong * 1000L
    }

  private[neblink] def lastWriteStallAt: Long = lastStallAtMs.get()

  /**
   * 真正的隧道控制帧（pong / ping / ack / bind_confirm）独占最高优先级发送口：
   * 任何业务帧（含 ≤64 KiB 的 ws_frame、死信重放、bulk）在锁内均让位于本车道。
   */
  def sendControl(text: String): IO[Unit] =
    sendWithLane(text, isTunnelControl = true)

  /**
   * Send one complete business text frame. The JDK single-send position serializes
   * ALL portal uplink frames on this socket: `java.net.http.WebSocket.sendText`
   * fails while the previous text send has not completed, so concurrent fibers
   * (mailbox consumer + per-cycle streamers) must not race the position. This call
   * returns only after ITS OWN frame finished the wire write. Bulk body streams that
   * need throughput rather than per-frame completion use [[sendPipelined]] instead:
   * identical wire discipline, producer decoupled from the write-completion wait.
   */
  def send(text: String): IO[Unit] =
    sendWithLane(text, isTunnelControl = false)

  private def sendWithLane(text: String, isTunnelControl: Boolean): IO[Unit] =
    IO.blocking(sendWithLaneBlocking(text, isTunnelControl))

  // ── 提速批（2026-12-21）：bulk 业务帧有界在途窗口 ──────────────────────────

  private val pipelineQueue =
    new java.util.concurrent.ArrayBlockingQueue[RelayFrameSender.PipelineJob](RelayFrameSender.PipelineDepth)
  private val pipelineSignal = new java.util.concurrent.Semaphore(0)
  private val bulkWriterStarted = new java.util.concurrent.atomic.AtomicBoolean(false)

  /** 本 sender 的终态写失败（粘滞）：置位后一切 admit 如实抛出；null = 在役。 */
  @volatile private var pipelineFailure: Throwable = null

  /** 分片面是否在本连接协商成功（`neblink.relay.frag.v1` 回选；body 切片档位据此选择）。 */
  private[neblink] def isFragmentEnabled: Boolean = fragmentEnabled

  /**
   * bulk 业务帧**有界在途窗口**（提速批 2026-12-21）——入队即返回，不等线面写完。
   *
   * JDK 单发位契约决定了线面永远一帧在写，窗口不在 JDK 位上，而在**生产者与线面
   * 之间**：修前 [[send]] 逐帧「写完才返回」，body 流的生产者（读响应块 + JSON 编码）
   * 与单发位等待严格串行，线面在「帧写完 → 下一帧入队」之间必然空转；修后本方法只
   * 等**入队**（队列满 = 有界背压，深度 [[RelayFrameSender.PipelineDepth]]），由专用
   * 写出线程逐帧取队头、走与 [[send]] 完全同一份车道体（[[sendSingleLane]]：控制让
   * 位、控制节拍窗、排空、单发位纪律原样），前驱写完的同一拍立即取下一帧——线面
   * 帧间空转只剩锁交接开销。
   *
   * 语义边界（刻意保持）：
   *   - **顺序**：窗口是 FIFO ⇒ 同流帧序不变（body seq 单调构造不变）；跨流重排权
   *     与既有车道让位语义同权（类注「车道决策只影响不同流之间的排队序」）。
   *   - **失败**：写出失败 = 本 sender 终态（[[pipelineFailure]] 粘滞）——后续 admit
   *     如实抛出，队列内未写出作业全部以同一失败回填（绝无半截周期无声悬挂）；
   *     body 流的终结帧用 [[sendPipelinedAwait]] 保留「尾帧失败立即判周期」语义。
   *   - **背压**：队列满则 admit 阻塞（IO.blocking 线程），内存上界 = 深度 × 帧字符。
   *   - **控制让位**：写出线程逐帧过公平锁，pong/ping 在帧界照常插队（tunnel-control
   *     车道纪律不变）；控制帧最多排在一个在途帧 + ≤(深度-1) 个已入队帧之后，每个
   *     帧界都是一次让位机会——不饿死 pong 的结构保证（另有 P5 spec 钉）。
   */
  def sendPipelined(text: String): IO[Unit] =
    IO.blocking(admitPipelined(text, promise = null))

  /** 同 [[sendPipelined]]，但等到**本帧**真实写完（或失败）才返回——body 终结帧专用。 */
  def sendPipelinedAwait(text: String): IO[Unit] =
    IO.blocking {
      val promise = new java.util.concurrent.CompletableFuture[Unit]()
      admitPipelined(text, promise)
      try
        promise.get(RelayFrameSender.PipelineAwaitBudgetMs, TimeUnit.MILLISECONDS)
        ()
      catch
        case e: java.util.concurrent.ExecutionException =>
          throw (if e.getCause ne null then e.getCause else e)
        case _: java.util.concurrent.TimeoutException =>
          throw new TimeoutException(
            s"relay pipelined frame did not complete within ${RelayFrameSender.PipelineAwaitBudgetMs}ms — " +
              "bulk writer still draining (slow WAN / path stall?); connection left intact"
          )
    }

  private def admitPipelined(text: String, promise: java.util.concurrent.CompletableFuture[Unit]): Unit =
    val failure = pipelineFailure
    if failure ne null then throw failure
    startBulkWriter()
    val job = new RelayFrameSender.PipelineJob(text, promise)
    pipelineQueue.put(job) // 满则阻塞 = 有界背压
    pipelineSignal.release()
    // 退场竞态收口：写出线程可能恰在本作业入队前后已退场（标志已清）——拉起新写者
    // （CAS 失败 = 已有写者在跑，无需动作）。
    if !bulkWriterStarted.get() then startBulkWriter()
    val failureAfter = pipelineFailure
    if failureAfter ne null then
      // 粘滞失败竞态收口：按身份取回 ⇒ 本线程如实失败；取不回 ⇒ 仍有写者/退场扫尾
      // 会处理并回填 promise，不重复回填。
      if pipelineQueue.removeIf((j: RelayFrameSender.PipelineJob) => j eq job) then
        if promise ne null then promise.completeExceptionally(failureAfter)
        throw failureAfter
  end admitPipelined

  private def startBulkWriter(): Unit =
    if bulkWriterStarted.compareAndSet(false, true) then
      val t = new Thread(() => bulkWriterLoop(), "neblink-relay-bulk-writer")
      t.setDaemon(true)
      t.start()

  /** 一次出队作业：false = 本 sender 终态（粘滞失败已置、队列已清毒、线程退场）。 */
  private def runPipelineJob(job: RelayFrameSender.PipelineJob): Boolean =
    try
      sendWithLaneBlocking(job.text, isTunnelControl = false)
      if job.promise ne null then job.promise.complete(())
      true
    catch
      case e: Throwable =>
        pipelineFailure = e
        if job.promise ne null then job.promise.completeExceptionally(e)
        // 队列清毒：后续作业再无线面可写，与其悬挂不如同一失败回填（admit 顶部的
        // 粘滞检查会让一切后续入队如实抛出）。
        var leftover = pipelineQueue.poll()
        while leftover ne null do
          if leftover.promise ne null then leftover.promise.completeExceptionally(e)
          leftover = pipelineQueue.poll()
        false
  end runPipelineJob

  /**
   * bulk 写出线程：逐帧取队头、过既有车道体（[[sendSingleLane]]）。空闲
   * [[RelayFrameSender.PipelineIdleSec]] 退场——每连接一个 sender，连接更替即换
   * sender，不退场会积线程。退场权先经 `bulkWriterStarted` CAS 交出，再最后扫一次
   * 队列兜底；其后的入队由 [[admitPipelined]] 的退场收口自行拉起新写者。
   */
  private def bulkWriterLoop(): Unit =
    var running = true
    while running do
      if pipelineSignal.tryAcquire(RelayFrameSender.PipelineIdleSec, TimeUnit.SECONDS) then
        val job = pipelineQueue.poll()
        if job ne null then running = runPipelineJob(job)
      else if bulkWriterStarted.compareAndSet(true, false) then
        pipelineSignal.drainPermits()
        var leftover = pipelineQueue.poll()
        while running && (leftover ne null) do
          running = runPipelineJob(leftover)
          leftover = pipelineQueue.poll()
    end while
  end bulkWriterLoop

  /**
   * 隧道控制帧专用优先线程（假死座位批 2026-12-03 ④）的阻塞直写面：不经 CE
   * runtime（dispatcher 的 dispatch 本身要过被高负载拖慢的 io/compute 队列——
   * pong 还没起跑就已经迟到），锁与双车道纪律与 [[send]] 完全同一份。
   */
  private[neblink] def sendControlBlocking(text: String): Unit =
    sendWithLaneBlocking(text, isTunnelControl = true)

  /**
   * 车道体：每条业务/控制 JSON 帧始终整帧一次入线（`last = true`）。
   * 不可在 `sendText(part, false)` 与 `sendText(part, true)` 之间释放公平锁让其他
   * `sendText`（如 `pong`/`ping`/其他帧）插队：RFC 6455 与 JDK `WebSocket` 严禁在
   * 未闭合 `TEXT(FIN=0)` 分片中间插入另一条 `TEXT` 帧，否则会把插队帧拼进前一片并把
   * 下一片变成半截 JSON（2026-12-04 线上 `unknown variant body_frame` / `seq violation`
   * 根因）。片界让位由应用层 `BodyChunkBytes` / `WsShardBytes`（默认 44 KiB raw →
   * ~60 KiB JSON）保证。
   */
  private def sendWithLaneBlocking(text: String, isTunnelControl: Boolean): Unit =
    if isTunnelControl then sendControlWithDeferral(text)
    else if fragmentEnabled && RelayFragment.shouldFragment(text) then
      // 应用层分片（P0-1/P1-3）：每个分片是独立完整 JSON 帧（last=true），片间释放
      // 单发位 ⇒ 控制帧（pong/ping/ack）可在片界让位，单帧写时间稳定在 ≤48KiB 原文
      // ≈ 64KiB base64 字符的写完内（慢链路 1–2s）。同一逻辑消息共用一个 uuid，seq
      // 0..n-1、末片 last=true；顺序由本调用单线程逐片 await 保证。
      val shards = RelayFragment.envelopes(text)
      PortalRelayMetrics.recordFragmentsSent(shards.size.toLong)
      shards.foreach(s => sendSingleLane(s, isTunnelControl = false, last = true))
    else sendSingleLane(text, isTunnelControl = false, last = true)

  /**
   * 阶段 2（中继通路分离 C 批 2026-12-05）——**欠帧不丢**：控制帧在前驱帧仍占用
   * 单发位时不再一次判死，而是在 `controlWaitBudgetMs` 内持续重试（25ms 一拍，
   * 与 `PendingRetryMillis` 同拍长），前驱一释放就抢位出线。修前这里 1.5s
   * （`ControlDrainTimeoutMs`）一到就抛 `previousStallTimeout` 把控制帧丢掉，
   * pong 的失败只落一条 debug ⇒ 静默丢拍 ⇒ relay 侧 3 拍无应答驱逐隧道。
   *
   * 只重试**可延期**异常（前驱占位 / 发送位未取到：这两种情形我们一字节都没写）。
   * 自身的写停摆（`writeStallTimeout`，那帧已交给 `sendText` 仍在飞）不重试——
   * 重发会写出重复帧。
   */
  /**
   * 控制帧可等预算的**生效值** = `min(controlWaitBudgetMs, sendTimeoutSec*1000)`。
   *
   * 控制预算大于帧预算的配置是无意义的：前驱帧自己最多等 `sendTimeoutSec` 就被判
   * 停摆、单发位随之释放或报死，控制帧再等更久只是空等（2026-12-05 作者裁定的加固
   * 点）。生产配比是 8s < 15s，取小值不改变生产行为；只有把 `sendTimeoutSec` 压到
   * 8s 以下的测试/极端配置才会被这条收敛。
   */
  private[neblink] val effectiveControlWaitBudgetMs: Long =
    math.max(0L, math.min(controlWaitBudgetMs, sendTimeoutSec.toLong * 1000L))

  private def sendControlWithDeferral(text: String): Unit =
    val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(effectiveControlWaitBudgetMs)
    var sent = false
    var firstAttempt = true
    while !sent do
      try
        // 帧尺寸读数只在首拍计一次：延期重试不是「又一帧」，重复计数会污染分桶读数。
        sendSingleLane(text, isTunnelControl = true, last = true, countFrame = firstAttempt)
        sent = true
      catch
        case d: RelayFrameSender.ControlDeferrable =>
          firstAttempt = false
          if System.nanoTime() >= deadlineNs then
            val n = controlDropped.incrementAndGet()
            if n % 8L == 1L then
              logger.warnSync(
                s"relay control frame dropped after a ${effectiveControlWaitBudgetMs}ms wait — the previous frame " +
                  s"still holds the single-send position (dropped=$n, deferred=${controlDeferred.get()}); " +
                  "the peer sees a missed pong"
              )
            throw d
          val _ = controlDeferred.incrementAndGet()
          parkBeforeRetry()
  end sendControlWithDeferral

  /**
   * 阶段 2——**控制节拍窗口**：控制面「过旧」（距上次控制帧出线 ≥ `controlWindowMs`，
   * 或本连接从未出线过控制帧）时，数据帧先让出发送位一个窗口，让随时可能到来的
   * 控制帧（服务端 3s 一拍 ping 的 pong）落在一个**空闲**的单发位上，而不是排在
   * 一个刚抢占位置的大帧之后。
   *
   * 限频：同一窗口周期内至多让位一次（`lastControlWindowAtMs`），最坏代价 =
   * 每 `controlWindowMs` 让出 `controlWindowParkMs`（默认 1.5s 内 100ms，约 6.7%
   * 占空比）。已有隧道控制等待者时不再额外让位——既有让位环本就把位置先给它。
   * 调用点必须持锁（`Condition.await` 要求）。
   */
  private def grantControlWindow(): Unit =
    if tunnelControlWaiters.get() == 0 then
      val now = System.currentTimeMillis()
      val lastWrite = lastControlWriteAtMs.get()
      val lastWindow = lastControlWindowAtMs.get()
      val stale = lastWrite == 0L || (now - lastWrite) >= controlWindowMs
      val windowFree = lastWindow == 0L || (now - lastWindow) >= controlWindowMs
      if stale && windowFree && controlWindowParkMs > 0L then
        lastControlWindowAtMs.set(now)
        laneGate.await(controlWindowParkMs, TimeUnit.MILLISECONDS)

  /** 一片（或整帧）的车道获取与发送：既有 2026-10-26 双车道让位体原样保留。 */
  private def sendSingleLane(text: String, isTunnelControl: Boolean, last: Boolean, countFrame: Boolean = true): Unit =
    if countFrame then PortalRelayMetrics.recordFrameChars(text.length)
    val smallBusiness = !isTunnelControl && RelayFrameSender.isControlSized(text)
    if isTunnelControl then tunnelControlWaiters.incrementAndGet()
    else if smallBusiness then controlWaiters.incrementAndGet()
    var waiterActive = isTunnelControl || smallBusiness
    try
      lock.lock()
      try
        if !isTunnelControl then
          // 阶段 2：控制面过旧时先让出一个窗口（数据帧不抢那一拍的位置）。
          grantControlWindow()
          if smallBusiness then
            // 业务小帧（含 ≤64 KiB ws_frame / 死信重放）也必须让位于真正的隧道控制帧。
            while tunnelControlWaiters.get() > 0 do laneGate.await(1, TimeUnit.SECONDS)
          else
            // bulk 让位环：优先让位于隧道控制帧，其次让位于小帧（受 controlGrantCap 上限约束）。
            while tunnelControlWaiters.get() > 0 || (controlWaiters.get() > 0 && bulkCredit < controlGrantCap) do
              laneGate.await(1, TimeUnit.SECONDS)
            bulkCredit = 0
        val nowNs = System.nanoTime()
        val positionDeadlineNs = nowNs + TimeUnit.SECONDS.toNanos(sendTimeoutSec.toLong)
        // 隧道控制帧（pong/ping）排空前驱使用短预算，避免被停摆 bulk 帧卡死 15s 锁而饿死心跳窗口。
        val drainDeadlineNs =
          if isTunnelControl then
            val capMs = math.max(50L, math.min(RelayFrameSender.ControlDrainTimeoutMs, sendTimeoutSec.toLong * 500L))
            nowNs + TimeUnit.MILLISECONDS.toNanos(capMs)
          else positionDeadlineNs
        drainPrevious(drainDeadlineNs)
        enqueueAndAwait(text, positionDeadlineNs, last)
        if isTunnelControl then lastControlWriteAtMs.set(System.currentTimeMillis())
        if smallBusiness then bulkCredit += 1
        ()
      finally
        // 先在锁内归零等待计数再 signalAll，避免被唤醒的业务线程看到陈旧计数再睡 1s。
        if waiterActive then
          if isTunnelControl then tunnelControlWaiters.decrementAndGet()
          else if smallBusiness then controlWaiters.decrementAndGet()
          waiterActive = false
        laneGate.signalAll()
        lock.unlock()
      end try
    finally
      if waiterActive then
        if isTunnelControl then tunnelControlWaiters.decrementAndGet()
        else if smallBusiness then controlWaiters.decrementAndGet()
  end sendSingleLane

  /**
   * A predecessor frame whose write budget expired (or that was interrupted
   * mid-await) may STILL be occupying the single-send position. Wait for it
   * (bounded by the remaining position budget) instead of letting our own
   * `sendText` bounce off the position with a misleading
   * IllegalStateException: if the stalled write completes, this send proceeds
   * and the cycle survives; if the budget exhausts, this send fails with an
   * honest stall error while the predecessor stays tracked for the next one.
   * A predecessor that completed EXCEPTIONALLY also frees the position — the
   * failure itself surfaces from our own send below (the socket is likely
   * broken; the tunnel liveness machinery owns that path).
   */
  private def drainPrevious(positionDeadlineNs: Long): Unit =
    val predecessor = inFlight
    val predecessorText = inFlightText
    inFlight = null
    inFlightText = null
    if predecessor != null then
      if !predecessor.isDone then
        val remainingNs = math.max(0L, positionDeadlineNs - System.nanoTime())
        try
          predecessor.get(remainingNs, TimeUnit.NANOSECONDS)
          stalledInFlight = false
        catch
          case _: TimeoutException =>
            // Still in flight ⇒ still holding the single-send position: keep the
            // accounting (the doc promise above) so the NEXT send drains it
            // instead of bouncing off the held position through the retry loop.
            inFlight = predecessor
            inFlightText = predecessorText
            throw previousStallTimeout()
          case e: InterruptedException =>
            // Interrupted mid-drain: the predecessor was NOT cancelled and keeps
            // the position — same accounting as the timeout face.
            inFlight = predecessor
            inFlightText = predecessorText
            Thread.currentThread().interrupt()
            throw e
          case e: ExecutionException =>
            observePredecessorLoss(predecessorText)
            stalledInFlight = false // position free either way; our send reports the socket honestly
      else if predecessor.isCompletedExceptionally then
        // [2026-12-23 隧道代际丢帧口批] 已被记账保留的前驱（写停摆那帧）在两次 send
        // 之间死了——修前这里直接放行、失败零痕迹（正是 :1849-1850 的吞面）。留痕 +
        // 死信后照常放行（真断 socket 会诚实失败）。
        observePredecessorLoss(predecessorText)
        stalledInFlight = false
      else stalledInFlight = false
    else stalledInFlight = false
    end if
  end drainPrevious

  /** 前驱帧「已交 JDK 且未出线」的留痕 + 死信观察（绝不抛——观察失败不改变发送语义）。 */
  private def observePredecessorLoss(predecessorText: String): Unit =
    logger.warnSync(
      s"relay predecessor frame write FAILED — frame lost (never delivered): " +
        s"${Option(predecessorText).map(t => s"${t.length} chars").getOrElse("text unavailable")}"
    )
    if predecessorText != null then
      try lossObserver(predecessorText)
      catch case _: Throwable => ()

  /**
   * Enqueue behind the (now expected-free) single-send position and await the
   * wire write with a fresh full write budget. Transient position rejections
   * — an already-failed `IllegalStateException` future while the output is
   * open, i.e. a lock-BYPASSING control sender (heartbeat ping/pong, ack,
   * bind_confirm, relay_response) held the position at our instant — are
   * retried with a small park until the position budget runs out; they are
   * normal operation, never a cycle failure. Real write failures (IOException
   * family; ISE with the output already closed) propagate immediately.
   */
  private def enqueueAndAwait(text: String, positionDeadlineNs: Long, last: Boolean = true): Unit =
    var pendingRejection: Throwable = null
    var done = false
    while !done do
      if System.nanoTime() >= positionDeadlineNs then throw positionTimeout(pendingRejection)
      val fut: CompletableFuture[WebSocket] =
        try ws.sendText(text, last)
        catch
          // Defensive sync-throw face: the javadoc contract says
          // IllegalStateException when a previous send is pending (this JDK
          // returns a failed future instead — pinned by the pump-selfabort P1
          // real-socket fixture). Same verdict as the async face below: retry
          // while the output is open, real death otherwise.
          case e: IllegalStateException =>
            if ws.isOutputClosed() then throw e
            pendingRejection = e
            parkBeforeRetry()
            null
      if fut != null then
        inFlight = fut
        inFlightText = text
        try
          // (InterruptedException propagates with `inFlight` still set on
          // purpose: the future was not cancelled and keeps the position —
          // the next send drains it, same accounting as drainPrevious.)
          fut.get(sendTimeoutSec.toLong, TimeUnit.SECONDS)
          inFlight = null
          inFlightText = null
          done = true
        catch
          case e: ExecutionException =>
            inFlight = null
            inFlightText = null
            e.getCause match
              case ise: IllegalStateException if !ws.isOutputClosed() =>
                pendingRejection = ise
                parkBeforeRetry()
              case c: Exception =>
                // [2026-12-23 隧道代际丢帧口批] 真写失败：帧已交 JDK 且未出线——
                // 不再静默丢弃（fibre 随后可能被 cancel 吞掉错误路径，但这条观察
                // 在阻塞线程上照样跑：留痕 + 死信落盘，错误照旧上抛）。
                logger.warnSync(
                  s"relay frame write FAILED — frame lost (never delivered): ${text.length} chars"
                )
                try lossObserver(text)
                catch case _: Throwable => ()
                throw c
              case c => throw new ExecutionException(c)
          case _: TimeoutException =>
            // Write budget exhausted while the frame is STILL in flight (`get`
            // with timeout does not cancel it — it keeps holding the single-send
            // position). Keep it tracked (with its text) so the NEXT send drains
            // instead of bouncing off the position misleadingly; fail THIS cycle
            // only and never abort the socket: a stalled write is not a session
            // death verdict (the write may still complete once the path recovers).
            throw writeStallTimeout()

        end try

      end if

    end while

  end enqueueAndAwait

  /**
   * [2026-12-23 隧道代际丢帧口批] teardown 竞态口捕获：连接死亡瞬间，凡已交
   * `ws.sendText` 而结局未确认（仍在飞 / 写失败）的帧——修前随取消静默蒸发
   * （cancellation 把 send 的失败结果连同「portal http cycle failed」一起吞掉，
   * 事故窗 0 日志 0 死信）。修后由 [[PortalTunnelBridge.teardown]] 调本口整帧
   * 取走，死信落盘、下一连接按序补投（活周期上补洞；周期已死则对端 unknown-cycle
   * 拒收——宁重勿丢，与死信区同款语义）。
   *
   * 取不到锁（250ms 上限）＝一个在飞写还占着位置 ⇒ 不与垂死发送抢锁，放弃本口
   * （该帧结局由 drainPrevious / enqueueAndAwait 写失败面的留痕覆盖）。
   */
  private[neblink] def captureUnconfirmedFrame(): Option[String] =
    try
      if !lock.tryLock(250L, TimeUnit.MILLISECONDS) then None
      else
        try
          val text = inFlightText
          val unconfirmed =
            text != null && (inFlight == null || !inFlight.isDone || inFlight.isCompletedExceptionally)
          if unconfirmed then
            inFlight = null
            inFlightText = null
            Some(text)
          else None
        finally lock.unlock()
    catch
      case e: InterruptedException =>
        Thread.currentThread().interrupt()
        None

  private def parkBeforeRetry(): Unit =
    try Thread.sleep(pendingRetryMillis)
    catch case _: InterruptedException => Thread.currentThread().interrupt()

  private def writeStallTimeout(): TimeoutException =
    stalledInFlight = true
    val now = System.currentTimeMillis()
    lastStallAtMs.set(now)
    PortalRelayMetrics.recordWriteStall(now)
    new TimeoutException(
      s"relay frame write did not complete within ${sendTimeoutSec}s — relay write stalled (slow WAN / path stall?); " +
        "connection left intact, frame still in flight"
    )

  /**
   * 阶段 2（2026-12-05）：**可延期**的前驱占位超时——「我们这一帧一字节都还没
   * 写出去」。控制帧捕到它继续等（[[sendControlWithDeferral]]），业务帧照旧当
   * 失败处理（行为与修前的 `TimeoutException` 完全一致：子类，`catch` 面不变）。
   */
  private def previousStallTimeout(): RelayFrameSender.ControlDeferrable =
    stalledInFlight = true
    val now = System.currentTimeMillis()
    lastStallAtMs.set(now)
    PortalRelayMetrics.recordWriteStall(now)
    new RelayFrameSender.ControlDeferrable(
      s"previous relay frame still in flight after ${sendTimeoutSec}s — relay write stalled (slow WAN / path stall?); " +
        "connection left intact"
    )

  private def positionTimeout(lastRejection: Throwable): RelayFrameSender.ControlDeferrable =
    val cause =
      if lastRejection == null then ""
      else s" (last rejection: ${NeblinkRelayTunnel.describeErr(lastRejection)})"
    new RelayFrameSender.ControlDeferrable(
      s"relay send position not acquired within ${sendTimeoutSec}s$cause — connection left intact"
    )

end RelayFrameSender

object RelayFrameSender:
  /** Non-contract implementation constant (backpressure tuning belongs to T-1). */
  val SendTimeoutSec: Int = 15

  /** 隧道控制帧（pong/ping）排空前驱的短预算（ms）：避免被停摆 bulk 帧卡死 15s 锁而饿死心跳窗口。 */
  val ControlDrainTimeoutMs: Long = 1500L

  /**
   * 阶段 2（中继通路分离 C 批 2026-12-05）——控制帧「欠帧」可等预算。
   * 口径：服务端 liveness = 3s 一拍 × 3 拍无应答驱逐（`link-server/src/relay.rs`
   * `TUNNEL_PING_INTERVAL` / `TUNNEL_MAX_MISSED_PONGS`）。控制帧在前驱占位时的
   * 等待必须**跨得过一到两拍**才有意义（1.5s 的排空预算连一拍都跨不过，这就是
   * 「越忙越丢 pong」的机械因）；上界压在驱逐线内（8s < 9s），超过就老实丢帧让
   * 上层重连，而不是无限期排在一个已经死掉的 socket 上。
   */
  val ControlWaitBudgetMs: Long = 8000L

  /** 阶段 2：控制节拍窗口触发线（距上次控制帧出线 ≥1.5s 视为控制面「过旧」）。 */
  val ControlWindowAfterMs: Long = 1500L

  /** 阶段 2：控制节拍窗口让位时长（数据帧主动让出发送位；100ms ≈ 20 KiB/s 上 2 KiB）。 */
  val ControlWindowParkMs: Long = 100L

  /**
   * 「前驱帧仍占用单发位 / 发送位未取到」——我们这一帧**一字节都没写出去**，
   * 可安全重试。与 `writeStallTimeout` 的 `TimeoutException`（那帧已交给
   * `sendText`、仍在飞，重发会写出重复帧）刻意分型：控制帧只对前者重试。
   * 它是 `TimeoutException` 的子类，既有捕获面与语义零变化。
   */
  final class ControlDeferrable(msg: String) extends TimeoutException(msg)

  /** Non-contract implementation constant: park between position retries. */
  val PendingRetryMillis: Long = 25L

  /**
   * 控制车道尺寸阈值（稳定性批 2026-10-26，非契约实现常量）：≤64KiB 字符的帧
   * 走控制车道。口径两端留足余量——控制面帧（pong/ack/bind_confirm/响应头/
   * ws_open_result/小 ws_frame）最大也就几 KB；body_frame 的 256KiB chunk
   * base64 后 ≈ 349K 字符、ws 大帧上限 4MiB，都 5 倍开外进不了控制车道。
   * 语义余量：body 尾帧（<256KiB 的 more=false 终结帧）若落控制车道无害
   * （小帧插队只轻微延迟他流；同流顺序由单 fiber 逐帧等完成保证，见类注）。
   */
  val ControlLaneMaxChars: Int = 16 * 1024

  /**
   * 连续控制让位信用上限（非契约实现常量）：控制车道连续放行这么多个之后，
   * 即使仍有控制等待者，下一个 bulk 也放行——控制洪泛不饿死 bulk 的理论防线
   * （控制帧小而稀，正常流远触不到该值）。
   */
  val ControlGrantCap: Int = 16

  // ── 提速批（2026-12-21）：bulk 在途窗口参数（非契约实现常量）────────────────

  /**
   * 在途窗口深度 = 已编码待写 + 在写作业数上限。作用是把「本地读块 + JSON 编码」
   * 藏进前驱帧的线面写完之后（生产者恒比线面快 ≤4 帧）；**不改变** JDK 单发位的
   * 一帧在写纪律。内存上界 ≈ 深度 × 帧字符（128 KiB body 帧 ≈ 171K 字符 ≈ 342KB
   * /帧，4 帧 ≈ 1.4 MB，按连接计）。
   */
  val PipelineDepth: Int = 4

  /** 写出线程空闲退场拍（秒）：空闲此久自动退场，下次 admit 再拉起（防连接更替积线程）。 */
  val PipelineIdleSec: Long = 30L

  /**
   * sendPipelinedAwait 的兜底预算：作业可能排在深度-1 个前驱之后、各带自身写预算
   * 与控制窗让位 ⇒ 上界 ≈ 深度 × (写预算 + 余量)。正常失败面由粘滞失败/毒化回填
   * 覆盖；本预算只在「写者已死而 promise 未回填」的未知异常面兜底。
   */
  val PipelineAwaitBudgetMs: Long = (SendTimeoutSec + 5L) * 1000L * PipelineDepth

  /**
   * 在途窗口作业。**身份语义**（禁 case class）：admit 的粘滞竞态收口按 `eq` 从队列
   * 取回本作业（removeIf），同文重复帧（body 空块等）在结构相等下会误删他作业。
   */
  final class PipelineJob(val text: String, val promise: java.util.concurrent.CompletableFuture[Unit])

  /**
   * 业务大帧分片阈值（假死座位批 2026-12-03 ④，非契约实现常量）：与控制车道
   * 阈值同值——超本长度的业务帧必须分片，让 pong/ping 在片界可插队。口径：
   * body_frame 256KiB→base64≈349K 字符 ⇒ ~6 片；readFile 4MiB→≈5.5M 字符 ⇒
   * ~85 片；WS 层分片对接收方透明（tokio 自动重组）。
   */
  val FragmentChars: Int = 64 * 1024

  /**
   * UTF-16 码点边界安全切分（假死座位批 2026-12-03 ④）：按 `maxChars` 切，
   * 边界落在代理对中间时回退一枚字符——JDK `sendText` 对每个分片独立做 UTF-8
   * 编码校验，劈开的代理对会让该片编码失败（IllegalArgumentException）。
   */
  private[neblink] def splitAtCodePointBoundary(text: String, maxChars: Int): Array[String] =
    val out = new scala.collection.mutable.ArrayBuffer[String]
    var start = 0
    while start < text.length do
      var end = math.min(start + maxChars, text.length)
      if end < text.length && Character.isHighSurrogate(text.charAt(end - 1)) && Character.isLowSurrogate(
          text.charAt(end)
        )
      then end -= 1
      out += text.substring(start, end)
      start = end
    out.toArray

  /** 车道判定单点（spec 钉）：小帧 = 控制面族。 */
  private[neblink] def isControlSized(text: String): Boolean =
    text.length <= ControlLaneMaxChars

end RelayFrameSender

/**
 * 隧道控制帧专用优先写出线程（假死座位批 2026-12-03 ④「pong 处理与中继写出走
 * 专用优先线程」）：pong/ping 这对**生命周期关键帧**彻底离开 CE runtime——旧路径
 * `dispatcher.unsafeRunAndForget(sendControl(...))` 的 dispatch 本身要过被长命令
 * 与子代理拖慢的 io/compute 队列（2026-12-03 07:00:41 `relay frame write stalled
 * 15s`、08:43–08:47 高负载两轮的本机侧诱因），高负载下 pong 还没起跑就已经迟到，
 * relay 侧 3s×3 无入向帧即踢（close-1001）。修后：单守护线程（MAX_PRIORITY）+
 * 有界队列（8，满则丢最旧并计数——车道堵到这个地步再排无益，下一拍 ping 会再
 * pong，而 relay 侧**任意入向帧**都重置 missed-pong 计数）；线程内直接走
 * [[RelayFrameSender.sendControlBlocking]]（同一把公平锁、同一让位纪律、同一
 * 15s 写预算），片界插队由大帧分片（[[RelayFrameSender.FragmentChars]]）保证。
 *
 * 队列语义即弃帧语义：`submit` 永不阻塞调用者（JDK listener 回调线程 / hb 节拍
 * 线程），溢出丢弃留痕。进程级单例（一条线程管全部连接时代——同一时刻至多一条
 * 在连 socket，wsRef 单槽）；重连竞态下的陈旧 job 打在已死 socket 上按 debug
 * 留痕失败，不撕新连接。
 */
private[neblink] object RelayPongWriter:

  private final case class Job(
    ws: WebSocket,
    text: String,
    sender: RelayFrameSender,
    onSent: () => Unit,
    onError: Throwable => Unit,
    label: String
  )

  private val queue = new java.util.concurrent.ArrayBlockingQueue[Job](8)

  /**
   * P0-2（2026-12-16 大数据断链批）：pong 独立单槽（**永不丢**）。
   * 修前所有控制件共用 8 槽，满则丢最旧 ⇒ 高峰期可能把 pong 丢掉。修后 pong 走
   * 专用槽：槽已被占用时用新 pong 覆盖旧 pong（pong 幂等，最新一拍值钱），
   * 永不被非 pong 作业挤掉；非 pong 队列满才丢最旧并计入可观测面。写出线程优先
   * 取 pong 槽。
   */
  private val pongSlot = new java.util.concurrent.atomic.AtomicReference[Job](null)
  private val signal = new java.util.concurrent.Semaphore(0)
  private val dropped = new java.util.concurrent.atomic.AtomicLong(0)
  private val logger = nebflow.shared.NebflowLogger.forName("stand.neblink.relay")

  @volatile private var started = false
  private val startLock = new Object

  /** 非阻塞提交：pong 走独立槽永不被挤掉；其余控制件满则丢最旧保新帧并计数。 */
  def submit(
    ws: WebSocket,
    text: String,
    sender: RelayFrameSender,
    label: String,
    onSent: () => Unit = () => (),
    onError: Throwable => Unit = null
  ): Unit =
    startOnce()
    val job =
      Job(
        ws,
        text,
        sender,
        onSent,
        if onError != null then onError
        else
          (e: Throwable) => logger.debugSync(s"relay control frame ($label) write failed: ${e.getClass.getSimpleName}")
        ,
        label
      )
    if label == "pong" then
      pongSlot.set(job)
      signal.release()
      ()
    else
      if !queue.offer(job) then
        queue.poll()
        val d = dropped.incrementAndGet()
        PortalRelayMetrics.recordControlDropped()
        if d % 16L == 1L then
          logger.warnSync(s"relay control writer queue overflow — dropping oldest job (dropped=$d, label=$label)")
        queue.offer(job)
        ()
      signal.release()
      ()

  private def startOnce(): Unit =
    if !started then
      startLock.synchronized {
        if !started then
          val t = new Thread(() => loop(), "relay-ctrl-writer")
          t.setDaemon(true)
          t.setPriority(Thread.MAX_PRIORITY)
          t.start()
          started = true
      }

  private def loop(): Unit =
    while true do
      signal.acquire()
      val pong = pongSlot.getAndSet(null)
      val job =
        if pong != null then pong
        else queue.poll()
      if job != null then
        try
          job.sender.sendControlBlocking(job.text)
          job.onSent()
        catch
          case e: Exception =>
            try job.onError(e)
            catch case _: Exception => ()
end RelayPongWriter

private[neblink] object PortalTunnelBridge:

  /**
   * 上行 body_frame 切片（提速批 2026-12-21，44 KiB → 128 KiB）。放大动机：同量字节
   * 少付 3× 的「单发位获取 + JSON/base64 信封 + 写完等待往返」。
   *
   * 128 而非 256 的原因是**驱逐窗约束**（提速诊断对 link-server 的核对，2026-12-21）：
   * 服务端 liveness = ping 3s 一拍 × 3 拍无应答即驱逐（`relay.rs:2003-2034`），而
   * missed-pong 的 reset 只认**完整入向帧或 pong**（`reader.next_frame()` 语义，
   * `relay.rs:1847-1849`——TCP 部分字节不算）⇒ 整帧的线面写完时长必须 < ~9s，否则
   * 在途大帧期间 pong 出不去、帧也完不成 ⇒ 隧道被误判死链驱逐（越忙越死）。
   * 128 KiB raw → ~171 KB UTF-8：在实测底座下沿 24.6 KB/s 写完 ≈ 6.9s < 8s（控制
   * 预算 `ControlWaitBudgetMs`）< 9s（驱逐窗）✔；256 KiB 在 <~39 KB/s 的链路上整帧
   * 写完 >9s ⇒ 必驱逐（提速诊断锚点 3 的 1-2s/64KiB 读数外推）。
   *
   * 面核对（提速诊断 2026-12-21，逐项）：
   *   - 服务端 WS 消息帽 64 MiB / 帧帽 16 MiB（axum 配置，`portal_ingress_test.rs`
   *     :2730-2731）——171 KB 帧余量三个数量级；
   *   - 服务端 body_frame 入向仅按「每方向每周期 seq 严格 +1」校验（乱序丢整个周期，
   *     T-2）——本端单 producer 顺序发 + 在途窗口 FIFO 保序 ⇒ seq 单调构造不变；
   *   - `relay_fragment` 分片面与现役服务端**不共存**（main / fix-portal-ws-reassembly
   *     / perf 三分支均不回选 `neblink.relay.frag.v1`，routes.rs:5039-5047 只选
   *     portal.v2/relay.v2）⇒ 整帧出线 ⇒ 尺寸受本约束；分片面回选后每片线面写完
   *     ≤~2s ⇒ 尺寸约束解除，见 [[BodyChunkBytesFragmented]]；
   *   - portal v2 重组面（`NEBLINK_PORTAL_V2_ENABLED`，服务端 `.env.example` 标
   *     「重组批落地前勿开」）**未依赖**——本改动是纯 v1 body_frame 文本面。
   *
   * env `NEBLINK_BODY_CHUNK_BYTES` 可覆写（镜像 `NEBLINK_WS_SHARD_BYTES` 先例），
   * 钳位 [4 KiB, 4 MiB]：作者核实链路真实上行 ≥~39 KB/s（操作清单 C4）后可置
   * `262144` 直取 256 KiB。
   */
  val BodyChunkBytes: Int = resolveBodyChunkBytes(sys.env.get("NEBLINK_BODY_CHUNK_BYTES"))

  private[neblink] def resolveBodyChunkBytes(rawEnv: Option[String]): Int =
    val raw = rawEnv.map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption)
    val picked = raw.getOrElse(128 * 1024)
    // 上限 4 MiB 字面量：与 MaxWsMessageBytes 同值（它声明在本 val 之后，初始化序
    // 不能前向引用，见 resolveShardBytes 的声明序安排）。
    math.max(4 * 1024, math.min(picked, 4 * 1024 * 1024))

  /**
   * 分片面可用（本连接握手回选了 `neblink.relay.frag.v1`）时的 body 切片 = 256 KiB，
   * 对齐 relay ingress 既有口径（`PORTAL_BODY_CHUNK_BYTES` 默认 256 KiB，即服务端
   * 下行本就按 256 KiB 切）。分片把每片线面写完钳在 ≤48 KiB raw（≈64 KiB 字符，
   * 慢链路 ~2.6s）⇒ 片界让位 pong 的纪律在任意链速下成立，整帧大小不再受驱逐窗
   * 约束（[[BodyChunkBytes]] 的 doc 有全部分析）。
   */
  val BodyChunkBytesFragmented: Int = 256 * 1024

  val BodyQueueSlots: Int = 64
  val LocalConnectTimeoutSec: Int = 10
  val LocalSendTimeoutSec: Int = 5

  /**
   * Per-cycle WS pump inbox depth (downlink and uplink alike).
   * Ledger #949 §2 face-③ (author-approved 2026-10-26): 128 → 64 (conservative
   * end of the suggested 32–64 band) — a full 128-slot inbox only inflated the
   * queued backlog and the dead-letter volume on slow uplinks; true backpressure
   * is the request(n) flow-control delivered by the #949 batch.
   */
  val WsQueueSlots: Int = 64

  /**
   * 上行小件插队阈值与额度（#5848 上行拥塞根治批 1，2026-12-22）：数据队列头的
   * **bulk 件**（> [[UplinkSmallFrameBytes]]——一条 getHistory 大页 / 大文件载荷，
   * 在单发送位上按 44 KiB 分片连发要占发送位 6–10s）不再挡住身后已就绪的
   * sub-4KiB 小件（流式增量 `agentThinking` / `thinkingDelta` 等 99–387B 帧）。
   * pump 取件遇 bulk 队头时允许至多 [[UplinkSmallInterleaveCap]] 件小件越过它
   * 先行，每个 bulk 件**实际放行**时额度重置——防饿死的有界性与
   * [[RelayFrameSender.ControlGrantCap]] 同族口径（8 的取法：8 件小帧的线面时间
   * 亚秒级，bulk 至多多等这亚秒；小帧洪峰下每 8 件必放行一个 bulk）。
   *
   * 只重排「小 vs bulk」的相对序：小件之间、bulk 之间各自保序。线面安全性：
   * v1 `ws_frame` 无 seq；v2 `ws_data_frame` 的 seq 由 `encodeWsUplink` 在 pump
   * 取件时按**整消息**生成且分片单拍连续出线 ⇒ 队列重排发生在**消息粒度**，
   * 契约 2.14 与重组槽（`WsReasmBuffer`）均不受影响。
   */
  val UplinkSmallFrameBytes: Int = 4 * 1024
  val UplinkSmallInterleaveCap: Int = 8

  /** P0-2（2026-12-16）：下行 inbox 满时有界等待预算（ms），超时仍满才丢环。 */
  val DownlinkOfferBudgetMs: Long = 300L

  /**
   * 请求配对日志的同因限频（作者 2026-12-14 20:15 令）——同 `method path[ status]`
   * 一秒内最多这么多行 `portal cycle start` / `portal cycle response`，其余只计数。
   * 20 的取法：单页正常并发请求量级之内，既不会把一次页面加载的配对拆散，
   * 又能在「同一个接口每秒几百发」时把行数压住。
   */
  val CyclePairLinesPerKey: Int = 20

  /** 配对/访问日志的路径字段封顶（畸形超长 path 不撑爆日志行）。 */
  val MaxLoggedPathChars: Int = 160

  /**
   * 阶段 1（中继通路分离 C 批 2026-12-05）——per-cycle **控制件**队列深度。
   * 口径：单周期控制件只有 `ws_open_result` 与 `relay_close` 两件（onClose /
   * onError 各至多一条尾件），16 是「两件 × 若干并发入队路径」的宽裕上界；
   * 深度本身不参与背压决策（控制件永不等容量），只为异常重复入队留余量。
   */
  val UplinkControlSlots: Int = 16
  // Base64 plus envelope stays below the relay listener's 8 MiB frame cap.
  val MaxWsMessageBytes: Int = 4 * 1024 * 1024

  /** 死信重放防自激：每批最多补投条数、批间节流停顿、单连接重放条数/字节配额。 */
  val DeadLetterReplayBatchSize: Int = 5
  val DeadLetterReplayBatchPause: scala.concurrent.duration.FiniteDuration = 250.millis

  val DeadLetterReplayMaxEntriesPerConn: Int =
    val raw = sys.env.get("NEBLINK_DEADLETTER_REPLAY_MAX_ENTRIES").map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption)
    math.max(1, raw.getOrElse(20))

  val DeadLetterReplayMaxBytesPerConn: Long =
    val raw = sys.env.get("NEBLINK_DEADLETTER_REPLAY_MAX_BYTES").map(_.trim).filter(_.nonEmpty).flatMap(_.toLongOption)
    math.max(1024L, raw.getOrElse(64L * 1024L))

  /**
   * v1.3 WS 分片常量（契约 2.14）：上行单条 ws_data_frame 的 raw 载荷切片上限。
   * 默认 256 KiB，对齐 body_frame 既有口径（BodyChunkBytes / ingress
   * PORTAL_BODY_CHUNK_BYTES）；base64 后 ≈349K 字符，稳定落 bulk 车道（控制车道
   * 阈值 64KiB 字符——语义余量与 body_frame 同注）。env `NEBLINK_WS_SHARD_BYTES`
   * 可覆写，钳位 [1KiB, MaxWsMessageBytes]；契约 2.14：任意正切片尺寸均合规，
   * 该值是实现常量非契约值。
   */
  val WsShardBytes: Int =
    resolveShardBytes(sys.env.get("NEBLINK_WS_SHARD_BYTES"))

  private[neblink] def resolveShardBytes(rawEnv: Option[String]): Int =
    val raw = rawEnv.map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption)
    val picked = raw.getOrElse(44 * 1024)
    math.max(1024, math.min(picked, MaxWsMessageBytes))

  /**
   * v1.3 WS 压缩阈值（B2 压缩批；契约 2.14：enc 选择是**发送端实现策略**非契约
   * 值）：raw 消息超过该值才尝试整消息 gzip；不超过 ⇒ enc=none 原样。
   * 默认 4 KiB：<= 4 KiB 的小帧（心跳/RPC ack/短文本流）gzip 头尾固定开销 ~18-23 B
   * 且每次触发 Deflater JNI/堆分配 CPU 成本，收益极微甚至反膨胀；>= 4 KiB 的
   * 结构化 JSON（sessionList/toolsList/configData 等）实测压缩率 70%-85%，单帧
   * 立省 >3 KiB。env `NEBLINK_WS_COMPRESS_MIN_BYTES` 可覆写，钳位 [1KiB, MaxWsMessageBytes]。
   * 附加 worth 门（[[encodeWsUplink]]）：gzip 流**严格**小于 raw 才采用——
   * 不可压载荷 wire 字节不增（「压缩不划算的不压」的字节级表述）。
   */
  val WsCompressMinBytes: Int =
    val raw = sys.env.get("NEBLINK_WS_COMPRESS_MIN_BYTES").map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption)
    val picked = raw.getOrElse(4 * 1024)
    math.max(1024, math.min(picked, MaxWsMessageBytes))

  /**
   * B2 压缩毒丸粘性回退位（压缩降流量方案 B 批 2026-12-01）。**解压失败**（坏 gzip
   * 流：非魔数/deflate 损坏/CRC 尾码错/截断——[[gunzipBytes]] 的 decode-failure
   * 面）＝对端压缩面已坏 ⇒ 进程级置位，[[portalV2OfferEnabled]] 从此恒 false：
   * 重连连接不再 offer v2 ⇒ relay 无从 echo ⇒ v1 整帧面（回退到不压缩），直到
   * 进程重启。语义对齐 LLM 请求体 gzip 的「415/400 自动**永久**回退」先例。
   *
   * 刻意**不含**：seq/kind/enc 违规与解压超 cap（压缩炸弹）——那些是单流事故/
   * 攻击面，契约 2.14 的丢环纪律（[[WsReasmBuffer]] Left ⇒ 丢整个 cycle）已足够
   * 钳制，永久回退是把单帧事故放大成全程降级，不划算。
   */
  private[neblink] val compressionPoisoned = new java.util.concurrent.atomic.AtomicBoolean(false)

  /**
   * P2（2026-12-16 大数据断链批）：毒丸位**冷却**。修前粘性到进程重启；修后默认
   * 冷却 10 分钟后自动解除（env `NEBLINK_COMPRESSION_POISON_COOLDOWN_MS` 可覆写；
   * <=0 ⇒ 保持旧「永久粘性」语义）。冷却到期后的下一次能力判定清除毒丸位并重新
   * offer v2（仍可再次被毒丸击穿）。
   */
  val CompressionPoisonCooldownMs: Long =
    sys.env.get("NEBLINK_COMPRESSION_POISON_COOLDOWN_MS").map(_.trim).filter(_.nonEmpty).flatMap(_.toLongOption) match
      case Some(v) => v
      case None => 10L * 60_000L

  private val compressionPoisonedAtMs = new java.util.concurrent.atomic.AtomicLong(0L)

  private[neblink] def isCompressionPoisoned: Boolean =
    if !compressionPoisoned.get() then false
    else if CompressionPoisonCooldownMs > 0L then
      val at = compressionPoisonedAtMs.get()
      if at > 0L && System.currentTimeMillis() - at >= CompressionPoisonCooldownMs then
        if compressionPoisoned.compareAndSet(true, false) then
          compressionPoisonedAtMs.set(0L)
          LagScorecard.current.setDegradedFlag("compression-poisoned", false)
        false
      else true
    else true

  // ────────────────────────── B2：HTTP 响应体 gzip（契约 v1.4 §2.5/§2.15/§4） ──────────────────────────

  /**
   * 端消费者声明头（契约 2.15 v1.4 扩展）：http_request.headers 携带
   * `x-neblink-body-enc: gzip` ＝「响应体的最终消费者能解 body_frame gzip 循环」。
   * 桥在读帧处消费（[[bodyEncDeclared]]）并在注入本地调用前剥离
   * （DropRequestHeaderNames）。缺声明 ⇒ 该响应永不压缩。
   */
  val BodyEncDeclarationHeader: String = "x-neblink-body-enc"

  /** 声明/编码的唯一 v1.4 值（契约 2.5：zstd 为保留值，须后续 minor re-freeze）。 */
  val BodyEncGzip: String = "gzip"

  /**
   * B2 解压帽（契约 §4：4 MiB，与 §2.14 重组帽/loopback 消息帽取等）＝**发送端
   * 资格上限**（超帽不压，自动回原样流）与**接收端拒收面**两面同钳——契约 2.5
   * 「合法流永不失败合规接收端」。env `NEBLINK_BODY_GZIP_MAX_BYTES` 可覆写，
   * 钳位 [64KiB, 64MiB]。声明顺序先于 [[BodyCompressMinBytes]]（对象 val 依
   * 声明序初始化，前向引用会取到 0）。
   */
  val BodyGzipMaxBytes: Int =
    val raw = sys.env.get("NEBLINK_BODY_GZIP_MAX_BYTES").map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption)
    math.max(64 * 1024, math.min(raw.getOrElse(4 * 1024 * 1024), 64 * 1024 * 1024))

  /**
   * B2 小体不压阈值（契约 §4 参考值 512B，与 ws_data_frame 门控同理由：控制/心跳级
   * 载荷压缩反膨胀）。env `NEBLINK_BODY_COMPRESS_MIN_BYTES` 可覆写，钳位
   * [1, [[BodyGzipMaxBytes]]]。
   */
  val BodyCompressMinBytes: Int =
    val raw = sys.env.get("NEBLINK_BODY_COMPRESS_MIN_BYTES").map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption)
    math.max(1, math.min(raw.getOrElse(512), BodyGzipMaxBytes))

  /** 请求方声明判定（契约 2.15 v1.4）：headers 带 `x-neblink-body-enc: gzip`。 */
  private[neblink] def bodyEncDeclared(headers: PortalWireCodec.Headers): Boolean =
    headers.exists { (name, value) =>
      name.equalsIgnoreCase(BodyEncDeclarationHeader) && value.trim.equalsIgnoreCase(BodyEncGzip)
    }

  /**
   * 响应体可压判定（契约 §4 类型表）：缺省拒绝（default-deny）——只有可压类型表
   * 内且无已压缩标记（`content-encoding` 非 identity）的响应才可压。可压表：
   * `application/json`、`text/` 任意子类型、`application/javascript`、
   * `image/svg+xml`、`+json`/`+xml` 结构化后缀；「绝不压」族（image 非 svg、
   * video、audio、font、zip、gzip、octet-stream、pdf）由缺省拒绝自然覆盖。
   */
  private[neblink] def bodyCompressibleResponse(headers: PortalWireCodec.Headers): Boolean =
    def first(name: String): Option[String] =
      headers.find(_._1.equalsIgnoreCase(name)).map(_._2.trim).filter(_.nonEmpty)
    val alreadyEncoded = first("content-encoding").exists(!_.equalsIgnoreCase("identity"))
    if alreadyEncoded then false
    else
      first("content-type")
        .map { ct =>
          val mt = ct.takeWhile(_ != ';').trim.toLowerCase(java.util.Locale.ROOT)
          mt.startsWith("text/") || mt == "application/json" || mt == "application/javascript" ||
          mt == "image/svg+xml" || mt.endsWith("+json") || mt.endsWith("+xml")
        }
        .getOrElse(false)

  /**
   * B2 整体变换单点（契约 2.5「whole-message transform first, byte-slicing
   * second」；与 [[encodeWsUplink]] 同构）：eligible=false／小体（< 阈值）／超帽
   * ＝ enc 缺省原字节（缺省省略 ⇒ 逐字 v1.3 帧）；命中 ⇒ gzip 一次、worth 门
   * （gzip **严格**更小才采用——不可压载荷 wire 字节不增）。纯函数、spec 直测。
   */
  private[neblink] def encodeBodyUplink(eligible: Boolean, bytes: Array[Byte]): (Option[String], Array[Byte]) =
    if !eligible || bytes.length < BodyCompressMinBytes || bytes.length > BodyGzipMaxBytes then (None, bytes)
    else
      val gz = gzipBytes(bytes)
      if gz.length < bytes.length then (Some(BodyEncGzip), gz) else (None, bytes) // worth 门：不划算不压

  /** 测试复位缝：毒丸粘性位跨用例污染的复位点（仅测试面）。 */
  private[neblink] def resetCompressionPoison(): Unit =
    compressionPoisoned.set(false)
    compressionPoisonedAtMs.set(0L)
    LagScorecard.current.setDegradedFlag("compression-poisoned", false)

  /**
   * v1.3 能力协商 offer 总闸（契约 2.15；灰度回退面 = 「关 ⇒ 回整帧」）。三层门
   * 按序：
   *   1. 毒丸粘性位（[[compressionPoisoned]]，最高优先——回退不许被配置翻回来）；
   *   2. env `NEBLINK_PORTAL_V2` 置 0/false/off（大小写不敏感）⇒ 不 offer（既有
   *      运维回退面，逐字保留）；
   *   3. 原生配置 `nebflow.neblink.relay.frameGzip`（[[nebflow.shared.Defaults.RelayFrameGzipEnabled]]，
   *      缺省开）。
   * 全通过 ⇒ 隧道升级 offer subprotocol；任一关 ⇒ 不 offer ⇒ 对端无从 select ⇒
   * 全链 v1 整帧（逐字原路）。缺省开（契约 2.15 / 设计 §4.3 兼容矩阵：新引擎
   * offer，未 echo 即回落，协商失败不破链）。def 而非 val：每次连接现读，测试与
   * 运维在同一进程内可翻面。
   */
  private[neblink] def portalV2OfferEnabled: Boolean =
    !isCompressionPoisoned && {
      sys.env.get("NEBLINK_PORTAL_V2").map(_.trim).filter(_.nonEmpty) match
        case Some(v) => !(v.equalsIgnoreCase("0") || v.equalsIgnoreCase("false") || v.equalsIgnoreCase("off"))
        case None => nebflow.shared.Defaults.RelayFrameGzipEnabled
    }

  /**
   * Backstop for a bodyful request that receives ZERO body_frames (contract
   * 2.3 allows "0..n"; an empty body with no terminal frame from the ingress
   * would otherwise park the handler on the channel forever). Generous vs
   * any legitimate first chunk (one ingress slice + one RTT). Non-contract
   * implementation constant; the ingress-side obligation (send a terminal
   * frame for an empty body) is registered with its batch.
   */
  val FirstBodyFrameTimeout: scala.concurrent.duration.FiniteDuration =
    scala.concurrent.duration.DurationInt(30).seconds

  private val DropRequestHeaderNames: Set[String] =
    // x-neblink-body-enc（契约 2.15 v1.4 扩展）：声明头在桥面消费，绝不进本地调用。
    Set("transfer-encoding", "connection", "keep-alive", "upgrade", BodyEncDeclarationHeader)

  private val DropResponseHeaderNames: Set[String] =
    Set("transfer-encoding", "connection", "keep-alive")

  /**
   * WS handshake injection discipline (contract 2.6 D9, same delivery face as
   * the HTTP bridge headers): hop-by-hop and upgrade-owned headers are never
   * injected — the JDK client owns the upgrade face (`upgrade` / `connection`
   * / the `sec-websocket-*` family; the subprotocol carrier is the ws_open
   * `subprotocol` field), and `host` / `content-length` / `origin` describe
   * the local loopback call, not the browser call being bridged. Everything
   * else — the `cookie` bridge head in particular — is forwarded verbatim.
   *
   * Stage C: the tunnel-mark header name is on the drop list too — a browser
   * supplied same-named header is discarded here, then the bridge injects the
   * genuine armed value after filtering (drop-then-inject keeps the mark
   * unforgeable and duplicate-free).
   */
  private val DropWsHandshakeHeaderNames: Set[String] =
    (DropRequestHeaderNames ++ Set(
      "host",
      "content-length",
      "origin",
      "sec-websocket-accept",
      "sec-websocket-extensions",
      "sec-websocket-key",
      "sec-websocket-permessage-deflate",
      "sec-websocket-protocol",
      "sec-websocket-version"
    )) + TunnelOriginMark.headerName

  /** Filter a ws_open frame's headers down to the injectable handshake face. */
  private[neblink] def wsHandshakeHeaders(headers: PortalWireCodec.Headers): Vector[(String, String)] =
    headers.filterNot(h => DropWsHandshakeHeaderNames.contains(h._1.toLowerCase(java.util.Locale.ROOT)))

  /**
   * Verbs that never carry a request body in the portal shape (the ingress
   * sends zero body_frames for them, so the host must not wait for any):
   * http4s 0.23 `Method` has no `hasBody` member — this is the local
   * equivalent, name-based and exhaustive over the bodyless RFC verbs.
   */
  private val BodylessMethodNames: Set[String] = Set("GET", "HEAD", "DELETE", "OPTIONS", "TRACE")

  private[neblink] def mayCarryBody(method: Method): Boolean =
    !BodylessMethodNames.contains(method.name)

  sealed trait BodySignal

  object BodySignal:
    final case class Data(bytes: Array[Byte]) extends BodySignal
    case object End extends BodySignal

  /**
   * Per-requestId request-body channel: a bounded queue plus the strictly
   * increasing seq tracker (contract 2.5: 0-based, +1 per direction per
   * requestId; the downlink direction is checked here, the uplink encoder
   * produces it).
   */
  private[neblink] final class BodyChannel:
    val queue: Queue[IO, BodySignal] = Queue.bounded[IO, BodySignal](BodyQueueSlots).unsafeRunSync()
    val nextSeq: cats.effect.Ref[IO, Int] = cats.effect.Ref.unsafe[IO, Int](0)

    /** The app-run fiber of this cycle (registered after spawn; cancel = drop the cycle). */
    val cycle = new java.util.concurrent.atomic.AtomicReference[Option[cats.effect.Fiber[IO, Throwable, Unit]]](None)

    /** Whether any body_frame arrived — gates the first-frame deadline backstop. */
    val receivedAny = new java.util.concurrent.atomic.AtomicBoolean(false)

  /**
   * One ws_open cycle (design 3.3 "每周期 fiber 对"): the loopback WebSocket
   * plus TWO bounded inboxes, each drained by its own pump fiber —
   * downlink (relay → local) and uplink (local → relay, also carrying the
   * ws_open_result head and the ws_close tail). A stalled endpoint on either
   * side stalls only this cycle's pump; the shared mailbox consumer never
   * waits on a socket.
   */
  private[neblink] final class WsCycle(val requestId: String):
    /**
     * 周期**实例**标识（2026-12-05 死信去重键裁定）：`requestId` 是线面 requestId，重连
     * 复用同一 requestId 时两个周期会产出逐字节相同的上行帧；死信区因此必须按实例区分
     * 「跨周期的同帧」（各留一件）与「同周期重投」（去重）。
     */
    val uid: String = java.util.UUID.randomUUID().toString
    val toLocal = new java.util.concurrent.LinkedBlockingQueue[WsCycle.DownlinkItem](WsQueueSlots)
    val uplink = new java.util.concurrent.LinkedBlockingQueue[WsCycle.UplinkItem](WsQueueSlots)

    /**
     * 阶段 1（中继通路分离 C 批 2026-12-05）——**控制件独立队列**。`ws_open_result`
     * 与 `relay_close` 从这里走，与数据件**不共用**任何容量：数据积压不会让控制件
     * 进 capacity-wait，周期中途死亡也不会把它挤进死信（修前两者共用一条 64 槽
     * FIFO，实测产出 `kind=relay_close bytes=0 source=uplink-wait-cycle-death`，
     * 紧接着浏览器侧 WS 周期失去关闭应答）。
     *
     * 容量 [[PortalTunnelBridge.UplinkControlSlots]] 远大于单周期控制件数（≤2）；
     * 满则丢最旧保新——控制件语义上「最新状态有效」。
     */
    val uplinkControl =
      new java.util.concurrent.LinkedBlockingQueue[WsCycle.UplinkItem](PortalTunnelBridge.UplinkControlSlots)

    /**
     * 上行取件唤醒信号：每成功入队一件（数据或控制）release 一次；pump 是唯一
     * 消费者。用它替代两条队列上的阻塞 take —— 在两条队列上各阻塞一次必然要么
     * 饿死控制要么饿死数据，而轮询会引入无谓节拍。
     */
    val uplinkSignal = new java.util.concurrent.Semaphore(0)

    /** 控制件入队（免容量等待；满则丢最旧保新，丢弃计入可观测面 P1-5）。 */
    def offerControl(item: WsCycle.UplinkItem): Unit =
      if !uplinkControl.offer(item) then
        uplinkControl.poll()
        PortalRelayMetrics.recordControlDropped()
        uplinkControl.offer(item)
      ()

    /**
     * pump 取件选择（保序纪律，单点）：控制件优先；唯一例外是 `relay_close` ——
     * 本周期数据队列非空时必须先走数据。理由：关闭帧越过未发数据帧，远端会先关后
     * 收，尾部整段丢帧；而本地 peer 一旦 onClose/onError，listener 即置 failed 并
     * 停止入队，所以「数据排空 → close」是有限步、且不引入任何计时器。
     *
     * #5848 批 1（2026-12-22）小件插队：数据队头是 **bulk 件**（>
     * [[PortalTunnelBridge.UplinkSmallFrameBytes]]）时，允许至多
     * [[PortalTunnelBridge.UplinkSmallInterleaveCap]] 件已就绪的小件越过它先行
     * （额度在每个 bulk 件**实际放行**时重置，bulk 至多多等 8 件小帧的线面时间，
     * 绝不饿死）。仅重排「小 vs bulk」相对序，两类各自内部保序（线面安全性论证见
     * 常量注）。
     */
    private[neblink] def nextUplinkForPump(): WsCycle.UplinkItem =
      val head = uplinkControl.peek()
      val dataPending = !uplink.isEmpty
      if head != null && (!dataPending || !head.isInstanceOf[WsCycle.UplinkItem.RelayClose]) then uplinkControl.poll()
      else
        // peek（非 poll）：bulk 队头在插队发生时必须**留在队头**——poll 会把 bulk
        // 摘走而 pump 本次返回的是小件，bulk 就此丢失。单消费者（upPumpLoop）保证
        // peek→poll 之间无竞态。
        val data = uplink.peek()
        if data == null then (if head != null then uplinkControl.poll() else null)
        else if isBulkUplinkItem(data) then
          if smallInterleaveCredit < PortalTunnelBridge.UplinkSmallInterleaveCap then
            val small = pluckFirstSmallDataItem()
            if small == null then
              smallInterleaveCredit = 0 // 队列里没有小件：bulk 放行
              uplink.poll()
              data
            else
              smallInterleaveCredit += 1 // 小件越过 bulk 队头先行（bulk 留在队头）
              PortalRelayMetrics.recordUplinkInterleaved()
              small
          else
            smallInterleaveCredit = 0 // 插队额度用尽：bulk 放行（防饿死），额度重置
            uplink.poll()
            data
        else
          uplink.poll() // 小件本身就是队头：直出，不消耗插队额度
          data

    /**
     * #5848 批 1：小件插队额度（仅上行 pump 单纤维读写——`nextUplinkForPump` 的
     * 唯一调用点在 upPumpLoop）。bulk 件实际放行时归零，小件每越过 bulk 队头一次
     * +1，到 [[PortalTunnelBridge.UplinkSmallInterleaveCap]] 即停（bulk 优先）。
     */
    private var smallInterleaveCredit: Int = 0

    /** bulk 件判定（#5848 批 1）：数据件且 raw 载荷超小件阈值 ⇒ 在发送位上占秒级。 */
    private def isBulkUplinkItem(item: WsCycle.UplinkItem): Boolean = item match
      case WsCycle.UplinkItem.Frame(_) | WsCycle.UplinkItem.Sharded(_, _) =>
        itemBytes(item) > PortalTunnelBridge.UplinkSmallFrameBytes
      case _ => false

    /**
     * 从数据队列中摘出**第一件**小数据件（弱一致扫描 + 身份摘除；仅上行 pump 单
     * 消费者线程调用——producer 只入队、永不摘除，故 `eq` 摘除恰中一件，队列其余
     * 件位置不动）。找不到小件返回 null（bulk 直出）。O(队列深度) ≤ 64，只在 bulk
     * 队头时触发。
     */
    private def pluckFirstSmallDataItem(): WsCycle.UplinkItem =
      val it = uplink.iterator()
      var found: WsCycle.UplinkItem = null
      while it.hasNext && found == null do
        val x = it.next()
        if isSmallDataUplinkItem(x) then found = x
      if found == null then null
      else if uplink.removeIf((y: WsCycle.UplinkItem) => y eq found) then found
      else null

    /** 小数据件判定（#5848 批 1）：Frame / Sharded 且 raw 载荷 ≤ 小件阈值。 */
    private def isSmallDataUplinkItem(item: WsCycle.UplinkItem): Boolean = item match
      case WsCycle.UplinkItem.Frame(_) | WsCycle.UplinkItem.Sharded(_, _) =>
        itemBytes(item) <= PortalTunnelBridge.UplinkSmallFrameBytes
      case _ => false

    /**
     * v1.3（契约 2.14）下行重组槽：cap 与 loopback 消息 cap 取等（MaxWsMessageBytes）。
     * 只被 mailbox 单消费纤维喂入；随本 cycle 摘除整体回收（无独立计时器）。
     */
    val reasm = new PortalTunnelBridge.WsReasmBuffer(PortalTunnelBridge.MaxWsMessageBytes)

    val downPump =
      new java.util.concurrent.atomic.AtomicReference[Option[cats.effect.Fiber[IO, Throwable, Unit]]](None)

    val upPump =
      new java.util.concurrent.atomic.AtomicReference[Option[cats.effect.Fiber[IO, Throwable, Unit]]](None)
    private val activated = new java.util.concurrent.atomic.AtomicBoolean(false)
    val relayClosed = new java.util.concurrent.atomic.AtomicBoolean(false)

    /** #949 面一：同因「inbox full」限频报警器（每周期一个；本地 listener 单生产者）。 */
    val alarm = new UplinkFullAlarm(requestId)

    /** Filled once the loopback connect completes (before pumps start). */
    @volatile var local: WebSocket = null

    /**
     * Queue the open result at the head of the uplink **control** lane (before
     * activation). 阶段 1 起控制件走独立队列：`ws_open_result` 与数据件不再共用
     * 一条 FIFO，数据积压不再推迟 open 应答（修前它排在数据之后只是因为同在
     * 一条队列）。控制队列此刻为空 ⇒ 入队即队头，顺序语义与修前一致。
     */
    def queueOpenResult(accepted: Boolean, status: Int): Unit =
      offerControl(WsCycle.UplinkItem.OpenResult(accepted, status))
      uplinkSignal.release()

    /** Start delivering local frames (after the open result is queued). */
    def activate(): Unit =
      if activated.compareAndSet(false, true) then
        val w = local
        if w != null then w.request(1)

    // ── #949：uplink 件的死信投影（帧原文 / 族名 / 字节读数） ──

    def itemFrame(item: WsCycle.UplinkItem): PortalWireCodec.PortalFrame = item match
      case WsCycle.UplinkItem.OpenResult(accepted, status) =>
        PortalWireCodec.WsOpenResult(requestId, accepted, status)
      case WsCycle.UplinkItem.Frame(f) => f
      case WsCycle.UplinkItem.Sharded(kind, data) =>
        // v1.3 死信投影 = v1 整帧形：死信补投是「周期已死后的一次性尽力而为」
        // （周期已不在注册表 ⇒ 收端不可能有同周期 v2 分片流在飞 ⇒ 无两族混流
        // 风险）；投影到 v1 面让死信件与既有格式同形（replay 只认 frameText）。
        PortalWireCodec.WsFrame(requestId, kind, data, fin = true)
      case WsCycle.UplinkItem.RelayClose(code, reason) => PortalWireCodec.WsClose(requestId, code, reason)
      case WsCycle.UplinkItem.Stop => PortalWireCodec.WsClose(requestId, 1000, "")

    def itemKind(item: WsCycle.UplinkItem): String = item match
      case _: WsCycle.UplinkItem.OpenResult => "open_result"
      case _: WsCycle.UplinkItem.Frame => "ws_frame"
      case _: WsCycle.UplinkItem.Sharded => "ws_data_frame"
      case _: WsCycle.UplinkItem.RelayClose => "relay_close"
      case WsCycle.UplinkItem.Stop => "stop"

    def itemBytes(item: WsCycle.UplinkItem): Long = item match
      case WsCycle.UplinkItem.Frame(f) => f.data.length.toLong
      case WsCycle.UplinkItem.Sharded(_, data) => data.length.toLong
      case _ => 0L

    /** 同周期同内容等价判定（D 面 2026-12-16 去重/合并；与死信区内容键同语义）。 */
    private def sameUplinkContent(a: WsCycle.UplinkItem, b: WsCycle.UplinkItem): Boolean =
      (a, b) match
        case (WsCycle.UplinkItem.Frame(f), WsCycle.UplinkItem.Frame(g)) =>
          f.requestId == g.requestId && f.kind == g.kind && f.fin == g.fin &&
          java.util.Arrays.equals(f.data, g.data)
        case (WsCycle.UplinkItem.Sharded(k1, d1), WsCycle.UplinkItem.Sharded(k2, d2)) =>
          k1 == k2 && java.util.Arrays.equals(d1, d2)
        case _ => false

    /** 数据上行队列队尾是否已有与 `item` 同内容的待发件（连续同帧重投判定）。 */
    def tailEquivalentUplink(item: WsCycle.UplinkItem): Boolean =
      // LinkedBlockingQueue 无 O(1) 队尾读：仅在满队列路径调用，弱一致遍历到末件。
      val it = uplink.iterator()
      var last: WsCycle.UplinkItem = null
      while it.hasNext do last = it.next()
      last != null && sameUplinkContent(last, item)

    // ── #5848 批 4（2026-12-22）：增量丢旧留新 / 队尾合并（listener 单生产者线程） ──

    /** 数据件的 raw 载荷（控制件 = None）。 */
    private[neblink] def itemPayload(item: WsCycle.UplinkItem): Option[Array[Byte]] = item match
      case WsCycle.UplinkItem.Frame(f) => Some(f.data)
      case WsCycle.UplinkItem.Sharded(_, data) => Some(data)
      case _ => None

    /**
     * 队尾同流增量合并（#5848 批 4）：`item` 是小增量帧、数据队列**队尾**是同流键
     * 的增量帧、且两帧除 `delta` 外同形（[[WsCycle.mergeDeltaFrames]] 判定）⇒ 摘除
     * 队尾并返回拼接后的替身件（调用方把替身件沿正常路径入队）。任一条件不满足 =
     * None（零改动）。仅本地 listener 单生产者线程调用（与 `tailEquivalentUplink`
     * 同线程纪律）；替身件继承队尾的包装（Frame/Sharded）与 kind。
     */
    private[neblink] def mergeTailDeltaFrame(item: WsCycle.UplinkItem): Option[WsCycle.UplinkItem] =
      val data = itemPayload(item).orNull
      if data == null then None
      else
        val key = WsCycle.deltaStreamKeyOf(data).orNull
        if key == null then None
        else
          val it = uplink.iterator()
          var last: WsCycle.UplinkItem = null
          while it.hasNext do last = it.next()
          val tailData = if last == null then null else itemPayload(last).orNull
          if tailData == null || WsCycle.deltaStreamKeyOf(tailData) != Some(key) then None
          else
            WsCycle.mergeDeltaFrames(tailData, data).flatMap { merged =>
              val replacement = last match
                case WsCycle.UplinkItem.Frame(f) => Some(WsCycle.UplinkItem.Frame(f.copy(data = merged)))
                case WsCycle.UplinkItem.Sharded(kind, _) => Some(WsCycle.UplinkItem.Sharded(kind, merged))
                case _ => None
              replacement.filter(_ => uplink.removeIf((y: WsCycle.UplinkItem) => y eq last))
            }

    /**
     * 丢旧留新（#5848 批 4）：摘除数据队列中**同流键**的陈旧增量（新件在途，旧的
     * 只会制造乱序内容）。返回摘除件数。仅本地 listener 单生产者线程调用；
     * O(队列深度) ≤ 64，只在队列 >50% 的调用点触发。
     */
    private[neblink] def dropQueuedDeltaFrames(key: String): Int =
      val victims = new java.util.ArrayList[WsCycle.UplinkItem]()
      val it = uplink.iterator()
      while it.hasNext do
        val y = it.next()
        if itemPayload(y).exists(d => WsCycle.deltaStreamKeyOf(d).contains(key)) then victims.add(y)
        ()
      if victims.isEmpty then 0
      else
        val identity = java.util.Collections.newSetFromMap(
          new java.util.IdentityHashMap[WsCycle.UplinkItem, java.lang.Boolean]()
        )
        identity.addAll(victims)
        if uplink.removeIf((y: WsCycle.UplinkItem) => identity.contains(y)) then victims.size() else 0
  end WsCycle

  object WsCycle:
    sealed trait DownlinkItem

    object DownlinkItem:
      final case class Frame(frame: PortalWireCodec.WsFrame) extends DownlinkItem

      /** Server-initiated ws_close: drain pending frames, then close the local WS. */
      final case class LocalClose(code: Int, reason: String) extends DownlinkItem

      /** The local endpoint is gone; the downlink pump exits. */
      case object LocalGone extends DownlinkItem

    sealed trait UplinkItem

    object UplinkItem:
      /** Head item: the ws_open_result precedes any local frame by construction. */
      final case class OpenResult(accepted: Boolean, status: Int) extends UplinkItem
      final case class Frame(frame: PortalWireCodec.WsFrame) extends UplinkItem

      /**
       * v1.3（契约 2.14/2.15）：一条**完整**本地消息，portal-v2 周期专用。
       * inbox 记账保持**消息**粒度（设计 §7：分片使每消息帧数 ×N，但 cycle
       * inbox 与重组槽按消息数记账）；切片在 uplink pump 的发送位上逐片进行。
       */
      final case class Sharded(kind: String, data: Array[Byte]) extends UplinkItem

      /** Tail item: propagate the close up to the relay, then the pump exits. */
      final case class RelayClose(code: Int, reason: String) extends UplinkItem

      /** Silent stop: relay already closed the cycle, so exit upPump without echoing ws_close. */
      case object Stop extends UplinkItem

    /**
     * 阶段 1 分类单点（2026-12-05）：控制件 = 周期控制面（`ws_open_result` /
     * `relay_close`）。分类只影响**本机排队**（走哪条队列、是否参与数据容量
     * 等待），线面零变化。隧道级控制帧（ping/pong/ack/bind_confirm）不走这两条
     * 队列——它们由 `RelayPongWriter` + `RelayFrameSender.sendControl` 直接占发送
     * 位（2026-10/12 两批既有能力）。
     */
    def isControlItem(item: WsCycle.UplinkItem): Boolean = item match
      case _: WsCycle.UplinkItem.OpenResult => true
      case _: WsCycle.UplinkItem.RelayClose => true
      case WsCycle.UplinkItem.Stop => true
      case _ => false

    // ── #5848 批 4（2026-12-22）：流式增量的流键与合并单点（纯函数，spec 直测） ──

    /**
     * 小帧 JSON 解析（≤ [[PortalTunnelBridge.UplinkSmallFrameBytes]] 的调用方门在
     * 外面）；解析失败 / 异常 = None（非增量帧，静默回退）。
     */
    private def parseSmallJson(bytes: Array[Byte]): Option[Json] =
      try parse(new String(bytes, UTF_8)).toOption
      catch case _: Throwable => None

    /**
     * 流键判定（[[deltaStreamKeyOf]] 的 JSON 面）：`agentThinking` → `agentId`、
     * `thinkingDelta` → `sessionId`；其余 = None。
     */
    private def deltaKeyOfJson(json: Json): Option[String] =
      val c = json.hcursor
      c.downField("type").as[String].toOption match
        case Some("agentThinking") =>
          c.downField("agentId").as[String].toOption.filter(_.nonEmpty).map("agentThinking:" + _)
        case Some("thinkingDelta") =>
          c.downField("sessionId").as[String].toOption.filter(_.nonEmpty).map("thinkingDelta:" + _)
        case _ => None

    /**
     * 增量流键单点（#5848 批 4）：`agentThinking` → `agentId`、`thinkingDelta` →
     * `sessionId`（两类帧都是「同流最新值钱、陈旧增量可丢」的流式推进件，子代理
     * 流式管线的形状见 `AgentStreamPipelines`）；空载荷 / 超小件阈值 / 解析失败 /
     * 键缺失 = None（非增量帧，走正常入队路径）。
     */
    private[neblink] def deltaStreamKeyOf(bytes: Array[Byte]): Option[String] =
      if bytes == null || bytes.length == 0 || bytes.length > PortalTunnelBridge.UplinkSmallFrameBytes then None
      else parseSmallJson(bytes).flatMap(deltaKeyOfJson)

    /**
     * 连续同流增量合并单点（#5848 批 4）：两帧 **除 `delta` 字段外逐字段相等**且
     * delta 均为字符串 ⇒ Some(拼接 delta 后的新帧字节)。对端渲染按序追加 delta
     * 文本 ⇒ 一帧 "ab" 与两帧 "a"+"b" 等价，合并零语义损失；任何结构差异（不同
     * thinking 块 / 不同 agent / 字段集不同 / delta 非字符串）⇒ None（保守不合并，
     * 走正常入队）。
     */
    private[neblink] def mergeDeltaFrames(older: Array[Byte], newer: Array[Byte]): Option[Array[Byte]] =
      for
        a <- parseSmallJson(older)
        b <- parseSmallJson(newer)
        keyA = deltaKeyOfJson(a)
        _ <- Option.when(keyA.isDefined && keyA == deltaKeyOfJson(b))(())
        aFields = a.asObject.map(_.toMap).getOrElse(Map.empty[String, Json])
        bFields = b.asObject.map(_.toMap).getOrElse(Map.empty[String, Json])
        _ <- Option.when(
          aFields.keySet == bFields.keySet &&
            aFields.filterNot((k, _) => k == "delta") == bFields.filterNot((k, _) => k == "delta")
        )(())
        aDelta <- a.hcursor.downField("delta").as[String].toOption
        bDelta <- b.hcursor.downField("delta").as[String].toOption
        merged <- b.asObject.map(_.add("delta", Json.fromString(aDelta + bDelta)))
      yield Json.fromJsonObject(merged).noSpaces.getBytes(UTF_8)
  end WsCycle

  private[neblink] def truncateUtf8(s: String, maxBytes: Int): String =
    if s.isEmpty || maxBytes <= 0 then ""
    else if s.getBytes(UTF_8).length <= maxBytes then s
    else
      val encoder = UTF_8.newEncoder()
      val buf = java.nio.ByteBuffer.allocate(maxBytes)
      val cb = java.nio.CharBuffer.wrap(s)
      encoder.encode(cb, buf, true)
      encoder.flush(buf)
      new String(buf.array(), 0, buf.position(), UTF_8)

  /**
   * v1.3 上行改道单点（设计 §5.1）：portal-v2 ⇒ **先整消息压缩判定、后按 raw
   * 字节切片**（契约 2.14「whole-message transform first, byte-slicing
   * second」）：raw 超过 [[WsCompressMinBytes]] 且 gzip 流**严格更小** ⇒
   * enc=gzip（切片作用于 gzip 流，分片边界与编码边界无关）；小帧 / 不可压
   * （gzip ≥ raw）⇒ enc=none 原字节。帧文本序 seq 0..n-1、末片 more=false；
   * 空消息 = 单条空终结帧。非 v2 ⇒ 单条 v1 `ws_frame`（fin=true），字节级原路
   * （回落面 golden；ws_frame 族零压缩——契约 2.14「enc transform exists ONLY
   * inside this frame family」）。纯函数、spec 直测。
   *
   * P1-4（2026-12-16 跨仓裁定）：seq 方言 = **per-message reset**——每条逻辑消息
   * 从 seq=0 重新编号（本函数 Vector.tabulate(n) 即该方言，与设备侧一致）；接收侧
   * [[WsReasmBuffer]] 同时兼容旧 cycle-单调 方言。契约 2.14 文本已同步更新。
   */
  private[neblink] def encodeWsUplink(
    portalV2: Boolean,
    requestId: String,
    kind: String,
    bytes: Array[Byte],
    /**
     * 切片尺寸（阶段 3，2026-12-05）：缺省 = 既有 44 KiB 常量 ⇒ 现有调用点与
     * spec 逐字不变。灰度打开时由 [[observeShardSize]] 给出自适应值
     * （[8 KiB, 60 KiB]，见 [[WsShardAdaptive]]）；契约 2.14：任意正切片尺寸均合规，
     * 尺寸是实现常量非契约值。
     */
    shardBytes: Int = WsShardBytes
  ): Vector[String] =
    val shardCap = math.max(1, shardBytes)
    if !portalV2 then Vector(PortalWireCodec.encode(PortalWireCodec.WsFrame(requestId, kind, bytes, fin = true)))
    else
      val (enc, payload) =
        if bytes.length > WsCompressMinBytes then
          val gz = gzipBytes(bytes)
          if gz.length < bytes.length then ("gzip", gz) else ("none", bytes) // worth 门：不划算不压
        else ("none", bytes) // 小帧不压（阈值 = 设计稿 §2/§3.2 收益量级口径）
      val n = math.max(1, (payload.length + shardCap - 1) / shardCap)
      Vector.tabulate(n) { i =>
        val from = i * shardCap
        val to = math.min(from + shardCap, payload.length)
        PortalWireCodec.encode(
          PortalWireCodec.WsDataFrame(
            requestId,
            i,
            more = i < n - 1,
            kind,
            enc,
            java.util.Arrays.copyOfRange(payload, from, to)
          )
        )
      }

  /**
   * v1.3（契约 2.14）整消息 gzip（RFC 1952）：JDK GZIPOutputStream，零新依赖；
   * JDK 默认压缩级别（级别为实现常量非契约值）。仅在 [[encodeWsUplink]] 的
   * worth 判定处、单 pump fiber 内每消息调用一次（无共享可变状态）。
   */
  private[neblink] def gzipBytes(bytes: Array[Byte]): Array[Byte] =
    val out = new java.io.ByteArrayOutputStream(math.max(64, bytes.length / 4))
    val gz = new java.util.zip.GZIPOutputStream(out)
    gz.write(bytes)
    gz.close()
    out.toByteArray

  /**
   * v1.3（契约 2.14）gzip 解码：**只在重组完成处一次**（绝不逐帧解压）。任何
   * IOException（非 gzip 魔数 / deflate 损坏 / CRC 尾码错 / 流截断）⇒ Left =
   * 契约违规（调用方丢整个 cycle——fail-closed，绝不半投递）；解压输出超
   * maxBytes ⇒ Left（gzip 炸弹防线：wire 字节受重组 cap 钳制而解压字节不受，
   * 两面必须同钳——cap 与 loopback 消息 cap 取等，#955 配对）。
   */
  private[neblink] def gunzipBytes(bytes: Array[Byte], maxBytes: Int): Either[String, Array[Byte]] =
    try
      val in = new java.util.zip.GZIPInputStream(new java.io.ByteArrayInputStream(bytes))
      val out = new java.io.ByteArrayOutputStream(math.max(64, bytes.length * 2))
      val buf = new Array[Byte](16 * 1024)
      var total = 0L
      var over = false
      var eof = false
      while !eof && !over do
        val n = in.read(buf)
        if n < 0 then eof = true
        else
          total += n
          if total > maxBytes.toLong then over = true else out.write(buf, 0, n)
      in.close()
      if over then Left(s"gzip decompressed over cap (max=$maxBytes, wire=${bytes.length})")
      else Right(out.toByteArray)
    catch case e: java.io.IOException => Left(s"$GzipDecodeFailureMark (${e.getClass.getSimpleName})")

  /**
   * 解压失败的原因字面锚（压缩降流量方案 B 批）：[[gunzipBytes]] 的 decode-failure
   * 面唯一前缀，类内毒丸判定按它分判「毒丸 vs 普通丢环」——同文件单点常量，改字
   * 面必同步两处。
   */
  private[neblink] val GzipDecodeFailureMark = "gzip decode failed"

  /**
   * v1.3（契约 2.14）下行重组槽：一 cycle 一个（`WsCycle.reasm`），mailbox 单
   * 消费纤维喂入（零锁）。纪律：
   *   - seq 期望值**全周期单调**（契约 2.14：每方向每 requestId 严格 +1，
   *     more=false 是消息边界而非 seq 重置点——body_frame 2.5 同口径读到整周期）；
   *   - enc/kind 首片钉定，同消息后续帧不一致 = violation（契约 2.14 流级纪律）；
   *   - 累计字节 cap = [[MaxWsMessageBytes]]（与 loopback 消息 cap **取等**——
   *     #955 配对关系：一消息两 cap 夹逼会造成「relay 收齐了、引擎组装不下」的
   *     不对称丢环）；
   *   - 完成时交出 (kind, bytes) 并只重置字节/钉定面（seq 面保持到周期终）；
   *     enc=gzip 消息在该处**一次**解压（[[gunzipBytes]]，B2 起替换 B0 的
   *     fail-closed 占位）；坏流 / 解压超 cap ⇒ Left = violation 丢环。
   * 生命周期：随 WsCycle 消亡（teardown / dropWsCycle 摘除即整体回收）——
   * 设计 §4.4「无新增计时器」：终结帧缺席归 cycle 撕除面，不设半消息超时回收。
   */
  private[neblink] final class WsReasmBuffer(val maxBytes: Int):
    private var expectedSeq: Int = 0

    /**
     * P1-4（2026-12-16 跨仓裁定）：seq 方言双读兼容。
     *   - 规范方言 = **per-message reset**：每条消息 seq 从 0 重新编号（与设备侧
     *     `encodeWsUplink` / `encodeWsUplink` 产物一致）；消息完成（more=false）后
     *     expectedSeq 归零。
     *   - 旧方言 = **cycle 单调**：seq 全周期严格 +1、消息边界不重置。
     * 自动判别：先按 cycle 单调读；在消息边界看到 `seq==0 && expectedSeq>0` ⇒ 切
     * per-message reset（此后每条消息完成都重置 expectedSeq=0）。旧方言（seq 持续
     * 递增）逐字兼容；混合流两方言均可按序收下。
     */
    private var perMessageReset: Boolean = false
    private var inMessage: Boolean = false
    private var pinnedEnc: String = null
    private var pinnedKind: String = null
    private val out: java.io.ByteArrayOutputStream = new java.io.ByteArrayOutputStream()

    /** 当前方言读数（仅观测/测试面）："per-message" / "cycle-monotonic" / "undecided"。 */
    private[neblink] def dialect: String =
      if perMessageReset then "per-message" else if expectedSeq > 0 then "cycle-monotonic" else "undecided"

    /**
     * 喂入一片：None = 已缓冲；Some((kind, bytes)) = 消息完成；Left = violation
     * （调用方丢整个 cycle）。
     */
    def feed(frame: PortalWireCodec.WsDataFrame): Either[String, Option[(String, Array[Byte])]] =
      val atBoundary = !inMessage
      val seqResetSwitch = atBoundary && expectedSeq > 0 && frame.seq == 0
      if seqResetSwitch then
        perMessageReset = true
        expectedSeq = 0
      if frame.seq != expectedSeq then Left(s"seq out of order (expected=$expectedSeq got=${frame.seq})")
      else if pinnedEnc != null && frame.enc != pinnedEnc then
        Left(s"enc mismatch within one message (pinned=$pinnedEnc got=${frame.enc})")
      else if pinnedKind != null && frame.kind != pinnedKind then
        Left(s"kind mismatch within one message (pinned=$pinnedKind got=${frame.kind})")
      else if out.size().toLong + frame.data.length.toLong > maxBytes.toLong then
        Left(s"reassembly over cap (max=$maxBytes, accumulated=${out.size()} at seq=${frame.seq})")
      else
        if pinnedEnc == null then
          pinnedEnc = frame.enc
          pinnedKind = frame.kind
        out.write(frame.data)
        expectedSeq += 1
        inMessage = frame.more
        if frame.more then Right(None)
        else
          val enc = pinnedEnc
          val kind = pinnedKind
          val bytes = out.toByteArray
          out.reset()
          pinnedEnc = null
          pinnedKind = null
          if perMessageReset then expectedSeq = 0 // per-message reset：下一消息从 0 重新编号
          if enc != "gzip" then Right(Some((kind, bytes)))
          else
            // v1.3 压缩批（B2）：只在重组完成处一次解压（契约 2.14），替换 B0
            // 的 fail-closed 占位。坏流 / 解压超 cap ⇒ Left（violation，调用方
            // 丢整个 cycle）——沿袭 fail-closed 纪律：损坏字节绝不投本地 face，
            // 不静默吞、不挖洞续流。
            gunzipBytes(bytes, maxBytes) match
              case Right(uncompressed) => Right(Some((kind, uncompressed)))
              case Left(reason) => Left(reason)
        end if
  end WsReasmBuffer

end PortalTunnelBridge

/**
 * ONE connection's portal face (staging fix, deterministic repro: after a
 * relay reconnect the tunnel-level mutable bridge field could hold a bridge
 * whose mailbox consumer was dead or not yet started — frames were offered
 * into it and vanished silently, and every answer went out through a stale
 * sender holding the closed socket: `java.io.IOException: Output closed`).
 *
 * This holder replaces the shared tunnel field:
 *  - the LISTENER carries its own connection's holder, so dispatch can never
 *    cross connections (a new session's frames reach the new bridge/sender
 *    by construction; the old connection's frames die with the old bridge);
 *  - the mailbox consumer's lifecycle does NOT hang off the connectOnce
 *    chain tail (which stalls across reconnect rounds when the chain runs as
 *    a dispatcher task — the repro showed the consumer starting seconds late
 *    on the first connection and never on the second). [[armLifecycle]]
 *    drives start + teardown through the dispatcher instead, the same
 *    mechanism every other listener-spawned effect already uses.
 */
private[neblink] final class PortalConnection(dispatcher: Dispatcher[IO]):

  private val logger = NebflowLogger.forName("stand.neblink.relay")

  private val bridgeRef = new java.util.concurrent.atomic.AtomicReference[Option[PortalTunnelBridge]](None)

  private val consumer =
    new java.util.concurrent.atomic.AtomicReference[Option[cats.effect.Fiber[IO, Throwable, Unit]]](None)

  /** Bind this connection's bridge (connectOnce setup, right after the upgrade). */
  def bind(bridge: PortalTunnelBridge): Unit = bridgeRef.set(Some(bridge))

  def hasBridge: Boolean = bridgeRef.get.isDefined

  /** Route one decoded frame into THIS connection's bridge (buffered until the consumer starts). */
  def dispatch(frame: PortalWireCodec.PortalFrame): Unit =
    bridgeRef.get.foreach(_.enqueueFrame(frame))

  /**
   * Self-driven lifecycle (called once from the connectOnce setup, on the
   * socket thread): start the mailbox consumer, then — when the connection's
   * `closed` latch completes — tear the bridge down and cancel the consumer.
   * Frames offered before the consumer starts are buffered by the unbounded
   * mailbox and processed as soon as it runs.
   */
  def armLifecycle(closed: cats.effect.Deferred[IO, Unit], readyToReplay: IO[Unit] = IO.unit): Unit =
    bridgeRef.get.foreach { bridge =>
      dispatcher.unsafeRunAndForget(
        for
          f <- bridge.run.start
          _ <- IO(consumer.set(Some(f)))
          // 台账 #949 + 2026-12-02 防自激：重连后先等首个 ping/pong 往返成功（readyToReplay），
          // 再按配额分批节流重放；断连时立即取消重放纤维并执行 teardown。
          replayFib <- (readyToReplay *> bridge.replayDeadLetters).start
          _ <- closed.get
          _ <- replayFib.cancel
          _ <- bridge.teardown()
          _ <- IO(consumer.getAndSet(None)).flatMap(_.fold(IO.unit)(_.cancel).void)
        yield ()
      )
    }

  /**
   * pong-reliability 批（2026-10-22「大传输触发重连」诊断修复批）：**隧道活性
   * pong 的可靠上行口**。
   * 2026-12-02：改走 [[RelayFrameSender.sendControl]] 独占最高优先级车道，
   * 任何业务帧（含 ≤64 KiB 的 ws_frame 与死信重放）都不得排在它前面。
   * 假死座位批 2026-12-03 ④：再改走 [[RelayPongWriter]] 专用优先线程——旧路径
   * 的 dispatch 要过被高负载拖慢的 io/compute 队列，pong 在起跑前就已迟到；
   * 现由调用者（JDK listener 线程，本就在 CE 之外）直接提交给专用守护线程，
   * 线程内走 [[RelayFrameSender.sendControlBlocking]]（同一锁、同一让位纪律）。
   */
  def sendControlText(text: String, ws: java.net.http.WebSocket): Unit =
    bridgeRef.get match
      case Some(bridge) =>
        RelayPongWriter.submit(ws, text, bridge.controlSender, label = "pong")
      case None =>
        // 桥未绑（upgrade 与首帧的竞态窗，此窗内不可能有 bulk 在飞）：修前裸发
        // 语义兜底——同步异常吞掉，与既有 case "ping" 面逐字同形。
        try
          ws.sendText(text, true); ()
        catch case _: Exception => ()

end PortalConnection
