package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.project.ProjectRuntimeRegistry
import nebflow.core.tools.{AgentInstructionWriteGate, CommandRisk, ToolContext}
import nebflow.shared.{ContentBlock, Message, MessageRole, ToolCall}

/**
 * Owned-Repo Modification Gate — code-level true gate for temporary sessions
 * (#4830, author ruling 2026-12-19 10:56 「做成真闸」).
 *
 * Recognition criterion is resolved from the registry (option (b)): a mounted project
 * is an *owned repo* iff at least one `BotRecord` binds it via `projectIds`
 * ([[BotIdentityResolver.botMatchesProject]]). It does NOT read the root-only
 * `# Mounted Projects` prompt section, so the gate works in temp sessions too.
 *
 * Enforcement (pre-card deny, readable reason returned to the model):
 *   - only temporary sessions (`ToolContext.isTrustedTempExecution`) are gated;
 *   - only content modifications: `Write` / `Edit` targeting the project workspace,
 *     and `Bash` write commands (`CommandRisk` write/delete + actual write targets)
 *     whose resolved target falls inside the project workspace;
 *   - read-only inspection (`Read` / `Glob` / `Grep` / read-only Bash) never trips;
 *   - unowned projects (no responsible Bot) and read-only projects never trip;
 *   - a NEW user answer containing 「授权我直接改」 unlocks the write.
 */
