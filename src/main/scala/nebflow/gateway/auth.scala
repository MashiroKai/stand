package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.parser
import io.circe.syntax.*
import nebflow.neblink.portal.*
import nebflow.shared.PathUtil

import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import java.util.Base64

object Auth:
  // Live read, NOT an object-level val: PathUtil.dataRoot is redirected by the
  // isolated-instance / spec faces, and a val would freeze whatever root was
  // current at first touch (same discipline as PortalBindingState.stateFile).
  // In production the root is fixed before boot touches Auth, so the value is
  // identical.
  private def tokenPath = PathUtil.dataRoot / "auth.json"

  // ── B5 鉴权 A（裁定 12 第一步）：auth.json 升级为带属主绑定的 v2 对象 ─────
  //
  // 旧格式 = 裸 JSON 字符串（只有令牌值）。v2 = {"version":2,"token":…,
  // "accountSub":…,"boundRoot":…}：签发瞬间钉住「哪个账号、哪个有效根」。
  // 读侧双认（旧裸串照收；过渡期不校验绑定、按所在根推断属主 —— 作者裁定②）；
  // 写侧（rotation / 首次铸造 / CLI 离线轮换，全部收口在 tokenFileJson）一律
  // 升 v2 —— 轮换即升级，无一刀切 401。绑定校验（值比对通过之后）：
  // boundRoot == 当前有效根 且 accountSub == 当前账号，不符即无效（复制到
  // 另一个根的 v2 令牌在那里不认；旧裸串不校验绑定是过渡期的已知缺口）。

  /** v2 文件格式版本号。 */
  private val TokenFileVersion: Int = 2

  /** 解析后的 auth.json 记录：旧裸串 ⇒ accountSub / boundRoot 均为 None。 */
  final case class TokenRecord(
    token: String,
    accountSub: Option[String],
    boundRoot: Option[String]
  )

  /** 当前账号 sub（账号档 = RootLayer.Account.accountSub 原文；其余档 None）。 */
  private def currentAccountSub: Option[String] =
    nebflow.core.root.RootLadder.current match
      case a: nebflow.core.root.RootLayer.Account => Some(a.accountSub)
      case _ => None

  /**
   * 双格式解析（读侧唯一入口）：JSON 字符串 = 旧裸串；带 "token" 字段的对象
   * = v2（缺失/空绑定字段按 None 宽容处理 = 旧语义）。解析不出 ⇒ None
   * （调用方按损坏档处理：启动铸造 / CLI 读不到）。
   */
  private[nebflow] def parseTokenRecord(raw: String): Option[TokenRecord] =
    parser.parse(raw).toOption.flatMap { j =>
      j.asString match
        case Some(t) => Some(TokenRecord(t, None, None))
        case None =>
          for
            obj <- j.asObject
            t <- obj("token").flatMap(_.asString).filter(_.nonEmpty)
          yield TokenRecord(
            t,
            obj("accountSub").flatMap(_.asString).filter(_.nonEmpty),
            obj("boundRoot").flatMap(_.asString).filter(_.nonEmpty)
          )
    }

  /** v2 写体（写侧唯一入口）：token + 签发瞬间的账号与有效根绑定。 */
  private def tokenFileJson(token: String): String =
    io.circe.Json
      .obj(
        "version" -> TokenFileVersion.asJson,
        "token" -> token.asJson,
        "accountSub" -> currentAccountSub.asJson,
        "boundRoot" -> PathUtil.dataRoot.toString.asJson
      )
      .noSpaces

  def generateToken: IO[String] = IO.delay {
    val bytes = new Array[Byte](32)
    new SecureRandom().nextBytes(bytes)
    Base64.getUrlEncoder.withoutPadding().encodeToString(bytes)
  }

  /**
   * Rotate the gateway token (phase 3b, criterion 7): generate a fresh value,
   * atomically persist it to `auth.json`, and push it into `tokenRef` so the
   * LIVE gateway drops the old value immediately. Returns the new token.
   *
   * `current` must be a resolved live value (non-empty) — it is validated and
   * otherwise not reused: the new value is always freshly generated, and the
   * old one is never carried over.
   */
  def rotateToken(current: String, tokenRef: Ref[IO, String]): IO[String] =
    if current.isEmpty then IO.raiseError(new IllegalStateException("rotateToken: no live token to rotate"))
    else
      generateToken.flatMap { next =>
        writeTokenAtomic(next) *> tokenRef.set(next).as(next)
      }

  /**
   * Atomically persist `next` as the gateway token: write a `.tmp` sibling in
   * the SAME directory, set owner-only POSIX permissions BEFORE the rename
   * (no 0644 window), then `Files.move(ATOMIC_MOVE, REPLACE_EXISTING)`. On
   * any failure the original file is untouched (no half states) and the tmp
   * file is removed best-effort. Reused verbatim by the CLI's offline rotate
   * path (the running gateway is not involved there).
   *
   * B5: the write body is the v2 binding object ([[tokenFileJson]]) — every
   * write path (online rotate / offline rotate / first mint) upgrades the
   * format in the same atomic move.
   */
  def writeTokenAtomic(next: String): IO[Unit] =
    IO.blocking {
      val target = java.nio.file.Paths.get(tokenPath.toString)
      val tmp = target.resolveSibling("auth.json.tmp")
      try
        os.write.over(os.Path(tmp, os.pwd), tokenFileJson(next), createFolders = true)
        // Restrict permissions BEFORE the rename (no 0644 window); best effort
        // on non-POSIX systems — same posture as createAndSave.
        try java.nio.file.Files.setPosixFilePermissions(tmp, PosixFilePermissions.fromString("rw-------"))
        catch case _: Exception => ()
        java.nio.file.Files.move(
          tmp,
          target,
          java.nio.file.StandardCopyOption.ATOMIC_MOVE,
          java.nio.file.StandardCopyOption.REPLACE_EXISTING
        )
      catch
        case e: Throwable =>
          try java.nio.file.Files.deleteIfExists(tmp)
          catch case _: Exception => ()
          throw e
      end try
    }

  def loadOrCreateToken: IO[String] = IO.blocking {
    if os.exists(tokenPath) then
      parseTokenRecord(os.read(tokenPath)) match
        case Some(rec) => rec.token
        case None => createAndSave()
    else createAndSave()
  }

  private def createAndSave(): String =
    val bytes = new Array[Byte](32)
    new SecureRandom().nextBytes(bytes)
    val token = Base64.getUrlEncoder.withoutPadding().encodeToString(bytes)
    os.write.over(tokenPath, tokenFileJson(token), createFolders = true)
    // Restrict file permissions to owner-only (rw-------)
    try
      val perms = PosixFilePermissions.fromString("rw-------")
      java.nio.file.Files.setPosixFilePermissions(
        java.nio.file.Paths.get(tokenPath.toString),
        perms
      )
    catch case _: Exception => () // best effort on non-POSIX systems
    token

  // ── B5 绑定读数（GatewayAuth.bearerLeg 消费）────────────────────────────

  /**
   * 文件令牌在本进程的绑定读数：`validHere` = 令牌值比对通过后是否还认它。
   * 现场读盘、现场判（与 tokenPath 同一 live-read 纪律，隔离实例 / spec 换根
   * 即时正确）：
   *  - 文件缺失 / 旧裸串 / 解析不出 ⇒ 旧语义放行，属主按所在根推断（裁定②）；
   *  - v2 且 boundRoot / accountSub 都匹配当前根 ⇒ 放行，属主 = 文件记载账号；
   *  - v2 但绑定不符（复制来的令牌）⇒ 无效（bearerLeg 按 fall-through 拒）。
   */
  final case class FileTokenBinding(validHere: Boolean, ownerAccount: Option[String])

  private[nebflow] def fileTokenBindingNow: IO[FileTokenBinding] = IO.blocking {
    val root = PathUtil.dataRoot
    val sub = currentAccountSub
    val record = if os.exists(tokenPath) then parseTokenRecord(os.read(tokenPath)) else None
    record match
      case None => FileTokenBinding(validHere = true, ownerAccount = sub)
      case Some(rec) =>
        rec.boundRoot match
          case None => FileTokenBinding(validHere = true, ownerAccount = rec.accountSub.orElse(sub))
          case Some(br) =>
            if sameRoot(br, root) && rec.accountSub == sub then
              FileTokenBinding(validHere = true, ownerAccount = rec.accountSub.orElse(sub))
            else FileTokenBinding(validHere = false, ownerAccount = None)
  }

  /** 绑定根比对：字符串按 os.Path 语义归一后与当前有效根判等（解析不出 = 不等，fail-closed）。 */
  private def sameRoot(raw: String, root: os.Path): Boolean =
    try os.Path(raw, os.pwd) == root
    catch case _: Throwable => false

  def validateToken(provided: String, expected: String): Boolean =
    java.security.MessageDigest.isEqual(
      provided.getBytes("UTF-8"),
      expected.getBytes("UTF-8")
    )
end Auth
