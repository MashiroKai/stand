package nebflow.gateway

import cats.effect.IO
import com.comcast.ip4s.*
import munit.CatsEffectSuite
import nebflow.neblink.portal.{ConsoleTicketStore, PortalHostFaces}
import nebflow.shared.NebflowLogger
import org.http4s.{Header, Method, Request, Response, Status, Uri}
import org.typelevel.ci.CIString

/**
 * WS 握手凭据与 REST 统一（作者 2026-12-14 20:15 令「页面连接与接口的登录凭据统一」）。
 *
 * == 缺陷（2026-12-14 18:55:15 现场）==
 *
 * 页面开在环回直连腿（本地环回端口）：REST 带 `Authorization: Bearer`
 * （localStorage 的本机 file token）照常可用，而 `/ws` 握手被拒——被拒那一发
 * **完全没有 Cookie 头**（WsHandshakeDiagnostics 摘要为证），浏览器又无法给
 * `new WebSocket()` 加 Authorization 头 ⇒「消息能发、面板连不上、永远加载中」。
 *
 * == 本测钉的契约 ==
 *
 *  1. **新路径（修法）**：用 file token Bearer 调既有铸票面 `POST /api/auth/console-ticket`
 *     → 既有兑换面 `GET /?ticket=` → 会话 cookie → 该 cookie 让 `/ws` 握手通过
 *     （`WsAuth` 判据返回 ViaSession，origin=local-ticket）。全程零新鉴权轨。
 *  2. **旧路径不变**：会话 cookie 直连仍是第一条通过的路；CLI 式 Bearer 头
 *     （非浏览器客户端）仍以 bearer 轨通过；错 Bearer 仍拒。
 *  3. **不弱化**：无 cookie 无 Authorization ⇒ 仍拒（不存在无鉴权的 WS）；
 *     铸票面只认 file token（会话 cookie 铸不出票 ⇒ 没有续命链）；
 *     local-ticket 会话在非环回腿上仍被 `localTicketOnLeg` 拒。
 */
