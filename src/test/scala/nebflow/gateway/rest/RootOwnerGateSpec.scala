package nebflow.gateway.rest

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import io.circe.parser.parse
import munit.FunSuite
import nebflow.agent.SharedResources
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.typelevel.ci.CIString

import java.nio.file.Files

/**
 * B6 鉴权 B（项 7 / C12 / 裁定 12 第二步）——敏感端点属主闸的线面矩阵
 * （Secrets + Config 两域，经 [[RestApiRoutes]] 级联挂载打真路由）。
 *
 * 账号档：属主闸生效 —— 本根属主（本账号会话 / B5 绑定命中的文件令牌 / 旧裸串
 * 按所在根推断属主的过渡口径，作者裁定②）放行；他号会话 = 403
 * `owner-account-mismatch` + `X-Nf-Reason`（区分于 credential-required：凭据在
 * 场但属主不符）；复制来的 v2 令牌 / 无凭据 = 403 `{"error":"Unauthorized"}`（鉴
 * 权层拒绝，不区分原因）；PAT 主体恒 Unknown ⇒ 由纯核层拒（V 组对表——wire 面
 * 的 PAT 轨需要真 JWT+JWKS，这里按 principal 语义对表）。
 * 平铺档：旧行为逐字不变（任何已认证凭据照常过，仅一条进程级 WARN）。
 *
 * 根纪律：每条用例临时根 + 结束复原（BearerRootBindingSpec / SecretsRoutesSpec
 * 同一纪律）；`Test / parallelExecution := false` 保证串行。
 */
