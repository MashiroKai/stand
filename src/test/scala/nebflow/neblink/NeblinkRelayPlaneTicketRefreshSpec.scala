package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.neblink.core.*

import scala.concurrent.duration.*

/**
 * KAI 分流双平面（台账 #5760 P3，设计稿 E3）—— 设备中继票的签发/续期/自愈钉子。
 * 全 stub 传输（零真实网络）。判据：
 *   - hint 点续票（非 exp 判定）+ 缓存命中零网络；
 *   - 会话拒收 ⇒ ensureFreshSession 后**恰一次**重取；
 *   - `binding_revoked` 终态 ⇒ 不自愈、不重试；
 *   - 无票冷启动失败 ⇒ 60s 负缓存（防每块 transfer 一次注定失败的打点）。
 */
class NeblinkRelayPlaneTicketRefreshSpec extends FunSuite:

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    NeblinkSingleFlight.resetForTest()

  private val dl300 = RelayDownlink(
    1,
    "https://auth",
    List(RelayNodeInfo("kai", "http://node:19090", List("tunnel", "exec", "transfer"))),
    "/api/device/relay-ticket",
    300,
    240
  )

  private class MintClient(
    dl: Option[RelayDownlink],
    ticketReply: () => Either[String, String],
    loginReply: Either[String, String] = Right("""{"token":"sess-fresh","networkId":"n","deviceId":"d","peers":[]}""")
  ):
    case class Call(method: String, url: String, body: String, token: Option[String])
    val calls = scala.collection.mutable.ListBuffer.empty[Call]

    val client = new NeblinkClient(
      NeblinkServerConfig(url = "http://auth:9000", networkId = "net", secret = "s"),
      serverPort = 1,
      // 签票腿鉴权 = 设备会话 Bearer ⇒ 桩里必须先有会话（生产由登录写入）。
      sessionTokenOverride = Some("sess-1"),
      identity = Some(IO.pure(DeviceIdentity("dev-1", "qa-host", "macos")))
    ):
      override protected def sendRequest(
        method: String,
        url: String,
        body: String,
        token: Option[String]
      ): IO[Either[String, String]] =
        IO { calls += Call(method, url, body, token) } *>
          IO(url match
            case u if u.endsWith("/relay-ticket") => ticketReply()
            case _ => loginReply)

  private def ticketOk(id: String) = Right(
    s"""{"ticket":"$id","nodeName":"kai","url":"http://node:19090","expiresAt":"2026-12-22T03:30:00Z"}"""
  )

  test("no downlink -> no ticket, zero network") {
    val c = MintClient(None, () => ticketOk("tk-1"))
    val out = c.client.currentRelayTicket.unsafeRunSync()
    assertEquals(out, None)
    assertEquals(c.calls.size, 0, "无下发 ⇒ 零请求（单平面现状）")
  }

  test("mint success -> cached; second read within hint window hits cache (1 POST total)") {
    var count = 0
    val c = MintClient(
      Some(dl300),
      () =>
        count += 1; ticketOk(s"tk-$count")
    )
    c.client.setRelayDownlinkForSpec(Some(dl300))
    val first = c.client.currentRelayTicket.unsafeRunSync()
    assert(first.isDefined)
    assertEquals(first.get.ticket, "tk-1")
    val second = c.client.currentRelayTicket.unsafeRunSync()
    assertEquals(second.get.ticket, "tk-1", "hint 窗口内必须命中缓存")
    val posts = c.calls.filter(_.url.endsWith("/relay-ticket"))
    assertEquals(posts.size, 1, "缓存命中 ⇒ 零新请求")
    // 签票请求形状（P1 契约）：nodeName + 全设备面 scopes，Bearer = 设备会话。
    assert(posts.head.body.contains(""""nodeName":"kai"""") && posts.head.body.contains("tunnel"))
    assertEquals(posts.head.token, Some("sess-1"), "签票腿 Bearer = 设备会话（权威面）")
  }

  test("refreshHintSec=0 -> every read re-mints (rolling renewal rhythm observable)") {
    val dl = dl300.copy(refreshHintSec = 0)
    var count = 0
    val c = MintClient(
      Some(dl),
      () =>
        count += 1; ticketOk(s"tk-$count")
    )
    c.client.setRelayDownlinkForSpec(Some(dl))
    val a = c.client.currentRelayTicket.unsafeRunSync()
    val b = c.client.currentRelayTicket.unsafeRunSync()
    assertEquals(a.get.ticket, "tk-1")
    assertEquals(b.get.ticket, "tk-2", "hint=0 ⇒ 立即到续票点，重签")
  }

  test("mint 401 (session rejected) -> one self-heal login + exactly ONE re-mint") {
    var count = 0
    val c = new MintClient(
      Some(dl300),
      () =>
        count += 1; if count == 1 then Left("HTTP 401: Invalid or expired token") else ticketOk("tk-2")
    )
    c.client.setRelayDownlinkForSpec(Some(dl300))
    val out = c.client.currentRelayTicket.unsafeRunSync()
    assert(out.isDefined, "自愈后重取必须成功")
    assertEquals(out.get.ticket, "tk-2")
    val ticketPosts = c.calls.filter(_.url.endsWith("/relay-ticket"))
    assertEquals(ticketPosts.size, 2, "401 ⇒ 恰一次重取（E3 单发语义）")
    assert(c.calls.exists(_.url.endsWith("/api/device/login")), "自愈腿必须发生一次会话重登")
  }

  test("mint binding_revoked (terminal 401) -> NO heal, NO retry, None") {
    val c = MintClient(
      Some(dl300),
      () => Left("""HTTP 401: {"error":"binding_revoked","terminal":true}""")
    )
    c.client.setRelayDownlinkForSpec(Some(dl300))
    val out = c.client.currentRelayTicket.unsafeRunSync()
    assertEquals(out, None)
    assertEquals(c.calls.count(_.url.endsWith("/relay-ticket")), 1, "终态不得重试")
    assert(!c.calls.exists(_.url.endsWith("/api/device/login")), "重登无解 ⇒ 绝不触发自愈")
  }

  test("mint 404 (plane unconfigured) -> None + cooldown: immediate retry hits NO network") {
    val c = MintClient(Some(dl300), () => Left("""HTTP 404: {"error":"relay_not_configured"}"""))
    c.client.setRelayDownlinkForSpec(Some(dl300))
    val first = c.client.currentRelayTicket.unsafeRunSync()
    assertEquals(first, None)
    val postsAfterFirst = c.calls.count(_.url.endsWith("/relay-ticket"))
    val second = c.client.currentRelayTicket.unsafeRunSync()
    assertEquals(second, None)
    assertEquals(
      c.calls.count(_.url.endsWith("/relay-ticket")),
      postsAfterFirst,
      "无票冷启动失败 ⇒ 60s 负缓存内零新请求（防打点风暴）"
    )
  }

  test("bearer seam: ticket value passes through verbatim") {
    val c = MintClient(Some(dl300), () => ticketOk("tk-bearer"))
    c.client.setRelayDownlinkForSpec(Some(dl300))
    val bearer = c.client.currentRelayTicketBearer.unsafeRunSync()
    assertEquals(bearer, Some("tk-bearer"))
  }

end NeblinkRelayPlaneTicketRefreshSpec
