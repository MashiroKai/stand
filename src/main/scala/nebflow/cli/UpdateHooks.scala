package nebflow.cli

import io.circe.Json
import nebflow.shared.Config

import scala.util.control.NonFatal

/**
 * 更新钩子与停前数据门配置（换包收回产品能力批 · 2026-12-16）。
 *
 * 事故为镜（2026-12-16 §9/§10）：12-10 起 8 次换包全是 agent 现写的一次性脚本
 * （令牌擦除、金丝雀、代理 env 串在脚本里），绕开内置 detached apply 的停止上限、
 * 身份校验强杀、自动回滚与 state 记录。本件把「升级流程长出的步骤」收成**通用、
 * 可配置的钩子与校验**——不做令牌专用硬编码：
 *   - 停旧前钩子（pre-stop）：旧实例继续服务时执行（如全树令牌擦除），非零 ⇒
 *     不发任何停机信号、不进入停机窗口；
 *   - 起新后钩子（post-start）与起新后校验：/api/health 必需键（缺省 `lag` = 完整
 *     网关面就绪）、日志标记（缺省 `lag-scorecard:`）、可选自定义钩子；失败按
 *     「起新失败」处理（update 自动回滚旧版）；
 *   - 停前数据副本门（dataPrecheck）：把生产数据根关键内容（大 `.ui.json` 等，量
 *     有界）复制到隔离 home 后真启动候选包，或指定数据根副本目录；默认关闭、
 *     显式开启；失败 ⇒ 不停旧。
 *
 * 解析链（低 → 高优先级，同为既有机制，无一次性硬编码）：
 *   缺省值 → 脚本约定 `<dataRoot>/hooks/update-pre-stop.{ps1,cmd,sh}` /
 *   `update-post-start.*` → `<dataRoot>/stand.json`（兼容旧名 `nebflow.json`
 *   只读回退）的 `update` 段 → 环境变量 `STAND_UPDATE_*` → CLI 参数
 *   （`--pre-stop-hook` / `--post-start-hook` / `--data-precheck` /
 *   `--data-precheck-dir`）。
 */
final case class DataPrecheckSettings(
  enabled: Boolean = false,
  sourceDir: Option[String] = None,
  maxBytes: Long = DataPrecheckSettings.DefaultMaxBytes,
  maxFiles: Int = DataPrecheckSettings.DefaultMaxFiles
)

object DataPrecheckSettings:
  val DefaultMaxBytes: Long = 512L * 1024 * 1024
  val DefaultMaxFiles: Int = 8

  /** 体积/文件数硬上界：配置面也不能把停前门变成无界复制。 */
  val HardMaxBytes: Long = 8L * 1024 * 1024 * 1024
  val HardMaxFiles: Int = 64