class WsHandshakeCredentialUnificationSpec extends CatsEffectSuite:

  private val logger = NebflowLogger.forName("test")
  private val sessions = GatewaySessionStore.unsafeCreate()
  private val fileToken = "file-token-for-ws-unification-spec"
  private val localIp = ip"127.0.0.1"
  private val testHostPort = nebflow.testsupport.TestPort.free()
  private val remoteIp = ip"203.0.113.9"

  private def mkFaces(store: ConsoleTicketStore): PortalHostFaces =
    val faces = new PortalHostFaces(gatewayPort = 6138)
    faces.bindConsoleTicketFace(
      PortalHostFaces.ConsoleTicketFace(
        isUnbound = IO.pure(false),
        verifyAndConsume = t => store.verifyAndConsume(t),
        mintLocalTicket = store
          .issue(
            ConsoleTicketStore.LocalAccountSub,
            "qa-device",
            ConsoleTicketStore.OriginLocalTicket,
            Some(ConsoleTicketStore.LocalTicketTtlSeconds)
          )
          .map(Right(_))
      )
    )
    faces

  private def adminRoutes(faces: PortalHostFaces) =
    AuthAdminRoutes.routes(cats.effect.Ref.unsafe[IO, String](fileToken), sessions, faces, logger)

  private def redeemRoutes(faces: PortalHostFaces) =
    ConsoleTicketRoutes.ticketRoutes(sessions, faces, IO.pure("net-1"), logger)

  private def raw(name: String, value: String): Header.Raw = Header.Raw(CIString(name), value)

  /** socket 腿 = 服务器接受的对端地址（唯一可信的环回判据来源）。 */
  private def withRemote(req: Request[IO], ip: IpAddress): Request[IO] =
    req.withAttribute(
      Request.Keys.ConnectionInfo,
      Request.Connection(
        local = SocketAddress(localIp, port"6138"),
        remote = SocketAddress(ip, port"54321"),
        secure = false
      )
    )

  private def mintTicket(faces: PortalHostFaces, authToken: Option[String]): IO[(Status, String)] =
    val plain = Request[IO](method = Method.POST, uri = Uri.unsafeFromString("/auth/console-ticket"))
    val req = authToken.fold(plain)(t => plain.putHeaders(raw("Authorization", s"Bearer $t")))
    adminRoutes(faces)(req).value.flatMap {
      case None => IO.pure((Status.NotFound, ""))
      case Some(resp) => resp.bodyText.compile.string.map(body => (resp.status, body))
    }

  private def sessionCookieFrom(faces: PortalHostFaces, ticket: String): IO[String] =
    val req = withRemote(
      Request[IO](
        method = Method.GET,
        uri = Uri.unsafeFromString(s"/?ticket=$ticket"),
        headers = org.http4s.Headers(raw("Host", s"127.0.0.1:$testHostPort"))
      ),
      localIp
    )
    redeemRoutes(faces)(req).value.map { respOpt =>
      val resp = respOpt.getOrElse(fail("the redemption face must match a ?ticket= GET"))
      assertEquals(resp.status, Status.SeeOther, "redemption answers 303 (criterion 4)")
      resp.headers.headers
        .filter(_.name.toString.equalsIgnoreCase("Set-Cookie"))
        .map(_.value)
        .headOption
        .map(v => v.substring(0, v.indexOf(';')))
        .getOrElse(fail("redemption must set the session cookie"))
    }

  /** 被拒握手的那一发：无 Authorization（浏览器不可能带），可选 Cookie。 */
  private def wsHandshake(remote: IpAddress, cookie: Option[String], authToken: Option[String]): Request[IO] =
    val base = withRemote(
      Request[IO](
        method = Method.GET,
        uri = Uri.unsafeFromString("/ws?clientId=abc"),
        headers = org.http4s.Headers(
          raw("Host", s"127.0.0.1:$testHostPort"),
          raw("Origin", s"http://127.0.0.1:$testHostPort"),
          raw("Upgrade", "websocket"),
          raw(
            "User-Agent",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"
          )
        )
      ),
      remote
    )
    val withCookie = cookie.fold(base)(c => base.putHeaders(raw("Cookie", c)))
    authToken.fold(withCookie)(t => withCookie.putHeaders(raw("Authorization", s"Bearer $t")))

  private def authenticateWs(req: Request[IO]): IO[Option[Credential]] =
    GatewayAuth.authenticate(req, fileToken, sessions, GatewayAuth.Rails.WsAuth)

  // ── 1. 新路径：file token → 铸票 → 兑换 → cookie → /ws 通过 ────────────────

  test("新路径: 本机 file token Bearer ⇒ 既有铸票面出票 ⇒ 兑换出会话 cookie ⇒ /ws 握手通过"):
    val store = ConsoleTicketStore.unsafeCreate()
    val faces = mkFaces(store)
    for
      // 修前的现场形态（环回腿、无 cookie、无 Authorization）必须先被钉死
      before <- authenticateWs(wsHandshake(localIp, None, None))
      _ = assertEquals(before, None, "无凭据的握手必须被拒（红线：不存在无鉴权的 WS）")
      minted <- mintTicket(faces, Some(fileToken))
      _ = assertEquals(minted._1, Status.Ok, clues(minted._2))
      _ = assert(!minted._2.contains(fileToken), "铸票应答绝不回显 file token")
      ticket = io.circe.parser
        .parse(minted._2)
        .toOption
        .flatMap(_.hcursor.get[String]("ticket").toOption)
        .getOrElse("")
      _ = assert(ticket.nonEmpty, clues(minted._2))
      cookie <- sessionCookieFrom(faces, ticket)
      // 修后：同一发握手带上这张 cookie ⇒ 通过，且走会话轨
      after <- authenticateWs(wsHandshake(localIp, Some(cookie), None))
      _ = assert(after.isDefined, "会话 cookie 必须让 WS 握手通过")
      _ = assert(after.exists(_.isInstanceOf[Credential.ViaSession]), s"rail must be session: $after")
      origin = after.collect { case Credential.ViaSession(r) => r.origin }
      _ = assertEquals(origin, Some(GatewaySessionStore.OriginLocalTicket), "新路径建立的会话 = local-ticket")
    yield ()
    end for

  // ── 2. 旧路径：会话 cookie 直连 / CLI Bearer 头都不变 ──────────────────────

  test("旧路径: 既有会话 cookie 直连照样通过（第一条通过的轨，不变）"):
    for
      rec <- sessions.create("logto|user-1", GatewaySessionStore.OriginRelayMint, "net-1")
      cookie = s"${GatewaySessionStore.CookieName}=${rec.sessionId}"
      got <- authenticateWs(wsHandshake(localIp, Some(cookie), None))
      _ = assert(got.exists(_.isInstanceOf[Credential.ViaSession]), s"session rail must keep working: $got")
    yield ()

  test("旧路径: 非浏览器客户端（CLI）带 Bearer 头仍以 bearer 轨通过"):
    for
      got <- authenticateWs(wsHandshake(localIp, None, Some(fileToken)))
      _ = assert(got.isDefined, "file-token Bearer must keep working on the WS face")
      _ = assertEquals(got.map(_.railName), Some("bearer"))
    yield ()

  test("旧路径: 错 Bearer 头 + 无 cookie ⇒ 仍拒（rail 不放宽）"):
    for
      got <- authenticateWs(wsHandshake(localIp, None, Some("wrong-token")))
      _ = assertEquals(got, None)
    yield ()

  // ── 3. 不弱化：铸票面只认 file token；local-ticket 会话仍绑定环回腿 ────────

  test("不弱化: 会话 cookie / 无凭据 调铸票面一律被拒（铸不出票 ⇒ 没有续命链）"):
    val store = ConsoleTicketStore.unsafeCreate()
    val faces = mkFaces(store)
    for
      rec <- sessions.create("logto|user-2", GatewaySessionStore.OriginRelayMint, "net-1")
      cookieOnly = Request[IO](method = Method.POST, uri = Uri.unsafeFromString("/auth/console-ticket"))
        .putHeaders(raw("Cookie", s"${GatewaySessionStore.CookieName}=${rec.sessionId}"))
      denied <- adminRoutes(faces)(cookieOnly).value.map(_.map(_.status))
      _ = assertEquals(denied, Some(Status.Forbidden), "Rails.BearerFileOnly：只有 file token 能铸票")
      none <- mintTicket(faces, None).map(_._1)
      _ = assertEquals(none, Status.Forbidden, "无 Bearer ⇒ 同样拒绝")
    yield ()

  test("不弱化: local-ticket 会话在非环回腿上仍被拒（重放搬去隧道/LAN 无效）"):
    for
      rec <- sessions.create(
        ConsoleTicketStore.LocalAccountSub,
        GatewaySessionStore.OriginLocalTicket,
        "net-1"
      )
      cookie = s"${GatewaySessionStore.CookieName}=${rec.sessionId}"
      loopback <- authenticateWs(wsHandshake(localIp, Some(cookie), None))
      _ = assert(loopback.isDefined, "环回腿：local-ticket 会话作数（本机控制台的合法腿）")
      offLeg <- authenticateWs(wsHandshake(remoteIp, Some(cookie), None))
      _ = assertEquals(offLeg, None, "非环回腿：local-ticket 会话必须被拒（腿绑定不变）")
    yield ()

end WsHandshakeCredentialUnificationSpec
