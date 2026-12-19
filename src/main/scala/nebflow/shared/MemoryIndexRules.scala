package nebflow.shared

/**
 * `Memory.md` case-only index rules (single source shared by both layers).
 *
 * The index is a navigation map, not a memory store: every non-empty line must be
 * a `- trigger → memory source` case whose source starts with a whitelisted tool,
 * command, library or document/path prefix. The same rules apply to the legacy
 * global `Memory.md` and each Bot's `bots/<botId>/Memory.md`.
 *
 * Lives in `shared` so [[MemoryStore]] (shared layer) can validate the index
 * without depending on `core.tools`; [[nebflow.core.tools.MemoryDirectWriteGuard]]
 * delegates its public API here.
 */
object MemoryIndexRules:

  private val CaseLine = "^\\s*[-*]\\s*([^→:：]{2,80})(?:→|：|:)\\s*([^→:：]{1,120})\\s*$".r

  /**
   * 阶段四来源词法白名单（对齐合流设计 §3 五种合法词形）：
   * 工具+参数 / 命令+检索词 / 库+定位键 / 文档或路径锚点 / 回退链。
   * 任何不以合法记忆源前缀开头的条目（如伪装成 case 的事实句）一律拒绝。
   */
  val AllowedSourcePrefixes: List[String] = List(
    // 1. 工具 + 参数
    "TaskSearch",
    "Task get",
    "Task ",
    "StructuredMemorySearch",
    "StructuredMemory",
    "ConversationSearch",
    "Read ",
    "Grep ",
    "Glob ",
    // 2. 命令 + 检索词
    "stand-recall",
    "stand recall",
    "stand-profile",
    "stand profile",
    "stand-terms",
    "stand terms",
    "stand-messages",
    "stand messages",
    "stand-plugins",
    "stand plugins",
    "stand secrets",
    "stand-secrets",
    // 3. 库 + 定位键
    "profile-db",
    "结构化任务账本",
    "结构化记忆库",
    "对话历史库",
    "任务账本",
    // 4. 文档 / 路径锚点
    "agent-requirements",
    "仓内路径",
    "归档路径",
    "项目路径",
    "文档路径",
    "openspec/",
    "docs/",
    ".stand/",
    "src/",
    "scripts/",
    "tools/",
    "delivery/",
    "evidence/",
    "~/.stand/"
  )

  private def isAllowedSource(rawSource: String): Boolean =
    val s = rawSource.trim
    if s.isEmpty then false
    else
      val lower = s.toLowerCase(java.util.Locale.ROOT)
      AllowedSourcePrefixes.exists { prefix =>
        val pLower = prefix.toLowerCase(java.util.Locale.ROOT)
        lower.startsWith(pLower)
      }

  /** Memory.md accepts only one-line trigger → memory-source cases with whitelisted sources. */
  def validateIndex(content: String): Either[String, Unit] =
    val lines = content.linesIterator.map(_.trim).filter(_.nonEmpty).toList
    if lines.isEmpty then Left("Memory.md 只能包含 case 行。请按「- 场景 → 记忆来源」逐行改写；不得写记忆事实、摘要或经历。")
    else
      lines.collectFirst {
        case line if !CaseLine.matches(line) =>
          s"拒绝写入 Memory.md：第一个不符合 case 格式的条目为「${line.take(80)}」。仅允许「- 触发场景 → 记忆来源」一行一条；删除具体事实并改写为查阅指引。"
        case CaseLine(_, source) if !isAllowedSource(source) =>
          s"拒绝写入 Memory.md：记忆来源未命中合法白名单「${source.trim.take(80)}」。来源须以合法工具名（TaskSearch/Task get/StructuredMemorySearch/ConversationSearch）、命令（stand-recall/stand-profile）、库名（profile-db/结构化任务账本/结构化记忆库/对话历史库）或文档/路径前缀开头。"
      } match
        case Some(err) => Left(err)
        case None => Right(())

end MemoryIndexRules