final case class UpdateHooks(
  preStopHook: Option[String] = None,
  postStartHook: Option[String] = None,
  requireHealthKeys: List[String] = List("lag"),
  requireLogMarker: Option[String] = Some("lag-scorecard:"),
  // 实测大数据根启动到首个 `lag-scorecard:` 用时 81.5s（2026-12-16）：150s 余量偏紧，
  // 默认略放宽到 240s（仍远小于 update 失败回滚的整体窗口）。
  logMarkerDeadlineSec: Int = UpdateHooks.DefaultLogMarkerDeadlineSec,
  dataPrecheck: DataPrecheckSettings = DataPrecheckSettings()
):

  /**
   * 相对路径基准统一（2026-12-16 审查 P2-3）：钩子脚本与 dataPrecheck.sourceDir
   * 的相对路径一律相对 **dataRoot** 解析（与运行时 UpgradePrecheck 的基准一致），
   * 结果写成绝对路径进 apply 脚本（OS 任务的 cwd 不是 dataRoot，相对串必失败）。
   */
  def resolveBase(dataRoot: os.Path): UpdateHooks =
    copy(
      preStopHook = preStopHook.map(p => UpdateHooks.resolvePathString(p, dataRoot)),
      postStartHook = postStartHook.map(p => UpdateHooks.resolvePathString(p, dataRoot)),
      dataPrecheck = dataPrecheck.copy(
        sourceDir = dataPrecheck.sourceDir.map(d => UpdateHooks.resolvePathString(d, dataRoot))
      )
    )

  /** 兼容无参调用（旧 spec/调用方）：缺省基准 os.pwd。 */
  def validate: Either[String, Unit] = validate(os.pwd)

  /**
   * 边界与存在性校验。`dataRoot` 是相对路径的唯一基准（与运行时一致）。
   * 非法路径字符（InvalidPathException）等 NonFatal 一律包成 Left，不向调用方抛异常。
   */
  def validate(dataRoot: os.Path): Either[String, Unit] =
    def checkLiteral(name: String, v: String): Either[String, Unit] =
      if v.trim.isEmpty then Left(s"$name is empty")
      else if !UpdateHooks.safeScriptLiteral(v) then Left(s"$name contains a forbidden control character")
      else Right(())
    def exists(normOrRaw: String, name: String, kind: String): Either[String, Unit] =
      try
        if os.exists(os.Path(normOrRaw)) then Right(())
        else Left(s"$name $kind not found: $normOrRaw")
      catch
        case NonFatal(e) =>
          Left(s"$name path '$normOrRaw' is invalid: ${Option(e.getMessage).getOrElse(e.toString)}")
    def checkHook(name: String, v: Option[String]): Either[String, Unit] =
      v match
        case None => Right(())
        case Some(p) =>
          checkLiteral(name, p).flatMap { _ =>
            UpdateHooks.normalizePath(p, dataRoot).flatMap(norm => exists(norm, name, "script"))
          }
    for
      _ <- checkHook("preStopHook", preStopHook)
      _ <- checkHook("postStartHook", postStartHook)
      _ <- requireLogMarker match
        case Some(m) => checkLiteral("requireLogMarker", m)
        case None => Right(())
      _ <- requireHealthKeys.find(k => !DetachedApply.safeToken(k)) match
        case Some(bad) => Left(s"requireHealthKeys contains an unsafe key literal: '$bad'")
        case None => Right(())
      _ <-
        if logMarkerDeadlineSec <= 0 || logMarkerDeadlineSec > 3600 then
          Left(s"logMarkerDeadlineSec out of range (1..3600): $logMarkerDeadlineSec")
        else Right(())
      _ <-
        if dataPrecheck.maxBytes <= 0 || dataPrecheck.maxBytes > DataPrecheckSettings.HardMaxBytes then
          Left(
            s"dataPrecheck.maxBytes out of range (1..${DataPrecheckSettings.HardMaxBytes}): ${dataPrecheck.maxBytes}"
          )
        else Right(())
      _ <-
        if dataPrecheck.maxFiles <= 0 || dataPrecheck.maxFiles > DataPrecheckSettings.HardMaxFiles then
          Left(
            s"dataPrecheck.maxFiles out of range (1..${DataPrecheckSettings.HardMaxFiles}): ${dataPrecheck.maxFiles}"
          )
        else Right(())
      _ <- dataPrecheck.sourceDir match
        case Some(d) =>
          UpdateHooks.normalizePath(d, dataRoot).flatMap(norm => exists(norm, "dataPrecheck.sourceDir", "dir"))
        case None => Right(())
    yield ()
  end validate

end UpdateHooks

