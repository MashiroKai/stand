package nebflow.shared

/**
 * Windows 提权检测（事故修复 P1 批 2026-12-16：`stand restart` 注册计划任务
 * 「拒绝访问」）。
 *
 * 背景：`DetachedApply.renderWindowsTaskXml` 曾无条件写
 * `<RunLevel>HighestAvailable</RunLevel>`。非管理员窗口里 `schtasks /Create`
 * 注册一个「最高权限」任务被系统拒绝（13:25 事故：`stand restart` 报拒绝访问），
 * 而该窗口里跑着的引擎本身也是普通令牌 —— 根本不需要最高权限任务，却因为
 * 模板写死 HighestAvailable 而注册失败。
 *
 * 判据：`whoami /groups` 输出里的完整性级别 SID —— `S-1-16-12288`（High
 * Mandatory Level）或 `S-1-16-16384`（System）= 已提权；`S-1-16-8192`（Medium）
 * = 普通令牌。SID 文本与系统显示语言无关（中文 Windows 同一行仍是 ASCII SID），
 * 所以只判 SID 不判文案。
 *
 * 探针失败（非 Windows / whoami 缺失 / 读取异常）⇒ 默认 true（保持改前
 * HighestAvailable 行为；真注册失败时 DetachedApply 还有直达分离回退腿兜底）。
 */
object WindowsElevation:

  private val ElevatedSids: List[String] = List("S-1-16-12288", "S-1-16-16384")

  /** 纯解析（spec 直测）：输出里出现 High/System 完整性级别 SID ⇒ 已提权。 */
  def parseElevated(whoamiGroups: String): Boolean =
    whoamiGroups.linesIterator.exists(line => ElevatedSids.exists(line.contains))

  /** 当前进程是否以提权令牌运行；非 Windows / 探测失败 = true（保守）。 */
  def isElevated(): Boolean =
    val osName = sys.props.getOrElse("os.name", "").toLowerCase
    if !osName.contains("win") then true
    else
      try
        val root = System.getenv("SystemRoot")
        val exe =
          if root != null && root.trim.nonEmpty then s"${root.trim}\\System32\\whoami.exe"
          else "whoami.exe"
        val pb = new ProcessBuilder(exe, "/groups").redirectErrorStream(true)
        val p = pb.start()
        val raw =
          try p.getInputStream.readAllBytes()
          catch
            case e: Throwable =>
              p.destroyForcibly()
              throw e
        val done = p.waitFor(8, java.util.concurrent.TimeUnit.SECONDS)
        val out = ChildProcOutput.decodeChildOutput(raw)
        if !done then
          p.destroyForcibly()
          true
        else if p.exitValue() != 0 then true
        else parseElevated(out)
      catch case _: Throwable => true

  end isElevated

end WindowsElevation
