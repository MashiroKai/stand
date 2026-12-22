package nebflow.core.executor

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.mcp.{McpClient, McpTool, StdioTransport}
import nebflow.core.plugin.{PluginMcpManager, PluginRegistry}
import nebflow.core.project.PluginInjection
import nebflow.shared.{AgentsMd, McpServerConfig, NebflowLogger, PathUtil}

import scala.concurrent.duration.*
import scala.util.matching.Regex

/**
 * ExternalPluginBridge —— 外置执行器接插件一期（作者 2026-12-18 五拍板）：
 *
 *   1. 任务书注入：复用 [[PluginInjection.allocatePreparation]] /
 *      [[PluginInjection.resolvePreparation]] 的产出拼 `<injected-plugins>`（≤24 KB，
 *      单插件 ≤8 KB，超限保留开头与标题行并留痕）与 `<project-context>`
 *      （AGENTS.md 摘要 ≤16 KB）；**仅当本次派发确实分配了插件**时两块才出现，
 *      无插件时两块都不出现（不给空标签）。
 *   2. 单次 MCP 配置：只接入分配结果里**只读**的 stdio 插件服务端；只读判据 =
 *      MCP `tools/list` 的每个工具都显式声明 `annotations.readOnlyHint=true` 且
 *      `destructiveHint!=true`（缺声明/任一写类/探测失败 ⇒ 一律不接，fail-closed）。
 *      服务端名沿用引擎既有 `plugin_<plugin>_<server>`，允许工具名
 *      `mcp__plugin_<plugin>_<server>__<tool>` 并入 CLI `--allowed-tools`；
 *      允许清单为空时不产出 mcp-config、不追加任何允许工具。
 *   3. 写操作类插件服务端**不进** mcp-config、不进允许清单；`toolsExtension` 不外放，
 *      只在派发日志留一行说明。
 *   4. 二期接缝（本批不实现）：统一 MCP 端点 / `McpToolGate.decide` / 确认卡由
 *      `Plan` 的数据面承接（只读工具集与排除原因已就位），无需改调用方形状。
 *
 * == 失败关闭（C）==
 *   - 插件解析/展开失败（缺 `Plugin.md`、被封禁、`${secret:...}` 解析失败）⇒ Left，
 *     派发显式失败并点名插件/原因（不静默跳过）。
 *   - 服务端探测失败或只读声明不全 ⇒ 该服务端排除（记录原因），任务书知识仍注入，
 *     不接 MCP；绝不把「不确定」当成只读。
 */
