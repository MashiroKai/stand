package nebflow.neblink

import cats.effect.{IO, Ref}
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import munit.FunSuite
import nebflow.core.hotupdate.*
import nebflow.neblink.core.NeblinkService
import nebflow.neblink.portal.RelayFrameSender
import nebflow.neblink.relay.NeblinkRelayTunnel

import java.net.http.WebSocket as JdkWebSocket
import java.util.concurrent.{CompletableFuture, ConcurrentLinkedQueue}
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * #4841 续令 · 设备 relay 腿接统一更新协调器（UPDATE-UNIFIED §3.2.1）。
 *
 * 覆盖面（对应交回清单 F）：
 *   · `action` 三意图（prepare / confirm / later）的参数解析与路由 → `UpdateCoordinator`；
 *   · **缺省（无 action）请求逐字节不变**：仍走旧编排器路径（`confirm=false` 仍回
 *     `confirm-missing: …`，协调器零调用、无状态帧）；
 *   · `remote_update_status` 透传 `readyVersion / readyAt / readyLater`（有值原样、
 *     缺失/显式 null 为 null）；
 *   · `later` 之后**真的有一帧** `readyLater:true`（服务端帧源）；
 *   · 未知 action 明确拒绝，不跌回旧路径。
 */
class RelayRemoteUpdateCoordinatorSpec extends FunSuite:

  private val current = "2026.12.1"
  private val latest = "2026.12.2"
  private val fixedNow = 1_700_000_000_000L

  private final case class Rig(
    coordinator: UpdateCoordinator,
    ready: UpdateReadyStore,
    stageCalls: Ref[IO, Int],
    installCalls: Ref[IO, Int],
    restarts: Ref[IO, Int],
    coordinatorFrames: Ref[IO, Vector[Json]]
  )

  private def manifest(version: String = latest): ReleaseManifest =
    ReleaseManifest(
      channel = "beta",
      version = version,
      build = Some("deadbeef"),
      publishedAt = None,
      releaseNotesUrl = None,
      jarUrl = Some(s"https://example.invalid/stand-assembly-$version.jar"),
      jarSha256 = Some("a" * 64),
      jarSizeBytes = Some(1024L),
      minCompatibleEngine = None
    )

  /** 捕获上行帧的假 socket。 */
  private final class CaptureWs extends JdkWebSocket:
    val sent = new ConcurrentLinkedQueue[String]()

    override def sendText(data: CharSequence, last: Boolean): CompletableFuture[JdkWebSocket] =
      sent.add(data.toString)
      CompletableFuture.completedFuture(this)

    override def sendBinary(data: java.nio.ByteBuffer, last: Boolean): CompletableFuture[JdkWebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendClose(code: Int, reason: String): CompletableFuture[JdkWebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendPing(data: java.nio.ByteBuffer): CompletableFuture[JdkWebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendPong(data: java.nio.ByteBuffer): CompletableFuture[JdkWebSocket] =
      CompletableFuture.completedFuture(this)

    override def request(n: Long): Unit = ()
    override def getSubprotocol: String = ""
    override def isInputClosed: Boolean = false
    override def isOutputClosed: Boolean = false
    override def abort(): Unit = ()

  private def withRig[A](body: (Rig, NeblinkRelayTunnel, CaptureWs) => IO[A]): A =
    Dispatcher
      .parallel[IO]
      .use { dispatcher =>
        for
          dir <- IO.blocking(os.temp.dir(prefix = "relay-update-coordinator"))
          stageCalls <- Ref.of[IO, Int](0)
          installCalls <- Ref.of[IO, Int](0)
          restarts <- Ref.of[IO, Int](0)
          coordFrames <- Ref.of[IO, Vector[Json]](Vector.empty)
          ready = new UpdateReadyStore(dir)
          stage = (_: Boolean, dest: os.Path, _: UpdateProgressDetail => IO[Unit]) =>
            stageCalls.update(_ + 1) *> IO.blocking {
              os.makeDir.all(dest / os.up)
              os.write.over(dest, Array.fill[Byte](1024)(7))
              Right(RemoteUpdateAction.StagedJar(dest, "a" * 64, 1024L))
            }
          install =
            (_: Boolean, _: RemoteUpdateAction.StagedJar, _: UpdateProgressDetail => IO[Unit]) =>
              installCalls.update(_ + 1).as(Right("installed"))
          coordinator = new UpdateCoordinator(
            orchestrator = None,
            ready = ready,
            broadcast = f => coordFrames.update(_ :+ f),
            currentVersion = () => current,
            manifest = _ => IO.pure(Some(manifest())),
            stage = stage,
            installStaged = install,
            restart =
              (_: String, _: Option[String]) => restarts.update(_ + 1).as(UpdateCoordinator.RestartOutcome.HandedOver),
            isMsi = () => false,
            now = () => fixedNow
          )
          orchestrator = new UpdateOrchestrator(
            hotRestart = None,
            broadcast = _ => IO.unit,
            currentVersion = () => current,
            latestVersion = () => IO.pure(Some(latest)),
            install = _ => IO.pure(Right("ok"))
          )
          ms <- NeblinkService.create(0, dispatcher)
          ws = new CaptureWs
          sender = new RelayFrameSender(ws, sendTimeoutSec = 5, pendingRetryMillis = 5)
          tunnel = new NeblinkRelayTunnel(
            ms,
            () => IO.pure(Option.empty[String]),
            updateOrchestrator = Some(orchestrator),
            updateCoordinator = Some(coordinator)
          )(dispatcher)
          _ = tunnel.bindSenderForTest(ws, sender)
          out <- body(Rig(coordinator, ready, stageCalls, installCalls, restarts, coordFrames), tunnel, ws)
        yield out
      }
      .unsafeRunSync()

  /** 喂一条线级 `relay_request`（RemoteUpdate）并取回 relay_response + 该 requestId 的状态帧。 */
  private def relayUpdate(
    tunnel: NeblinkRelayTunnel,
    ws: CaptureWs,
    rid: String,
    params: (String, Json)*
  ): IO[(String, String, List[Json])] =
    val req = Json.obj(
      "type" -> "relay_request".asJson,
      "requestId" -> rid.asJson,
      "action" -> "RemoteUpdate".asJson,
      "params" -> Json.fromJsonObject(JsonObject.fromIterable(params)),
      "projectRoot" -> ".".asJson
    )
    for
      _ <- IO(ws.sent.clear())
      _ <- tunnel.handleRelayRequest(req, ws)
      _ <- IO.sleep(60.millis)
      all <- IO(ws.sent.iterator().asScala.toList.flatMap(s => parse(s).toOption))
      resp = all
        .find(j =>
          j.hcursor.downField("type").as[String].toOption.contains("relay_response") &&
            j.hcursor.downField("requestId").as[String].toOption.contains(rid)
        )
        .getOrElse(fail(s"no relay_response for $rid; sent=${ws.sent.iterator().asScala.toList}"))
      output = resp.hcursor.downField("output").as[String].toOption.getOrElse("")
      error = resp.hcursor.downField("error").as[String].toOption.getOrElse("")
      statusFrames = all.filter(j =>
        j.hcursor.downField("type").as[String].toOption.contains("remote_update_status") &&
          j.hcursor.downField("requestId").as[String].toOption.contains(rid)
      )
    yield (output, error, statusFrames)

  // ── F · 缺省（无 action）旧路径不变 ─────────────────────────────────────

  test("缺省无 action：旧编排器路径逐字节不变（confirm=false 仍回 confirm-missing；协调器零调用、无状态帧）") {
    withRig { (rig, tunnel, ws) =>
      for
        (output, error, frames) <- relayUpdate(
          tunnel,
          ws,
          "rid-legacy",
          "beta" -> true.asJson,
          "clientRequestId" -> "legacy-1".asJson,
          "confirm" -> false.asJson
        )
        stage <- rig.stageCalls.get
        install <- rig.installCalls.get
        coordFrames <- rig.coordinatorFrames.get
      yield
        assertEquals(output, "")
        // UpdateOrchestrator.request 的 !confirm 闸（原因字面 confirm-missing 见 UpdateTypes:91）
        assert(error.startsWith("confirm-missing:"), s"error=$error")
        assert(error.contains("update requires confirm=true"), error)
        assertEquals(stage, 0, "action-less request must not reach UpdateCoordinator.prepare")
        assertEquals(install, 0)
        assert(frames.isEmpty, s"legacy path emits no remote_update_status frames; got $frames")
        assert(coordFrames.isEmpty, s"coordinator must not broadcast for the legacy path; got $coordFrames")
    }
  }

  // ── F · 三种 action 的解析与路由 ────────────────────────────────────────

  test("action=prepare：走协调器下载校验落 READY；回执 ready，末帧带 ready 三键（readyLater=false）") {
    withRig { (rig, tunnel, ws) =>
      for
        (output, error, frames) <- relayUpdate(
          tunnel,
          ws,
          "rid-prep",
          "action" -> "prepare".asJson,
          "confirm" -> false.asJson,
          "channel" -> "beta".asJson,
          "beta" -> true.asJson,
          "clientRequestId" -> "relay-key-1".asJson
        )
        stage <- rig.stageCalls.get
      yield
        assertEquals(error, "")
        val j = parse(output).toOption.get.hcursor
        assertEquals(j.downField("accepted").as[Boolean].toOption, Some(true))
        assertEquals(j.downField("status").as[String].toOption, Some("ready"))
        assertEquals(j.downField("action").as[String].toOption, Some("prepare"))
        assertEquals(j.downField("version").as[String].toOption, Some(latest))
        assertEquals(j.downField("source").as[String].toOption, Some("relay"))
        assertEquals(j.downField("channel").as[String].toOption, Some("beta"))
        assertEquals(j.downField("idempotencyKey").as[String].toOption, Some("relay-key-1"))
        val last = frames.last.hcursor
        assertEquals(last.downField("phase").as[String].toOption, Some("prepare")) // ready → 契约 prepare
        assertEquals(last.downField("state").as[String].toOption, Some("ready"))
        assertEquals(last.downField("readyVersion").as[String].toOption, Some(latest))
        assertEquals(last.downField("readyAt").as[Long].toOption, Some(fixedNow))
        assertEquals(last.downField("readyLater").as[Boolean].toOption, Some(false))
        assertEquals(stage, 1)
    }
  }

  test("action=confirm：走协调器装已就位件（不重下）；回执 installed，帧里的 ready 三键为 null（清服务端 READY 身份）") {
    withRig { (rig, tunnel, ws) =>
      for
        _ <- relayUpdate(
          tunnel,
          ws,
          "rid-prep",
          "action" -> "prepare".asJson,
          "confirm" -> false.asJson,
          "channel" -> "beta".asJson,
          "beta" -> true.asJson,
          "clientRequestId" -> "relay-key-2".asJson
        )
        state1 <- rig.ready.read
        (output, error, frames) <- relayUpdate(
          tunnel,
          ws,
          "rid-confirm",
          "action" -> "confirm".asJson,
          "confirm" -> true.asJson,
          "version" -> latest.asJson,
          "channel" -> "beta".asJson,
          "beta" -> true.asJson,
          "clientRequestId" -> "relay-key-2".asJson
        )
        stage <- rig.stageCalls.get
        install <- rig.installCalls.get
        restarts <- rig.restarts.get
        state2 <- rig.ready.read
      yield
        assertEquals(state1.map(_.version), Some(latest))
        assertEquals(error, "")
        val j = parse(output).toOption.get.hcursor
        assertEquals(j.downField("status").as[String].toOption, Some("installed"))
        assertEquals(j.downField("action").as[String].toOption, Some("confirm"))
        assertEquals(stage, 1, "confirm must reuse the prepared package (no re-download)")
        assertEquals(install, 1)
        assertEquals(restarts, 1)
        assertEquals(state2, None)
        assert(frames.nonEmpty)
        val lastFrame = frames.last
        val c = lastFrame.hcursor
        assertEquals(c.downField("phase").as[String].toOption, Some("done"))
        for k <- List("readyVersion", "readyAt", "readyLater") do
          assert(lastFrame.asObject.exists(_.contains(k)), s"$k key must be present in every forwarded frame")
          assertEquals(c.downField(k).focus, Some(Json.Null), s"$k must be null once READY is gone")
    }
  }

  test("action=later：翻 later 标记并**发一帧** readyLater=true（服务端拿到帧源）；回执 status=later") {
    withRig { (rig, tunnel, ws) =>
      for
        _ <- relayUpdate(
          tunnel,
          ws,
          "rid-prep",
          "action" -> "prepare".asJson,
          "confirm" -> false.asJson,
          "channel" -> "beta".asJson,
          "beta" -> true.asJson,
          "clientRequestId" -> "relay-key-3".asJson
        )
        (output, error, frames) <- relayUpdate(
          tunnel,
          ws,
          "rid-later",
          "action" -> "later".asJson,
          "later" -> true.asJson,
          "confirm" -> false.asJson,
          "version" -> latest.asJson,
          "channel" -> "beta".asJson,
          "beta" -> true.asJson,
          "clientRequestId" -> "relay-key-3".asJson
        )
        state <- rig.ready.read
        install <- rig.installCalls.get
      yield
        assertEquals(error, "")
        val j = parse(output).toOption.get.hcursor
        assertEquals(j.downField("accepted").as[Boolean].toOption, Some(true))
        assertEquals(j.downField("status").as[String].toOption, Some("later"))
        assertEquals(j.downField("action").as[String].toOption, Some("later"))
        assertEquals(j.downField("version").as[String].toOption, Some(latest))
        assertEquals(j.downField("later").as[Boolean].toOption, Some(true))
        assertEquals(j.downField("idempotencyKey").as[String].toOption, Some("relay-key-3"))
        assertEquals(state.map(_.later), Some(true))
        assertEquals(install, 0)
        assert(frames.nonEmpty, "action=later must emit a remote_update_status frame carrying readyLater:true")
        val f = frames.last.hcursor
        assertEquals(f.downField("type").as[String].toOption, Some("remote_update_status"))
        assertEquals(f.downField("phase").as[String].toOption, Some("prepare"))
        assertEquals(f.downField("state").as[String].toOption, Some("ready"))
        assertEquals(f.downField("step").as[String].toOption, Some("staging"))
        assertEquals(f.downField("percent").as[Double].toOption, Some(100.0))
        assertEquals(f.downField("readyVersion").as[String].toOption, Some(latest))
        assertEquals(f.downField("readyAt").as[Long].toOption, Some(fixedNow))
        assertEquals(f.downField("readyLater").as[Boolean].toOption, Some(true))
    }
  }

  test("未知 action 明确拒绝，不跌回旧路径、协调器零调用") {
    withRig { (rig, tunnel, ws) =>
      for
        (output, error, frames) <- relayUpdate(
          tunnel,
          ws,
          "rid-bad",
          "action" -> "rollback".asJson,
          "confirm" -> true.asJson
        )
        stage <- rig.stageCalls.get
      yield
        assertEquals(output, "")
        assertEquals(error, "Unknown update action: rollback")
        assertEquals(stage, 0)
        assert(frames.isEmpty)
    }
  }

  // ── F · ready 三键透传（含 null）────────────────────────────────────────

  test("remote_update_status 包装层透传 readyVersion/readyAt/readyLater：有值原样、缺失与显式 null 都成 null") {
    val withReady = Json.obj(
      "phase" -> "ready".asJson,
      "state" -> "ready".asJson,
      "readyVersion" -> latest.asJson,
      "readyAt" -> fixedNow.asJson,
      "readyLater" -> true.asJson
    )
    val out = NeblinkRelayTunnel.remoteUpdateStatusFrame("rid-ready", withReady).hcursor
    assertEquals(out.downField("readyVersion").as[String].toOption, Some(latest))
    assertEquals(out.downField("readyAt").as[Long].toOption, Some(fixedNow))
    assertEquals(out.downField("readyLater").as[Boolean].toOption, Some(true))
    assertEquals(out.downField("phase").as[String].toOption, Some("prepare"))

    for (label, frame) <- List(
        "missing keys" -> Json.obj("phase" -> "updating".asJson),
        "explicit nulls" -> Json.obj(
          "phase" -> "updating".asJson,
          "readyVersion" -> Json.Null,
          "readyAt" -> Json.Null,
          "readyLater" -> Json.Null
        )
      )
    do
      val wrapped = NeblinkRelayTunnel.remoteUpdateStatusFrame("rid-clear", frame)
      val c = wrapped.hcursor
      for k <- List("readyVersion", "readyAt", "readyLater") do
        assert(wrapped.asObject.exists(_.contains(k)), s"[$label] $k key must always be present")
        assertEquals(c.downField(k).focus, Some(Json.Null), s"[$label] $k must be null")
  }
