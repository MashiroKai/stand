package nebflow.core.tools

import cats.effect.IO
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import munit.CatsEffectSuite
import nebflow.actor.{ActorPath, ActorRef, AgentCommand, AgentDef, MainBotIdentity}
import nebflow.core.xfer.EgressWhitelist
import nebflow.neblink.misc.FileTransferAction
import nebflow.shared.{AttachContract, BashResilienceConfig, PeerInfo}

import java.nio.file.{Files, Path}
import java.security.MessageDigest
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger

import scala.concurrent.duration.*

/** DeviceFileTransfer 超时自动转后台端到端测试（本地回环夹具，不依赖真实远端设备）。 */
class DeviceFileTransferAutoBackgroundSpec extends CatsEffectSuite:

  override def munitIOTimeout: Duration = 60.seconds

  private var localRoot: Path = null
  private var peerRoot: Path = null
  private var ledgerFile: Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    localRoot = Files.createTempDirectory("xfer-autobg-local-")
    peerRoot = Files.createTempDirectory("xfer-autobg-peer-")
    ledgerFile = Files.createTempFile("xfer-autobg-ledger-", ".jsonl")
    Files.delete(ledgerFile)
    Seq(localRoot, peerRoot).foreach(_.toFile.deleteOnExit())
    EgressWhitelist.xferRootsOverride = Some(List(os.Path(localRoot), os.Path(peerRoot)))

  override def afterEach(context: munit.AfterEach): Unit =
    EgressWhitelist.xferRootsOverride = None

  private def localPath(rel: String): os.Path = os.Path(localRoot) / rel
  private def peerPath(rel: String): os.Path = os.Path(peerRoot) / rel

  private def writeBytes(p: os.Path, bytes: Array[Byte]): Unit =
    os.makeDir.all(p / os.up)
    os.write.over(p, bytes)

  private def payload(size: Int, seed: Int): Array[Byte] =
    Array.tabulate[Byte](size)(i => ((i * 31 + seed) % 251).toByte)

  private def shaOf(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  private def shaOfFile(p: os.Path): String = shaOf(os.read.bytes(p))

  private def peer: PeerInfo = PeerInfo("dev-peer-autobg", "PEERDEV", "linux", "10.0.0.9")

  private def recordingRef(sink: ConcurrentLinkedQueue[AgentCommand]): ActorRef[AgentCommand] =
    new ActorRef[AgentCommand]:
      val path: ActorPath = ActorPath("user", List("test-nebula"))
      def !(msg: AgentCommand): IO[Unit] = IO { sink.add(msg); () }
      def ?[R](makeMsg: ActorRef[R] => AgentCommand, t: Option[FiniteDuration]): IO[R] =
        IO.raiseError(new UnsupportedOperationException("ask not used in test"))

  private def rootCtx(
    budgetMs: Long,
    events: ConcurrentLinkedQueue[AgentCommand],
    wsFrames: ConcurrentLinkedQueue[Json] = new ConcurrentLinkedQueue[Json]()
  ): ToolContext =
    ToolContext(
      projectRoot = localRoot.toString,
      agentDef = Some(AgentDef(name = MainBotIdentity.Name, description = "", tools = Nil)),
      depth = 0,
      sessionId = Some("root-test-session"),
      rootSessionId = Some("root-test-session"),
      agentActorRef = Some(recordingRef(events)),
      wsSend = Some(j => IO { wsFrames.add(j); () }),
      bashConfig = BashResilienceConfig(foregroundWaitBudgetMs = budgetMs)
    )

  /** 限速/断线可控的本地回环传输桩（纯 IO，避免在计算池内调用 unsafeRunSync）。 */
  private final class SlowLoopbackTransport(
    val chunkDelay: FiniteDuration = 0.millis,
    var failAfterChunkIndex: Option[Int] = None
  ) extends DeviceXferService.XferTransport:

    val putCount = new AtomicInteger(0)
    val getCount = new AtomicInteger(0)

    private def runReceiver(params: JsonObject): IO[Either[String, Json]] =
      FileTransferAction.handle(params)

    def probe(p: PeerInfo, path: String, directOnly: Boolean): IO[Either[String, RemoteExecutor.XferDispatch]] =
      val params = JsonObject("direction" -> "probe".asJson, "path" -> path.asJson, "scope" -> "xfer".asJson)
      runReceiver(params).map(_.map(RemoteExecutor.XferDispatch("p2p", _)))

    def putChunk(
      p: PeerInfo,
      path: String,
      contentB64: String,
      chunkIndex: Int,
      totalBytes: Long,
      chunkSize: Int,
      chunkSha256: String,
      wholeSha256: String,
      transferId: String,
      onConflict: String,
      directOnly: Boolean,
      rateBytesPerSec: Long
    ): IO[Either[String, RemoteExecutor.XferDispatch]] =
      IO(putCount.incrementAndGet()) *> IO.sleep(chunkDelay) *> {
        if failAfterChunkIndex.exists(chunkIndex >= _) then IO.pure(Left("p2p: simulated connection drop (timed out)"))
        else
          val params = JsonObject(
            "direction" -> "put".asJson,
            "path" -> path.asJson,
            "content" -> contentB64.asJson,
            "chunkIndex" -> chunkIndex.asJson,
            "totalBytes" -> totalBytes.asJson,
            "chunkSize" -> chunkSize.asJson,
            "chunkSha256" -> chunkSha256.asJson,
            "wholeSha256" -> wholeSha256.asJson,
            "transferId" -> transferId.asJson,
            "onConflict" -> onConflict.asJson,
            "overwrite" -> true.asJson,
            "scope" -> "xfer".asJson
          )
          runReceiver(params).map(_.map(RemoteExecutor.XferDispatch("p2p", _)))
      }

    def getChunk(
      p: PeerInfo,
      path: String,
      chunkIndex: Int,
      chunkSize: Int,
      wantWholeSha256: Boolean,
      directOnly: Boolean,
      rateBytesPerSec: Long
    ): IO[Either[String, RemoteExecutor.XferDispatch]] =
      IO(getCount.incrementAndGet()) *> IO.sleep(chunkDelay) *> {
        if failAfterChunkIndex.exists(chunkIndex >= _) then IO.pure(Left("p2p: simulated connection drop (timed out)"))
        else
          val params = JsonObject(
            "direction" -> "get".asJson,
            "path" -> path.asJson,
            "chunkIndex" -> chunkIndex.asJson,
            "chunkSize" -> chunkSize.asJson,
            "wantWholeSha256" -> wantWholeSha256.asJson,
            "scope" -> "xfer".asJson
          )
          runReceiver(params).map(_.map(RemoteExecutor.XferDispatch("p2p", _)))
      }

  private def pollEvent(
    events: ConcurrentLinkedQueue[AgentCommand],
    jobId: String,
    deadline: FiniteDuration = 15.seconds
  ): IO[AgentCommand.ExternalEvent] =
    def loop: IO[AgentCommand.ExternalEvent] =
      IO {
        events.toArray.toList.collectFirst {
          case e: AgentCommand.ExternalEvent if e.metadata("taskId").flatMap(_.asString).contains(jobId) => e
        }
      }.flatMap {
        case Some(ev) => IO.pure(ev)
        case None => IO.sleep(40.millis) *> loop
      }
    loop.timeout(deadline)

  test(
    "push slow transfer exceeding foregroundWaitBudgetMs auto-backgrounds, returns progress receipt, and notifies on completion"
  ) {
    val data = payload(5 * AttachContract.ChunkSize, seed = 11)
    val src = localPath("slow-push.bin")
    val dst = peerPath("landed-push.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 200.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val wsFrames = new ConcurrentLinkedQueue[Json]()
    val ctx = rootCtx(budgetMs = 450L, events = events, wsFrames = wsFrames)

    for
      out <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst.toString.asJson
          ),
          ctx,
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      raw = out.fold(err => fail(s"expected background receipt, got error: ${err.message}"), identity)
      receiptJson = parse(raw).getOrElse(fail(s"receipt must be valid json: $raw"))
      hc = receiptJson.hcursor
      _ = assertEquals(hc.downField("status").as[String].toOption, Some("backgrounded"), s"raw=$raw")
      jobId = hc.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $raw"))
      tid = hc.downField("transferId").as[String].getOrElse(fail(s"missing transferId: $raw"))
      bytesTransferred = hc.downField("bytesTransferred").as[Long].getOrElse(-1L)
      totalBytes = hc.downField("totalBytes").as[Long].getOrElse(-1L)
      percent = hc.downField("percent").as[Double].getOrElse(-1.0)
      receiptText = hc.downField("receipt").as[String].getOrElse("")
      _ = assert(
        bytesTransferred > 0L && bytesTransferred < data.length.toLong,
        s"expected partial bytes, got $bytesTransferred"
      )
      _ = assertEquals(totalBytes, data.length.toLong)
      _ = assert(percent > 0.0 && percent < 100.0, s"expected partial percent, got $percent")
      _ = assert(receiptText.contains(s"[Background job started] Job ID: $jobId"))
      _ = assert(receiptText.contains(tid))
      _ = assert(hc.downField("query").as[String].getOrElse("").contains("status"))
      _ = assert(hc.downField("cancel").as[String].getOrElse("").contains("cancel"))
      ev <- pollEvent(events, jobId)
      _ = assertEquals(ev.source, "background-task")
      _ = assertEquals(ev.eventType, "completed")
      _ = assert(ev.payload.contains("[Background task completed]"))
      _ = assert(ev.payload.contains(tid))
      _ = assertEquals(os.exists(dst), true)
      _ = assertEquals(shaOfFile(dst), shaOf(data))
      wsStatuses = wsFrames.toArray.toList.map(
        _.asInstanceOf[Json].hcursor.downField("status").as[String].getOrElse("")
      )
      _ = assert(wsStatuses.contains("running"))
      _ = assert(wsStatuses.contains("completed"))
    yield ()
  }

  test("explicit timeout overrides configured foregroundWaitBudgetMs (both shorter and longer)") {
    val data = payload(3 * AttachContract.ChunkSize, seed = 22)
    val src = localPath("timeout-override.bin")
    val dst1 = peerPath("timeout-short.bin")
    val dst2 = peerPath("timeout-long.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 80.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()

    for
      shortRes <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst1.toString.asJson,
            "timeout" -> 100.asJson
          ),
          rootCtx(budgetMs = 5000L, events = events),
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      shortOut = shortRes.fold(e => fail(e.message), identity)
      shortJson = parse(shortOut).getOrElse(fail(s"invalid json: $shortOut"))
      _ = assertEquals(
        shortJson.hcursor.downField("status").as[String].toOption,
        Some("backgrounded"),
        s"shortOut=$shortOut"
      )
      jobId = shortJson.hcursor.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $shortOut"))
      _ <- pollEvent(events, jobId)
      longRes <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst2.toString.asJson,
            "timeout" -> 3000.asJson
          ),
          rootCtx(budgetMs = 50L, events = events),
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      longOut = longRes.fold(e => fail(e.message), identity)
      longJson = parse(longOut).getOrElse(fail("invalid json"))
      _ = assertEquals(longJson.hcursor.downField("summary").downField("completed").as[Int].toOption, Some(1))
      _ = assertEquals(os.exists(dst2), true)
    yield ()
  }

  test("pull slow transfer auto-backgrounds and notifies; status and cancel never auto-background") {
    val data = payload(4 * AttachContract.ChunkSize, seed = 33)
    val remoteSrc = peerPath("pull-src.bin")
    val localDst = localPath("pull-dst.bin")
    writeBytes(remoteSrc, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 110.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val ctx = rootCtx(budgetMs = 180L, events = events)

    for
      res <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "pull".asJson,
            "device" -> peer.deviceName.asJson,
            "remotePath" -> remoteSrc.toString.asJson,
            "targetPath" -> localDst.toString.asJson
          ),
          ctx,
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      out = res.fold(e => fail(e.message), identity)
      j = parse(out).getOrElse(fail("invalid json"))
      _ = assertEquals(j.hcursor.downField("op").as[String].toOption, Some("pull"))
      _ = assertEquals(j.hcursor.downField("status").as[String].toOption, Some("backgrounded"))
      jobId = j.hcursor.downField("jobId").as[String].getOrElse(fail("missing jobId"))
      tid = j.hcursor.downField("transferId").as[String].getOrElse(fail("missing transferId"))
      stRes <- DeviceFileTransferTool
        .callWith(
          JsonObject("op" -> "status".asJson, "transferId" -> tid.asJson, "timeout" -> 1.asJson),
          rootCtx(budgetMs = 1L, events = events),
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      statusOut = stRes.fold(e => fail(e.message), identity)
      sj = parse(statusOut).getOrElse(fail("invalid status json"))
      _ = assertNotEquals(sj.hcursor.downField("status").as[String].toOption, Some("backgrounded"))
      _ = assertEquals(sj.hcursor.downField("transferId").as[String].toOption, Some(tid))
      ev <- pollEvent(events, jobId)
      _ = assertEquals(ev.eventType, "completed")
      _ = assertEquals(shaOfFile(localDst), shaOf(data))
    yield ()
  }

  test("cancel stops a backgrounded transfer between chunks and emits terminal notification") {
    val data = payload(6 * AttachContract.ChunkSize, seed = 44)
    val src = localPath("cancel-src.bin")
    val dst = peerPath("cancel-dst.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 120.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val ctx = rootCtx(budgetMs = 180L, events = events)

    for
      res <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst.toString.asJson
          ),
          ctx,
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      out = res.fold(e => fail(e.message), identity)
      j = parse(out).getOrElse(fail(s"invalid json: $out"))
      jobId = j.hcursor.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $out"))
      tid = j.hcursor.downField("transferId").as[String].getOrElse(fail(s"missing transferId: $out"))
      cRes <- DeviceFileTransferTool
        .callWith(
          JsonObject("op" -> "cancel".asJson, "transferId" -> tid.asJson, "timeout" -> 1.asJson),
          rootCtx(budgetMs = 1L, events = events),
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      cancelOut = cRes.fold(e => fail(e.message), identity)
      cj = parse(cancelOut).getOrElse(fail("invalid cancel json"))
      _ = assertEquals(cj.hcursor.downField("cancelRequested").as[Boolean].toOption, Some(true))
      ev <- pollEvent(events, jobId)
      _ = assertEquals(ev.eventType, "failed")
      _ = assert(ev.payload.contains("cancelled"))
      _ = assertEquals(os.exists(dst), false)
      stRes <- DeviceFileTransferTool
        .callWith(JsonObject("op" -> "status".asJson, "transferId" -> tid.asJson), ctx, svc, Some(peer))
        .timeout(15.seconds)
      st = stRes.fold(e => fail(e.message), identity)
      _ = assertEquals(parse(st).toOption.flatMap(_.hcursor.downField("state").as[String].toOption), Some("cancelled"))
    yield ()
  }

  test("disconnect failure notifies agent and allows status lookup + resume by transferId across service instances") {
    val data = payload(4 * AttachContract.ChunkSize, seed = 55)
    val src = localPath("resume-src.bin")
    val dst = peerPath("resume-dst.bin")
    writeBytes(src, data)

    val transport1 = new SlowLoopbackTransport(chunkDelay = 120.millis, failAfterChunkIndex = Some(2))
    val svc1 = new DeviceXferService(transport1, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val ctx = rootCtx(budgetMs = 180L, events = events)

    for
      res <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst.toString.asJson
          ),
          ctx,
          svc1,
          Some(peer)
        )
        .timeout(15.seconds)
      out = res.fold(e => fail(e.message), identity)
      j = parse(out).getOrElse(fail(s"invalid json: $out"))
      _ = assertEquals(j.hcursor.downField("status").as[String].toOption, Some("backgrounded"), s"out=$out")
      jobId = j.hcursor.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $out"))
      tid = j.hcursor.downField("transferId").as[String].getOrElse(fail("missing transferId"))
      failEv <- pollEvent(events, jobId)
      _ = assertEquals(failEv.eventType, "failed")
      _ = assert(failEv.payload.contains("PEER_UNREACHABLE") || failEv.payload.contains("failed"))
      transport2 = new SlowLoopbackTransport(chunkDelay = 10.millis, failAfterChunkIndex = None)
      svc2 = new DeviceXferService(transport2, os.Path(ledgerFile))
      stRes <- DeviceFileTransferTool
        .callWith(JsonObject("op" -> "status".asJson, "transferId" -> tid.asJson), ctx, svc2, Some(peer))
        .timeout(15.seconds)
      statusOut = stRes.fold(e => fail(e.message), identity)
      sj = parse(statusOut).getOrElse(fail("invalid status json"))
      _ = assertEquals(sj.hcursor.downField("transferId").as[String].toOption, Some(tid))
      _ = assertEquals(sj.hcursor.downField("state").as[String].toOption, Some("failed"))
      // 速度/死线批 2026-12-20：缺省块长自适应后首件块 512 KiB（改前 4 MiB）——断言
      // 收窄为「失败时已确认字节如实 > 0」（本测试意图 = 部分字节诚实上报，不钉块长）。
      _ = assert(sj.hcursor.downField("bytesVerified").as[Long].getOrElse(0L) > 0L)
      resumeRes <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst.toString.asJson,
            "transferId" -> tid.asJson,
            "timeout" -> 10000.asJson
          ),
          ctx,
          svc2,
          Some(peer)
        )
        .timeout(15.seconds)
      resumeOut = resumeRes.fold(e => fail(e.message), identity)
      rj = parse(resumeOut).getOrElse(fail("invalid resume json"))
      _ = assertEquals(rj.hcursor.downField("summary").downField("completed").as[Int].toOption, Some(1))
      _ = assertEquals(shaOfFile(dst), shaOf(data))
    yield ()
  }

  // ---------- 提前转后台（2026-12-18：首块速率预估 / 低速率阈值 / 阈值可配置） ----------

  private def withProp[A](key: String, value: String)(io: IO[A]): IO[A] =
    IO {
      val prev = Option(System.getProperty(key))
      System.setProperty(key, value)
      prev
    }.bracket(prev => io)(prev =>
      IO {
        prev.fold(System.clearProperty(key))(v => System.setProperty(key, v))
        ()
      }
    )

  test("slow link auto-backgrounds early well before a long wait budget (rate below threshold)") {
    val data = payload(5 * AttachContract.ChunkSize, seed = 61)
    val src = localPath("early-rate-src.bin")
    val dst = peerPath("early-rate-dst.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 200.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val ctx = rootCtx(budgetMs = 60000L, events = events)

    withProp("nebflow.xfer.minRateBytesPerSec", "100000000") {
      for
        res <- DeviceFileTransferTool
          .callWith(
            JsonObject(
              "op" -> "push".asJson,
              "device" -> peer.deviceName.asJson,
              "paths" -> Json.arr(src.toString.asJson),
              "remotePath" -> dst.toString.asJson
            ),
            ctx,
            svc,
            Some(peer)
          )
          .timeout(15.seconds)
        out = res.fold(e => fail(e.message), identity)
        j = parse(out).getOrElse(fail(s"invalid json: $out"))
        hc = j.hcursor
        _ = assertEquals(hc.downField("status").as[String].toOption, Some("backgrounded"), s"out=$out")
        _ = assertEquals(hc.downField("backgroundReason").as[String].toOption, Some("rate_below_threshold"))
        waited = hc.downField("waitedMs").as[Long].getOrElse(-1L)
        _ = assert(
          waited >= 0L && waited < 5000L,
          s"expected early background well before the 60s budget, waitedMs=$waited"
        )
        _ = assert(hc.downField("measuredRateBytesPerSec").as[Long].toOption.exists(_ > 0L), s"out=$out")
        _ = assertEquals(hc.downField("foregroundWaitBudgetMs").as[Long].toOption, Some(60000L))
        _ = assertEquals(hc.downField("minRateBytesPerSec").as[Long].toOption, Some(100000000L))
        _ = assertEquals(hc.downField("totalBytes").as[Long].toOption, Some(data.length.toLong))
        _ = assert(hc.downField("bytesTransferred").as[Long].toOption.exists(b => b > 0L && b < data.length.toLong))
        jobId = hc.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $out"))
        tid = hc.downField("transferId").as[String].getOrElse(fail(s"missing transferId: $out"))
        receiptText = hc.downField("receipt").as[String].getOrElse("")
        _ = assert(receiptText.contains(s"[Background job started] Job ID: $jobId"))
        _ = assert(receiptText.contains("threshold"), s"receipt must explain the rate reason: $receiptText")
        _ = assert(hc.downField("query").as[String].getOrElse("").contains("status"))
        _ = assert(hc.downField("cancel").as[String].getOrElse("").contains("cancel"))
        ev <- pollEvent(events, jobId)
        _ = assertEquals(ev.eventType, "completed")
        _ = assert(ev.payload.contains(tid))
        _ = assertEquals(shaOfFile(dst), shaOf(data))
      yield ()
    }
  }

  test("fast link (small/fast transfer) stays in the foreground and completes within budget") {
    val data = payload(5 * AttachContract.ChunkSize, seed = 62)
    val src = localPath("early-fast-src.bin")
    val dst = peerPath("early-fast-dst.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 60.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val ctx = rootCtx(budgetMs = 5000L, events = events)

    for
      res <- DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dst.toString.asJson
          ),
          ctx,
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
      out = res.fold(e => fail(e.message), identity)
      j = parse(out).getOrElse(fail(s"invalid json: $out"))
      _ = assertNotEquals(
        j.hcursor.downField("status").as[String].toOption,
        Some("backgrounded"),
        s"fast transfer must stay foreground, out=$out"
      )
      _ = assertEquals(j.hcursor.downField("summary").downField("completed").as[Int].toOption, Some(1))
      _ = assertEquals(shaOfFile(dst), shaOf(data))
    yield ()
  }

  test(
    "estimated remaining time over the wait budget triggers early background (reason=estimated_remaining_exceeds_budget)"
  ) {
    val data = payload(5 * AttachContract.ChunkSize, seed = 63)
    val src = localPath("early-estimate-src.bin")
    val dst = peerPath("early-estimate-dst.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 400.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()
    val ctx = rootCtx(budgetMs = 1500L, events = events)

    // Disable the rate rule so only the remaining-time estimate decides.
    withProp("nebflow.xfer.minRateBytesPerSec", "1") {
      for
        res <- DeviceFileTransferTool
          .callWith(
            JsonObject(
              "op" -> "push".asJson,
              "device" -> peer.deviceName.asJson,
              "paths" -> Json.arr(src.toString.asJson),
              "remotePath" -> dst.toString.asJson
            ),
            ctx,
            svc,
            Some(peer)
          )
          .timeout(15.seconds)
        out = res.fold(e => fail(e.message), identity)
        j = parse(out).getOrElse(fail(s"invalid json: $out"))
        hc = j.hcursor
        _ = assertEquals(hc.downField("status").as[String].toOption, Some("backgrounded"), s"out=$out")
        _ = assertEquals(
          hc.downField("backgroundReason").as[String].toOption,
          Some("estimated_remaining_exceeds_budget")
        )
        waited = hc.downField("waitedMs").as[Long].getOrElse(-1L)
        _ = assert(waited < 1200L, s"expected early decision before the 1500ms budget, waitedMs=$waited")
        est = hc.downField("estimatedRemainingMs").as[Long].getOrElse(-1L)
        _ = assert(est > 1500L, s"expected estimate beyond the budget, got $est")
        _ = assert(hc.downField("measuredRateBytesPerSec").as[Long].toOption.exists(_ > 0L), s"out=$out")
        jobId = hc.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $out"))
        receiptText = hc.downField("receipt").as[String].getOrElse("")
        _ = assert(receiptText.contains("exceeds the foreground wait budget"), s"receipt=$receiptText")
        // 速度/死线批 2026-12-20：缺省块长自适应后首件 512 KiB（20 MiB = 40 块 × 400ms ≈ 16s），
        // 完成通知晚于旧 4 MiB 定块形态——通知等待死线放宽到 45s（早转后台判定断言不变）。
        ev <- pollEvent(events, jobId, deadline = 45.seconds)
        _ = assertEquals(ev.eventType, "completed")
        _ = assertEquals(shaOfFile(dst), shaOf(data))
      yield ()
    }
  }

  test("budget boundary and rate-threshold boundary in earlyBackgroundDecision (pure)") {
    IO {
      // remaining 600,000 B at 1,000 B/s => estimate 600,000 ms
      val atBoundary =
        DeviceFileTransferTool.earlyBackgroundDecision(400_000L, 1_000_000L, 1000.0, 600_000L, 1000L)
      assertEquals(atBoundary, None, "estimate == budget (and rate == threshold) stays foreground")
      val overBoundary =
        DeviceFileTransferTool.earlyBackgroundDecision(400_000L, 1_000_000L, 1000.0, 599_999L, 1000L)
      assertEquals(overBoundary.map(_.reason), Some("estimated_remaining_exceeds_budget"))
      assertEquals(overBoundary.flatMap(_.estimatedRemainingMs), Some(600_000L))
      val belowRate =
        DeviceFileTransferTool.earlyBackgroundDecision(400_000L, 1_000_000L, 999.0, 600_000L, 1000L)
      assertEquals(belowRate.map(_.reason), Some("rate_below_threshold"))
      val nothingLeft =
        DeviceFileTransferTool.earlyBackgroundDecision(1_000_000L, 1_000_000L, 0.0, 1000L, 1000L)
      assertEquals(nothingLeft, None, "no remaining bytes never backgrounds")
      val zeroRate =
        DeviceFileTransferTool.earlyBackgroundDecision(0L, 1_000_000L, 0.0, 1000L, 1L)
      assertEquals(zeroRate.map(_.reason), Some("rate_below_threshold"))
    }
  }

  test("thresholds are configurable: rate threshold flip, and firstDecisionWait window") {
    val data = payload(5 * AttachContract.ChunkSize, seed = 64)
    val src = localPath("early-config-src.bin")
    val dstForeground = peerPath("early-config-fg.bin")
    writeBytes(src, data)

    val transport = new SlowLoopbackTransport(chunkDelay = 200.millis)
    val svc = new DeviceXferService(transport, os.Path(ledgerFile))
    val events = new ConcurrentLinkedQueue[AgentCommand]()

    // (a) minRateBytesPerSec = 0 disables the rate rule -> same link stays foreground within 60s.
    val fgIo = withProp("nebflow.xfer.minRateBytesPerSec", "0") {
      DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> dstForeground.toString.asJson
          ),
          rootCtx(budgetMs = 60000L, events = events),
          svc,
          Some(peer)
        )
        .timeout(20.seconds)
        .map { res =>
          val out = res.fold(e => fail(e.message), identity)
          val j = parse(out).getOrElse(fail(s"invalid json: $out"))
          assertNotEquals(j.hcursor.downField("status").as[String].toOption, Some("backgrounded"), s"out=$out")
          assertEquals(j.hcursor.downField("summary").downField("completed").as[Int].toOption, Some(1))
          assertEquals(shaOfFile(dstForeground), shaOf(data))
        }
    }

    // (b) minRateBytesPerSec = 1 is the default threshold; a high override backgrounds the same link.
    val rateIo = withProp("nebflow.xfer.minRateBytesPerSec", "100000000") {
      DeviceFileTransferTool
        .callWith(
          JsonObject(
            "op" -> "push".asJson,
            "device" -> peer.deviceName.asJson,
            "paths" -> Json.arr(src.toString.asJson),
            "remotePath" -> peerPath("early-config-rate.bin").toString.asJson
          ),
          rootCtx(budgetMs = 60000L, events = events),
          svc,
          Some(peer)
        )
        .timeout(15.seconds)
        .flatMap { res =>
          val out = res.fold(e => fail(e.message), identity)
          val j = parse(out).getOrElse(fail(s"invalid json: $out"))
          assertEquals(j.hcursor.downField("status").as[String].toOption, Some("backgrounded"), s"out=$out")
          assertEquals(j.hcursor.downField("backgroundReason").as[String].toOption, Some("rate_below_threshold"))
          val jobId = j.hcursor.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $out"))
          pollEvent(events, jobId).void
        }
    }

    // (c) firstDecisionWaitMs: no chunk acknowledged inside the window -> rate ceiling below threshold -> early background.
    val slowChunk = payload(2 * AttachContract.ChunkSize, seed = 65)
    val srcSlow = localPath("early-window-src.bin")
    val dstSlow = peerPath("early-window-dst.bin")
    writeBytes(srcSlow, slowChunk)
    val slowTransport = new SlowLoopbackTransport(chunkDelay = 1500.millis)
    val slowSvc = new DeviceXferService(slowTransport, os.Path(ledgerFile))
    val windowIo =
      withProp("nebflow.xfer.firstDecisionWaitMs", "400") {
        withProp("nebflow.xfer.minRateBytesPerSec", "20000000") {
          DeviceFileTransferTool
            .callWith(
              JsonObject(
                "op" -> "push".asJson,
                "device" -> peer.deviceName.asJson,
                "paths" -> Json.arr(srcSlow.toString.asJson),
                "remotePath" -> dstSlow.toString.asJson
              ),
              rootCtx(budgetMs = 60000L, events = events),
              slowSvc,
              Some(peer)
            )
            .timeout(15.seconds)
            .flatMap { res =>
              val out = res.fold(e => fail(e.message), identity)
              val j = parse(out).getOrElse(fail(s"invalid json: $out"))
              val hc = j.hcursor
              assertEquals(hc.downField("status").as[String].toOption, Some("backgrounded"), s"out=$out")
              assertEquals(hc.downField("backgroundReason").as[String].toOption, Some("rate_below_threshold"))
              assertEquals(hc.downField("measuredRateBytesPerSec").as[Long].toOption, Some(0L))
              val waited = hc.downField("waitedMs").as[Long].getOrElse(-1L)
              assert(waited < 1200L, s"expected decision at the 400ms window, waitedMs=$waited")
              val jobId = hc.downField("jobId").as[String].getOrElse(fail(s"missing jobId: $out"))
              // 速度/死线批 2026-12-20：8 MiB 自适应后 = 16 块 × 1500ms ≈ 24s——完成通知等待
              // 死线放宽到 45s（窗口判定 waitedMs<1200 的断言只取决于首块未确认，不受影响）。
              pollEvent(events, jobId, deadline = 45.seconds).map { ev =>
                assertEquals(ev.eventType, "completed")
                assertEquals(shaOfFile(dstSlow), shaOf(slowChunk))
              }
            }
        }
      }

    for
      _ <- fgIo
      _ <- rateIo
      _ <- windowIo
    yield ()
  }

end DeviceFileTransferAutoBackgroundSpec
