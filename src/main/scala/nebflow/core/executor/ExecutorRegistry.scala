package nebflow.core.executor

import io.circe.generic.semiauto.deriveEncoder
import io.circe.syntax.*
import io.circe.{Encoder, Json}
import nebflow.shared.PathUtil

import java.io.File

/**
 * ExecutorRegistry —— 统一 delegate 的执行器注册与检测（executor-registry 批
 * 2026-10-03）。
 *
 * 大改后的使用形态：Nebula 的 `Delegate(task, project?, executor?)`，执行器由
 * 主 agent 动态选择——`executor` 参数为唯一显式选择输入；参数缺省时取
 * 配置 `executor.default` 的默认（未配置或配置不可用 ⇒ 内置
 * [[DefaultId]]）。本注册表提供：
 *
 *   - [[DefaultId]] —— 内置执行器（BuiltinAgents 合并后的执行 agent），无需检测；
 *   - 外部 CLI 智能体 —— ZCode / Claude Code / Codex / Qoder CN / Hermes：检测面 ＋ 真适配
 *     路径（适配器见 [[nebflow.core.executor.ExternalExecutor]]；hermes 只做
 *     检测 + 图标 + 占位，`adapterReady=false`，选择面显式拒绝）。
 *
 * ==检测模式取自 RgHelper==
 * PATH 扫描 + 常用前缀探测（launchd/systemd 服务的精简 PATH 教训同款，
 * RgHelper.curatedProbeDirs 注释 2026-09-21）。外部 CLI **不做** bundled /
 * `~/.nebflow/bin` 腿——它们不是 Stand 安装的。
 *
 * ==配置（配置文件顶层 `executor` 节）==
 *   "executor": { "default": "stand", "disabled": ["hermes"],
 *                 "models": { "qoder-cn": "GLM-5.3" },
 *                 "efforts": { "qoder-cn": "high" } }
 *
 * 热读（每次快照现读，仿 [[nebflow.core.jev.JevConfigReader]]）：只读本节
 * 标量，块级宽容解码——坏形一律降级为缺省值，绝不抛出（检测面不楔死派发）。
 * 写侧 = [[nebflow.service.ConfigService.setExecutorSection]]（白名单键）。
 */
