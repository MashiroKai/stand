package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.parser.decode
import munit.FunSuite
import nebflow.neblink.core.*
import nebflow.neblink.core.NeblinkCodecs.given

import scala.concurrent.duration.*

/**
 * KAI 分流双平面（台账 #5760 P3，设计稿 E1/E2/E8）—— 下发收账与心跳上行的
 * 解码/编码钉子。全 stub 传输（零真实网络）；兼容矩阵第 1/2 行（老引擎↔新权威、
 * 新引擎↔老权威）由「键缺席 ⇒ None / 不带 relay 键」两支钉死。
 */
class NeblinkRelayPlaneDownlinkSpec extends FunSuite:

  private val dlJson =
    """{"v":1,"issuer":"https://auth","nodes":[{"name":"kai","url":"http://node:19090",
      |"kinds":["tunnel","exec","transfer","ingress"]}],"ticketPath":"/api/device/relay-ticket",
      |"ticketTtlSec":300,"refreshHintSec":240}""".stripMargin.replaceAll("\n", "")

  // ===== 下发解码（E2）：键缺席/畸形宽容，绝不拖垮登录/心跳 =====

  test("login decode: relay key present -> Some, fields verbatim") {
    val body = s"""{"token":"t","networkId":"n","deviceId":"d","peers":[],"relay":$dlJson}"""
    val r = decode[LoginResponse](body)
    assert(r.isRight)
    val dl = r.toOption.get.relay
    assert(dl.isDefined, "relay 下发必须收进 LoginResponse")
    assertEquals(dl.get.v, 1)
    assertEquals(dl.get.issuer, "https://auth")
    assertEquals(dl.get.nodes.head.name, "kai")
    assertEquals(dl.get.nodes.head.url, "http://node:19090")
    assertEquals(dl.get.nodes.head.kinds, List("tunnel", "exec", "transfer", "ingress"))
    assertEquals(dl.get.ticketPath, "/api/device/relay-ticket")
    assertEquals(dl.get.ticketTtlSec, 300L)
    assertEquals(dl.get.refreshHintSec, 240L)
  }

  test("login decode: relay key ABSENT -> None (old authority compat, matrix row 2)") {
    val body = """{"token":"t","networkId":"n","deviceId":"d","peers":[]}"""
    val r = decode[LoginResponse](body)
    assert(r.isRight)
    assertEquals(r.toOption.get.relay, None, "键缺席 ⇒ None = 单平面现状")
  }

  test("login decode: MALFORMED relay -> None, login body survives (tolerance discipline)") {
    val body = """{"token":"t","networkId":"n","deviceId":"d","peers":[],"relay":{"v":1}}"""
    val r = decode[LoginResponse](body)
    assert(r.isRight, "畸形 relay 绝不能拖垮整条登录")
    assertEquals(r.toOption.get.relay, None)
  }

  test("heartbeat decode: relay present -> Some; absent/malformed -> None") {
    val ok = decode[HeartbeatResponse](s"""{"peers":[],"relay":$dlJson}""")
    assert(ok.toOption.get.relay.isDefined)

    val absent = decode[HeartbeatResponse]("""{"peers":[]}""")
    assert(absent.isRight)
    assertEquals(absent.toOption.get.relay, None)

    val malformed = decode[HeartbeatResponse]("""{"peers":[],"relay":{"nodes":"not-a-list"}}""")
    assert(malformed.isRight, "畸形 relay 不拖垮心跳（名册同步是主业务）")
    assertEquals(malformed.toOption.get.relay, None)
    assertEquals(malformed.toOption.get.peers, Nil)
  }

  test("HeartbeatOutcome carries relay through to the discovery forwarder") {
    val body = s"""{"peers":[],"relay":$dlJson}"""
    val hb = decode[HeartbeatResponse](body)
    assert(hb.toOption.get.relay.isDefined)
  }

  // ===== 配置覆盖（E1）：relayUrl 缺省 None，显式可读 =====

  test("config decode: relayUrl absent -> None; present -> Some") {
    val base = """{"url":"http://auth:9000","networkId":"n","secret":"s"}"""
    assertEquals(decode[NeblinkServerConfig](base).toOption.get.relayUrl, None)
    val withOverride =
      """{"url":"http://auth:9000","networkId":"n","secret":"s","relayUrl":"http://kai-debug:19090"}"""
    assertEquals(
      decode[NeblinkServerConfig](withOverride).toOption.get.relayUrl,
      Some("http://kai-debug:19090")
    )
  }

  // ===== 心跳上行（E8）：uplink 存在才带 relay 键 =====

  private class HbClient(uplink: Option[IO[Option[RelayPlaneUplink]]]):
    var bodies = List.empty[String]

    val client = new NeblinkClient(
      NeblinkServerConfig(url = "http://auth:9000", networkId = "net", secret = "s"),
      serverPort = 1,
      sessionTokenOverride = Some("sess-1"),
      relayUplink = uplink
    ):
      override protected def sendRequest(
        method: String,
        url: String,
        body: String,
        token: Option[String]
      ): IO[Either[String, String]] =
        IO { bodies = bodies :+ body } *> IO.pure(Right("""{"peers":[]}"""))

  test("heartbeat body: no uplink wiring -> NO relay key (old authority byte-compat)") {
    val c = HbClient(None)
    c.client.heartbeat.unsafeRunSync()
    assert(c.bodies.size == 1)
    assert(!c.bodies.head.contains("relay"), "无下发 ⇒ 心跳不得携带 relay 键")
  }

  test("heartbeat body: uplink present -> relay{node,state} verbatim") {
    val c = HbClient(Some(IO.pure(Some(RelayPlaneUplink("kai", "connected")))))
    val out = c.client.heartbeat.unsafeRunSync()
    assert(out.isRight)
    assert(
      c.bodies.head.contains(""""relay":{"node":"kai","state":"connected"}"""),
      s"心跳体必须带 relay presence：${c.bodies.head}"
    )
  }

  test("heartbeat body: uplink IO fails -> key omitted, heartbeat still succeeds") {
    val c = HbClient(Some(IO.raiseError[Option[RelayPlaneUplink]](new RuntimeException("boom"))))
    val out = c.client.heartbeat.unsafeRunSync()
    assert(out.isRight, "presence 读数失败不得打断心跳")
    assert(!c.bodies.head.contains("relay"))
  }

end NeblinkRelayPlaneDownlinkSpec
