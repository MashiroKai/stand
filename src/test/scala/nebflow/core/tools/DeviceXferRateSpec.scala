package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.core.xfer.EgressWhitelist
import nebflow.neblink.misc.FileTransferAction
import nebflow.shared.{AttachContract, PeerInfo}

import java.nio.file.{Files, Path}
import java.security.MessageDigest
import java.util.concurrent.ConcurrentLinkedQueue

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * xfer 腿实测速率面（速度/死线批 2026-12-20）——修「传输通道被打死」的发送侧根因：
 *
 *   - 改前块长恒 4 MiB（`AttachContract.ChunkSize` 缺省）、单块死线恒按 24 KiB/s 假设
 *     派生（`RemoteExecutor.xferDispatch` 传 0L）⇒ P2P 死线 = 60s 上限；链路低于
 *     69.9 KB/s 时一块必撞死线（2026-12-18 实测 41 块中 4 块跌破）；**relay 回落腿更
 *     是吃 `DefaultRelayTimeout` 10s 硬默认——中继承载的 4 MiB 块是确定性死亡**。
 *   - 改后：块长按对端实测速率记忆反解（传输内恒定），单块死线按当前速率派生
 *     （P2P/relay 各自窗口），成功块采进记忆（保守 EWMA）。
 *
 * 本 spec 全部走自环桩（真实接收端 `FileTransferAction`），零网络、零生产数据根。
 */
