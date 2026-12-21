package nebflow.gateway.static

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.gateway.*
import nebflow.shared.{Branding, TunnelOriginMark}
import org.http4s.{Method, Request, Uri}
import org.typelevel.ci.CIString

import java.nio.charset.StandardCharsets

/**
 * L1 引导读数注入（应用登录逻辑批 · 台账 #5616，作者 2026-12-20 11:47 裁定）——
 * 服务端 half 的注入面钉死（与 [[ClientVersionInjectSpec]] 同族纪律）。
 *
 * 验收对齐（设计文档 §4 L1 批）：
 *  - T1：注入键存在且 URL 正确（环回/LAN 两腿各验一次）→ 用例 ①②④⑤⑧⑨；
 *  - T2 前置：未登录页面可取到读数 → 用例 ③（serve 面集成，未 seated 读数在
 *    served 字节里可取）；引导卡 DOM 属 L2，不在本批（台账边界）。
 *
 * 钉四件事：
 *  ① **注入形态**（`window.__NF_LOGIN_HINT__` 与 `__NF_CLIENT_VERSION__` 同族，
 *     L2 消费面按这个全局名读）：形态一改，L2 静默失明，所以逐字钉；
 *  ② **腿判据单点**：mode 复用 TunnelOriginMark、loopback 复用 LoopbackLeg、
 *     sessionSeated 复用 GatewayAuth 静态面 rail——本 spec 同时钉「环回/LAN/
 *     隧道三腿读数正确」，禁止任何第二实现漂移；
 *  ③ **降级兜底**：无请求上下文 = LAN 直连保守读数 + sessionSeated 键省略
 *     （绝不冒充环回/已登录）；
 *  ④ **URL 单源**：官网三入口由 Branding.loginUrl/portalUrl 派生（login 恒带
 *     🔴 跨仓契约 `next=%2Fportal`，幂等），绝不硬编码第二份域名。
 */
