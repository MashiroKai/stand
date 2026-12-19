package nebflow.neblink.identity

import cats.effect.IO
import io.circe.*
import io.circe.generic.semiauto.*
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.neblink.core.DeviceIdentity
import nebflow.shared.{Branding, NebflowLogger, PathUtil}

import java.nio.file.{Files, Path as NioPath}
import java.util.Locale

/**
 * 同机多实例「同一 NebLink 设备身份」冲突判据（台账 #5401 ①②，2026-12-19 批）。
 *
 * 事故（`D:\stand-tmp\relay-storm-20261218\SUMMARY.md`）：一个隔离实例
 * （`--home <copy-of-prod>` / `--port 6201`）复制了生产 `device.json` + `neblink/device.json`
 * ⇒ 两个进程共用同一 deviceId `5c5118fd…` ⇒ 中继单设备单活互踢（403 → 重登 → 连上约 3 秒
 * → 1006 断连）持续约 50 分钟，portal 上行队列打满，4 个对端 presence 每秒级翻转。
 *
 * 判据（纯函数 [[refusal]]，便于矩阵 spec 直驱）：
 *   - 当前机器根 == 默认根（`~/.stand`）⇒ **永不拒绝**（生产 :6138 永不被阻塞、永不被抢占）；
 *   - 非默认根且 deviceId ∈ 默认根身份文件（`device.json` 的 registrations/顶层 +
 *     `neblink/device.json` 的 deviceId）⇒ `CopiedProductionIdentity`（复制来的生产身份，
 *     不依赖默认根进程是否存活）；
 *   - 非默认根且同 deviceId 的**活声明**（`<defaultRoot>/device-claims/<id>.json`，
 *     pid 存活且声明属于另一 home）⇒ `DuplicateLiveDevice`；
 *   - 同 home 的旧声明（热重启 successor 接替）或 pid 已死的陈旧声明 ⇒ 放行。
 *
 * 接入面（全部在联网动作**之前**，命中即零出站）：`NeblinkClient.doLogin`、
 * `LogtoSilentRelogin.refreshAndRegister`、`NeblinkEnrollment.persist`、
 * `NeblinkRelayTunnel.connectLoop`、pairing `enrollWithServer`、PKCE auth/start 与回调、
 * headless login、`AccountCloudSyncService.syncNow`。
 *
 * 台账纪律：声明写在**默认根下** `device-claims/`（同 OS 用户所有实例可读）；目录不可写时
 * 降级为纯静态判据 + 一行 WARN，绝不阻断启动；声明文件只含 deviceId/home/pid/startedAtMs，
 * 不含任何设备秘密或登录令牌。
 */
