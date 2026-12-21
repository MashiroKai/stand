package nebflow.neblink

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.neblink.core.*
import nebflow.neblink.relay.*
import nebflow.shared.PathUtil

import java.nio.file.Files

import scala.concurrent.duration.*

/**
 * KAI 分流双平面（台账 #5760 P3，设计稿 E4/R1/R2）—— 数据面选路与 presence
 * 推导钉子。服务级真栈（NeblinkService.create）+ 纯函数矩阵；零真实网络。
 *
 * R1 判据：[下发节点] → [权威 origin]，per-plane pick（拨号失败切权威、备址驻留
 * 期每 10 拍回探节点、稳定建连回填 lastGood）；无下发且无 relayUrl ⇒ None（老
 * 权威单平面现状，兼容矩阵第 2/3 行）。
 */
class NeblinkRelayPlaneFallbackSpec extends FunSuite:

  private val Node = "http://node:19090"
  private val Auth = "http://auth:9000"

  private val dl = RelayDownlink(
    1,
    "https://auth",
    List(RelayNodeInfo("kai", Node, List("tunnel", "exec", "transfer"))),
    "/api/device/relay-ticket",
    300,
    240
  )

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("nb-relay-plane-fallback-spec")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  private def withService[A](f: NeblinkService => IO[A]): A =
    Dispatcher
      .parallel[IO]
      .use { dispatcher =>
        NeblinkService.create(0, dispatcher).flatMap { ms =>
          ms
            .updateConfig(
              _.copy(
                enabled = true,
                neblinkServer = Some(NeblinkServerConfig(url = Auth, networkId = "net", secret = "s"))
              )
            )
            .flatMap(_ => f(ms))
        }
      }
      .unsafeRunSync()

  // ===== R1：数据面选址（拨 url 与 REST origin 同源）=====

  test("downlink present -> dial & origin = node url") {
    withService { ms =>
      for
        _ <- ms.setRelayDownlink(Some(dl))
        dial <- ms.relayPlaneDialUrl
        origin <- ms.relayPlaneOrigin
      yield
        assertEquals(dial, Some(Node))
        assertEquals(origin, Some(Node))
    }
  }

  test("R1: node dial failure -> next beat falls to authority origin (dial AND REST)") {
    withService { ms =>
      for
        _ <- ms.setRelayDownlink(Some(dl))
        before <- ms.relayPlaneDialUrl
        _ = assertEquals(before, Some(Node))
        _ <- IO(ms.relayPlaneFailover.reportFailure(Node))
        dial <- ms.relayPlaneDialUrl
        origin <- ms.relayPlaneOrigin
      yield
        assertEquals(dial, Some(Auth), "拨号失败 ⇒ 下拍数据隧道拨权威（R1）")
        assertEquals(origin, Some(Auth), "REST dataOrigin 同步跟随（R2 前置）")
    }
  }

  test("R1 reprobe: after 9 secondary picks the 10th re-probes the node") {
    withService { ms =>
      for
        _ <- ms.setRelayDownlink(Some(dl))
        // 先拨一拍让 lastPrimary 落在节点（真实时序：失败前至少拨过一次节点）。
        first <- ms.relayPlaneDialUrl
        _ = assertEquals(first, Some(Node))
        _ <- IO(ms.relayPlaneFailover.reportFailure(Node))
        secondaries <- IO((1 to 9).map(_ => ms.relayPlaneDialUrl.unsafeRunSync()))
        reprobe <- ms.relayPlaneDialUrl
      yield
        assert(secondaries.forall(_.contains(Auth)), s"备址驻留期 9 拍全拨权威：$secondaries")
        assertEquals(reprobe, Some(Node), "第 10 拍回探节点（ReprobeSecondaryEvery）")
    }
  }

  test("R1 restore: stable connect to node flips preference back") {
    withService { ms =>
      for
        _ <- ms.setRelayDownlink(Some(dl))
        first <- ms.relayPlaneDialUrl
        _ = assertEquals(first, Some(Node), "首拍拨节点（lastPrimary 落点）")
        _ <- IO(ms.relayPlaneFailover.reportFailure(Node))
        _ <- IO(ms.relayPlaneFailover.reportSuccess(Node))
        dial <- ms.relayPlaneDialUrl
        origin <- ms.relayPlaneOrigin
      yield
        assertEquals(dial, Some(Node), "节点回探稳定 ⇒ 偏好回主")
        assertEquals(origin, Some(Node), "REST 回节点")
    }
  }

  test("old authority (no downlink, no relayUrl) -> NO data plane (status quo, matrix rows 2/3)") {
    withService { ms =>
      for
        dial <- ms.relayPlaneDialUrl
        origin <- ms.relayPlaneOrigin
        uplink <- ms.relayPlaneUplink
      yield
        assertEquals(dial, None, "无下发 ⇒ 数据隧道安静空转")
        assertEquals(origin, None, "无下发 ⇒ REST 恒 serverOrigin 既有路径")
        assertEquals(uplink, None, "无下发 ⇒ 心跳不带 relay 键")
    }
  }

  test("relayUrl debug override kicks in when no downlink (priority: downlink > relayUrl)") {
    withService { ms =>
      for
        _ <- ms.updateConfig(
          _.copy(
            enabled = true,
            neblinkServer = Some(
              NeblinkServerConfig(
                url = Auth,
                networkId = "net",
                secret = "s",
                relayUrl = Some("http://kai-debug:19090")
              )
            )
          )
        )
        overrideDial <- ms.relayPlaneDialUrl
        _ <- ms.setRelayDownlink(Some(dl))
        downlinkWins <- ms.relayPlaneDialUrl
      yield
        assertEquals(overrideDial, Some("http://kai-debug:19090"), "无下发时 relayUrl 覆盖生效")
        assertEquals(downlinkWins, Some(Node), "下发优先于 relayUrl（客户端不写死回潮）")
    }
  }

  // ===== 下发收账语义：登录腿替换 / 心跳腿粘性 =====

  test("login leg replaces (setRelayDownlink(None) clears); heartbeat leg is sticky") {
    withService { ms =>
      for
        _ <- ms.setRelayDownlink(Some(dl))
        _ <- ms.refreshRelayDownlink(None)
        sticky <- ms.relayDownlink
        _ = assert(sticky.isDefined, "心跳键缺席不得撕已有面")
        _ <- ms.setRelayDownlink(None)
        cleared <- ms.relayDownlink
      yield assertEquals(cleared, None, "登录腿（重登到未配置权威）= 替换语义")
    }
  }

  // ===== presence 推导（§4a 槽位 3）：planeStateOf 纯矩阵 =====

  test("planeStateOf matrix: off / connected / fallback") {
    // 停跑（登出/未装配）⇒ off
    assertEquals(NeblinkRelayTunnel.planeStateOf(running = false, Some(Node), Node, Some(Auth)), "off")
    // 从未拨号 ⇒ off
    assertEquals(NeblinkRelayTunnel.planeStateOf(running = true, None, Node, Some(Auth)), "off")
    // 最近拨号 = 节点 ⇒ connected
    assertEquals(NeblinkRelayTunnel.planeStateOf(running = true, Some(Node), Node, Some(Auth)), "connected")
    // 最近拨号 = 权威 ⇒ fallback（R1 回落态）
    assertEquals(NeblinkRelayTunnel.planeStateOf(running = true, Some(Auth), Node, Some(Auth)), "fallback")
    // 防御支：非节点非权威的地址也按离节点处理
    assertEquals(
      NeblinkRelayTunnel.planeStateOf(running = true, Some("http://elsewhere:1"), Node, Some(Auth)),
      "fallback"
    )
  }

  test("uplink wiring: constructed data tunnel (never dialed) reports off with node name") {
    withService { ms =>
      Dispatcher.parallel[IO].use { dispatcher =>
        for
          t <- IO(new NeblinkRelayTunnel(ms, () => IO.pure(None), plane = RelayPlane.Data)(dispatcher))
          _ = ms.setDataTunnel(t)
          _ <- ms.setRelayDownlink(Some(dl))
          uplink <- ms.relayPlaneUplink
        yield
          assert(uplink.isDefined)
          assertEquals(uplink.get.node, "kai")
          assertEquals(uplink.get.state, "off", "从未拨号 ⇒ off（宁缺勿假，不打灭 307 门即可）")
      }
    }
  }

  test("stop() clears the dial beacon -> uplink flips off (logout semantics)") {
    withService { ms =>
      Dispatcher.parallel[IO].use { dispatcher =>
        for
          t <- IO(new NeblinkRelayTunnel(ms, () => IO.pure(None), plane = RelayPlane.Data)(dispatcher))
          _ = ms.setDataTunnel(t)
          _ <- ms.setRelayDownlink(Some(dl))
          _ <- t.stop()
          uplink <- ms.relayPlaneUplink
        yield assertEquals(uplink.get.state, "off", "登出拆除 ⇒ presence 归零")
      }
    }
  }

end NeblinkRelayPlaneFallbackSpec
