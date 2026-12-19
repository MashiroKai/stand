package nebflow.core.tools

import nebflow.shared.{MemoryBudget, MemoryIndexRules, MemoryPaths, MemoryWriteGate}

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}
import java.util.concurrent.ConcurrentHashMap

import scala.util.Try

/**
 * MemoryDirectWriteGuard — budget pre-check + over-budget system-reminder for
 * the direct-write memory form (
 * 写前检查 + 超限即时提醒 + 24h 防骚扰).
 *
 * Since the MemoryNote tool and the memory queue are retired, memory is written
 * by agents directly with Edit/Write on the three memory layers. This guard
 * gives that path the same budget discipline the old single-point write face
 * had, WITHOUT becoming a second write gate:
 *
 *   - [[preCheck]] (read-only, runs before the write): classifies the target
 *     path against the three memory layers; if the projected content would push
 *     the file past its hard cap AND the write is net growth, the write is
 *     refused with a structured error (zero file writes, [[MemoryBudget]]
 *     constants only — no new thresholds). A write that shrinks the file stays
 *     exempt: shrinking is the self-rescue channel, and the byte-ratio judgment
 *     is single-sourced in [[MemoryWriteGate.shrinkExempt]].
 *   - [[postWriteReminder]] (runs after a successful write): if the file now
 *     sits over its 80% soft line, returns a `<system-reminder>` block that the
 *     caller appends to the tool result (same form as the engine's other
 *     system-reminders; hard-cap variant when the file is over the cap).
 *   - 24h anti-harassment: at most one reminder per file per 24h window
 *     (in-memory, process lifetime — a restart resets it; the injection-side
 *     hygiene notice stays the per-lifecycle channel).
 *
 * Scope notes:
 *   - Only the three budgeted layers are classified (user `~/.stand/User.md`,
 *     agent `~/.stand/agents/Nebula/memory.md`, project
 *     `<workspace>/.stand/memory.md`) plus the case-only navigation index
 *     (`<dataRoot>/Memory.md`). Legacy `.nebflow` spellings of those paths are
 *     still recognized during the migration window (dual-read). Detail files
 *     (`~/.stand/memory/<id>.md`) and other agents' memory files are outside
 *     the budget whitelist (same scope as the retired bookkeeping tool's targets).
 *   - Memory.md direct Write/Edit calls validate each non-empty line as a case.
 *   - Bash command mentions are denied before execution by AgentSessionExecution;
 *     captured index snapshots are post-validated and invalid content is rolled back/audited.
 *     This remains heuristic and cannot prove all opaque paths are captured.
 */
