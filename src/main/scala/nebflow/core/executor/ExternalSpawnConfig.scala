package nebflow.core.executor

import nebflow.shared.{NebflowLogger, PathUtil}

/**
 * ExternalSpawnConfig —— 外部执行器 spawn 环境配置（codex-spawn-fix 批
 * 2026-10-19）。
 *
 * == 背景（调度方手动复现实证的 codex 死因①）==
 * codex exec 不带代理无法达 OpenAI——进程挂死。带
 * `https_proxy=http://127.0.0.1:7890` 实测全通（SMOKE-OK，exit 0，JSONL 事件流
 * 正常）。而引擎 spawn 外部 CLI（[[ExternalSessionRunner]] buildProcess）原先
 * 不注入代理环境：引擎若由 launchd/面板拉起，shell rc 里的代理导出它根本看不到。
 *
 * == 配置（nebflow.json 顶层 `externalExecutors` 节）==
 * {{{
 *   "externalExecutors": {
 *     "proxyEnv": {
 *       "http_proxy": "http://127.0.0.1:7890",
 *       "https_proxy": "http://127.0.0.1:7890"
 *     }
 *   }
 * }}}
 *   - 缺省 / 节缺失 / 坏形 ⇒ 空映射 = **零注入**（旧行为逐字）。
 *   - 只注入配置**点名**的键值——绝不把引擎进程 env 里可能存在的其他敏感变量
 *     无脑透传扩大化（ProcessBuilder 默认继承父进程 env 是 Java 语义，本配置
 *     只做点名加法，不做清空、不做全量转发）。
 *   - 热读（每次 spawn 现读，仿 [[ExecutorRegistry.readSettings]]）：改配置后
 *     下一次 spawn 即生效。
 */
object ExternalSpawnConfig:

  private val logger = NebflowLogger.forName("stand.executor.external.spawn-config")
  private val Section = "externalExecutors"
  private val ProxyEnvKey = "proxyEnv"
  private val PermissionModeKey = "permissionMode"

  // ── 无人值守权限档（不拒绝批，2026-12-20 作者裁定②）────────────────────
  //
  // 裁定原文（2026-12-20 10:19）：「外部执行器没人值守时，需要审批的命令怎么办？
  // → 不拒绝」。含义：外部执行器是替作者干活的，没人值守时不能因为等不到审批就
  // 把命令拒掉、更不能一拒之后整段会话全拒；需要审批的命令直接放行；只有硬性
  // 禁令（现有 `git push` 禁令）照旧；放行了什么要看得见（deniedCount 面除外，
  // bypass 下硬禁命中仍产生 permission_denied 事件）。
  //
  // 证据链（2026-12-20 本机实测 probe + 官方文档 docs.qoder.cn/cli/permissions）：
  //   - `--permission-mode bypass_permissions`：跳过批准提示（官方文档；危险 rm
  //     形态仍有路径形状保护——额外一层，非本批放开对象）。
  //   - 实测（qoder-probe 一次性任务）：bypass 下白名单外复合命令
  //     `cd <tmp> && echo COMPOUND-OK-42` 放行执行成功；同一会话 `git push` 仍被
  //     `--disallowed-tools` 硬禁——`system/permission_denied` 事件 +
  //     "Command denied by cliArg rule: git push"。硬禁在免审批下生效有实测证据。
  //   - `ask` 档 = 旧口径（accept_edits：编辑自动接受、白名单外询问，headless 下
  //     询问即自动拒）——保留将来改回「询问」的余地。

  /** 无人值守权限档。 */
  sealed trait UnattendedPermission extends Product with Serializable

  object UnattendedPermission:
    /** 免审批（默认；作者 2026-12-20 10:19 裁定「不拒绝」）。 */
    case object Bypass extends UnattendedPermission

    /** 询问（旧口径：accept_edits ＋ 白名单；headless 下未命中即自动拒绝）。 */
    case object Ask extends UnattendedPermission

  /** 热读无人值守权限档（生产入口：config 路径取当前 dataRoot）。 */
  def unattendedPermission: UnattendedPermission =
    unattendedPermissionFrom(PathUtil.configJsonReadPath(PathUtil.dataRoot))

  /**
   * 纯核（spec 可驱动）。缺省 / 文件缺失 / JSON 坏形 / 值未知 ⇒ **Bypass**（作者
   * 裁定默认；配置坏不楔死派发，与 proxyEnv 同款宽容纪律）。显式回落旧口径的
   * 写法 = `"permissionMode": "ask"`。
   */
  private[executor] def unattendedPermissionFrom(configPath: os.Path): UnattendedPermission =
    try
      if !os.exists(configPath) then UnattendedPermission.Bypass
      else
        val requested = io.circe.parser
          .parse(os.read(configPath))
          .toOption
          .flatMap(_.hcursor.downField(Section).downField(PermissionModeKey).as[String].toOption)
          .map(_.trim.toLowerCase)
        requested match
          case Some("ask") | Some("accept_edits") | Some("acceptedits") => UnattendedPermission.Ask
          case _ => UnattendedPermission.Bypass
    catch case _: Throwable => UnattendedPermission.Bypass

  /** 热读 proxyEnv 键值（生产入口：config 路径取当前 dataRoot）。 */
  def proxyEnv: Map[String, String] =
    proxyEnvFrom(PathUtil.configJsonReadPath(PathUtil.dataRoot))

  /**
   * 纯核（spec 可驱动）。宽容解码：文件缺失 / JSON 坏形 / 节非对象 / 值非字符
   * 串 ⇒ 相应键丢弃，整体坏 ⇒ 空映射，绝不抛出（检测面同款纪律——配置坏不楔
   * 死派发）。空键名丢弃（`env.put("", v)` 在 POSIX spawn 是 EINVAL）。
   */
  private[executor] def proxyEnvFrom(configPath: os.Path): Map[String, String] =
    try
      if !os.exists(configPath) then Map.empty
      else
        io.circe.parser
          .parse(os.read(configPath))
          .toOption
          .flatMap(_.hcursor.downField(Section).focus)
          .flatMap(_.asObject)
          .flatMap(o => io.circe.Json.fromJsonObject(o).hcursor.downField(ProxyEnvKey).focus)
          .flatMap(_.asObject)
          .map(_.toMap.collect { case (k, v) if k.trim.nonEmpty && v.isString => k -> v.asString.get })
          .getOrElse(Map.empty)
    catch case _: Throwable => Map.empty

  private def proxySectionPresent(configPath: os.Path): Boolean =
    try
      os.exists(configPath) && io.circe.parser.parse(os.read(configPath)).toOption.exists { json =>
        json.hcursor.downField(Section).focus.exists(_.hcursor.downField(ProxyEnvKey).succeeded)
      }
    catch case _: Throwable => false

  /**
   * 把配置点名的键值注入 ProcessBuilder 环境（在默认继承的父进程 env 上做
   * 点名加法——绝不清空既有继承，也绝不注入配置之外的键）。空映射 = no-op。
   */
  def installProxyEnv(pb: java.lang.ProcessBuilder): Unit =
    val configPath = PathUtil.configJsonReadPath(PathUtil.dataRoot)
    val named = proxyEnvFrom(configPath)
    if named.nonEmpty then
      val env = pb.environment()
      named.foreach { case (k, v) => env.put(k, v) }
    else if proxySectionPresent(configPath) then
      logger.warn(
        s"External executor proxyEnv resolved empty from config '$configPath'; external CLI will run without configured proxy env"
      )

end ExternalSpawnConfig