object ExternalPluginBridge:

  private val logger = NebflowLogger.forName("stand.executor.external.plugins")

  val InjectedPluginsCapBytes: Int = 24 * 1024
  val SinglePluginCapBytes: Int = 8 * 1024
  val ProjectContextCapBytes: Int = 16 * 1024
  val ProbeTimeout: FiniteDuration = 15.seconds
  private val ExecutorsWithMcpConfig: Set[String] = Set("qoder-cn", "claude-code")

  /** 一个只读 stdio 插件服务端的投放物（CLI mcp-config 条目 + 允许工具）。 */
  final case class McpServerPlan(
    serverKey: String,
    plugin: String,
    server: String,
    command: String,
    args: List[String],
    env: Map[String, String],
    cwd: Option[String],
    tools: List[String]
  )

  /** 一次派发/续聊的插件桥计划（不可变；纯数据便于单测）。 */
  final case class Plan(
    pluginNames: List[String],
    allocationRecorded: Boolean,
    allocationMode: Option[String],
    injectedBlock: String,
    projectContextBlock: String,
    truncatedNotes: List[String],
    servers: List[McpServerPlan],
    excluded: List[String],
    toolGrants: List[String]
  ):

    /** 任务书前缀（两块按固定序拼接；空块不出现）。 */
    def promptPrefix: String =
      List(injectedBlock, projectContextBlock).filter(_.nonEmpty).mkString("\n\n")

    /** 并入 `--allowed-tools` 的只读 MCP 工具清单（空 = 不追加任何参数）。 */
    def allowedTools: List[String] =
      if servers.isEmpty then Nil
      else servers.flatMap(s => s.tools.map(t => s"mcp__${s.serverKey}__$t")) ++ List("mcp_call")

    def attachedToolCount: Int = servers.map(_.tools.size).sum

    /** 外置卡片/详情实时输出条上的一行事实（复用 #5366 既有面板）。 */
    def evidenceLine: String = s"已接入 ${attachedToolCount} 个只读插件工具"

    /** mcp-config 文件 JSON（无只读服务端时 None——不接任何 MCP）。 */
    def configJson: Option[String] =
      if servers.isEmpty then None else Some(ExternalPluginBridge.renderConfigJson(servers))

  object Plan:

    val empty: Plan = Plan(
      pluginNames = Nil,
      allocationRecorded = false,
      allocationMode = None,
      injectedBlock = "",
      projectContextBlock = "",
      truncatedNotes = Nil,
      servers = Nil,
      excluded = Nil,
      toolGrants = Nil
    )

  // ── 配置开关（热读）──────────────────────────────────────────────────

  /** 热读 `externalExecutors.plugins` 开关（缺省 true；boolean 或 {enabled:boolean}）。 */
  def enabled: Boolean =
    enabledFrom(PathUtil.configJsonReadPath(PathUtil.dataRoot))

  private[executor] def enabledFrom(configPath: os.Path): Boolean =
    try
      if !os.exists(configPath) then true
      else
        io.circe.parser.parse(os.read(configPath)).toOption match
          case None => true
          case Some(json) =>
            json.hcursor.downField("externalExecutors").downField("plugins").focus match
              case None => true
              case Some(v) =>
                v.asBoolean
                  .orElse(v.hcursor.downField("enabled").as[Boolean].toOption)
                  .getOrElse(true)
    catch case _: Throwable => true

  // ── 组装入口 ────────────────────────────────────────────────────────

  /**
   * 派发（新外置会话）时调用：同一插件分配链（`allocatePreparation`：声明集/目录
   * 分配 → `resolvePreparation`) → 两块注入 + 只读 MCP 计划。
   * 无插件分配 ⇒ [[Plan.empty]]（两块都不出现）。
   */
  def prepareForSpawn(
    sessionId: String,
    taskText: String,
    project: Option[String],
    workspace: String,
    executorId: String
  ): IO[Either[String, Plan]] =
    prepareForSpawnWith(sessionId, taskText, project, workspace, executorId, probeServer)

  private[executor] def prepareForSpawnWith(
    sessionId: String,
    taskText: String,
    project: Option[String],
    workspace: String,
    executorId: String,
    probe: McpServerConfig => IO[Either[String, List[McpTool]]]
  ): IO[Either[String, Plan]] =
    if !enabled then IO.pure(Right(Plan.empty))
    else
      PluginInjection.allocatePreparation(subject = sessionId, taskText = taskText, project = project).flatMap {
        case Left(err) =>
          IO.pure(Left(s"Delegate: plugin allocation refused — $err (EXTERNAL_PLUGINS_REFUSED)"))
        case Right((preparation, allocated)) =>
          if allocated.names.isEmpty then
            IO.pure(
              Right(
                Plan.empty.copy(
                  pluginNames = Nil,
                  allocationRecorded = allocated.actionRan,
                  allocationMode = Option(allocated.mode)
                )
              )
            )
          else buildPlan(preparation, allocated, project, workspace, executorId, probe, includeBlocks = true)
      }

  /**
   * 续聊轮调用：不重复注入两块（CLI 会话上下文已含），只按已记录的插件集重新生成
   * 单次只读 MCP 配置（同源、热读包内容）。旧记录无插件集 ⇒ [[Plan.empty]]。
   */
  def prepareForResume(
    pluginNames: List[String],
    workspace: String,
    executorId: String
  ): IO[Either[String, Plan]] =
    prepareForResumeWith(pluginNames, workspace, executorId, probeServer)

  private[executor] def prepareForResumeWith(
    pluginNames: List[String],
    workspace: String,
    executorId: String,
    probe: McpServerConfig => IO[Either[String, List[McpTool]]]
  ): IO[Either[String, Plan]] =
    if !enabled || pluginNames.isEmpty then IO.pure(Right(Plan.empty))
    else
      PluginInjection.resolvePreparation(pluginNames).flatMap {
        case Left(err) =>
          IO.pure(Left(s"Delegate: plugin resolution refused — $err (EXTERNAL_PLUGINS_REFUSED)"))
        case Right(preparation) =>
          val allocated = PluginInjection.AllocatedSet(pluginNames, "recorded")
          buildPlan(preparation, allocated, None, workspace, executorId, probe, includeBlocks = false)
      }

  private def buildPlan(
    preparation: PluginInjection.PluginPreparation,
    allocated: PluginInjection.AllocatedSet,
    project: Option[String],
    workspace: String,
    executorId: String,
    probe: McpServerConfig => IO[Either[String, List[McpTool]]],
    includeBlocks: Boolean
  ): IO[Either[String, Plan]] =
    val truncatedNotes = scala.collection.mutable.ListBuffer.empty[String]
    val (injectedOut, injectedTruncated) =
      if includeBlocks then capInjectedPlugins(preparation.injectedBlock, truncatedNotes)
      else ("", false)
    val toolGrants = preparation.builtinTools
    for
      projectBlock <-
        if includeBlocks then
          IO.blocking(AgentsMd.resolve(Some(workspace))).map { agentsMd =>
            val (block, truncated) = buildProjectContext(project, workspace, agentsMd)
            if truncated then truncatedNotes += s"<project-context> truncated to $ProjectContextCapBytes bytes"
            block
          }
        else IO.pure("")
      mcpResult <-
        if !ExecutorsWithMcpConfig.contains(executorId) then
          IO.pure(Right((Nil, List("executor does not support single-shot mcp-config; task brief only"))))
        else buildMcpServers(preparation.mcpPlugins, probe)
      planOrError = mcpResult.map { case (servers, excluded) =>
        Plan(
          pluginNames = allocated.names,
          allocationRecorded = allocated.actionRan,
          allocationMode = Option(allocated.mode),
          injectedBlock = injectedOut,
          projectContextBlock = projectBlock,
          truncatedNotes = truncatedNotes.toList,
          servers = servers,
          excluded = excluded,
          toolGrants = toolGrants
        )
      }
      out <- planOrError match
        case Left(err) => IO.pure(Left(err))
        case Right(plan) =>
          val logGrants =
            if plan.toolGrants.nonEmpty then
              logger.info(
                s"plugin tool grants are not portable to external executor '$executorId': ${plan.toolGrants.mkString(",")}"
              )
            else IO.unit
          val logTruncated =
            if plan.truncatedNotes.nonEmpty then
              logger.info(s"external plugin block truncated: ${plan.truncatedNotes.mkString("; ")}")
            else IO.unit
          val logExcluded =
            if plan.excluded.nonEmpty then logger.info(s"external plugin MCP excluded: ${plan.excluded.mkString("; ")}")
            else IO.unit
          (logGrants *> logTruncated *> logExcluded).as(Right(plan))
    yield out

  // ── 只读 MCP 服务端筛选（B/C）────────────────────────────────────────

  private def buildMcpServers(
    plugins: List[PluginRegistry.PluginDef],
    probe: McpServerConfig => IO[Either[String, List[McpTool]]]
  ): IO[Either[String, (List[McpServerPlan], List[String])]] =
    val servers = plugins.flatMap(p => p.mcpServers.toList.sortBy(_._1).map { case (s, c) => (p, s, c) })
    val excluded = scala.collection.mutable.ListBuffer.empty[String]
    def loop(
      rest: List[(PluginRegistry.PluginDef, String, McpServerConfig)],
      acc: List[McpServerPlan]
    ): IO[Either[String, List[McpServerPlan]]] =
      rest match
        case Nil => IO.pure(Right(acc))
        case (plugin, serverName, cfg) :: tail =>
          if cfg.command.isEmpty then
            excluded += s"${plugin.name}/$serverName: non-stdio transport not eligible in phase 1"
            loop(tail, acc)
          else
            PluginMcpManager.expandRuntimeConfig(plugin.dir, cfg) match
              case Left(err) =>
                IO.pure(
                  Left(
                    s"Delegate: plugin MCP config for '${plugin.name}/$serverName' failed — $err " +
                      "(EXTERNAL_PLUGIN_MCP_CONFIG_FAILED)"
                  )
                )
              case Right(effective) =>
                probe(effective).flatMap {
                  case Left(probeErr) =>
                    excluded += s"${plugin.name}/$serverName: probe failed (${probeErr.take(200)}) — not attached"
                    loop(tail, acc)
                  case Right(tools) if isReadOnlyServer(tools) =>
                    val serverKey = PluginMcpManager.serverIdFor(plugin.name, serverName)
                    val plan = McpServerPlan(
                      serverKey = serverKey,
                      plugin = plugin.name,
                      server = serverName,
                      command = effective.command.getOrElse(""),
                      args = effective.args.getOrElse(Nil),
                      env = effective.env.getOrElse(Map.empty),
                      cwd = effective.cwd,
                      tools = tools.map(_.name).distinct.sorted
                    )
                    loop(tail, acc :+ plan)
                  case Right(tools) =>
                    excluded += s"${plugin.name}/$serverName: not read-only " +
                      s"(${tools.size} tools; all tools must declare annotations.readOnlyHint=true and not destructive) — not attached"
                    loop(tail, acc)
                }
    loop(servers, Nil).map(_.map(plans => (plans.sortBy(_.serverKey), excluded.toList)))

  /** 只读工具判据：显式 `readOnlyHint=true` 且未声明 `destructiveHint=true`（缺声明 = 不确定 = 非只读）。 */
  private[executor] def isReadOnlyTool(tool: McpTool): Boolean =
    tool.readOnlyHint && !tool.destructiveHint

  /** 服务端整体只读判据：至少一个工具且全部满足 [[isReadOnlyTool]]。 */
  private[executor] def isReadOnlyServer(tools: List[McpTool]): Boolean =
    tools.nonEmpty && tools.forall(isReadOnlyTool)

  /** 探测插件 stdio 服务端 tools/list（短生命周期，结束即关进程）。 */
  private[executor] def probeServer(cfg: McpServerConfig): IO[Either[String, List[McpTool]]] =
    cfg.command match
      case None => IO.pure(Left("missing stdio command"))
      case Some(command) =>
        StdioTransport(
          command,
          cfg.args.getOrElse(Nil),
          cfg.env.getOrElse(Map.empty),
          cfg.cwd.map(c => os.Path(c, os.pwd))
        ).attempt.flatMap {
          case Left(err) =>
            IO.pure(Left(s"transport start failed: ${Option(err.getMessage).getOrElse(err.getClass.getSimpleName)}"))
          case Right(transport) =>
            val client = new McpClient("external-plugin-probe", transport, callTimeout = Some(ProbeTimeout))
            (client.initialize() *> client.listTools())
              .timeout(ProbeTimeout)
              .attempt
              .map {
                case Right(tools) => Right(tools)
                case Left(err) =>
                  Left(s"tools/list failed: ${Option(err.getMessage).getOrElse(err.getClass.getSimpleName)}")
              }
              .guarantee(transport.close().attempt.void)
        }

  /** 渲染 CLI 单次 `--mcp-config` JSON（只含 stdio 字段；env 已展开，凭据值只在文件里）。 */
  private[executor] def renderConfigJson(servers: List[McpServerPlan]): String =
    val entries = servers.map { s =>
      val base = List(
        "command" -> s.command.asJson,
        "args" -> s.args.asJson,
        "env" -> s.env.asJson
      ) ++ s.cwd.toList.map(c => "cwd" -> c.asJson)
      s.serverKey -> Json.fromJsonObject(io.circe.JsonObject.fromIterable(base))
    }
    Json.obj("mcpServers" -> Json.fromJsonObject(io.circe.JsonObject.fromIterable(entries))).spaces2

  // ── 任务书注入块与裁剪 ──────────────────────────────────────────────

  /**
   * `<injected-plugins>` 裁剪：单插件块 ≤8 KB、整体 ≤24 KB；超限按既有规则保留
   * 「开头说明 + 全部标题行 + 截断标记」；外层标签保持闭合。
   */
  private[executor] def capInjectedPlugins(
    block: String,
    notes: scala.collection.mutable.ListBuffer[String]
  ): (String, Boolean) =
    if block.isEmpty then ("", false)
    else
      val openTag = "<injected-plugins>"
      val closeTag = "</injected-plugins>"
      val inner =
        if block.startsWith(openTag) && block.endsWith(closeTag) then
          block.substring(openTag.length, block.length - closeTag.length).stripPrefix("\n").stripSuffix("\n")
        else block
      var truncated = false
      val PluginChunk: Regex = """(?s)<plugin name="([^"]+)">(.*?)</plugin>""".r
      // #5909 修复：Scala 函数式 replaceAllIn 的 replacer 返回串**不加引号**直送
      // Matcher.appendReplacement（运行时字节码实证：Regex$Replacement.replace →
      // appendReplacement，全程零 quoteReplacement）——插件正文里的 `$`（如
      // `"$schema":`）被当组引用解释 ⇒ "Illegal group reference"（#5901/#5903 两例
      // qoder-cn 派发失败），`\` 会被吞、尾 `\` 直接抛异常。替换结果必须按字面并入。
      val cappedInner = PluginChunk.replaceAllIn(
        inner,
        m =>
          val name = m.group(1)
          val body = m.group(2)
          val full = s"""<plugin name="$name">$body</plugin>"""
          val kept =
            if utf8Len(full) <= SinglePluginCapBytes then full
            else
              truncated = true
              notes += s"<plugin $name> truncated to $SinglePluginCapBytes bytes"
              val (k, _) = truncateKeepingHeadings(full, SinglePluginCapBytes, s"plugin '$name'")
              k
          java.util.regex.Matcher.quoteReplacement(kept)
      )
      val overhead = openTag.length + closeTag.length + 2
      val innerCap = InjectedPluginsCapBytes - overhead
      val (finalInner, totalTruncated) =
        if utf8Len(cappedInner) <= innerCap then (cappedInner, false)
        else
          truncated = true
          notes += s"<injected-plugins> truncated to $InjectedPluginsCapBytes bytes"
          truncateKeepingHeadings(cappedInner, innerCap, "injected-plugins")
      val capped = s"$openTag\n$finalInner\n$closeTag"
      // 最终兜底：仍超总上限（标签/多字节边界）就直接字节裁剪并补标记
      val (result, finalCut) =
        if utf8Len(capped) <= InjectedPluginsCapBytes then (capped, false)
        else (cutUtf8(capped, InjectedPluginsCapBytes), true)
      (result, truncated || totalTruncated || finalCut)

  /** `<project-context>` 块：项目名 + 工作区 + AGENTS.md 摘要，整体 ≤16 KB。 */
  private[executor] def buildProjectContext(
    project: Option[String],
    workspace: String,
    agentsMd: Option[String]
  ): (String, Boolean) =
    val openTag = "<project-context>"
    val closeTag = "</project-context>"
    val header = s"project: ${project.filter(_.trim.nonEmpty).getOrElse("(unspecified)")}\nworkspace: $workspace"
    val body = agentsMd.filter(_.trim.nonEmpty).fold(header)(md => s"$header\n\n${md.trim}")
    val overhead = utf8Len(s"$openTag\n") + utf8Len(s"\n$closeTag")
    val cap = ProjectContextCapBytes - overhead
    val (kept, truncated) = truncateKeepingHeadings(body, cap, "project-context")
    (s"$openTag\n$kept\n$closeTag", truncated)

  /** 保留开头说明 + 全部标题行 + 截断标记；结果不超过 maxBytes（UTF-8 字节）。 */
  private[executor] def truncateKeepingHeadings(text: String, maxBytes: Int, label: String): (String, Boolean) =
    val totalBytes = utf8Len(text)
    if totalBytes <= maxBytes then (text, false)
    else
      val lines = text.split("\n", -1).toList
      val opening = lines.takeWhile(l => !l.trim.startsWith("#")).mkString("\n").trim
      val headings = lines.filter(l => l.trim.startsWith("#"))
      val marker =
        s"\n\n[$label truncated: original $totalBytes bytes exceeds $maxBytes-byte cap; kept opening and ${headings.size} heading line(s)]"
      val candidate =
        List(opening, headings.mkString("\n")).filter(_.nonEmpty).mkString("\n\n") + marker
      if utf8Len(candidate) <= maxBytes then (candidate, true)
      else
        val shortMarker = s"\n[$label truncated: original $totalBytes bytes exceeds $maxBytes-byte cap]"
        val budget = math.max(0, maxBytes - utf8Len(shortMarker))
        (cutUtf8(candidate, budget) + shortMarker, true)

  private[executor] def utf8Len(s: String): Int = s.getBytes(java.nio.charset.StandardCharsets.UTF_8).length

  /** 按 UTF-8 字节截断且不切断多字节码点。 */
  private[executor] def cutUtf8(s: String, maxBytes: Int): String =
    if maxBytes <= 0 then ""
    else
      val bytes = s.getBytes(java.nio.charset.StandardCharsets.UTF_8)
      if bytes.length <= maxBytes then s
      else new String(bytes, 0, maxBytes, java.nio.charset.StandardCharsets.UTF_8).replace("\uFFFD", "")
end ExternalPluginBridge