object ExecutorRegistry:

  /** 单个执行器的静态定义（注册表权威；iconKey = id，前端单点映射）。 */
  final case class ExecutorDef(
    id: String,
    displayName: String,
    /** 逐个探测的可执行名（Windows 自动追加 .exe/.cmd 形态）。 */
    binNames: List[String],
    description: String,
    /** false = 内置执行器（不需要文件系统检测）。 */
    external: Boolean,
    /** false = 仅检测 + 图标占位，delegate 尚不可选（适配器未落地）。 */
    adapterReady: Boolean
  )

  /** 快照行：静态定义 + 检测结果 + 配置态。 */
  final case class ExecutorState(
    id: String,
    displayName: String,
    iconKey: String,
    description: String,
    external: Boolean,
    adapterReady: Boolean,
    detected: Boolean,
    path: Option[String],
    enabled: Boolean,
    isDefault: Boolean,
    // ── #5146 加性字段（Bot 资料卡默认执行器下拉的数据源；旧字段语义不变）──
    /** 与 displayName 同值的规范名字段（探测契约面）。 */
    name: String = "",
    /** 本机可选：内置恒真；外部 = adapterReady ＋ 未 disabled ＋ 检测到二进制。 */
    installed: Boolean = false,
    /** 探测到的版本串（内置 = 产品版本；外部 = `<bin> --version` 首行；探测不到 ⇒ None）。 */
    version: Option[String] = None,
    /** 原生 logo 键（按 id 取，前端 executorIcon(id) 单点映射；#5145 qoder 同款）。 */
    logo: String = "",
    /** 不可用原因码：adapter-pending / disabled / not-installed；None = 可用。 */
    unavailableReason: Option[String] = None
  )

  object ExecutorState:
    given Encoder[ExecutorState] = deriveEncoder

  final case class Settings(
    default: Option[String],
    disabled: List[String],
    models: Map[String, String] = Map.empty,
    efforts: Map[String, String] = Map.empty
  )

  def configuredModel(id: String): Option[String] =
    Option
      .when(Set("claude-code", "codex", "qoder-cn").contains(id))(id)
      .flatMap(readSettings.models.get)
      .map(_.trim)
      .filter(_.nonEmpty)

  /**
   * 支持 headless 思考强度 pin（`executor.efforts.<id>`，外置执行器可调批
   * #5811 2026-12-22）的外置执行器：codex 走既有 `-c model_reasoning_effort=`
   * 目录映射通路（[[ExternalReasoning]]）；qoder-cn 直通 CLI 原生
   * `--reasoning-effort`（qoderclicn 1.1.114 `--help` 在册）。claude-code /
   * zcode 无已验证的 headless 档位旗标——不入集，配置面该维度置灰说明。
   */
  val effortSupportedIds: Set[String] = Set("codex", "qoder-cn")

  /** 产品档位全序 wire 名（配置面 options 与写侧校验单点；声明序 = 档位升序）。 */
  val effortOptions: List[String] = nebflow.shared.ThinkingEffort.values.map(_.wireName).toList

  /**
   * `executor.efforts.<id>` 热读（同 [[configuredModel]] 宽容口径）：id 不支持
   * 该维度 / 键缺失 / 值坏形 ⇒ None，绝不抛出（检测面与派发不楔死）。
   */
  def configuredEffort(id: String): Option[nebflow.shared.ThinkingEffort] =
    Option
      .when(effortSupportedIds.contains(id))(id)
      .flatMap(readSettings.efforts.get)
      .map(_.trim)
      .filter(_.nonEmpty)
      .flatMap(v => io.circe.Json.fromString(v).as[nebflow.shared.ThinkingEffort].toOption)

  /** 内置执行器永远在册且可用（不可 disabled——它是唯一的零依赖兜底面）。 */
  val DefaultId: String = nebflow.shared.Branding.lowerName

  /**
   * 历史内置执行器 id（品牌统一前为 `nebflow`）：存量 task 行 / 旧配置 /
   * 旧前端调用仍可能带这个 id，读侧一律归一到 [[DefaultId]]（`stand`）。
   */
  val LegacyId: String = "nebflow"

  /** 把历史内置 id 归一为现行 id（其余 id 原样 trim 返回）。 */
  def canonicalId(id: String): String =
    val t = id.trim
    if t == LegacyId then DefaultId else t

  /** 该 executor id 是否指向内置执行器（含 legacy `nebflow` 别名）。 */
  def isBuiltinId(id: String): Boolean = canonicalId(id) == DefaultId

  def defs: List[ExecutorDef] = List(
    ExecutorDef(
      id = DefaultId,
      displayName = nebflow.shared.Branding.productName,
      binNames = Nil,
      description = "Built-in executor agent (kernel base tools + subagent + workflow)",
      external = false,
      adapterReady = true
    ),
    ExecutorDef(
      id = "zcode",
      displayName = "ZCode",
      binNames = List("zcode"),
      description = "ZCode CLI agent (headless print mode)",
      external = true,
      adapterReady = true
    ),
    ExecutorDef(
      id = "claude-code",
      displayName = "Claude Code",
      binNames = List("claude"),
      description = "Claude Code CLI agent (claude -p, stream-json output)",
      external = true,
      adapterReady = true
    ),
    ExecutorDef(
      id = "codex",
      displayName = "Codex",
      binNames = List("codex"),
      description = "OpenAI Codex CLI agent (codex exec --json)",
      external = true,
      adapterReady = true
    ),
    ExecutorDef(
      id = "qoder-cn",
      displayName = "Qoder CN",
      binNames = List("qoderclicn"),
      description = "Qoder CN CLI agent (qoderclicn -p, stream-json output)",
      external = true,
      adapterReady = true
    ),
    ExecutorDef(
      id = "hermes",
      displayName = "Hermes",
      binNames = List("hermes"),
      description = "Hermes CLI agent (adapter pending — detection only)",
      external = true,
      adapterReady = false
    )
  )

  private def find(id: String): Option[ExecutorDef] = defs.find(_.id == canonicalId(id))

  /** disabled 名单是否命中该 executor（legacy 名同样归一后比较）。 */
  private def isDisabled(settings: Settings, id: String): Boolean =
    val cid = canonicalId(id)
    settings.disabled.exists(x => canonicalId(x) == cid)

  def isWindows: Boolean =
    sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  /**
   * 外部 CLI 的常用前缀（launchd/systemd 精简 PATH 同款教训；见
   * RgHelper.curatedProbeDirs）。Windows 侧 Qoder CN 安装脚本把
   * `~/.qoder-cn/bin/qoderclicn` 写入 User PATH，但已在运行的引擎进程不会重读
   * 环境——本前缀腿兜底保证安装后无需重启即可检测到（仅存在目录才入表）。
   */
  val curatedProbeDirs: List[String] =
    if isWindows then
      val home = sys.props.getOrElse("user.home", "")
      val qoderBin = if home.isEmpty then Nil else List(new File(home, ".qoder-cn/bin/qoderclicn").getPath)
      qoderBin.filter(p => new File(p).isDirectory)
    else List("/opt/homebrew/bin", "/usr/local/bin", "/snap/bin")

  /** 单可执行名的探测核（纯函数，spec 可驱动；PATH 腿 → 前缀腿）。 */
  private[executor] def resolveBinFrom(
    pathEnv: String,
    probeDirs: List[String],
    binName: String,
    windows: Boolean
  ): Option[String] =
    val names = if windows then List(binName, s"$binName.exe", s"$binName.cmd") else List(binName)
    def scan(dirs: Iterator[String]): Option[String] =
      dirs.flatMap(d => names.iterator.map(n => new File(d, n))).find(_.isFile).map(_.getAbsolutePath)
    scan(pathEnv.split(File.pathSeparator).iterator).orElse(scan(probeDirs.iterator))

  /** 一个执行器的文件系统检测。内置执行器恒 Some("(built-in)")。 */
  def detect(defn: ExecutorDef, pathEnv: String, probeDirs: List[String]): Option[String] =
    if !defn.external then Some("(built-in)")
    else
      defn.binNames.iterator
        .flatMap(b => resolveBinFrom(pathEnv, probeDirs, b, isWindows))
        .nextOption()

  /** 便捷形态：当前进程环境下检测。 */
  def detect(defn: ExecutorDef): Option[String] =
    detect(defn, sys.env.getOrElse("PATH", ""), curatedProbeDirs)

  // ── 配置热读（executor 节）────────────────────────────────────────────

  /** 块级宽容读：坏形/缺失一律 `Settings(None, Nil)`，绝不抛出。 */
  def readSettings: Settings =
    try
      val p = PathUtil.configJsonReadPath(PathUtil.dataRoot)
      if !os.exists(p) then Settings(None, Nil)
      else
        io.circe.parser
          .parse(os.read(p))
          .toOption
          .flatMap(_.hcursor.downField("executor").focus)
          .flatMap(_.asObject)
          .map(readBlock)
          .getOrElse(Settings(None, Nil))
    catch case _: Throwable => Settings(None, Nil)

  private def readBlock(o: io.circe.JsonObject): Settings =
    val c = Json.fromJsonObject(o).hcursor
    Settings(
      default = c.downField("default").as[String].toOption,
      disabled = c.downField("disabled").as[List[String]].toOption.getOrElse(Nil),
      models = c.downField("models").as[Map[String, String]].toOption.getOrElse(Map.empty),
      efforts = c.downField("efforts").as[Map[String, String]].toOption.getOrElse(Map.empty)
    )

  /**
   * Delegate 实际生效的 default：显式配置存在、在册、且未被 disabled 才采纳；
   * 否则回落内置 [[DefaultId]]（内置执行器不可 disabled，兜底恒成立）。
   */
  def effectiveDefault(settings: Settings): String =
    settings.default
      .map(canonicalId)
      .filter(id => find(id).exists(d => d.adapterReady && !isDisabled(settings, d.id)))
      .getOrElse(DefaultId)

  def effectiveDefault: String = effectiveDefault(readSettings)

  // ── 执行器选择（配置默认语义）──────────────────────────────────────────
  //
  // 选择输入：Delegate 的显式 `executor` 参数；缺省 ⇒ 配置默认
  // `executor.default`（readSettings 热读），配置缺失或配置项不可用
  // （不在册 / adapter 未就绪 / 已 disabled）⇒ 内置 [[DefaultId]]。
  // 可用集 = GET /api/executors 检测面（快照语义不变，ConfigRoutes:143
  // 零改动）：adapterReady ＋ detected。
  //
  // fail-closed：请求的执行器不可选（不在册 / 适配未就绪 / 未检测到二进制 /
  // 配置默认不可检测）⇒ Left 显式错误，**绝不静默回落内置执行器**。

  /** 选择解析结果：内置执行器（原 spawn 路径）或外部执行器（真适配器路径）。 */
  enum ResolvedSelection:
    case Internal
    case External(defn: ExecutorDef, binPath: String)

  /**
   * Delegate `executor` 参数 → 选择解析。None（参数缺省）＝配置默认
   * `executor.default`（[[readSettings]] 热读；配置缺失或不可用 ⇒ 内置
   * [[DefaultId]]）。配置默认在册但二进制未检测到 ⇒ Left fail-closed——
   * **绝不静默回落**。错误消息面向主 agent 自纠错：列出当前可用集（检测面）。
   *
   * @param executorParam Delegate 调用的 `executor` 参数（trim 后非空才生效）
   * @param pathEnv/probeDirs 检测输入（spec 可注入；生产 = 进程环境）
   * @param settings 配置快照（spec 可注入；生产 = readSettings 热读）
   */
  def resolveRequested(
    executorParam: Option[String],
    pathEnv: String = sys.env.getOrElse("PATH", ""),
    probeDirs: List[String] = curatedProbeDirs,
    settings: Settings = readSettings
  ): Either[String, ResolvedSelection] =
    val requested = canonicalId(
      executorParam.map(_.trim).filter(_.nonEmpty).getOrElse(effectiveDefault(settings))
    )
    if requested == DefaultId then Right(ResolvedSelection.Internal)
    else
      find(requested) match
        case None =>
          Left(selectionError(requested, pathEnv, probeDirs, "not in the registry"))
        case Some(d) if !d.adapterReady =>
          Left(selectionError(requested, pathEnv, probeDirs, "its adapter is not wired (detection-only placeholder)"))
        case Some(d) =>
          detect(d, pathEnv, probeDirs) match
            case None =>
              Left(selectionError(requested, pathEnv, probeDirs, "its CLI binary was not detected on this machine"))
            case Some(bin) => Right(ResolvedSelection.External(d, bin))

  end resolveRequested

  /** 显式失败面（不回落）；available 行 = 检测面快照（同 fail-closed 口径）。 */
  private def selectionError(requested: String, pathEnv: String, probeDirs: List[String], why: String): String =
    val available = snapshot(pathEnv, probeDirs)
      .filter(s => s.adapterReady && s.detected)
      .map(s => s.id)
      .mkString(", ")
    s"Delegate: executor '$requested' cannot be selected — $why. " +
      s"Pick one of the available executors: $available. " +
      "(No silent fallback — re-dispatch with an explicit choice.)"

  /** 可用集一行（主 agent prompt 可用集段数据源；检测面口径，与 resolveRequested 同）。 */
  def availableLine(pathEnv: String, probeDirs: List[String]): String =
    snapshot(pathEnv, probeDirs)
      .filter(s => s.adapterReady && s.detected)
      .map(s => s"- ${s.id} — ${s.displayName}${s.path.filter(_ != "(built-in)").map(p => s" ($p)").getOrElse("")}")
      .mkString("\n")

  // ── 探测面（#5146）：installed / version / logo / unavailableReason ───────

  /** 不可用原因码（None = 可选）。内置执行器恒可用。 */
  def unavailableReasonOf(d: ExecutorDef, detected: Boolean, disabled: Boolean): Option[String] =
    if !d.external then None
    else if !d.adapterReady then Some("adapter-pending")
    else if disabled then Some("disabled")
    else if !detected then Some("not-installed")
    else None

  /** 版本探测缓存（键 = 二进制路径 + mtime：升级/换路径即失效）。 */
  private val versionCache = new java.util.concurrent.ConcurrentHashMap[String, Option[String]]()

  private def versionCommand(binPath: String): List[String] =
    val lower = binPath.toLowerCase
    if isWindows && (lower.endsWith(".cmd") || lower.endsWith(".bat")) then List("cmd", "/c", binPath, "--version")
    else List(binPath, "--version")

  /**
   * 运行 `<bin> --version` 取首个非空行（≤80 字符；1.2s 超时；失败/超时 ⇒ None）。
   * 结果按 路径+mtime 缓存，探测面不重复起进程。
   */
  def probeVersion(binPath: String): Option[String] =
    val key =
      try s"$binPath|${new File(binPath).lastModified()}"
      catch case _: Throwable => binPath
    versionCache.computeIfAbsent(key, _ => runVersionProbe(binPath))

  private def runVersionProbe(binPath: String): Option[String] =
    var proc: Process = null
    try
      val pb = new ProcessBuilder(versionCommand(binPath)*)
      pb.redirectErrorStream(true)
      proc = pb.start()
      val finished = proc.waitFor(1200, java.util.concurrent.TimeUnit.MILLISECONDS)
      if !finished then
        proc.destroyForcibly()
        None
      else
        val out = new String(proc.getInputStream.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8)
        out.linesIterator.map(_.trim).find(_.nonEmpty).map(s => if s.length > 80 then s.take(80) else s)
    catch
      case _: Throwable =>
        if proc != null then
          try proc.destroyForcibly()
          catch case _: Throwable => ()
        None

  /** 快照：全部在册执行器 + 检测 + 配置态（/api/executors 的数据源）。 */
  def snapshot(
    pathEnv: String,
    probeDirs: List[String],
    versionProbe: String => Option[String] = probeVersion
  ): List[ExecutorState] =
    val settings = readSettings
    val dflt = effectiveDefault(settings)
    defs.map { d =>
      val path = detect(d, pathEnv, probeDirs)
      val disabled = isDisabled(settings, d.id)
      // 内置执行器恒可用：detected=true、enabled 不吃 disabled。
      val enabled = if d.external then !disabled else true
      val reason = unavailableReasonOf(d, path.isDefined, disabled)
      val installed = reason.isEmpty
      val version =
        if !d.external then Some(nebflow.Version.string)
        else if installed then path.flatMap(versionProbe)
        else None
      ExecutorState(
        id = d.id,
        displayName = d.displayName,
        iconKey = d.id,
        description = d.description,
        external = d.external,
        adapterReady = d.adapterReady,
        detected = path.isDefined,
        path = path,
        enabled = enabled && d.adapterReady,
        isDefault = d.id == dflt,
        name = d.displayName,
        installed = installed,
        version = version,
        logo = d.id,
        unavailableReason = reason
      )
    }
  end snapshot

  def snapshot: List[ExecutorState] = snapshot(sys.env.getOrElse("PATH", ""), curatedProbeDirs)

  /** 只列本机实际可用的已装执行器（?installed=1 与 Bot 资料卡下拉的数据源）。 */
  def installedSnapshot(
    pathEnv: String = sys.env.getOrElse("PATH", ""),
    probeDirs: List[String] = curatedProbeDirs
  ): List[ExecutorState] =
    snapshot(pathEnv, probeDirs).filter(_.installed)

  /**
   * Bot `defaultExecutor` 写入校验：None/空 ⇒ Right(None)（跟随全局默认）；
   * 否则必须在册且本机可选（adapterReady ＋ 未 disabled ＋ 检测到二进制）。
   * 只做文件系统检测，不起版本进程（写路径轻）。返回归一后的 canonical id。
   */
  def validateSelectableId(
    raw: Option[String],
    pathEnv: String = sys.env.getOrElse("PATH", ""),
    probeDirs: List[String] = curatedProbeDirs,
    settings: Settings = readSettings
  ): Either[String, Option[String]] =
    raw.map(s => canonicalId(s)).filter(_.nonEmpty) match
      case None => Right(None)
      case Some(id) =>
        find(id) match
          case None =>
            Left(s"Unknown executor '$id' — valid: ${defs.map(_.id).mkString(", ")}")
          case Some(d) =>
            val disabled = isDisabled(settings, d.id)
            val detected = detect(d, pathEnv, probeDirs).isDefined
            unavailableReasonOf(d, detected, disabled) match
              case Some("adapter-pending") =>
                Left(s"Executor '$id' is not available: adapter pending (detection only)")
              case Some("disabled") =>
                Left(s"Executor '$id' is disabled in config — enable it before setting it as a bot default")
              case Some("not-installed") =>
                Left(s"Executor '$id' is not installed on this machine (CLI binary not detected) — install it first")
              case _ => Right(Some(id))

  /** 可选执行器 id 集（delegate 校验用）：在册 + adapterReady + 未 disabled。 */
  def selectableIds: List[String] =
    val s = readSettings
    defs.filter(d => d.adapterReady && !isDisabled(s, d.id)).map(_.id)

  /** JSON 面（/api/executors 响应体）。 */
  def snapshotJson: Json = Json.obj("executors" -> snapshot.asJson)

  /** 只含已装执行器的 JSON 面（GET /api/executors?installed=1）。 */
  def installedSnapshotJson: Json = Json.obj("executors" -> installedSnapshot().asJson)

end ExecutorRegistry
