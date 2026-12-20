package nebflow.core.tools

import java.util.Locale

/**
 * Tool-layer guard for recursive grep over engine state / heavy directories.
 *
 * 2026-12-19 orphan-grep incident: agents routinely ran `grep -rl ... D:/stand-data
 * D:/stand/stand/.stand/tmp ...` from the Bash tool.  The prompt already told
 * them not to, but nothing enforced it, and the resulting MSYS grep processes
 * could outlive the wrapper shell and consume multiple GB each.
 *
 * This guard closes the prompt-only gap at the Bash tool entry point:
 *  - detects a recursive grep invocation inside any shell command segment
 *    (`grep -r/-R/--recursive`, `egrep/fgrep -r`, or `git grep` which is
 *    recursive by default);
 *  - rejects it when the same segment names one of the engine/heavy paths
 *    (`.stand/`, `stand-data`, `stand-tmp`, `node_modules`, `.git`), including
 *    quoted nested shell commands (`bash -c "grep -r ..."`);
 *  - returns an actionable replacement that uses ripgrep with explicit
 *    excludes (or the Grep tool on a narrow subdirectory).
 *
 * Non-recursive grep is untouched, and recursive grep over ordinary source
 * trees is untouched — the rule stays narrow to the paths that burned the host.
 */
object RecursiveGrepGuard:

  private val GrepExecutables: Set[String] = Set("grep", "egrep", "fgrep")

  /** Engine state / dependency directory names (matched as a whole path segment). */
  private val SensitivePathRe =
    """(?i)(?:^|[\s"'=:/\\])(?:\.stand|stand-data|stand-tmp|node_modules|\.git)(?=$|[\s"'=/\\])""".r

  private val RejectionText: String =
    "[Recursive grep blocked] Recursive grep over engine state/heavy directories " +
      "(`.stand/`, `stand-data`, `stand-tmp`, `node_modules`, `.git`) is rejected: " +
      "it can scan engine state and leave multi-GB orphan search processes behind.\n" +
      "Use one of these instead:\n" +
      "  • ripgrep with explicit excludes on a narrow path:\n" +
      "    rg -n --hidden --glob '!**/.stand/**' --glob '!**/node_modules/**' " +
      "--glob '!**/.git/**' --glob '!**/stand-data/**' '<pattern>' <narrow-dir>\n" +
      "  • the Grep tool with `path` limited to a specific subdirectory and a `glob`/`type` filter."

  /** Split a shell command on unquoted `;`, newline, `|`, `||`, `&`, `&&`. */
  private def splitSegments(command: String): List[String] =
    val out = scala.collection.mutable.ListBuffer.empty[String]
    val cur = new StringBuilder
    var quote: Char = 0
    var i = 0
    def flush(): Unit =
      val s = cur.toString.trim
      if s.nonEmpty then out += s
      cur.clear()
    while i < command.length do
      val c = command.charAt(i)
      if quote != 0 then
        cur.append(c)
        if c == quote && (i == 0 || command.charAt(i - 1) != '\\') then quote = 0
        i += 1
      else if c == '\'' || c == '"' then
        quote = c
        cur.append(c)
        i += 1
      else if c == ';' || c == '\n' then
        flush()
        i += 1
      else if c == '|' then
        flush()
        i += 1
        if i < command.length && command.charAt(i) == '|' then i += 1
      else if c == '&' then
        flush()
        i += 1
        if i < command.length && command.charAt(i) == '&' then i += 1
      else
        cur.append(c)
        i += 1
    flush()
    out.toList

  /** Shell-like tokenizer that strips quote characters and keeps quoted spaces in one token. */
  private def tokenize(segment: String): List[String] =
    val out = scala.collection.mutable.ListBuffer.empty[String]
    val cur = new StringBuilder
    var quote: Char = 0
    var i = 0
    def flush(): Unit =
      if cur.nonEmpty then
        out += cur.toString
        cur.clear()
    while i < segment.length do
      val c = segment.charAt(i)
      if quote != 0 then
        if c == quote then quote = 0 else cur.append(c)
        i += 1
      else if c == '\'' || c == '"' then
        quote = c
        i += 1
      else if c.isWhitespace then
        flush()
        i += 1
      else
        cur.append(c)
        i += 1
    flush()
    out.toList

  private def basename(token: String): String =
    val norm = Option(token).getOrElse("").replace('\\', '/').toLowerCase(Locale.ROOT)
    norm.split('/').lastOption.getOrElse(norm).stripSuffix(".exe")

  private def isRecursiveFlag(token: String): Boolean =
    val t = token.trim
    t == "--recursive" || t == "--dereference-recursive" ||
      (t.startsWith("-") && !t.startsWith("--") && t.length > 1 &&
        t.drop(1).exists(ch => ch == 'r' || ch == 'R'))

  /** True when the token list contains a recursive grep invocation. */
  private def isRecursiveGrep(tokens: List[String]): Boolean =
    val idx = tokens.indexWhere(t => GrepExecutables.contains(basename(t)))
    if idx < 0 then false
    else
      val isGitGrep = idx > 0 && basename(tokens(idx - 1)) == "git"
      isGitGrep || tokens.zipWithIndex.exists { case (t, i) =>
        i != idx && isRecursiveFlag(t)
      }

  private def hasSensitivePath(segment: String): Boolean =
    val norm = segment.replace('\\', '/').toLowerCase(Locale.ROOT)
    SensitivePathRe.findFirstIn(norm).isDefined

  private def segmentViolates(segment: String, depth: Int): Boolean =
    val toks = tokenize(segment)
    val direct = isRecursiveGrep(toks) && hasSensitivePath(segment)
    direct ||
      (depth < 2 && toks.exists(t => t.exists(_.isWhitespace) && segmentViolates(t, depth + 1)))

  /**
   * Returns a rejection message when the command contains a recursive grep over
   * a sensitive path, or `None` when the command may proceed.
   */
  def check(command: String): Option[String] =
    if command == null || command.trim.isEmpty then None
    else if splitSegments(command).exists(seg => segmentViolates(seg, 0)) then Some(RejectionText)
    else None

  /** Boolean convenience for callers/tests. */
  def isViolation(command: String): Boolean = check(command).isDefined

end RecursiveGrepGuard