class RootOwnerGateSpec extends FunSuite:

  private val token = "owner-gate-spec-token"
  private val MockValue = "b6-mock-value"

  private def json(s: String): Json = parse(s).fold(e => throw e, identity)

  private sealed trait Tier
  private case object FlatTier extends Tier
  private final case class AccountTier(sub: String) extends Tier

  /** Isolated root + live routes（SecretsRoutesSpec 同型夹具 + 档位选择）。 */
  private def withRoutes(tier: Tier)(f: (HttpRoutes[IO], GatewaySessionStore) => Unit): Unit =
    val root = os.Path(Files.createTempDirectory("b6-owner-gate-spec").toRealPath().toString)
    val previous = PathUtil.dataRoot
    val (dispatcher, releaseDispatcher) = Dispatcher.parallel[IO].allocated.unsafeRunSync()
    val sessions = GatewaySessionStore.unsafeCreate()
    try
      tier match
        case FlatTier => PathUtil.setDataRoot(root)
        case AccountTier(sub) =>
          os.makeDir.all(root / "accounts" / sub)
          PathUtil.setMachineRootAndAccount(root, root / "accounts" / sub, sub)
      val cfg = NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
      val api = new RestApiRoutes(
        tokenRef = cats.effect.Ref.unsafe[IO, String](token),
        sessions = sessions,
        configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](cfg),
        sharedResources = SharedResources(
          llm = null,
          dispatcher = dispatcher,
          sessionStore = null,
          projectRoot = os.pwd,
          thinkingConfigRef = null,
          rateLimiter = null,
          fileChangeTracker = null,
          contextWindow = 100_000,
          agentLibrary = null,
          taskStore = null,
          historyArchiver = null,
          fileLockManager = null,
          sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
          providerRegistry = null,
          healthMonitor = null,
          actorSystem = null,
          voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
          daemonService = None
        ),
        sessionStore = null,
        wsRoutes = null
      )
      f(api.routes, sessions)
    finally
      PathUtil.setDataRoot(previous)
      releaseDispatcher.unsafeRunSync()
      sessions.shutdown()
      try os.remove.all(root)
      catch case _: Throwable => ()
    end try
  end withRoutes

  /** Mint a relay-origin session for `sub` and return its id. */
  private def session(sessions: GatewaySessionStore, sub: String): String =
    sessions.create(sub, GatewaySessionStore.OriginRelayMint, "net-1").unsafeRunSync().sessionId

  /** v2 auth.json（B5 写形态）：token + 签发账号 + 绑定根。 */
  private def writeV2(t: String, accountSub: Option[String], boundRoot: os.Path): Unit =
    os.write.over(
      PathUtil.dataRoot / "auth.json",
      io.circe.Json
        .obj(
          "version" -> io.circe.Json.fromInt(2),
          "token" -> t.asJson,
          "accountSub" -> accountSub.asJson,
          "boundRoot" -> boundRoot.toString.asJson
        )
        .noSpaces,
      createFolders = true
    )

  private val GET: Method = Method.GET
  private val POST: Method = Method.POST
  private val PUT: Method = Method.PUT

  private def call(
    routes: HttpRoutes[IO],
    method: Method,
    path: String,
    body: Option[Json] = None,
    bearer: Option[String] = Some(token),
    cookieSid: Option[String] = None
  ): (Status, Option[Json], org.http4s.Headers) =
    val base = Request[IO](method, Uri.unsafeFromString(path))
    val withCookie = cookieSid.fold(base)(sid => base.addCookie(GatewaySessionStore.CookieName, sid))
    val authed =
      bearer.fold(withCookie)(t => withCookie.putHeaders(Header.Raw(CIString("Authorization"), s"Bearer $t")))
    val req = body.fold(authed)(j => authed.withEntity(j.noSpaces))
    val maybeResp: Option[Response[IO]] = routes(req).value.unsafeRunSync()
    if maybeResp.isEmpty then fail(s"route fell through: $method $path")
    else
      val resp = maybeResp.get
      val text = resp.body.compile.toVector.unsafeRunSync().map(_.toChar).mkString
      (resp.status, if text.isEmpty then None else parse(text).toOption, resp.headers)

  private def reason(h: org.http4s.Headers): Option[String] =
    h.headers.find(_.name.toString.equalsIgnoreCase("X-Nf-Reason")).map(_.value)

  // ── V · 纯核对表（PAT 臂在这里对表：PAT 主体恒 Unknown）────────────────

  test("V1 · verdict: account tier admits only its own account; Unknown (PAT/unbound) refused; flat admits"):
    val m = os.Path(Files.createTempDirectory("b6-verdict").toRealPath().toString, os.pwd)
    val acct = nebflow.core.root.RootLayer.Account(m, "acct-1", m / "accounts" / "a1")
    val flat = nebflow.core.root.RootLayer.Flat(m, m)
    import GatewayOwnership.*
    assertEquals(RootOwnership.verdict(acct, Account("acct-1")), Right(()), "own account passes")
    assert(
      RootOwnership.verdict(acct, Account("acct-OTHER")).isLeft,
      "another real account is refused (owner-account-mismatch)"
    )
    assert(
      RootOwnership.verdict(acct, Unknown).isLeft,
      "PAT / unbound bearer principals stay ownerless (Unknown) and are refused in the account tier"
    )
    assertEquals(RootOwnership.verdict(flat, Unknown), Right(()), "flat tier keeps the withAuth-only semantics")
    os.remove.all(m)

  // ── F · 平铺档旧行为（存量零变化）──────────────────────────────────────

  test("F1 · flat tier: authenticated bearer passes unchanged (owner gate inactive)"):
    withRoutes(FlatTier) { (routes, _) =>
      val (st, body, _) = call(routes, GET, "/secrets")
      assertEquals(st.code, 200, "flat tier keeps the pre-B6 behavior: withAuth verdict only")
      assertEquals(body, Some(json("""{"secrets":[]}""")))
    }

  test("F2 · flat tier: ANOTHER account's session still passes (存量单租户语义不变)"):
    withRoutes(FlatTier) { (routes, sessions) =>
      val sid = session(sessions, "some-other-account")
      val (st, _, _) = call(routes, GET, "/secrets", bearer = None, cookieSid = Some(sid))
      assertEquals(st.code, 200, "flat tier never enforces the owner gate")
    }

  // ── A · 账号档属主闸（Secrets 面）──────────────────────────────────────

  test("A1 · account tier: owner file token (bare-string transition inference) writes, lists, reads value"):
    withRoutes(AccountTier("acct-1")) { (routes, _) =>
      val (st0, _, _) = call(routes, POST, "/secrets/mock-a", Some(json(s"""{"value":"$MockValue"}""")))
      assertEquals(st0.code, 200, "the owner's file token (transition inference) writes")
      val (st1, body1, _) = call(routes, GET, "/secrets")
      assertEquals(st1.code, 200)
      assert(!body1.get.noSpaces.contains(MockValue), "list stays value-free")
      val (st2, body2, _) = call(routes, GET, "/secrets/mock-a/value")
      assertEquals(st2.code, 200, "the explicit value read passes for the owner")
      assertEquals(body2.flatMap(_.hcursor.get[String]("value").toOption), Some(MockValue))
    }

  test("A2 · account tier: v2 token bound to THIS root and account passes"):
    withRoutes(AccountTier("acct-1")) { (routes, _) =>
      writeV2(token, Some("acct-1"), PathUtil.dataRoot)
      val (st, _, _) = call(routes, GET, "/secrets")
      assertEquals(st.code, 200, "a correctly-bound v2 token is an owner credential")
    }

  test("A3 · account tier: the root's own session passes"):
    withRoutes(AccountTier("acct-1")) { (routes, sessions) =>
      val sid = session(sessions, "acct-1")
      val (st, _, _) = call(routes, GET, "/secrets", bearer = None, cookieSid = Some(sid))
      assertEquals(st.code, 200, "the account's own session is the owner")
    }

  test("A4 · account tier: ANOTHER account's session ⇒ 403 owner-account-mismatch on read AND write"):
    withRoutes(AccountTier("acct-1")) { (routes, sessions) =>
      val sid = session(sessions, "acct-OTHER")
      val (st1, body1, h1) = call(routes, GET, "/secrets", bearer = None, cookieSid = Some(sid))
      assertEquals(st1.code, 403)
      assertEquals(body1.flatMap(_.hcursor.get[String]("error").toOption), Some("owner-account-mismatch"))
      assertEquals(
        reason(h1),
        Some("owner-account-mismatch"),
        "distinct X-Nf-Reason (not credential-required): credential present, owner wrong"
      )
      val (st2, body2, _) =
        call(routes, POST, "/secrets/n1", Some(json("""{"value":"x"}""")), bearer = None, cookieSid = Some(sid))
      assertEquals(st2.code, 403, "the write arm refuses too")
      assertEquals(body2.flatMap(_.hcursor.get[String]("error").toOption), Some("owner-account-mismatch"))
    }

  test("A5 · account tier: a v2 token whose value matches but binding points ELSEWHERE ⇒ plain 403 Unauthorized"):
    withRoutes(AccountTier("acct-1")) { (routes, _) =>
      // Same VALUE as the live file token, but boundRoot = another root — the
      // value leg passes, the B5 binding leg must kill it (unauthenticated,
      // NOT owner-account-mismatch).
      val otherRoot = os.Path(Files.createTempDirectory("b6-other-root").toRealPath().toString, os.pwd)
      writeV2(token, Some("acct-1"), otherRoot)
      try
        val (st, body, _) = call(routes, GET, "/secrets", bearer = Some(token))
        assertEquals(st.code, 403)
        assertEquals(
          body,
          Some(json("""{"error":"Unauthorized"}""")),
          "binding miss = unauthenticated (fall-through), not owner-account-mismatch"
        )
      finally os.remove.all(otherRoot)
    }

  test("A6 · account tier: no credential ⇒ 403 Unauthorized (unchanged shape)"):
    withRoutes(AccountTier("acct-1")) { (routes, _) =>
      val (st, body, _) = call(routes, GET, "/secrets", bearer = None)
      assertEquals(st.code, 403)
      assertEquals(body, Some(json("""{"error":"Unauthorized"}""")))
    }

  // ── C · 账号档属主闸（Config 面）───────────────────────────────────────

  test("C1 · config write face: owner session writes; ANOTHER account's session ⇒ 403 owner-account-mismatch"):
    withRoutes(AccountTier("acct-1")) { (routes, sessions) =>
      val ownerSid = session(sessions, "acct-1")
      val (ok, _, _) =
        call(
          routes,
          PUT,
          "/safety/mode",
          Some(json("""{"mode":"auto-edits"}""")),
          bearer = None,
          cookieSid = Some(ownerSid)
        )
      assertEquals(ok.code, 200, "the owner's session keeps the write face")
      val otherSid = session(sessions, "acct-OTHER")
      val (st, body, _) =
        call(
          routes,
          PUT,
          "/safety/mode",
          Some(json("""{"mode":"auto-edits"}""")),
          bearer = None,
          cookieSid = Some(otherSid)
        )
      assertEquals(st.code, 403)
      assertEquals(body.flatMap(_.hcursor.get[String]("error").toOption), Some("owner-account-mismatch"))
    }

  test("C2 · config secret-reveal face: ANOTHER account's session ⇒ 403 owner-account-mismatch"):
    withRoutes(AccountTier("acct-1")) { (routes, sessions) =>
      val sid = session(sessions, "acct-OTHER")
      val (st, body, _) = call(routes, GET, "/config/provider-keys", bearer = None, cookieSid = Some(sid))
      assertEquals(st.code, 403, "plaintext key reveal refuses a non-owner credential")
      assertEquals(body.flatMap(_.hcursor.get[String]("error").toOption), Some("owner-account-mismatch"))
    }

end RootOwnerGateSpec
