package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.neblink.core.*

import scala.concurrent.duration.*

/**
 * KAI 分流双平面（台账 #5760 P3，设计稿 E7/R2）—— transfer 大流量切面分派钉子。
 * 全 stub 传输（零真实网络）。判据：
 *   - 未装配数据面 ⇒ 恒 serverOrigin + 会话 Bearer（现状逐字节，兼容矩阵回归钉）；
 *   - 装配 + 有票 ⇒ 节点 origin + **票** Bearer（票 ≠ 会话——票打权威落 403，
 *     会话打节点落 401 relay_ticket_*）；
 *   - 404 `relay_target_absent` ⇒ 本请求立即回落权威重放（R2，单请求级）；
 *   - 节点 401（票过期）⇒ 重取票恰一次后重试节点；重取失败 ⇒ 回落权威；
 *   - 🔴 数据面 401 **绝不**触发 ensureFreshSession（重登踢控制隧道 = 401 弹跳
 *     根源）。
 */
class NeblinkRelayPlaneRestPickSpec extends FunSuite:

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    NeblinkSingleFlight.resetForTest()

  private val AuthOrigin = "http://auth:9000"
  private val NodeOrigin = "http://node:19090"

  private val dl = RelayDownlink(
    1,
    "https://auth",
    List(RelayNodeInfo("kai", NodeOrigin, List("tunnel", "exec", "transfer"))),
    "/api/device/relay-ticket",
    300,
    3600 // hint 窗口内 ⇒ 一次签票全测试复用
  )

  private val TargetAbsent =
    Left("""HTTP 404: {"error":"relay_target_absent","reason":"relay_target_absent"}""")

  private class PickClient(
    relayPlaneOrigin: Option[IO[Option[String]]],
    seedDownlink: Boolean,
    ticketReplies: List[Either[String, String]] = List(Right(ticketJson("tk-1"))),
    nodeReplies: List[Either[String, String]] = List(Right(outputJson)),
    authExecReply: Either[String, String] = Right(outputJson)
  ):
    case class Call(method: String, url: String, body: String, token: Option[String])
    val calls = scala.collection.mutable.ListBuffer.empty[Call]
    private var ticketIdx = 0
    private var nodeIdx = 0
    val client = new NeblinkClient(
      NeblinkServerConfig(url = AuthOrigin, networkId = "net", secret = "s"),
      serverPort = 1,
      sessionTokenOverride = Some("sess-1"),
      relayPlaneOrigin = relayPlaneOrigin
    ):
      override protected def sendRequest(
        method: String,
        url: String,
        body: String,
        token: Option[String]
      ): IO[Either[String, String]] =
        IO { calls += Call(method, url, body, token) } *>
          IO(url match
            case u if u.startsWith(s"$NodeOrigin/api/relay/") =>
              val r = nodeReplies(math.min(nodeIdx, nodeReplies.size - 1))
              nodeIdx += 1
              r
            case u if u.endsWith("/relay-ticket") =>
              val r = ticketReplies(math.min(ticketIdx, ticketReplies.size - 1))
              ticketIdx += 1
              r
            case _ => authExecReply
          )

      // 分块/探针腿按调用传超时 ⇒ 走 sendRequestTimed；桩里同样接管（否则真 HTTP）。
      override protected def sendRequestTimed(
        method: String,
        url: String,
        body: String,
        token: Option[String],
        timeout: FiniteDuration
      ): IO[Either[String, String]] =
        sendRequest(method, url, body, token)

    if seedDownlink then client.setRelayDownlinkForSpec(Some(dl))

    def ticketCalls: Vector[Call] = calls.toVector.filter(_.url.endsWith("/relay-ticket"))
    def nodeCalls: Vector[Call] = calls.toVector.filter(_.url.startsWith(s"$NodeOrigin/api/relay/"))
    def authCalls: Vector[Call] =
      calls.toVector.filter(c => c.url.startsWith(s"$AuthOrigin/api/relay/"))

  private def ticketJson(id: String): String =
    s"""{"ticket":"$id","nodeName":"kai","url":"$NodeOrigin","expiresAt":"2026-12-22T03:30:00Z"}"""

  // FileTransfer get/put 共用的 exec 输出（get 需要 content 键，put 读 size）。
  private def outputJson: String = """{"output":"{\"content\":\"QQ==\",\"size\":7}","error":""}"""

  // ===== 现状回归钉：未装配数据面 ⇒ 既有路径逐字节 =====

  test("feature OFF (relayPlaneOrigin=None) -> serverOrigin + SESSION bearer (status quo)") {
    val c = PickClient(relayPlaneOrigin = None, seedDownlink = false)
    val out = c.client.relayTransferPut("tgt", "/f.txt", "abc", overwrite = true).unsafeRunSync()
    assert(out.isRight)
    assertEquals(c.nodeCalls.size, 0, "未装配 ⇒ 零节点请求")
    assertEquals(c.authCalls.size, 1)
    assertEquals(c.authCalls.head.url, s"$AuthOrigin/api/relay/tgt/exec")
    assertEquals(c.authCalls.head.token, Some("sess-1"), "既有路径 = 会话 Bearer + withSession 自愈")
    assertEquals(c.ticketCalls.size, 0, "未装配 ⇒ 零签票请求")
  }

  test("plane read None (no downlink) -> falls back to serverOrigin + session") {
    val c = PickClient(relayPlaneOrigin = Some(IO.pure(None)), seedDownlink = false)
    val out = c.client.relayTransferGet("tgt", "/f.txt").unsafeRunSync()
    assert(out.isRight)
    assertEquals(c.authCalls.size, 1)
    assertEquals(c.authCalls.head.token, Some("sess-1"))
  }

  // ===== 数据面正腿：节点 origin + 票 Bearer =====

  test("plane ON + ticket -> node origin + TICKET bearer; second call reuses cache") {
    val c = PickClient(
      relayPlaneOrigin = Some(IO.pure(Some(NodeOrigin))),
      seedDownlink = true
    )
    val a = c.client.relayTransferGet("tgt", "/a.txt").unsafeRunSync()
    val b = c.client.relayTransferGet("tgt", "/b.txt").unsafeRunSync()
    assert(a.isRight && b.isRight)
    assertEquals(a.toOption.get, ("QQ==", 7L), "FileTransfer get 输出解析（content/size）")
    assertEquals(c.nodeCalls.size, 2)
    assertEquals(c.nodeCalls.head.url, s"$NodeOrigin/api/relay/tgt/exec")
    assertEquals(c.nodeCalls.head.token, Some("tk-1"), "节点腿 = 票 Bearer（透传）")
    assertEquals(c.ticketCalls.size, 1, "hint 窗口内缓存命中 ⇒ 一次签票")
    // 节点腿绝不带会话自愈闸（withSession 不在节点腿路径上）
    assert(!c.authCalls.exists(_.url.contains("/api/relay/")), "数据面在位时 transfer 不得打权威")
  }

  test("R2: node 404 relay_target_absent -> THIS request replays on authority with session") {
    val c = PickClient(
      relayPlaneOrigin = Some(IO.pure(Some(NodeOrigin))),
      seedDownlink = true,
      nodeReplies = List(TargetAbsent)
    )
    val out = c.client.relayTransferPut("tgt", "/f.txt", "abc", overwrite = true).unsafeRunSync()
    assert(out.isRight, "R2 回放必须成功")
    assertEquals(c.nodeCalls.size, 1)
    assertEquals(c.authCalls.size, 1, "404 target_absent ⇒ 权威重放恰一次")
    assertEquals(c.authCalls.head.token, Some("sess-1"), "权威腿 = 会话 Bearer（票打权威落 403）")
  }

  test("node 401 (ticket expired) -> re-mint EXACTLY ONCE then retry node") {
    val c = PickClient(
      relayPlaneOrigin = Some(IO.pure(Some(NodeOrigin))),
      seedDownlink = true,
      ticketReplies = List(Right(ticketJson("tk-old")), Right(ticketJson("tk-new"))),
      nodeReplies = List(
        Left("""HTTP 401: {"error":"Invalid or expired relay ticket","reason":"relay_ticket_expired"}"""),
        Right(outputJson) // 重试节点成功
      )
    )
    val out = c.client.relayTransferProbe("tgt", "/f.txt", 10.seconds).unsafeRunSync()
    assert(out.isRight)
    assertEquals(c.ticketCalls.size, 2, "401 ⇒ 恰一次重签")
    assertEquals(c.nodeCalls.size, 2)
    assertEquals(c.nodeCalls(1).token, Some("tk-new"), "重试节点必须带新票")
    assert(c.authCalls.isEmpty, "票自愈路径不落权威（会话自愈只允许发生在签票腿内部）")
  }

  test("node 401 + re-mint fails -> authority replay (never ensureFreshSession on data face)") {
    val c = PickClient(
      relayPlaneOrigin = Some(IO.pure(Some(NodeOrigin))),
      seedDownlink = true,
      ticketReplies = List(Right(ticketJson("tk-old")), Left("""HTTP 503: {"error":"relay_ticket_key_missing"}""")),
      nodeReplies = List(Left("""HTTP 401: {"error":"Invalid or expired relay ticket"}"""))
    )
    val out = c.client.relayTransferPut("tgt", "/f.txt", "abc", overwrite = true).unsafeRunSync()
    assert(out.isRight, "重签失败 ⇒ 权威腿兜底，transfer 不死")
    assertEquals(c.ticketCalls.size, 2)
    assertEquals(c.authCalls.size, 1)
    assertEquals(c.authCalls.head.token, Some("sess-1"))
    assert(!c.calls.exists(_.url.endsWith("/api/device/login")), "数据面 401 绝不触发会话重登")
  }

  test("no ticket at all (mint cooldown) -> straight to authority replay") {
    val c = PickClient(
      relayPlaneOrigin = Some(IO.pure(Some(NodeOrigin))),
      seedDownlink = true,
      ticketReplies = List(Left("""HTTP 404: {"error":"relay_not_configured"}"""))
    )
    val out = c.client.relayTransferPut("tgt", "/f.txt", "abc", overwrite = true).unsafeRunSync()
    assert(out.isRight)
    assertEquals(c.ticketCalls.size, 1)
    assertEquals(c.authCalls.size, 1, "无票 ⇒ 权威腿兜底（R2 精神：面断请求不断）")
  }

  test("probe leg uses the same data-plane dispatch (chunk legs carry explicit timeout)") {
    val c = PickClient(
      relayPlaneOrigin = Some(IO.pure(Some(NodeOrigin))),
      seedDownlink = true,
      nodeReplies = List(Right("""{"output":"{\"offset\":0}","error":""}"""))
    )
    val out = c.client.relayTransferProbe("tgt", "/f.txt", 30.seconds).unsafeRunSync()
    assert(out.isRight)
    assertEquals(c.nodeCalls.size, 1, "显式超时的分块/探针腿同样走数据面分派")
  }

end NeblinkRelayPlaneRestPickSpec