object OwnedRepoModificationGate:

  final case class OwnedProject(
    name: String,
    workspace: String,
    owners: List[(String, String)],
    readOnly: Boolean = false
  )

  /** Author-mandated option label (exact wording from the ruling). */
  val AuthorizeOption: String = "授权我直接改"

  def forwardOption(botName: String): String = s"转发给 $botName"

  private val FileWriteTools: Set[String] = Set("Write", "Edit", "ask_edit", "ask_write")
  private val PathKeys: List[String] = List("file_path", "path", "target", "notebook_path")

  private val GitWriteSubcommands: Set[String] =
    Set(
      "add",
      "commit",
      "checkout",
      "restore",
      "reset",
      "apply",
      "rm",
      "clean",
      "switch",
      "revert",
      "merge",
      "rebase",
      "push",
      "stash"
    )

  /**
   * Engine entry point used by `AgentSessionExecution.permissionDecision`.
   * Returns `Some(readableReason)` when the call must be denied before any card.
   */
  def evaluate(
    resources: SharedResources,
    call: ToolCall,
    cwdOpt: Option[String],
    toolContext: ToolContext
  ): IO[Option[String]] =
    if !toolContext.isTrustedTempExecution then IO.pure(None)
    else if authorizedByUser(toolContext.messages) then IO.pure(None)
    else
      val targets = writtenPaths(call, cwdOpt)
      if targets.isEmpty then IO.pure(None)
      else loadOwnedProjects(resources).map(projects => decide(targets, projects))

  /**
   * Authorization comes only from a user message (an AskUserQuestion answer arrives as
   * a new user message; tool results and injected system notices do not count). The
   * newest human text message decides — so a later non-authorizing answer revokes it.
   */
  def authorizedByUser(messages: List[Message]): Boolean =
    latestHumanUserText(messages).exists(_.contains(AuthorizeOption))

  private def latestHumanUserText(messages: List[Message]): Option[String] =
    messages.reverseIterator
      .filter(m => m.role == MessageRole.User && isHumanTextMessage(m))
      .flatMap(m => Option(m.textContent).map(_.trim).filter(_.nonEmpty))
      .nextOption()

  private def isHumanTextMessage(m: Message): Boolean =
    m.content match
      case Left(_) => true
      case Right(blocks) => !blocks.exists(_.isInstanceOf[ContentBlock.ToolResult])

  /** All resolved write-target paths the call would modify (empty = not a write). */
  def writtenPaths(call: ToolCall, cwdOpt: Option[String]): List[String] =
    if FileWriteTools.contains(call.name) then
      PathKeys
        .flatMap(k => call.input(k).flatMap(_.asString))
        .map(_.trim)
        .filter(_.nonEmpty)
        .map(p => resolvePath(p, cwdOpt))
    else if call.name == "Bash" then
      val cmd = call.input("command").flatMap(_.asString).getOrElse("")
      val gitDashCTargets = gitDashCWriteDirs(cmd)
      if !CommandRisk.isRisky(cmd) && gitDashCTargets.isEmpty then Nil
      else
        val extracted = AgentInstructionWriteGate
          .writeTargetsWithCwd(cmd, cwdOpt)
          .flatMap { case (token, stmtCwd) =>
            val raw = valueHalf(token).trim
            if raw.isEmpty || raw.contains("$") || raw.contains("`") then None
            else Some(resolvePath(raw, stmtCwd.orElse(cwdOpt)))
          }
        val gitTargets = gitDashCTargets.map(dir => resolvePath(dir, cwdOpt))
        (extracted ++ gitTargets).distinct
    else Nil

  /** Decide given resolved target paths and owned projects (pure; unit-test friendly). */
  def decide(targets: List[String], projects: List[OwnedProject]): Option[String] =
    val candidates = projects
      .filterNot(_.readOnly)
      .filter(p => p.owners.nonEmpty && targets.exists(t => isInside(t, p.workspace)))
    candidates
      .sortBy(p => -normalizedLength(p.workspace))
      .headOption
      .map(denyReason)

  private def denyReason(project: OwnedProject): String =
    val ownersText = project.owners.map { case (id, name) => s"「$name」(id: $id)" }.mkString("、")
    val forward = project.owners.headOption.map { case (_, name) => forwardOption(name) }.getOrElse("转发给 <Bot名>")
    s"""[Owned-Repo Modification Gate] 拒绝修改：项目「${project.name}」的工作区 ${project.workspace} 是由负责 Bot $ownersText 归属的仓库（owned repo）。
       |在改动该仓库内容之前，必须先取得用户授权：调用 `AskUserQuestion`，恰好提供两个选项「$AuthorizeOption」与「$forward」，不得替用户默认选择。
       |用户回答到达前不得修改该仓库：`AskUserQuestion` 的非阻塞回执（"answer will arrive later ... do not wait ... proceed with best judgment"）不是授权——收到回执即结束本轮、不改该仓库；只有随后到达的新用户回答「$AuthorizeOption」才解锁（解锁后第一步读该项目 `AGENTS.md` 及其指向的开发规范，只改授权的仓库与范围）。
       |只读检查（Read / Glob / Grep / 只读 git）不需要授权；无负责 Bot 的项目与只读项目不受此闸限制。""".stripMargin

  /** Mounted projects that have at least one responsible Bot (ownership from registry + BotStore). */
  def loadOwnedProjects(resources: SharedResources): IO[List[OwnedProject]] =
    val botsIO: IO[List[nebflow.core.BotRecord]] =
      Option(resources.botStore)
        .map(_.list.handleError(_ => Nil: List[nebflow.core.BotRecord]))
        .getOrElse(IO.pure(Nil: List[nebflow.core.BotRecord]))
    (ProjectRuntimeRegistry.all, botsIO).parTupled
      .map { case (rts, bots) =>
        rts.flatMap { rt =>
          if rt.project.archived.contains(true) || rt.project.unmounted.contains(true) then Nil
          else
            val owners = bots
              .filter(b => BotIdentityResolver.botMatchesProject(b, rt.project))
              .map(b => (b.id, if b.name.trim.nonEmpty then b.name.trim else b.id))
            if owners.isEmpty then Nil
            else List(OwnedProject(rt.project.name, rt.project.workspace, owners, readOnly = false))
        }
      }
      .handleError(_ => Nil)

  // ── target extraction helpers ────────────────────────────────────────

  private val GitSegment = """(?s)(?:^|[\s;|&(])git\b([^;|&\n]*)""".r
  private val GitDashCDir = """(?s)(?:^|\s)-C\s+("[^"]+"|'[^']+'|[^\s;|&]+)""".r

  /** `git -C <dir> <write-subcommand>`: CommandRisk misses the option between git and the verb. */
  private def gitDashCWriteDirs(command: String): List[String] =
    if command == null || command.trim.isEmpty then Nil
    else
      GitSegment
        .findAllMatchIn(command.replace('\\', '/'))
        .toList
        .flatMap { m =>
          val rest = m.group(1)
          val hasWrite = rest.split("\\s+").exists(t => GitWriteSubcommands.contains(t))
          if !hasWrite then Nil
          else GitDashCDir.findAllMatchIn(rest).toList.map(x => unquote(x.group(1)))
        }

  private def unquote(s: String): String =
    val t = Option(s).getOrElse("").trim
    if t.length >= 2 && ((t.head == '"' && t.last == '"') || (t.head == '\'' && t.last == '\'')) then
      t.substring(1, t.length - 1)
    else t

  private def valueHalf(token: String): String =
    val idx = token.indexOf('=')
    if idx > 0 && Set("of", "if", "to", "target").contains(token.substring(0, idx).toLowerCase) then
      token.substring(idx + 1)
    else token

  private def resolvePath(rawPath: String, cwdOpt: Option[String]): String =
    val t = Option(rawPath).map(_.trim.replace('\\', '/')).getOrElse("")
    if t.isEmpty then ""
    else
      val expanded =
        if t == "~" then sys.props.getOrElse("user.home", "~")
        else if t.startsWith("~/") then sys.props.getOrElse("user.home", "~") + t.drop(1)
        else t
      val isAbs =
        expanded.startsWith("/") || (expanded.length >= 2 && expanded.charAt(1) == ':')
      try
        val p =
          if isAbs then java.nio.file.Paths.get(expanded)
          else
            cwdOpt
              .map(_.trim)
              .filter(_.nonEmpty)
              .map(c => java.nio.file.Paths.get(c.replace('\\', '/')).resolve(expanded))
              .getOrElse(java.nio.file.Paths.get(expanded))
        p.toAbsolutePath.normalize().toString
      catch case _: Throwable => expanded

  private def isInside(target: String, workspace: String): Boolean =
    if target == null || target.trim.isEmpty || workspace == null || workspace.trim.isEmpty then false
    else
      try
        val t = java.nio.file.Paths.get(target).toAbsolutePath.normalize()
        val w = java.nio.file.Paths.get(workspace.replace('\\', '/')).toAbsolutePath.normalize()
        t.startsWith(w)
      catch case _: Throwable => false

  private def normalizedLength(workspace: String): Int =
    try java.nio.file.Paths.get(workspace.replace('\\', '/')).toAbsolutePath.normalize().toString.length
    catch case _: Throwable => workspace.length
