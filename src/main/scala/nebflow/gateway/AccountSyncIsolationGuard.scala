package nebflow.gateway

import nebflow.shared.{Branding, Defaults, PathUtil}

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * 账号云同步的隔离实例保护（2026-12-19 删除事故修复 O4）。
 *
 * 事故：一份「隔离数据根」（`--home <copy-of-prod>` / `--port 6201`）复制了生产
 * `device.json` + `neblink/device.json`（生产设备身份与登录态），却没有复制 `secrets/`
 * ⇒ 同步引擎拉下云端条目后，把「本地不存在的 86 个密钥」推断成删除并推上墓碑。
 *
 * 判据（纯函数，便于 Spec 驱全矩阵）：
 *   - 隔离标识 = 非生产 home（`machineRoot` ≠ 默认 `~/.stand`）∨ 非配置端口（随机端口）
 *                 ∨ 非生产 deviceId（生产 device.json 的 id 与当前 `localDeviceId` 不同）；
 *   - 生产凭据 = 生产设备身份（`localDeviceId` ∈ 生产 deviceId 集合）
 *                 ∨ 生产登录态（当前 home 的凭据指纹与默认 home 的凭据指纹有交集：
 *                   `device.json` 的 deviceSecret、`neblink/device.json` 的 logto token、
 *                   `neblink/config.json` 的 deviceToken/secret —— 只比 SHA-256 指纹，不落明文）。
 * 命中「隔离标识 ∧ 生产凭据」⇒ 拒绝启用账号同步（fail-closed），错误日志 + 状态页可见。
 */
final case class AccountSyncIsolationSignals(
  machineRoot: String,
  defaultMachineRoot: String,
  effectivePort: Int,
  configuredPort: Int,
  localDeviceId: String,
  productionDeviceIds: Set[String],
  localCredentialFingerprints: Set[String],
  productionCredentialFingerprints: Set[String]
)

