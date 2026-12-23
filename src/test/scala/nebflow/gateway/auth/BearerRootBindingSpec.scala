package nebflow.gateway.auth

import cats.effect.{IO, Ref}
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.gateway.*
import nebflow.shared.PathUtil
import org.http4s.headers.Authorization
import org.http4s.{AuthScheme, Credentials, Method, Request, Uri}

import java.nio.file.Files

/**
 * B5 鉴权 A（裁定 12 第一步）：Bearer 文件令牌绑定签发它的账号根。
 *
 *  - `auth.json` v2 对象 = `{"version":2,"token","accountSub","boundRoot"}`，
 *    绑定校验（值比对通过之后）：boundRoot == 当前有效根 且 accountSub ==
 *    当前账号，不符即无效 —— 复制到另一个根的 v2 令牌在那里不认；
 *  - 旧裸串过渡期不校验绑定、按所在根推断属主（作者裁定②）——账号档下
 *    `principal` 返回 Account(当前账号)，平铺档仍 Unknown（老语义）；
 *  - 写侧（rotation / 首次铸造 / CLI 离线轮换，同一写函数）一律升 v2：
 *    轮换即升级，无一刀切 401。
 *
 * 根纪律：每条用例把 `PathUtil.dataRoot` 换到临时根、结束后复原
 * （TokenCommandSpec 同一纪律；`Test / parallelExecution := false` 保证串行）。
 * 请求面用 BearerFileOnly 轨（AuthAdmin 同款，file-token-only），手造 fileToken
 * 直驱 [[GatewayAuth.authenticate]] —— 与 GatewayAuthSpec 同一手法。
 */