object MemoryDirectWriteGuard:

  private val logger = nebflow.shared.NebflowLogger.forName("stand.memory.writegate")
  private val auditLogger = nebflow.shared.NebflowLogger.forName("stand.audit")

  /** Anti-harassment window (same key = same file path). */
  private val SuppressionWindowMs: Long = 24L * 60 * 60 * 1000

  /** Single-sourced in [[MemoryIndexRules]] (shared) so `MemoryStore` validates the same rules. */
  val AllowedSourcePrefixes: List[String] = MemoryIndexRules.AllowedSourcePrefixes

  /** Memory.md accepts only one-line trigger → memory-source cases with whitelisted sources. */
  def validateIndex(content: String): Either[String, Unit] = MemoryIndexRules.validateIndex(content)

  private val lastRemindedAt = new ConcurrentHashMap[String, Long]()

  /**
   * Classify a path against the budgeted memory layers.
   * `Some("user" | "agent" | "project")` = budgeted layer, `Some("index")` =
   * case-only navigation index; `None` = not guarded.
   *
   * index 与 project 互不遮蔽：index 只认全局基下的 `Memory.md`（大小写不敏感）；
   * project 认任意 workspace 下的 `.stand/memory.md`，迁移期旧位
   * `.nebflow/memory.md` 同样认（全局 home 域内除外）。
   *
   * `"agent"` 层已从 `agents/<root>/memory.md` 上收到
   * 根层 `<root>/Soul.md`（与 `User.md` 同级）。**双读过渡**⇒两处都判 `"agent"`
   * （旧位仍可被直写，归档期不能失去预算保护）。路径基见
   * [[nebflow.shared.MemoryPaths.globalBases]]——并认运行时数据根与默认 home 根，
   * 使层判定与进程内换根顺序解耦（此前只认运行时根 ⇒ 被不还原的 setDataRoot
   * 的相邻 suite 打成全 `None`，闸门 fail-open + 顺序相关假红）。
   */
  def classify(pathStr: String): Option[String] =
    val normalized = MemoryPaths.normalizePath(pathStr)
    val bases = MemoryPaths.globalBases
    val rootName = nebflow.actor.MainBotIdentity.Name
    if normalized.equalsIgnoreCase("AGENTS.md") || normalized.toLowerCase(java.util.Locale.ROOT).endsWith("/agents.md")
    then Some("agents_doc")
    else if bases.exists(b => normalized == s"$b/User.md") then Some("user")
    else if bases.exists(b => normalized == s"$b/Soul.md") then Some("agent")
    else if bases.exists(b => normalized.equalsIgnoreCase(s"$b/Memory.md")) then Some("index")
    else if MemoryPaths.botIdFromMemoryPath(normalized).isDefined then Some("index")
    else if bases.exists(b => normalized == s"$b/agents/$rootName/memory.md") then Some("agent")
    else if (normalized.endsWith("/.stand/memory.md") || normalized.endsWith("/.nebflow/memory.md"))
      && !MemoryPaths.isUnderGlobalBase(normalized, bases)
    then Some("project")
    else None

  /**
   * Current file size; missing/unreadable ⇒ 0 (first write ⇒ anything is net
   * growth, matching MemoryWriteGate.preSizeBytes semantics). Read-only.
   */
  private def preSizeBytes(pathStr: String): Long =
    Try(if Files.exists(Paths.get(pathStr)) then Files.size(Paths.get(pathStr)).toLong else 0L)
      .getOrElse(0L)

  /**
   * Budget pre-check (read-only, zero file writes). `Left` = refuse with a
   * structured error (caller must not write); `Right` = allowed.
   *
   * `projectedContent` = the full file content this write would produce (Write:
   * the new content; Edit: the updated buffer). Refusal only fires when the
   * projected size is net growth past the hard cap — shrinkExempt (byte ratio,
   * single-sourced) is consulted first so the self-rescue path stays open.
   */
  def preCheck(pathStr: String, projectedContent: String): Either[ToolError, Unit] =
    classify(pathStr) match
      case None => Right(())
      case Some("agents_doc") =>
        // AGENTS.md 规则目录长度闸（M1b）：硬顶 4KB / 40 行拒绝（零写入 + 审计），
        // 超软线 2KB / 32 行放行 + WARN（提醒由 postWriteReminder 追加）。不参与
        // 记忆收缩豁免（AGENTS.md 不是记忆预算层）。
        MemoryBudget.agentsDocContentVerdict(projectedContent) match
          case MemoryBudget.Exceeded(_, _) =>
            auditLogger.warnSync(
              s"[agents-doc-cap-reject] write refused path=$pathStr size=${MemoryBudget.agentsDocSizeLine(projectedContent)}"
            )
            Left(ToolError(MemoryBudget.agentsDocExceededMessage(projectedContent)))
          case MemoryBudget.Warn(_, _, _) =>
            logger.warnSync(
              s"${MemoryWriteGate.WarnMarker} target='agents_doc' $pathStr size=${MemoryBudget.agentsDocSizeLine(projectedContent)} — write allowed; cleanup due"
            )
            Right(())
          case MemoryBudget.Within => Right(())
      case Some(target) =>
        val validation: Either[ToolError, Unit] =
          if target == "index" then validateIndex(projectedContent).left.map(message => ToolError(message))
          else Right(())
        validation.flatMap { _ =>
          val projected = projectedContent.getBytes(StandardCharsets.UTF_8).length.toLong
          val exempt = MemoryWriteGate.shrinkExempt(preSizeBytes(pathStr), projected, shrinkChannel = true)
          if exempt then Right(())
          else
            MemoryBudget.verdict(target, projected) match
              case MemoryBudget.Exceeded(_, _) =>
                Left(ToolError(MemoryBudget.exceededMessage("write", target, pathStr, projected, projectedContent)))
              case MemoryBudget.Warn(_, _, _) => Right(())
              case MemoryBudget.Within => Right(())
        }

  /**
   * Post-write reminder text (""): empty = no reminder (not a budgeted layer,
   * within budget, or suppressed by the 24h window). Non-empty = a
   * `<system-reminder>` block the caller appends to the tool result.
   * Reads the file size from disk (POST-WRITE state).
   */
  def postWriteReminder(pathStr: String, nowMs: Long = System.currentTimeMillis()): String =
    classify(pathStr) match
      case None => ""
      case Some("agents_doc") =>
        val bytes = preSizeBytes(pathStr)
        val content =
          Try(new String(Files.readAllBytes(Paths.get(pathStr)), StandardCharsets.UTF_8)).getOrElse("")
        val lines = MemoryBudget.agentsDocLineCount(content)
        MemoryBudget.agentsDocVerdict(bytes, lines) match
          case MemoryBudget.Within => ""
          case _ =>
            val key = s"agents_doc:$pathStr"
            val last = Option(lastRemindedAt.get(key)).getOrElse(0L)
            if nowMs - last < SuppressionWindowMs then ""
            else
              lastRemindedAt.put(key, nowMs)
              agentsDocReminderText(pathStr, bytes, lines)
      case Some(target) =>
        val (soft, hard) = target match
          case "user" => (MemoryBudget.UserSoftBytes, MemoryBudget.UserHardBytes)
          case "agent" => (MemoryBudget.AgentSoftBytes, MemoryBudget.AgentHardBytes)
          case "project" => (MemoryBudget.ProjectSoftBytes, MemoryBudget.ProjectHardBytes)
          case "index" => (MemoryBudget.IndexSoftBytes, MemoryBudget.IndexHardBytes)
          case other => (-1L, -1L) // unreachable: classify only yields guarded layers
        val bytes = preSizeBytes(pathStr)
        val indexCaseCount =
          if target == "index" then
            Try(new String(Files.readAllBytes(Paths.get(pathStr)), StandardCharsets.UTF_8)).toOption
              .map(MemoryBudget.indexCaseCount)
              .getOrElse(0)
          else 0
        val countOver = target == "index" && indexCaseCount > MemoryBudget.IndexAdvisoryCases
        if bytes <= soft && !countOver then ""
        else
          val key = s"$target:$pathStr"
          val last = Option(lastRemindedAt.get(key)).getOrElse(0L)
          if nowMs - last < SuppressionWindowMs then ""
          else
            lastRemindedAt.put(key, nowMs)
            reminderText(target, pathStr, bytes, soft, hard, indexCaseCount)

  /** AGENTS.md over-soft-line reminder (M1b): rule catalog, not memory. */
  private def agentsDocReminderText(pathStr: String, bytes: Long, lines: Int): String =
    s"""<system-reminder>
       |AGENTS.md budget WARN: $pathStr is at $bytes bytes / $lines lines (soft line ${MemoryBudget.AgentsDocSoftBytes} bytes / ${MemoryBudget.AgentsDocSoftLines} lines; hard cap ${MemoryBudget.AgentsDocHardBytes} bytes / ${MemoryBudget.AgentsDocHardLines} lines — writes past the hard cap are refused).
       |AGENTS.md is a short rule catalog, not memory: keep only short rule entries or links, move long explanations into linked docs, and delete work notes, lessons or task status now.
       |</system-reminder>"""

  /** Reminder copy (§4.3 drafts: soft-line variant / hard-cap variant). */
  private def reminderText(
    target: String,
    pathStr: String,
    bytes: Long,
    soft: Long,
    hard: Long,
    indexCaseCount: Int = 0
  ): String =
    val pct = if hard > 0 then f"${bytes * 100.0 / hard}%.0f%%" else "?"
    if target == "index" then
      val countNote =
        if indexCaseCount > MemoryBudget.IndexAdvisoryCases then
          s" Current case count: $indexCaseCount (advisory guideline ≤ ${MemoryBudget.IndexAdvisoryCases}; count never blocks a write)."
        else ""
      if bytes > hard then
        s"""<system-reminder>
           |Memory index HARD CAP: $pathStr is at $bytes bytes, over the $hard-byte hard cap. Writes that grow this index are refused. Shrink first — trim stale/duplicate `- trigger → memory source` lines in place (never store facts, summaries or task state), snapshot to `~/.stand/memory-backups/<ts>/` before editing, then retry the write.$countNote
           |</system-reminder>"""
      else if bytes > soft then
        s"""<system-reminder>
           |Memory index budget: $pathStr is at $bytes bytes ($pct% of the $hard-byte hard cap; soft line $soft).$countNote
           |Trim stale/duplicate `- trigger → memory source` lines in place this turn — this file is a case-only lookup index, not a memory store. Further writes past the hard cap will be refused until the index is back under budget.
           |</system-reminder>"""
      else
        s"""<system-reminder>
           |Memory index advisory: $pathStr has $indexCaseCount cases (advisory guideline ≤ ${MemoryBudget.IndexAdvisoryCases} lines; line count never blocks a write — only bytes > $hard are refused).
           |Trim stale/duplicate `- trigger → memory source` lines in place this turn — this file is a case-only lookup index, not a memory store.
           |</system-reminder>"""
    else if bytes > hard then
      s"""<system-reminder>
         |Memory budget HARD CAP: $pathStr is at $bytes bytes, over the $hard-byte hard cap. Writes that grow this layer are refused. Shrink first (rewrite the largest `## ` section down, delete stale `- ` entries), snapshot to `~/.stand/memory-backups/<ts>/` before editing, then retry the write.
         |</system-reminder>"""
    else
      s"""<system-reminder>
         |Memory budget: $pathStr is at $bytes bytes ($pct% of the $hard-byte hard cap; soft line $soft).
         |Consolidate this turn: trim stale batch-status sections and superseded rulings first (replace in place, never append a correction beside the old line). Further writes past the hard cap will be refused until the file is back under budget.
         |</system-reminder>"""

  /**
   * Test hook: clear the suppression ledger (spec only; production code must
   * not call this).
   */
  private[tools] def resetForTest(): Unit = lastRemindedAt.clear()

end MemoryDirectWriteGuard