object UpdateHooks:

  val ConfigKey = "update"
  val ConventionSubdir = "hooks"

  /** 缺省日志标记期限（秒）；见 [[UpdateHooks.logMarkerDeadlineSec]] 的余量说明。 */
  val DefaultLogMarkerDeadlineSec: Int = 240

  /** 相对路径 → 绝对路径（基准统一为 dataRoot）；非法路径字符返回 Left（不抛异常）。 */
  def normalizePath(raw: String, base: os.Path): Either[String, String] =
    try
      val p = java.nio.file.Paths.get(raw.trim)
      if p.isAbsolute then Right(raw)
      else Right(base.toNIO.resolve(p).toString)
    catch
      case NonFatal(e) =>
        Left(s"invalid path '$raw': ${Option(e.getMessage).getOrElse(e.toString)}")

  /** [[resolveBase]] 用：解析失败保留原串，真正的报错由 [[UpdateHooks.validate]] 给出。 */
  def resolvePathString(raw: String, base: os.Path): String =
    normalizePath(raw, base).getOrElse(raw)

  /** 脚本约定文件名（Windows 优先 ps1/cmd，POSIX 为 sh）。 */
  def conventionNames(isWindows: Boolean, phase: String): List[String] =
    if isWindows then List(s"update-$phase.ps1", s"update-$phase.cmd")
    else List(s"update-$phase.sh")

  /** 钩子脚本字面安全：非空且不含换行/NUL（引号转义由渲染面负责）。 */
  def safeScriptLiteral(s: String): Boolean = s.nonEmpty && !s.exists(c => c == '\r' || c == '\n' || c == '\u0000')

  private def nonBlank(s: Option[String]): Option[String] = s.map(_.trim).filter(_.nonEmpty)

  private def truthy(s: String): Option[Boolean] =
    s.trim.toLowerCase match
      case "1" | "true" | "yes" | "on" => Some(true)
      case "0" | "false" | "no" | "off" => Some(false)
      case _ => None

  private def discoverConvention(dataRoot: os.Path, isWindows: Boolean, phase: String): Option[String] =
    try
      val dir = dataRoot / ConventionSubdir
      conventionNames(isWindows, phase).map(n => dir / n).find(p => os.exists(p) && os.isFile(p)).map(_.toString)
    catch case NonFatal(_) => None

  /** 默认值 + 脚本约定（最低优先）。 */
  def defaults(dataRoot: os.Path, isWindows: Boolean = UpdateHooks.isWindows): UpdateHooks =
    UpdateHooks(
      preStopHook = discoverConvention(dataRoot, isWindows, "pre-stop"),
      postStartHook = discoverConvention(dataRoot, isWindows, "post-start")
    )

  private def isWindows: Boolean = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  /**
   * 解析最终配置。`configJson` / `env` / `cli` 全部可注入（spec 零宿主依赖）。
   * 任何一段的非法值都容忍回落（与 configFilePort 同纪律）；真正的边界校验由
   * [[UpdateHooks.validate]] 在动作前显式报错。
   */
  def resolve(
    dataRoot: os.Path,
    configJson: Option[Json] = Config.readConfigJson(),
    env: Map[String, String] = sys.env,
    cli: Map[String, String] = Map.empty,
    isWindowsOs: Boolean = isWindows
  ): UpdateHooks =
    var h = defaults(dataRoot, isWindowsOs)

    // 1) config json: <dataRoot>/nebflow.json -> "update": { ... }
    val updateSec = configJson.flatMap(_.hcursor.downField(ConfigKey).focus).filter(_.isObject)
    updateSec.foreach { sec =>
      val c = sec.hcursor
      nonBlank(c.downField("preStopHook").as[String].toOption).foreach(p => h = h.copy(preStopHook = Some(p)))
      nonBlank(c.downField("postStartHook").as[String].toOption).foreach(p => h = h.copy(postStartHook = Some(p)))
      c.downField("requireHealthKeys").focus.foreach { f =>
        f.asArray match
          case Some(arr) =>
            val keys = arr.toList.flatMap(_.as[String].toOption).map(_.trim).filter(_.nonEmpty)
            h = h.copy(requireHealthKeys = keys)
          case None => ()
      }
      c.downField("requireLogMarker").focus.foreach { f =>
        f.asString match
          case Some(s) =>
            val v = s.trim
            h = h.copy(requireLogMarker = if v.isEmpty then None else Some(v))
          case None => ()
      }
      c.downField("logMarkerDeadlineSec").as[Int].toOption.filter(_ > 0).foreach { d =>
        h = h.copy(logMarkerDeadlineSec = d)
      }
      c.downField("dataPrecheck").focus.filter(_.isObject).foreach { dc =>
        val d = dc.hcursor
        var dp = h.dataPrecheck
        d.downField("enabled").as[Boolean].toOption.foreach(b => dp = dp.copy(enabled = b))
        nonBlank(d.downField("sourceDir").as[String].toOption).foreach(p => dp = dp.copy(sourceDir = Some(p)))
        d.downField("maxBytes").as[Long].toOption.filter(_ > 0).foreach(b => dp = dp.copy(maxBytes = b))
        d.downField("maxFiles").as[Int].toOption.filter(_ > 0).foreach(n => dp = dp.copy(maxFiles = n))
        h = h.copy(dataPrecheck = dp)
      }
    }

    // 2) environment
    def envOpt(k: String): Option[String] = env.get(k)
    nonBlank(envOpt("STAND_UPDATE_PRE_STOP_HOOK")).foreach(p => h = h.copy(preStopHook = Some(p)))
    nonBlank(envOpt("STAND_UPDATE_POST_START_HOOK")).foreach(p => h = h.copy(postStartHook = Some(p)))
    envOpt("STAND_UPDATE_REQUIRE_HEALTH_KEYS").foreach { raw =>
      val keys = raw.split(",").iterator.map(_.trim).filter(_.nonEmpty).toList
      h = h.copy(requireHealthKeys = keys)
    }
    envOpt("STAND_UPDATE_REQUIRE_LOG_MARKER").foreach { raw =>
      val v = raw.trim
      h = h.copy(requireLogMarker = if v.isEmpty then None else Some(v))
    }
    envOpt("STAND_UPDATE_LOG_MARKER_DEADLINE_SEC").flatMap(_.trim.toIntOption).filter(_ > 0).foreach { d =>
      h = h.copy(logMarkerDeadlineSec = d)
    }
    envOpt("STAND_UPDATE_DATA_PRECHECK").flatMap(truthy).foreach { on =>
      h = h.copy(dataPrecheck = h.dataPrecheck.copy(enabled = on))
    }
    nonBlank(envOpt("STAND_UPDATE_DATA_PRECHECK_DIR")).foreach { p =>
      h = h.copy(dataPrecheck = h.dataPrecheck.copy(sourceDir = Some(p)))
    }
    envOpt("STAND_UPDATE_DATA_PRECHECK_MAX_BYTES").flatMap(_.trim.toLongOption).filter(_ > 0).foreach { b =>
      h = h.copy(dataPrecheck = h.dataPrecheck.copy(maxBytes = b))
    }
    envOpt("STAND_UPDATE_DATA_PRECHECK_MAX_MB").flatMap(_.trim.toLongOption).filter(_ > 0).foreach { mb =>
      h = h.copy(dataPrecheck = h.dataPrecheck.copy(maxBytes = mb * 1024L * 1024L))
    }
    envOpt("STAND_UPDATE_DATA_PRECHECK_MAX_FILES").flatMap(_.trim.toIntOption).filter(_ > 0).foreach { n =>
      h = h.copy(dataPrecheck = h.dataPrecheck.copy(maxFiles = n))
    }

    // 3) CLI overrides (stand update --from)
    nonBlank(cli.get("pre-stop-hook")).foreach(p => h = h.copy(preStopHook = Some(p)))
    nonBlank(cli.get("post-start-hook")).foreach(p => h = h.copy(postStartHook = Some(p)))
    if cli.get("data-precheck").contains("true") then h = h.copy(dataPrecheck = h.dataPrecheck.copy(enabled = true))
    nonBlank(cli.get("data-precheck-dir")).foreach { p =>
      h = h.copy(dataPrecheck = h.dataPrecheck.copy(sourceDir = Some(p)))
    }

    h
  end resolve

end UpdateHooks