class BearerRootBindingSpec extends CatsEffectSuite:

  private val sessions = GatewaySessionStore.unsafeCreate()

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("b5-bearer-binding-spec")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  private def root: os.Path = os.Path(tmpDir, os.pwd)

  /** 令牌文件恒按「当前有效根」解析 —— 账号档用例换档后自动落账号根。 */
  private def tokenFile: os.Path = PathUtil.dataRoot / "auth.json"

  private def bearerReq(t: String): Request[IO] =
    Request[IO](Method.GET, Uri.unsafeFromString("/x"))
      .putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, t)))

  private def auth(t: String, fileToken: String): IO[Option[Credential]] =
    GatewayAuth.authenticate(bearerReq(t), fileToken, sessions, GatewayAuth.Rails.BearerFileOnly)

  private def writeLegacy(token: String): Unit =
    os.write.over(tokenFile, s"\"$token\"", createFolders = true)

  private def writeV2(token: String, accountSub: Option[String], boundRoot: os.Path): Unit =
    os.write.over(
      tokenFile,
      io.circe.Json
        .obj(
          "version" -> io.circe.Json.fromInt(2),
          "token" -> token.asJson,
          "accountSub" -> accountSub.asJson,
          "boundRoot" -> boundRoot.toString.asJson
        )
        .noSpaces,
      createFolders = true
    )

  private def readRecord: Option[Auth.TokenRecord] = Auth.parseTokenRecord(os.read(tokenFile))

  private def enterAccountTier(sub: String): Unit =
    os.makeDir.all(root / "accounts" / sub)
    PathUtil.setMachineRootAndAccount(root, root / "accounts" / sub, sub)

  // ── 旧裸串：过渡期放行 + 属主推断（裁定②）──────────────────────────────

  test("legacy bare-string token authenticates on the root it lives in (flat tier, no binding check)"):
    writeLegacy("legacy-token-1")
    for
      loaded <- Auth.loadOrCreateToken
      hit <- auth("legacy-token-1", loaded)
      _ = assertEquals(loaded, "legacy-token-1", "the legacy value loads unchanged")
      _ = assertEquals(
        hit,
        Some(Credential.ViaBearer(isFileToken = true, boundAccount = None)),
        "flat tier: legacy token passes, owner stays Unknown (pre-B5 semantics)"
      )
    yield ()

  test("legacy bare-string token in an ACCOUNT-tier root infers its owner from that root (裁定②)"):
    enterAccountTier("acct-1")
    writeLegacy("legacy-token-2")
    for
      loaded <- Auth.loadOrCreateToken
      hit <- auth("legacy-token-2", loaded)
      _ = assertEquals(
        hit,
        Some(Credential.ViaBearer(isFileToken = true, boundAccount = Some("acct-1"))),
        "transition: the old token keeps working and its owner is the root it sits in"
      )
      _ = assertEquals(
        hit.map(GatewayOwnership.principal),
        Some(GatewayOwnership.Account("acct-1")),
        "principal resolves to the inferred account (B6's owner gate consumes this)"
      )
    yield ()

  // ── v2：同根放行 + 属主 = 文件记载账号 ─────────────────────────────────

  test("v2 token with matching bound root (flat tier) authenticates"):
    writeV2("v2-token-flat", None, PathUtil.dataRoot)
    for
      loaded <- Auth.loadOrCreateToken
      hit <- auth("v2-token-flat", loaded)
      _ = assertEquals(hit, Some(Credential.ViaBearer(isFileToken = true, boundAccount = None)))
    yield ()

  test("v2 token in an account-tier root with matching account carries the bound account"):
    enterAccountTier("acct-1")
    writeV2("v2-token-acct", Some("acct-1"), PathUtil.dataRoot)
    for
      loaded <- Auth.loadOrCreateToken
      hit <- auth("v2-token-acct", loaded)
      _ = assertEquals(
        hit,
        Some(Credential.ViaBearer(isFileToken = true, boundAccount = Some("acct-1"))),
        "binding resolved: the file token's principal is its bound account"
      )
      _ = assertEquals(hit.map(GatewayOwnership.principal), Some(GatewayOwnership.Account("acct-1")))
    yield ()

  // ── v2：绑定不符即无效（跨根 / 跨账号）──────────────────────────────────

  test("a v2 token copied to ANOTHER root is invalid there (bound-root check)"):
    writeV2("v2-token-3", None, PathUtil.dataRoot)
    val issued = os.read(tokenFile)
    val rootB = root / "root-b"
    os.makeDir.all(rootB)
    os.write.over(rootB / "auth.json", issued, createFolders = true)
    PathUtil.setDataRoot(rootB)
    for
      loaded <- Auth.loadOrCreateToken
      hit <- auth("v2-token-3", loaded)
      _ = assertEquals(loaded, "v2-token-3", "the token VALUE still loads (offline rotate stays the recovery path)")
      _ = assertEquals(hit, None, "the copied v2 token must not authenticate at another root")
    yield ()

  test("a v2 token bound to a DIFFERENT account is invalid in an account-tier root"):
    enterAccountTier("acct-2")
    writeV2("v2-token-4", Some("acct-OTHER"), PathUtil.dataRoot)
    for
      loaded <- Auth.loadOrCreateToken
      hit <- auth("v2-token-4", loaded)
      _ = assertEquals(hit, None, "account mismatch ⇒ invalid (fail-closed)")
    yield ()

  // ── 轮换即升级：写侧一律 v2，旧 Bearer 即死（criterion 7 保持）───────────

  test("rotation upgrades the file to v2 with the current root binding; the old Bearer dies"):
    writeLegacy("legacy-old")
    val tokenRef: Ref[IO, String] = Ref.unsafe("legacy-old")
    for
      next <- Auth.rotateToken("legacy-old", tokenRef)
      rec = readRecord
      _ = assertEquals(rec.map(_.token), Some(next), "the rewritten file carries the new token")
      _ = assertEquals(rec.flatMap(_.boundRoot), Some(PathUtil.dataRoot.toString), "rotation pins the issuing root")
      _ = assertEquals(rec.flatMap(_.accountSub), None, "flat tier: no account to bind")
      hitOld <- auth("legacy-old", next)
      _ = assertEquals(hitOld, None, "criterion 7: the old Bearer is dead on the live gateway after rotate")
      hitNew <- auth(next, next)
      _ = assertEquals(
        hitNew.map(_.railName),
        Some("bearer"),
        "the fresh v2 token authenticates at its issuing root"
      )
    yield ()

  // ── CLI 读双格式（GatewayClient.readToken 与网关读侧同一解析器）──────────

  test("CLI token read accepts both formats (legacy bare string and v2 object)"):
    for
      _ <- IO(writeLegacy("legacy-cli"))
      legacyRead <- nebflow.cli.GatewayClient.readToken
      _ = assertEquals(legacyRead, Some("legacy-cli"))
      _ <- IO(writeV2("v2-cli", Some("acct-1"), PathUtil.dataRoot))
      v2Read <- nebflow.cli.GatewayClient.readToken
      _ = assertEquals(v2Read, Some("v2-cli"), "the v2 envelope must not confuse the CLI reader")
    yield ()

end BearerRootBindingSpec
