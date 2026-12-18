package nebflow.shared

/**
 * Workspace `AGENTS.md` 读取单源（内置腿 `ContextRefresher.resolveAgentsMd` 与
 * 外置执行器任务书项目上下文块共用，避免 core → agent 反向分层边）。
 *
 * 语义逐字节沿用原实现：
 *   - 读 `<workspace>/AGENTS.md`；>16KB 按字节截断 + 尾注 `[AGENTS.md truncated]`（截断切点落在
 *     多字节 UTF-8 序列内时残码由解码器替换，不回写盘面）；
 *   - 旧位 `.nebflow/Agent.md` 只 WARN + 回落根文件（不搬家；迁移在 ProjectStore.load）；
 *   - 目录/文件缺失或空白 → None，不中断调用方。
 */
object AgentsMd:

  private val logger = NebflowLogger.forName("stand.agent")

  /** E.2 长度护栏：>16KB（16*1024 字节）截断 + 尾注（提示词膨胀防护）。 */
  val MaxBytes: Int = 16 * 1024

  /** 解析表达式：解析失败（脏 projectRoot）或缺失/空白返回 None。 */
  def resolve(projectRoot: Option[String]): Option[String] =
    projectRoot.filter(_.trim.nonEmpty).flatMap { root =>
      scala.util.Try(os.Path(root)).toOption.flatMap { base =>
        val legacy = base / ".nebflow" / "Agent.md"
        if os.exists(legacy) then
          logger.warnSync(
            s"[agents-md] '$legacy' still present (migration runs at ProjectStore.load) — reading workspace-root AGENTS.md"
          )
        val p = base / "AGENTS.md"
        if os.exists(p) then
          val bytes = java.nio.file.Files.readAllBytes(p.toNIO)
          val text =
            if bytes.length > MaxBytes then
              new String(bytes, 0, MaxBytes, java.nio.charset.StandardCharsets.UTF_8) +
                "\n\n[AGENTS.md truncated]"
            else new String(bytes, java.nio.charset.StandardCharsets.UTF_8)
          Option(text.trim).filter(_.nonEmpty)
        else None
      }
    }