object AccountSyncIsolationGuard:

  /** 拒绝理由的稳定机器码（状态面 / 测试判据）。 */
  val RefusalCode: String = "isolation_instance_with_production_credentials"

  private def norm(path: String): String =
    val p = path.replace('\\', '/').replaceAll("/+$", "")
    if p.length >= 2 && p(1) == ':' then p.toLowerCase(java.util.Locale.ROOT) else p

  private def realNorm(path: String): Option[String] =
    try
      val p = java.nio.file.Path.of(path)
      if java.nio.file.Files.exists(p) then Some(norm(p.toRealPath().toString))
      else None
    catch case _: Throwable => None

  def isolatedHome(s: AccountSyncIsolationSignals): Boolean =
    // 原件同串（大小写/斜杠归一后）⇒ 非隔离；否则再比 real path（junction / 符号链接
    // 解析到同一目录也算同一个 home，避免生产 home 经 junction 被误判成隔离实例）。
    if norm(s.machineRoot) == norm(s.defaultMachineRoot) then false
    else
      (realNorm(s.machineRoot), realNorm(s.defaultMachineRoot)) match
        case (Some(a), Some(b)) => a != b
        case _ => true

  def nonDefaultPort(s: AccountSyncIsolationSignals): Boolean =
    s.effectivePort != s.configuredPort

  def nonProductionDeviceId(s: AccountSyncIsolationSignals): Boolean =
    s.productionDeviceIds.nonEmpty && !s.productionDeviceIds.contains(s.localDeviceId)

  def carryingProductionDeviceIdentity(s: AccountSyncIsolationSignals): Boolean =
    s.productionDeviceIds.contains(s.localDeviceId)

  def carryingProductionLogin(s: AccountSyncIsolationSignals): Boolean =
    s.localCredentialFingerprints.nonEmpty &&
      s.productionCredentialFingerprints.nonEmpty &&
      s.localCredentialFingerprints.intersect(s.productionCredentialFingerprints).nonEmpty

  def refusal(s: AccountSyncIsolationSignals): Option[String] =
    val isolated = isolatedHome(s) || nonDefaultPort(s) || nonProductionDeviceId(s)
    val prodCred = carryingProductionDeviceIdentity(s) || carryingProductionLogin(s)
    if isolated && prodCred then
      val marks = List(
        Option.when(isolatedHome(s))("非生产 home"),
        Option.when(nonDefaultPort(s))(s"非配置端口 ${s.effectivePort}≠${s.configuredPort}"),
        Option.when(nonProductionDeviceId(s))("非生产 deviceId")
      ).flatten.mkString("、")
      val creds = List(
        Option.when(carryingProductionDeviceIdentity(s))("生产设备身份"),
        Option.when(carryingProductionLogin(s))("生产登录态")
      ).flatten.mkString("+")
      Some(
        s"账号同步已拒绝启用：检测到隔离实例（$marks）却携带$creds——拒绝把本实例接入账号云同步" +
          s"（code=$RefusalCode）"
      )
    else None

  // ── 信号读取（生产面；纯读、零写盘、绝不打印凭据明文） ────────────────────

  def sha256Hex(text: String): String =
    MessageDigest
      .getInstance("SHA-256")
      .digest(text.getBytes(StandardCharsets.UTF_8))
      .map("%02x".format(_))
      .mkString

  private def readJson(f: os.Path): Option[io.circe.Json] =
    try
      if os.isFile(f) then io.circe.parser.parse(os.read(f)).toOption
      else None
    catch case _: Throwable => None

  private def stringsAt(j: io.circe.Json, path: String*): List[String] =
    path.foldLeft(Option(j))((cur, field) => cur.flatMap(_.hcursor.downField(field).focus)) match
      case None => Nil
      case Some(v) if v.isString => v.asString.map(_.trim).filter(_.nonEmpty).toList
      case _ => Nil

  /** 一个 home 里出现的设备身份（`device.json` 各 registration + `neblink/device.json`）。 */
  def readDeviceIds(root: os.Path): Set[String] =
    val main = readJson(root / "device.json").toList.flatMap { j =>
      j.hcursor.downField("registrations").focus.flatMap(_.asObject).toList.flatMap { regs =>
        regs.toList.flatMap { case (_, r) => stringsAt(r, "deviceId") }
      } ++ stringsAt(j, "deviceId")
    }
    val neblink = readJson(root / "neblink" / "device.json").toList.flatMap(j => stringsAt(j, "deviceId"))
    (main ++ neblink).toSet

  /** 一个 home 里出现的云同步登录凭据指纹（只比哈希，不露明文）。 */
  def readCredentialFingerprints(root: os.Path): Set[String] =
    val fromDevice = readJson(root / "device.json").toList.flatMap { j =>
      j.hcursor.downField("registrations").focus.flatMap(_.asObject).toList.flatMap { regs =>
        regs.toList.flatMap { case (_, r) => stringsAt(r, "deviceSecret") }
      } ++ stringsAt(j, "deviceSecret")
    }
    val fromNeblinkDevice = readJson(root / "neblink" / "device.json").toList.flatMap { j =>
      stringsAt(j, "logto", "refreshToken") ++ stringsAt(j, "logto", "idToken")
    }
    val fromNeblinkConfig = readJson(root / "neblink" / "config.json").toList.flatMap { j =>
      stringsAt(j, "neblinkServer", "deviceToken") ++ stringsAt(j, "neblinkServer", "secret")
    }
    (fromDevice ++ fromNeblinkDevice ++ fromNeblinkConfig).map(sha256Hex).toSet

  /** 该 home 配置的网关端口（`stand.json`/`nebflow.json` 顶层 `port`，否则品牌默认口）。 */
  def configuredPortFor(root: os.Path): Int =
    val candidates = List(root / "stand.json", root / "nebflow.json")
    candidates
      .flatMap(f =>
        readJson(f).toList.flatMap(j => j.hcursor.downField("port").as[Int].toOption.filter(p => p > 0 && p <= 65535))
      )
      .headOption
      .getOrElse(Defaults.brandDefaultPort)

  /** 读取当前进程的生产/隔离信号快照。 */
  def currentSignals(
    localDeviceId: String,
    machineRoot: os.Path = PathUtil.machineRoot,
    defaultMachineRoot: os.Path = os.home / Branding.homeDirName
  ): AccountSyncIsolationSignals =
    AccountSyncIsolationSignals(
      machineRoot = machineRoot.toString,
      defaultMachineRoot = defaultMachineRoot.toString,
      effectivePort = GatewayConfig.effectiveLocalPort,
      configuredPort = configuredPortFor(machineRoot),
      localDeviceId = localDeviceId,
      productionDeviceIds = readDeviceIds(defaultMachineRoot),
      localCredentialFingerprints = readCredentialFingerprints(machineRoot),
      productionCredentialFingerprints = readCredentialFingerprints(defaultMachineRoot)
    )

  def currentRefusal(localDeviceId: String): Option[String] =
    refusal(currentSignals(localDeviceId))

end AccountSyncIsolationGuard
