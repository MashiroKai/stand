package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.neblink.core.*

import java.util.concurrent.atomic.{AtomicBoolean, AtomicInteger}

/**
 * 热更 #3（2026-12-14，「对账腿不触发重登」）：群 Bot 对账腿（`NeblinkClient.myGroupBots`
 * → `GroupBotReconciler`，启动即跑 + 每 60s 一拍）上的鉴权类失败必须**就地降级** ——
 * 不静默重登、不发 `api-auth-reject`、不触发凭据拒收上报；全局判据
 * `sessionRecoverable` 逐字不动。
 *
 * 修前事故链（生产 :6138，2026-12-14 10:10 起 60s 一轮自踢）：线上服务端尚无
 * `/api/my-group-bots` 路由，请求落兜底路由恒得 403 `{"error":"Invalid or expired
 * token"}`；`withSession` 的 selfHeal 判据（401，或 403 且体含 `token`）恰好命中 ⇒
 * 每拍静默重登；服务端「同设备一活会话」策略下重登 kick 旧会话 ⇒ relay 隧道出入站
 * 校验失败关闭（1006）重连 —— 对账循环自己制造了会话振荡。
 *
 * 钉两层（镜像 `NeblinkClientSessionHealSpec` 的分层）：
 *  - 对账腿：403-token（生产兜底路由原文）/ 401 / 业务 403 全部原地 `Left`，login
 *    计数不涨（无重登、无重放）；
 *  - 负控：同响应（403 + 体含 `token`）下原本允许自愈的腿（`listFriends`）行为
 *    不变 —— 一次 selfHeal 重登 + 重放（既有 `NeblinkClientSessionHealSpec`
 *    "chain: kicked session -> ONE silent re-login -> replay succeeds" 同律）。
 */