class DeviceXferRateSpec extends CatsEffectSuite:

  private var localRoot: Path = null
  private var peerRoot: Path = null
  private var ledgerFile: Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    localRoot = Files.createTempDirectory("xfer-rate-local-")
    peerRoot = Files.createTempDirectory("xfer-rate-peer-")
    ledgerFile = Files.createTempFile("xfer-rate-ledger-", ".jsonl")
    Files.delete(ledgerFile)
    EgressWhitelist.xferRootsOverride = Some(List(os.Path(localRoot), os.Path(peerRoot)))

  override def afterEach(context: munit.AfterEach): Unit =
    EgressWhitelist.xferRootsOverride = None

  private def localPath(rel: String): os.Path = os.Path(localRoot) / rel
  private def peerPath(rel: String): os.Path = os.Path(peerRoot) / rel

  private def payload(size: Int, seed: Int): Array[Byte] =
    Array.tabulate[Byte](size)(i => ((i * 31 + seed) % 251).toByte)

  private def shaOf(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  private def peer: PeerInfo = PeerInfo("dev-rate-0001", "RATEDEV", "linux", "10.0.0.9")

  /** 记录每块的 (chunkIndex, chunkSize, 请求携带的 rateBytesPerSec) 的自环桩。 */
  private final class RecordingTransport extends DeviceXferService.XferTransport:
    final case class Put(chunkIndex: Int, chunkSize: Int, rateBytesPerSec: Long)
    final case class Get(chunkIndex: Int, chunkSize: Int, rateBytesPerSec: Long)
    val puts = new ConcurrentLinkedQueue[Put]()
    val gets = new ConcurrentLinkedQueue[Get]()

    private def runReceiver(params: JsonObject): IO[Either[String, Json]] =
      FileTransferAction.handle(params)

    def probe(p: PeerInfo, path: String, directOnly: Boolean): IO[Either[String, RemoteExecutor.XferDispatch]] =
      runReceiver(
        JsonObject("direction" -> "probe".asJson, "path" -> path.asJson, "scope" -> "xfer".asJson)
      ).map(_.map(RemoteExecutor.XferDispatch("p2p", _)))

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
      IO(puts.add(Put(chunkIndex, chunkSize, rateBytesPerSec))) *> runReceiver(
        JsonObject(
          "direction" -> "put".asJson,
          "path" -> path.asJson,
          "content" -> contentB64.asJson,
          "scope" -> "xfer".asJson,
          "transferId" -> transferId.asJson,
          "onConflict" -> onConflict.asJson,
          "overwrite" -> true.asJson,
          "chunkIndex" -> chunkIndex.asJson,
          "totalBytes" -> totalBytes.asJson,
          "chunkSize" -> chunkSize.asJson,
          "chunkSha256" -> chunkSha256.asJson,
          "wholeSha256" -> wholeSha256.asJson
        )
      ).map(_.map(RemoteExecutor.XferDispatch("p2p", _)))

    def getChunk(
      p: PeerInfo,
      path: String,
      chunkIndex: Int,
      chunkSize: Int,
      wantWholeSha256: Boolean,
      directOnly: Boolean,
      rateBytesPerSec: Long
    ): IO[Either[String, RemoteExecutor.XferDispatch]] =
      IO(gets.add(Get(chunkIndex, chunkSize, rateBytesPerSec))) *> runReceiver(
        JsonObject(
          "direction" -> "get".asJson,
          "path" -> path.asJson,
          "scope" -> "xfer".asJson,
          "chunkIndex" -> chunkIndex.asJson,
          "chunkSize" -> chunkSize.asJson,
          "wantWholeSha256" -> wantWholeSha256.asJson
        )
      ).map(_.map(RemoteExecutor.XferDispatch("p2p", _)))
  end RecordingTransport

  private def mkService(t: DeviceXferService.XferTransport): DeviceXferService =
    new DeviceXferService(transport = t, ledgerPath = os.Path(ledgerFile))

  private def ledgerChunkSize(svc: DeviceXferService, tid: String): Int =
    svc
      .status(tid)
      .unsafeRunSync()
      .toOption
      .flatMap(_.hcursor.downField("chunkSize").as[Int].toOption)
      .getOrElse(-1)

  // ---------- 纯判据面 ----------

  test("XferRate.sampleRate: valid sample parses; zero-bytes and zero-elapsed are rejected") {
    assertEquals(DeviceXferService.XferRate.sampleRate(DeviceXferService.XferRate.Sample(4096L, 1000L)), Some(4096L))
    assertEquals(DeviceXferService.XferRate.sampleRate(DeviceXferService.XferRate.Sample(1L, 1L)), Some(1000L))
    assertEquals(DeviceXferService.XferRate.sampleRate(DeviceXferService.XferRate.Sample(0L, 100L)), None)
    assertEquals(DeviceXferService.XferRate.sampleRate(DeviceXferService.XferRate.Sample(100L, 0L)), None)
    assertEquals(DeviceXferService.XferRate.sampleRate(DeviceXferService.XferRate.Sample(-5L, 100L)), None)
  }

  test("XferRate.nextRate: conservative EWMA — half-step up, immediate down, clamped to the floor") {
    // 快采样只抬半程（24 KiB/s 起点 × 一次 1 MB/s 采样 ⇒ ~528 KiB/s，不是 1 MB/s）。
    val up = DeviceXferService.XferRate.nextRate(24 * 1024L, 1024 * 1024L)
    assertEquals(up, (24 * 1024L + 1024 * 1024L) / 2L)
    assert(up < 1024 * 1024L, "a single fast sample must not snap the memory to the sample rate")
    // 慢采样立刻放宽（下一块死线随之变宽）。
    assertEquals(DeviceXferService.XferRate.nextRate(1024 * 1024L, 8 * 1024L), (1024 * 1024L + 8 * 1024L) / 2L)
    // 下限夹取：读数再小也不低于契约下限（4 KiB/s）。
    assertEquals(DeviceXferService.XferRate.nextRate(1L, 1L), AttachContract.MinRateBytesPerSec)
  }

  test("deadline property: the adaptive chunk keeps every single chunk inside BOTH leg windows") {
    val rates = List(4 * 1024L, 24 * 1024L, 64 * 1024L, 88_064L, 200 * 1024L, 1 << 20, 4 << 20, 64 << 20)
    rates.foreach { r =>
      val chunk = AttachContract.adaptiveChunkSize(r)
      val p2p = AttachContract.chunkDeadline(
        chunk.toLong,
        r,
        AttachContract.P2PDeadlineFloor,
        AttachContract.P2PDeadlineCeiling
      )
      val relay =
        AttachContract.chunkDeadline(
          chunk.toLong,
          r,
          AttachContract.RelayDeadlineFloor,
          AttachContract.RelayDeadlineCeiling
        )
      assert(p2p <= AttachContract.P2PDeadlineCeiling, s"rate=$r chunk=$chunk p2p=$p2p exceeds the 60s window")
      assert(relay <= AttachContract.RelayDeadlineCeiling, s"rate=$r chunk=$chunk relay=$relay exceeds the 45s window")
    }
  }

  test(
    "the old fixed shape is documented as the bug: 4 MiB at the assumed rate pins both ceilings, relay default was 10s"
  ) {
    // 改前发送侧形态（chunkBytes=4 MiB、rate=0）：P2P 恒顶 60s 上限、relay 恒顶 45s，
    // 而 relay 回落腿此前根本不用这套（默认 10s）⇒ 中继承载的块是确定性超时。
    assertEquals(AttachContract.p2pDeadline(AttachContract.ChunkSize.toLong, 0L), AttachContract.P2PDeadlineCeiling)
    assertEquals(AttachContract.relayDeadline(AttachContract.ChunkSize.toLong, 0L), AttachContract.RelayDeadlineCeiling)
    assert(
      nebflow.shared.DefaultRelayTimeout < AttachContract.relayDeadline(AttachContract.ChunkSize.toLong, 0L),
      "the 10s relay default cannot carry a full 4 MiB chunk — that is the fixed defect"
    )
    // 链路低于 69.9 KB/s 时 4 MiB ÷ 60s 必然撞线（2026-12-18 实测 4/41 块）——自适应后
    // 该速率档块长缩到 512 KiB 量级，数据时间落回窗口内。
    assert(
      AttachContract.adaptiveChunkSize(60 * 1024L) < AttachContract.ChunkSize,
      "a below-69.9KB/s link must get a smaller chunk than 4 MiB"
    )
  }

  // ---------- 服务级（自环端到端） ----------

  test("auto chunk size (chunkSize=0): first transfer starts at the adaptive size for the assumed rate (512 KiB)") {
    val bytes = payload(600, 7)
    val src = localPath("auto-src.bin")
    os.makeDir.all(src / os.up)
    os.write.over(src, bytes)
    val transport = new RecordingTransport()
    val svc = mkService(transport)
    val tid = "auto-tid-0001"
    val out = svc
      .push(
        peer,
        List(src),
        peerPath("auto-landed.bin").toString,
        FileTransferAction.XferConflictPolicy.Fail,
        directOnly = false,
        transferId = Some(tid),
        chunkSize = DeviceXferService.AutoChunkSize
      )
      .unsafeRunSync()
    assert(out.isRight, s"expected receipt, got ${out.swap.getOrElse("").take(200)}")
    val expected = AttachContract.adaptiveChunkSize(DeviceXferService.XferRate.InitialRateBytesPerSec)
    assertEquals(expected, 1024 * 1024, "the assumed 48 KiB/s rate (raised 2026-12-21) resolves to a 1024 KiB chunk")
    assertEquals(ledgerChunkSize(svc, tid), expected, "the ledger row records the effective adaptive chunk size")
    // 桩看到的每块请求都携带同一生效块长 + 首块死线速率 = 初始假设速率。
    val seen = transport.puts.asScala.toList
    assertEquals(seen.size, 1)
    assertEquals(seen.head.chunkSize, expected)
    assertEquals(seen.head.rateBytesPerSec, DeviceXferService.XferRate.InitialRateBytesPerSec)
    assertEquals(shaOf(os.read.bytes(peerPath("auto-landed.bin"))), shaOf(bytes))
  }

  test("rate memory converges: after a fast loopback transfer the next auto transfer uses the 4 MiB cap") {
    val bytes = payload(512 * 1024, 11) // 512 KiB 单件：块内字节多、环回耗时极短 ⇒ 采样速率必然极高
    val src = localPath("conv-src.bin")
    os.makeDir.all(src / os.up)
    os.write.over(src, bytes)
    val transport = new RecordingTransport()
    val svc = mkService(transport)
    val first = svc
      .push(
        peer,
        List(src),
        peerPath("conv-landed-1.bin").toString,
        FileTransferAction.XferConflictPolicy.Fail,
        directOnly = false,
        transferId = None,
        chunkSize = DeviceXferService.AutoChunkSize
      )
      .unsafeRunSync()
    assert(first.isRight, s"first transfer failed: ${first.swap.getOrElse("").take(200)}")
    val second = svc
      .push(
        peer,
        List(src),
        peerPath("conv-landed-2.bin").toString,
        FileTransferAction.XferConflictPolicy.Fail,
        directOnly = false,
        transferId = None,
        chunkSize = DeviceXferService.AutoChunkSize
      )
      .unsafeRunSync()
    assert(second.isRight, s"second transfer failed: ${second.swap.getOrElse("").take(200)}")
    val seen = transport.puts.asScala.toList
    assertEquals(seen.size, 2)
    assertEquals(
      seen.head.chunkSize,
      1024 * 1024,
      "first transfer starts at the assumed-rate chunk (raised 2026-12-21)"
    )
    assertEquals(seen.last.chunkSize, AttachContract.MaxChunkSize, "a fast sample converges the chunk to the 4 MiB cap")
    assert(
      seen.last.rateBytesPerSec > DeviceXferService.XferRate.InitialRateBytesPerSec,
      "the second request carries the blended measured rate, not the initial assumption"
    )
  }

  test("explicit chunkSize is honored verbatim (the auto sentinel never overrides a caller's value)") {
    val bytes = payload(3000, 13)
    val src = localPath("explicit-src.bin")
    os.makeDir.all(src / os.up)
    os.write.over(src, bytes)
    val transport = new RecordingTransport()
    val svc = mkService(transport)
    val out = svc
      .push(
        peer,
        List(src),
        peerPath("explicit-landed.bin").toString,
        FileTransferAction.XferConflictPolicy.Fail,
        directOnly = false,
        transferId = None,
        chunkSize = 1024
      )
      .unsafeRunSync()
    assert(out.isRight)
    val seen = transport.puts.asScala.toList
    assert(seen.nonEmpty)
    assertEquals(seen.head.chunkSize, 1024, "an explicit chunkSize must not be replaced by the adaptive value")
    assertEquals(shaOf(os.read.bytes(peerPath("explicit-landed.bin"))), shaOf(bytes))
  }

  test("pull leg: auto chunk size reaches the receiver and the deadline rate rides the request") {
    val bytes = payload(2500, 17)
    val remote = peerPath("pull-src.bin")
    os.makeDir.all(remote / os.up)
    os.write.over(remote, bytes)
    val transport = new RecordingTransport()
    val svc = mkService(transport)
    val out = svc
      .pull(
        peer,
        List(remote.toString),
        localPath("pull-dst.bin").toString,
        FileTransferAction.XferConflictPolicy.Fail,
        directOnly = false,
        transferId = None,
        chunkSize = DeviceXferService.AutoChunkSize
      )
      .unsafeRunSync()
    assert(out.isRight, s"pull failed: ${out.swap.getOrElse("").take(200)}")
    val expected = AttachContract.adaptiveChunkSize(DeviceXferService.XferRate.InitialRateBytesPerSec)
    val seen = transport.gets.asScala.toList
    assert(seen.nonEmpty)
    seen.foreach(g => assertEquals(g.chunkSize, expected, "every getChunk carries the transfer's fixed chunk size"))
    assertEquals(seen.head.rateBytesPerSec, DeviceXferService.XferRate.InitialRateBytesPerSec)
    assertEquals(shaOf(os.read.bytes(localPath("pull-dst.bin"))), shaOf(bytes))
  }

end DeviceXferRateSpec