object DeviceIdentityConflict:

  /** 稳定机器码（状态面 / 测试判据 / 错误体 code）。 */
  val ConflictCode: String = "device_identity_conflict"

  /** 声明台账目录名（默认根下）。 */
  val ClaimsDirName: String = "device-claims"

  private val logger = NebflowLogger.forName("stand.neblink.device")

  /** 冲突种类（wire 形态进状态面/日志，保持稳定）。 */
  enum Kind:
    case CopiedProductionIdentity
    case DuplicateLiveDevice

    def wire: String = this match
      case CopiedProductionIdentity => "copied-production-identity"
      case DuplicateLiveDevice => "duplicate-live-device"

  /** 一条活跃声明（只含身份/持有者元数据，不含任何凭据）。 */
  final case class Claim(deviceId: String, home: String, pid: Long, startedAtMs: Long)

  given Encoder[Claim] = deriveEncoder
  given Decoder[Claim] = deriveDecoder

  final case class Conflict(
    kind: Kind,
    deviceId: String,
    holderHome: String,
    holderPid: Option[Long]
  )

  /** 纯函数判据输入（行号不依赖盘上真实 home，spec 可全矩阵直驱）。 */
  final case class Inputs(
    currentHome: String,
    defaultRoot: String,
    deviceId: String,
    defaultRootDeviceIds: Set[String],
    claims: List[Claim],
    selfPid: Long,
    pidAlive: Long => Boolean
  )

  /** 测试缝：默认根覆盖（生产恒 None ⇒ `~/.stand`）。 */
  @volatile private[nebflow] var defaultRootOverrideForTests: Option[os.Path] = None

  def defaultRootPath: os.Path = defaultRootOverrideForTests.getOrElse(os.home / Branding.homeDirName)

  /** 路径归一化（大小写盘符 / 斜杠 / 尾斜杠）：与 AccountSyncIsolationGuard 同形。 */
  def normalizePath(raw: String): String =
    val p = raw.trim.replace('\\', '/').replaceAll("/+$", "")
    if p.length >= 2 && p(1) == ':' then p.toLowerCase(Locale.ROOT) else p

  private def realNorm(raw: String): Option[String] =
    try
      val nio: NioPath = NioPath.of(raw)
      if Files.exists(nio) then Some(normalizePath(nio.toRealPath().toString)) else None
    catch case _: Throwable => None

  /** 两个 home 是否同一目录（字面归一化相同，或两者都存在且真实路径相同）。 */
  def samePath(a: String, b: String): Boolean =
    if normalizePath(a) == normalizePath(b) then true
    else
      (realNorm(a), realNorm(b)) match
        case (Some(x), Some(y)) => x == y
        case _ => false

  /**
   * 默认根身份文件里的全部 deviceId（`<root>/device.json` 的 registrations 各值 + 顶层，
   * 以及 `<root>/neblink/device.json` 的顶层）。读不开/坏件一律空集（判据不因坏文件抛）。
   */
  def deviceIdsAt(root: os.Path): Set[String] =
    val files = List(root / "device.json", root / "neblink" / "device.json")
    files.flatMap(parseJsonFile).flatMap(deviceIdsInJson).toSet

  private def parseJsonFile(f: os.Path): Option[Json] =
    try
      if os.isFile(f) then io.circe.parser.parse(os.read(f)).toOption
      else None
    catch case _: Throwable => None

  private def deviceIdsInJson(j: Json): Set[String] =
    val top = j.hcursor.downField("deviceId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
    val regs = j.hcursor
      .downField("registrations")
      .focus
      .flatMap(_.asObject)
      .toList
      .flatMap(_.toList)
      .flatMap { case (_, v) =>
        v.hcursor.downField("deviceId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
      }
    top.toSet ++ regs.toSet

  def claimsDir(defaultRoot: os.Path): os.Path = defaultRoot / ClaimsDirName

  private def sha256Hex(s: String): String =
    java.security.MessageDigest
      .getInstance("SHA-256")
      .digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8))
      .map("%02x".format(_))
      .mkString

  /** 每 deviceId 一文件的声明路径（文件名可读 + 短哈希防 sanitize 撞名）。 */
  def claimPath(defaultRoot: os.Path, deviceId: String): os.Path =
    val safe = deviceId.map(c => if c.isLetterOrDigit || c == '-' || c == '_' || c == '.' then c else '_').mkString
    claimsDir(defaultRoot) / s"${safe.take(48)}-${sha256Hex(deviceId).take(12)}.json"

  def readClaims(defaultRoot: os.Path): List[Claim] =
    try
      val dir = claimsDir(defaultRoot)
      if !os.exists(dir) || !os.isDir(dir) then Nil
      else
        os.list(dir)
          .toList
          .filter(p => p.last.endsWith(".json"))
          .flatMap { p =>
            try io.circe.parser.decode[Claim](os.read(p)).toOption
            catch case _: Throwable => None
          }
    catch case _: Throwable => Nil

  /**
   * 发布本实例的身份声明（best-effort）。目录不可写（权限/非目录占位）⇒ 打一行 WARN 并返回
   * false，调用方继续启动（静态判据仍生效），不阻断。
   */
  def publishClaimBestEffort(
    deviceId: String,
    currentHome: os.Path,
    defaultRoot: os.Path,
    pid: Long,
    nowMs: Long = System.currentTimeMillis()
  ): Boolean =
    val id = deviceId.trim
    if id.isEmpty then false
    else
      try
        val dir = claimsDir(defaultRoot)
        Files.createDirectories(dir.toNIO)
        val claim = Claim(id, normalizePath(currentHome.toString), pid, nowMs)
        AtomicJson.writeSync(claimPath(defaultRoot, id), claim.asJson.spaces2)
        true
      catch
        case e: Throwable =>
          logger.warnSync(
            s"device-claims directory unavailable (${e.getClass.getSimpleName}) — " +
              "falling back to static device-identity comparison only"
          )
          false

  /**
   * 生产启动面（默认根/默认 pid）。**冲突态实例不发布**：声明按 deviceId 单文件
   * （后写者覆盖）⇒ 被拒的复制实例若照写会顶掉真正持有者的声明，反而让持有者
   * 被拒、复制者放行（判据反转）。故先判 `currentRefusal`：有冲突 ⇒ 不写（返回
   * false），保持持有者声明原样；无冲突 ⇒ best-effort 发布（默认根恒无冲突）。
   */
  def publishCurrentClaim(deviceId: String): Boolean =
    if currentRefusal(deviceId).isDefined then false
    else publishClaimBestEffort(deviceId, PathUtil.machineRoot, defaultRootPath, ProcessHandle.current().pid)

  private def pidAlive(pid: Long): Boolean =
    if pid <= 0 then false
    else
      try
        val oh = ProcessHandle.of(pid)
        oh.isPresent && oh.get().isAlive
      catch case _: Throwable => false

  /** 纯判据：`Some(conflict)` = 必须拒绝自动联网；`None` = 放行。 */
  def refusal(i: Inputs): Option[Conflict] =
    val id = i.deviceId.trim
    if samePath(i.currentHome, i.defaultRoot) then None // 默认根永不阻塞
    else if id.isEmpty then None
    else if i.defaultRootDeviceIds.contains(id) then
      Some(
        Conflict(
          Kind.CopiedProductionIdentity,
          id,
          normalizePath(i.defaultRoot),
          None
        )
      )
    else
      i.claims
        .filter(c => c.deviceId.trim == id)
        .filter(c => c.pid != i.selfPid && i.pidAlive(c.pid) && !samePath(c.home, i.currentHome))
        .sortBy(_.startedAtMs)
        .headOption
        .map(c => Conflict(Kind.DuplicateLiveDevice, id, normalizePath(c.home), Some(c.pid)))

  /** 面向测试/调用方的一步判定（显式根 + 可注入 pid 存活判据）。 */
  def refusalFor(
    deviceId: String,
    currentHome: os.Path,
    defaultRoot: os.Path,
    selfPid: Long = ProcessHandle.current().pid,
    pidAliveFn: Long => Boolean = pidAlive
  ): Option[Conflict] =
    refusal(
      Inputs(
        currentHome = currentHome.toString,
        defaultRoot = defaultRoot.toString,
        deviceId = deviceId,
        defaultRootDeviceIds = deviceIdsAt(defaultRoot),
        claims = readClaims(defaultRoot),
        selfPid = selfPid,
        pidAlive = pidAliveFn
      )
    )

  /** 当前进程根（`PathUtil.machineRoot`）对默认根的判定。 */
  def currentRefusal(deviceId: String): Option[Conflict] =
    refusalFor(deviceId, PathUtil.machineRoot, defaultRootPath)

  def message(c: Conflict): String = c.kind match
    case Kind.CopiedProductionIdentity =>
      s"设备身份冲突：本实例 deviceId 与默认根的身份一致（holder home: ${c.holderHome}）——" +
        s"拒绝自动入网/登录/中继/同步（code=$ConflictCode）"
    case Kind.DuplicateLiveDevice =>
      s"设备身份冲突：同机另一活实例正在使用同一 deviceId（home: ${c.holderHome}, " +
        s"pid: ${c.holderPid.map(_.toString).getOrElse("-")}）——拒绝自动入网/登录/中继/同步" +
        s"（code=$ConflictCode）"

  def logConflict(entry: String, c: Conflict): IO[Unit] =
    IO(logger.warnSync(s"device identity conflict [$entry]: ${message(c)}"))

  /** 联网闸调用面：命中即打一行 WARN 并返回可见消息（`None` = 放行）。 */
  def check(entry: String, deviceId: String): IO[Option[String]] =
    IO.blocking(currentRefusal(deviceId)).flatMap {
      case Some(c) => logConflict(entry, c).as(Some(message(c)))
      case None => IO.pure(None)
    }

  /** 未持有 identity 对象时（入口路由/配对码/同步）：只读当前 device.json 的身份再判。 */
  def checkAuto(entry: String): IO[Option[String]] =
    IO.blocking(DeviceIdentity.readDeviceIdOnly).flatMap {
      case Some(id) => check(entry, id)
      case None => IO.pure(None)
    }

  /** `/api/neblink/status` 加法字段（无冲突 = Json.Null）。 */
  def refusalJson(deviceId: String): Json =
    currentRefusal(deviceId) match
      case Some(c) =>
        Json.obj(
          "code" -> ConflictCode.asJson,
          "kind" -> c.kind.wire.asJson,
          "holderHome" -> c.holderHome.asJson,
          "holderPid" -> c.holderPid.fold(Json.Null)(p => p.asJson),
          "message" -> message(c).asJson
        )
      case None => Json.Null

end DeviceIdentityConflict