class LoginHintInjectSpec extends FunSuite:

  private def body(resp: org.http4s.Response[IO]): String =
    new String(resp.body.compile.toList.unsafeRunSync().toArray, StandardCharsets.UTF_8)

  private def get(uri: String): Request[IO] = Request[IO](Method.GET, Uri.unsafeFromString(uri))

  /** 附加当前已武装的隧道标记（与 GatewayAuthSpec / ConsoleTicketRoutesSpec 同款）。 */
  private def marked(req: Request[IO]): Request[IO] =
    TunnelOriginMark.arm()
    TunnelOriginMark.armedValue.fold(req) { v =>
      req.putHeaders(org.http4s.Header.Raw(CIString(TunnelOriginMark.headerName), v))
    }

  private def parseTag(tag: String): io.circe.Json =
    val payload = tag
      .stripPrefix("<script>window.__NF_LOGIN_HINT__=")
      .stripSuffix(";</script>")
    io.circe.parser.parse(payload) match
      case Right(json) => json
      case Left(e) => fail(s"tag payload is not JSON: $e\n$tag")

  // ── ① 形态钉死 ──────────────────────────────────────────────────────────
  test("loginHintScriptTagOf: 形态钉死（window.__NF_LOGIN_HINT__ 载体 + JSON 体）"):
    val tag =
      StaticRoutes.loginHintScriptTagOf(StaticRoutes.LoginHintLeg("direct", loopback = true, sessionSeated = None))
    assert(tag.startsWith("<script>window.__NF_LOGIN_HINT__={"), "全局名与载体形态 = L2 消费点配对")
    assert(tag.endsWith(";</script>"), "脚本标签闭合")
    val json = parseTag(tag)
    assertEquals(json.hcursor.get[Int]("v").toOption, Some(StaticRoutes.LoginHint.V), "契约版本在场")
    assertEquals(json.hcursor.get[String]("mode").toOption, Some("direct"))
    assertEquals(json.hcursor.get[Boolean]("loopback").toOption, Some(true))
    assertEquals(json.hcursor.get[String]("access").toOption, Some("loopback"), "direct+环回 ⇒ loopback")
    assert(!json.hcursor.downField("sessionSeated").succeeded, "sessionSeated=None ⇒ 键省略")

  test("sessionSeated 三态：未知 ⇒ 键省略（偏斜安全），已知 ⇒ 布尔在场"):
    val absent = parseTag(StaticRoutes.loginHintScriptTagOf(StaticRoutes.LoginHintLeg("direct", true, None)))
    assert(!absent.hcursor.downField("sessionSeated").succeeded, "服务端判不了 ⇒ 键省略，绝不伪造布尔")
    val no = parseTag(StaticRoutes.loginHintScriptTagOf(StaticRoutes.LoginHintLeg("direct", false, Some(false))))
    assertEquals(no.hcursor.get[Boolean]("sessionSeated").toOption, Some(false))
    val yes = parseTag(StaticRoutes.loginHintScriptTagOf(StaticRoutes.LoginHintLeg("direct", true, Some(true))))
    assertEquals(yes.hcursor.get[Boolean]("sessionSeated").toOption, Some(true))

  // ── ② 腿判据（TunnelOriginMark / LoopbackLeg 单点复用） ─────────────────
  test("环回腿：direct + loopback=true + access=loopback（socket 真值）"):
    val req = SpecRequests.withRemote(get("/"), Some(SpecRequests.LoopbackV4))
    val leg = StaticRoutes.LoginHint.legOf(req, Some(true))
    assertEquals(leg.mode, "direct")
    assertEquals(leg.loopback, true)
    assertEquals(StaticRoutes.LoginHint.accessOf(leg), "loopback")

  test("LAN 腿：direct + loopback=false + access=lan（降级读数，正路径仍指门户）"):
    val req = SpecRequests.withRemote(get("/"), Some(SpecRequests.Lan))
    val leg = StaticRoutes.LoginHint.legOf(req, Some(false))
    assertEquals(leg.mode, "direct")
    assertEquals(leg.loopback, false)
    assertEquals(StaticRoutes.LoginHint.accessOf(leg), "lan")

  test("门户回环腿（隧道标记）：mode=relay + access=portal（环回 socket 也算门户脸）"):
    // 隧道桥对 WS 是真环回 socket、对 HTTP 是 remote=None——两种形态都按标记判。
    val plain = get("/")
    val loopbackReq = SpecRequests.withRemote(plain, Some(SpecRequests.LoopbackV4))
    assertEquals(StaticRoutes.LoginHint.legOf(plain, None).mode, "direct", "对照：标记缺席 = 直连腿")
    assertEquals(StaticRoutes.LoginHint.legOf(loopbackReq, None).mode, "direct", "对照：环回 socket ≠ 门户脸")
    val markedInProcess = StaticRoutes.LoginHint.legOf(marked(plain), None)
    val markedLoopback = StaticRoutes.LoginHint.legOf(marked(loopbackReq), None)
    assertEquals(markedInProcess.mode, "relay", "进程内（remote=None）+ 标记 ⇒ relay")
    assertEquals(markedLoopback.mode, "relay", "环回 socket + 标记 ⇒ relay")
    assertEquals(StaticRoutes.LoginHint.accessOf(markedLoopback), "portal")

  // ── ③ serve 面集成（T1 双腿 + 未登录读数可取） ──────────────────────────
  test("serve 面：环回腿注入 access=loopback，LAN 腿注入 access=lan（T1 两腿各验一次）"):
    val loopbackBody = body(
      StaticRoutes
        .indexResponseFor(SpecRequests.withRemote(get("/"), Some(SpecRequests.LoopbackV4)), Some(false))
        .unsafeRunSync()
    )
    assert(loopbackBody.contains("\"access\":\"loopback\""), "环回腿读数")
    assert(loopbackBody.contains("\"sessionSeated\":false"), "未 seated 读数在 served 字节里可取（T2 前置）")
    val lanBody = body(
      StaticRoutes.indexResponseFor(SpecRequests.withRemote(get("/"), Some(SpecRequests.Lan)), None).unsafeRunSync()
    )
    assert(lanBody.contains("\"access\":\"lan\""), "LAN 腿读数")
    assert(!lanBody.contains("sessionSeated"), "未知 ⇒ 键省略")

  test("served index（无请求上下文缺省）带降级兜底形状，注入恰好一次、落 head 内"):
    val served = body(StaticRoutes.indexWithBrand("web/index.html").unsafeRunSync())
    val tag = StaticRoutes.loginHintTagDegraded
    assertEquals(served.sliding(tag.length).count(_ == tag), 1, "注入恰好一次")
    val at = served.indexOf(tag)
    assert(at >= 0)
    assert(at < served.indexOf("</head>"), "注入点 = head 关闭前（模块加载前可用）")
    val json = parseTag(tag)
    assertEquals(json.hcursor.get[String]("access").toOption, Some("lan"), "降级 = LAN 直连保守读数")
    assertEquals(json.hcursor.get[Boolean]("loopback").toOption, Some(false), "绝不冒充环回")
    assert(!json.hcursor.downField("sessionSeated").succeeded, "无会话 store ⇒ 票面状态省略")

  test("sessionSeated 进 served 字节 ⇒ seated/未 seated 验证器不同（no-cache 重验证语义保持）"):
    val seated = StaticRoutes
      .indexResponseFor(SpecRequests.withRemote(get("/"), Some(SpecRequests.LoopbackV4)), Some(true))
      .unsafeRunSync()
    val unseated = StaticRoutes
      .indexResponseFor(SpecRequests.withRemote(get("/"), Some(SpecRequests.LoopbackV4)), Some(false))
      .unsafeRunSync()
    val etagOf = (r: org.http4s.Response[IO]) => r.headers.get(CIString("ETag")).map(_.head.value)
    assert(etagOf(seated).isDefined && etagOf(unseated).isDefined, "两应答都带验证器")
    assert(etagOf(seated) != etagOf(unseated), "读数不同 ⇒ 字节不同 ⇒ ETag 不同（304 不串座）")

  // ── ④ URL 单源（Branding 派生 + 跨仓契约幂等） ──────────────────────────
  test("urls 单源：login 恒带 next=%2Fportal（幂等），register/recover/portal 由 Branding 派生"):
    import scala.util.Try
    val loginUri = java.net.URI.create(Branding.loginUrl.trim)
    val origin = s"${loginUri.getScheme}://${loginUri.getRawAuthority}"
    val json = StaticRoutes.LoginHint.urlsJson.getOrElse(fail("默认 brand.conf 下 urls 必须可解析"))
    def field(k: String): String = json.hcursor.get[String](k).fold(e => fail(s"$k: $e"), identity)
    // 期望值由 Branding 派生（不硬编码第二份域名）；默认 brand.conf（无 query）下
    // 即 https://mystand.space/login?next=%2Fportal。
    val expectedLogin =
      val q = Option(loginUri.getRawQuery).getOrElse("")
      val hasNext = q.split('&').exists(_.takeWhile(_ != '=') == "next")
      if hasNext then loginUri.toString else s"${loginUri.toString}?next=%2Fportal"
    assertEquals(field("login"), expectedLogin, s"🔴 跨仓契约 next=%2Fportal（基 = Branding.loginUrl = ${Branding.loginUrl}）")
    assertEquals(field("register"), s"$origin/register", "官网既有路由")
    assertEquals(field("recover"), s"$origin/forgot-password", "官网既有路由（忘记密码）")
    assertEquals(field("portal"), Branding.portalUrl, "门户正路径 = Branding 单源")
    // 幂等：已带 next 的 loginUrl 不重复加参（注入值恰一个 next 参数）。
    val raw = field("login")
    assert(Try(java.net.URI.create(raw)).isSuccess, "注入值必须是可解析 URL")
    assertEquals(raw.sliding("next=".length).count(_ == "next="), 1, "next 参数恰好一次")

  test("突破加固：JSON 字面量内不出现裸 </（homeScriptTag 同族纪律）"):
    val tag = StaticRoutes.loginHintScriptTagOf(StaticRoutes.LoginHintLeg("direct", false, Some(false)))
    val payload = tag.stripPrefix("<script>window.__NF_LOGIN_HINT__=").stripSuffix(";</script>")
    assert(!payload.contains("</"), "script 标签突破加固（`</` → `<\\/`）")
end LoginHintInjectSpec