class NeblinkClientReconcileNoReloginSpec extends FunSuite:

  /** 生产兜底路由 403 原文（体含 `token` —— 修前 selfHeal 判据恰好命中它）。 */
  private val Fallback403 = "HTTP 403: {\"error\":\"Invalid or expired token\"}"
  private val Unauthorized401 = "HTTP 401: unauthorized"
  private val Business403 = "HTTP 403: {\"error\":\"not_blocker\"}"
  private val SessionOk =
    """{"token":"fresh-sess","networkId":"net","deviceId":"qa-device","peers":[]}"""
  private val FriendsOk = """{"friends":[],"incoming":[],"outgoing":[]}"""

  private val cfg = NeblinkServerConfig(
    url = "http://127.0.0.1:1", // never contacted — the transport is stubbed
    networkId = "net",
    secret = "s",
    deviceToken = Some("device-token")
  )

  private val ident = DeviceIdentity(
    deviceId = "qa-device",
    deviceName = "qa-host",
    platform = "macos"
  )

  /**
   * Stub transport state machine（镜像 `NeblinkClientSessionHealSpec.HealClient`）：
   *  - `/api/device/session`：登录/重登计数器（`logins`）——对账腿的钉子就是
   *    「此计数只含启动登录一次」；成功即清 kick；
   *  - 其余端点按 `apiMode` 作答（`fallback403` = 生产兜底 403 原文；`auth401`；
   *    `business403`；`friendsOk` = 200 供负控重放成功）。`apiCalls` 计 API 端
   *    请求数（首拍 + 可能的重放）。
   */
  private class ReconcileClient(apiMode: String, kickAware: Boolean = false):
    val logins = new AtomicInteger(0)
    val apiCalls = new AtomicInteger(0)
    val credentialReports = new AtomicInteger(0)
    val kicked = new AtomicBoolean(false)

    // 🔴 局部别名：构造参数里引用「正在构造中的外围类字段」会让 Scala 3.5.2 给匿名
    // 子类发出 super 前读自身字段的字节码（VerifyError: Bad type on operand stack，
    // 实测）；先落成局部 val（按构造参数捕获）再进构造参数即绕开。
    val client: NeblinkClient =
      val reports = credentialReports
      new NeblinkClient(
        cfg,
        serverPort = 1,
        identity = Some(IO.pure(ident)),
        onCredentialRejected = Some(IO(reports.incrementAndGet()).void)
      ):
        override protected def sendRequest(
          method: String,
          url: String,
          body: String,
          token: Option[String]
        ): IO[Either[String, String]] =
          if url.endsWith("/api/device/session") then
            IO(logins.incrementAndGet()).flatMap { _ =>
              IO(kicked.set(false)).as(Right(SessionOk))
            }
          else
            IO(apiCalls.incrementAndGet()).flatMap { _ =>
              if kickAware && kicked.get() then IO.pure(Left(Fallback403))
              else
                apiMode match
                  case "fallback403" => IO.pure(Left(Fallback403))
                  case "auth401"     => IO.pure(Left(Unauthorized401))
                  case "business403" => IO.pure(Left(Business403))
                  case "friendsOk"   => IO.pure(Right(FriendsOk))
            }

    /** 测试入口：启动登录（活会话），随后按需置 kick（负控用）。 */
    def loginThenKick(): Unit =
      client.login("qa-device", "qa-host", "macos", Nil).unsafeRunSync()
      kicked.set(true)
  end ReconcileClient

  // ===== 对账腿：鉴权类失败就地降级（热更 #3 主钉） =====

  test("reconcile leg: fallback-route 403 (token in body) -> degrade Left, NO silent re-login, NO replay") {
    val c = ReconcileClient("fallback403")
    c.client.login("qa-device", "qa-host", "macos", Nil).unsafeRunSync() // startup login

    val out = c.client.myGroupBots.unsafeRunSync()

    assertEquals(out, Left(Fallback403), "auth failure surfaces as-is — the per-beat degrade path")
    assertEquals(c.logins.get(), 1, "startup login only — the heal (silent re-login) must NOT fire")
    assertEquals(c.apiCalls.get(), 1, "no replay attempt")
    assertEquals(
      c.credentialReports.get(),
      0,
      "credential-rejected report lives on the login leg — zero logins beyond startup must mean zero reports"
    )
  }

  test("reconcile leg: 401 -> degrade Left, NO silent re-login (auth-class failure, body irrelevant)") {
    val c = ReconcileClient("auth401")
    c.client.login("qa-device", "qa-host", "macos", Nil).unsafeRunSync()

    val out = c.client.myGroupBots.unsafeRunSync()

    assertEquals(out, Left(Unauthorized401))
    assertEquals(c.logins.get(), 1, "401 on the reconcile leg must NOT trigger a re-login either")
    assertEquals(c.apiCalls.get(), 1)
  }

  test("reconcile leg: business 403 (no token in body) -> degrade Left, NO silent re-login") {
    val c = ReconcileClient("business403")
    c.client.login("qa-device", "qa-host", "macos", Nil).unsafeRunSync()

    val out = c.client.myGroupBots.unsafeRunSync()

    assertEquals(out, Left(Business403))
    assertEquals(c.logins.get(), 1)
    assertEquals(c.apiCalls.get(), 1)
  }

  // ===== 负控：允许自愈的腿在同样响应下行为不变 =====

  test("negative control: listFriends under the same 403-token shape still self-heals (one re-login + replay)") {
    val c = ReconcileClient("friendsOk", kickAware = true)
    c.loginThenKick() // startup login，随后服务端 kick（one-live-session 政策）

    val out = c.client.listFriends.unsafeRunSync()

    assert(out.isRight, s"the control leg must still heal and replay: $out")
    assertEquals(c.logins.get(), 2, "startup + exactly ONE silent re-login — unchanged by this hotfix")
    assertEquals(c.apiCalls.get(), 2, "kicked attempt + one replay")
  }

end NeblinkClientReconcileNoReloginSpec
