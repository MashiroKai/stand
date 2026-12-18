/* 从 WebSocketRoutes 迁出(行为保持重构,2026-09-24)。 */
package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.PathUtil

object FsOps:

  /**
   * 伴生对象侧 logger（#159/#176 wtsurv 批，2026-09-14）：`deletePathsSafely` 是
   * **纯核**（companion 成员，spec 直接静态调用），其**成功分支的审计留痕**必须
   * 在本层落笔 ⇒ 需要本层自己的 logger（与类侧 `nebflow.ws` 同名，日志面同源）。
   */
  private val logger = nebflow.shared.NebflowLogger.forName("stand.ws")

  /**
   * UI 文件浏览器**删除成功分支**的审计行（#159/#176 ④「补盲区」）。
   *
   * **单一出处**：单删（WS `deletePath`）与批量删（`deletePathsSafely`）两处共用同一
   * 生成函数——措辞与字段集只定义一次，防两处漂移（`deletePath` / `deletePaths` 的
   * 排除理由在取证件 §1.2 机制 D-2 里是同一段代码）。字段 = **被删路径**（canonical，
   * 与包含校验同一参照系）+ **来源会话** + 形态（目录递归 / 单文件）+ 通道名。
   *
   * 语义边界（硬）：只证「本通道删过 X」，**不指认**任何历史事件的责任人（取证件
   * §1.4「直接删除者未证」）。
   *
   * `channel` 取 `"deletePath"` / `"deletePaths"`（与 WS case 名同字，便于按通道 grep）。
   */
  private[gateway] def deleteAuditLine(
    channel: String,
    canonicalPath: String,
    sessionId: String,
    isDir: Boolean
  ): String =
    s"$channel: removed '$canonicalPath' (session=$sessionId, " +
      s"kind=${if isDir then "dir-recursive" else "file"}, channel=ui-file-explorer)"

  /**
   * F1 batch delete — pure, testable core for the `deletePaths` WS case.
   * Per-path guards are IDENTICAL to the single `deletePath` case:
   * resolve under root, canonical-path containment check, root itself
   * protected. Each path is attempted independently; failures (guard
   * rejection OR io error) land in `failed` without aborting the batch.
   * Returns (deletedPaths, failedPairs).
   */
  def deletePathsSafely(
    paths: List[String],
    root: os.Path,
    /**
     * 来源会话（审计用；#159/#176 wtsurv 批）。默认空串 ⇒ 既有调用点（含
     * `BatchDeleteSpec` 四例）零改动。
     */
    sessionId: String = ""
  ): IO[(List[String], List[(String, String)])] =
    paths.foldLeftM((List.empty[String], List.empty[(String, String)])) { (acc, p) =>
      resolveGuardedForDelete(p, root) match
        case Left(err) => IO.pure((acc._1, acc._2 :+ (p -> err)))
        case Right(basePath) =>
          // remove.all: batch delete from the file explorer explicitly covers
          // non-empty directories (F1 acceptance), unlike the single-file
          // deletePath case.
          for
            wasDir <- IO.blocking { os.isDir(basePath) }
            existed <- IO.blocking { os.exists(basePath) }
            res <- IO.blocking { if existed then os.remove.all(basePath) }.attempt
            out <- res match
              // ── 补盲区（同 `deletePath`）：批量删除的**成功分支**留痕 ──────────
              // 同一 `os.remove.all` 语义、同一「目录消失 + 注册残留 = prunable」签名
              // （取证件 §1.2 机制 D-2 / §6.1 第 2 条）。失败分支沿用原「进 failed」
              // 语义，**不误报**成功（本行只在 `Right` 分支执行）；**且**只在路径
              // **实存**时写——不存在的路径是「no-op 成功」（既有语义，见
              // `BatchDeleteSpec`），写 removed 会误报。
              case Right(_) =>
                val canonical =
                  try resolveRealPath(basePath)
                  catch case _: Throwable => basePath.toString
                val audit =
                  if existed then logger.info(deleteAuditLine("deletePaths", canonical, sessionId, wasDir))
                  else IO.unit
                audit.as((acc._1 :+ p, acc._2))
              case Left(e) => IO.pure((acc._1, acc._2 :+ (p -> Option(e.getMessage).getOrElse(e.toString))))
          yield out
    }

  /** Canonical prefix check with separator boundary (prevents `C:\proj` matching `C:\project2`). */
  private[gateway] def isUnderRoot(canonicalPath: String, canonicalRoot: String): Boolean =
    val prefix =
      if canonicalRoot.endsWith(java.io.File.separator) then canonicalRoot
      else canonicalRoot + java.io.File.separator
    canonicalPath == canonicalRoot || canonicalPath.startsWith(prefix)

  /**
   * Resolve + guard one delete candidate. Shared by batch `deletePathsSafely`
   * and the single `deletePath` WS handler so both enforce the same guard.
   *
   * The containment check resolves symlinks AND Windows junctions through
   * `resolveRealPath` (Path.toRealPath on the existing prefix). Plain
   * `File.getCanonicalPath` does not resolve junctions on JDK 21 Windows, which
   * let a junction under the root expose targets outside it to deletion.
   */
  private[gateway] def resolveGuardedForDelete(path: String, root: os.Path): Either[String, os.Path] =
    try
      val basePath = PathUtil.resolvePath(path, root)
      val canonicalBase = resolveRealPath(basePath)
      val canonicalRoot = resolveRealPath(root)
      if !isUnderRoot(canonicalBase, canonicalRoot) then Left("path outside project root")
      else if canonicalBase == canonicalRoot then Left("cannot delete project root")
      else Right(basePath)
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.toString))

  /**
   * Explorer listDir — pure, testable listing core with per-entry fault
   * isolation (2026-09-02). The bare os.isDir/os.size calls used to throw out
   * of the whole listing when a directory contained a dangling symlink (e.g.
   * project .nebflow/flowmap-anim → worktrees/flowmap-anim whose target is
   * gone): one bad entry produced dirListing{error} and the frontend rendered
   * the directory as un-openable. Now each entry stats independently — a
   * stat failure degrades THAT entry to type=file, size=0, broken=true
   * (readFile on it already fails gracefully via fileContent{error}; the
   * extra `broken` field is optional and today's frontend simply ignores it).
   * os.isDir keeps its followLinks semantics; dirs sort first, then name —
   * ordering identical to the pre-fix implementation.
   */
  private[gateway] def listDirEntries(basePath: os.Path): Seq[Json] =
    if os.exists(basePath) && os.isDir(basePath) then
      os.list(basePath)
        .map { p =>
          val stat = scala.util.Try {
            val isDir = os.isDir(p)
            if isDir then (isDir, 0L) else (isDir, os.size(p))
          }.toOption
          stat match
            case Some((isDir, size)) => (p.last, isDir, size, false)
            case None => (p.last, false, 0L, true)
        }
        .sortBy { case (name, isDir, _, _) => (if isDir then 0 else 1, name.toLowerCase) }
        .map { case (name, isDir, size, broken) =>
          io.circe.Json.obj(
            "name" -> name.asJson,
            "type" -> (if isDir then "dir" else "file").asJson,
            "size" -> size.asJson,
            "broken" -> broken.asJson
          )
        }
    else Nil

  /**
   * Resolve a path to its real location: `Path.toRealPath` on the longest
   * existing prefix (resolves symlinks and Windows junctions), then re-attach
   * any missing tail lexically and normalize. Unlike `getCanonicalPath` this
   * stays correct for a not-yet-existing target under a junction/symlink, and
   * unlike a bare `toRealPath` on the full path it does not fall back to the
   * junction-blind canonical path when the tail is missing.
   */
  private[gateway] def resolveRealPath(p: os.Path): String =
    val absolute = p.wrapped.toAbsolutePath.normalize()
    var probe = absolute
    while probe != null && !java.nio.file.Files.exists(probe, java.nio.file.LinkOption.NOFOLLOW_LINKS) do
      probe = probe.getParent
    if probe == null then absolute.toString
    else
      val real =
        try probe.toRealPath().toString
        catch case _: Exception => probe.toFile.getCanonicalPath
      if probe == absolute then real
      else
        try java.nio.file.Paths.get(real).resolve(probe.relativize(absolute)).normalize().toString
        catch case _: Exception => absolute.toString

  private def realOrCanonical(p: os.Path): String = resolveRealPath(p)

  /**
   * Resolve + guard + perform one move (mirror of movePath's checks).
   * Returns Right(relative new path) on success; Left(error message) on any
   * guard failure or move failure. Never overwrites an existing destination.
   */
  private[gateway] def movePathSafely(path: String, targetDir: String, root: os.Path): Either[String, String] =
    try
      val basePath = PathUtil.resolvePath(path, root)
      // Empty targetDir = move to the project root itself (resolvePath("")
      // semantics are os-lib-version-sensitive — be explicit).
      val targetBase = if targetDir.isEmpty then root else PathUtil.resolvePath(targetDir, root)
      val canonicalBase = realOrCanonical(basePath)
      val canonicalTarget = realOrCanonical(targetBase)
      val canonicalRoot = realOrCanonical(root)
      // Source and target must both stay inside the project root.
      if !isUnderRoot(canonicalBase, canonicalRoot) then Left("path outside project root")
      else if !isUnderRoot(canonicalTarget, canonicalRoot) then Left("target directory outside project root")
      // Cannot move the project root itself.
      else if canonicalBase == canonicalRoot then Left("cannot move project root")
      // Source must exist; target must be an existing directory.
      else if !os.exists(basePath) then Left("source path not found")
      else if !(os.exists(targetBase) && os.isDir(targetBase)) then Left("target directory not found")
      // Prevent cycles: target must not be the source itself or inside it.
      else if canonicalTarget == canonicalBase || canonicalTarget.startsWith(canonicalBase + java.io.File.separator)
      then Left("cannot move path into itself")
      else
        val newBase = targetBase / basePath.last
        // Never overwrite an existing destination (os.move has no overwrite).
        if os.exists(newBase) then Left("destination already exists")
        else
          moveWithCrossVolumeFallback(basePath, newBase)
          Right(newBase.relativeTo(root).toString.replace('\\', '/'))
      end if
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.toString))

  /**
   * Explorer rename (filetree-batch A): change one path's BASENAME in place.
   * Guards mirror movePathSafely (source under root, never the root itself,
   * destination under root, never overwrite). `newName` is a single path
   * segment — separators are rejected rather than silently reinterpreted as a
   * move, so rename and move keep one meaning each.
   * Returns Right(relative new path) on success; Left(error) otherwise.
   */
  private[gateway] def renamePathSafely(path: String, newName: String, root: os.Path): Either[String, String] =
    try
      val basePath = PathUtil.resolvePath(path, root)
      val canonicalBase = realOrCanonical(basePath)
      val canonicalRoot = realOrCanonical(root)
      val trimmed = Option(newName).getOrElse("").trim
      if !isUnderRoot(canonicalBase, canonicalRoot) then Left("path outside project root")
      else if canonicalBase == canonicalRoot then Left("cannot rename project root")
      else if trimmed.isEmpty then Left("name must not be empty")
      else if trimmed == "." || trimmed == ".." then Left("invalid name")
      else if trimmed.contains('/') || trimmed.contains('\\') then Left("name must not contain a path separator")
      else if !os.exists(basePath) then Left("source path not found")
      else if trimmed == basePath.last then Left("name unchanged")
      else
        val parent = basePath / os.up
        val dest = parent / trimmed
        // Case-only renames ("a.txt" → "A.txt") are legal on case-insensitive
        // filesystems even though os.exists(dest) reports the source itself.
        val caseOnlyRename = trimmed != basePath.last && trimmed.equalsIgnoreCase(basePath.last)
        if !isUnderRoot(realOrCanonical(dest), canonicalRoot) then Left("destination outside project root")
        else if os.exists(dest) && !caseOnlyRename then Left("destination already exists")
        else
          // os.move refuses a case-only rename on case-insensitive filesystems
          // (it sees the destination "inside" the source); the JDK move with
          // REPLACE_EXISTING performs the same-entry rename those filesystems
          // expect. Case-sensitive filesystems never take this branch.
          if caseOnlyRename then
            java.nio.file.Files.move(
              basePath.toNIO,
              dest.toNIO,
              java.nio.file.StandardCopyOption.REPLACE_EXISTING
            )
          else os.move(basePath, dest)
          Right(dest.relativeTo(root).toString.replace('\\', '/'))
      end if
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.toString))

  /**
   * VS Code / Finder style copy name: `foo copy.txt`, `foo copy 2.txt`, …
   *  Dotfiles are never split (lastIndexOf('.') == 0). Mirrors the frontend
   *  uniqueDropName so drag-in and paste share one naming law.
   */
  private[gateway] def uniqueCopyName(name: String, taken: Set[String]): String =
    if !taken.contains(name) then name
    else
      val dot = name.lastIndexOf('.')
      val stem = if dot > 0 then name.take(dot) else name
      val ext = if dot > 0 then name.drop(dot) else ""
      LazyList
        .from(1)
        .map(n => if n == 1 then s"$stem copy$ext" else s"$stem copy $n$ext")
        .find(candidate => !taken.contains(candidate))
        .getOrElse(s"$stem copy$ext")

  /**
   * Explorer paste (filetree-batch A): copy each explorer-relative path into
   * `targetDir`, auto-uniquifying on collision so a paste NEVER clobbers.
   * Per-item fault isolation: a bad item goes into `failed` and the rest of
   * the batch still lands (same contract as deletePathsSafely).
   * Returns (copied: (oldRel, newRel), failed: (rel, error)).
   */
  private[gateway] def copyPathsSafely(
    paths: Seq[String],
    targetDir: String,
    root: os.Path
  ): (Seq[(String, String)], Seq[(String, String)]) =
    val copied = scala.collection.mutable.ListBuffer.empty[(String, String)]
    val failed = scala.collection.mutable.ListBuffer.empty[(String, String)]
    try
      val targetBase = if targetDir.isEmpty then root else PathUtil.resolvePath(targetDir, root)
      val canonicalTarget = realOrCanonical(targetBase)
      val canonicalRoot = realOrCanonical(root)
      if !isUnderRoot(canonicalTarget, canonicalRoot) then
        failed += (targetDir -> "target directory outside project root")
      else if !(os.exists(targetBase) && os.isDir(targetBase)) then
        failed += (targetDir -> "target directory not found")
      else
        val taken =
          scala.collection.mutable.Set.from(if os.exists(targetBase) then os.list(targetBase).map(_.last) else Nil)
        paths.foreach { path =>
          try
            val basePath = PathUtil.resolvePath(path, root)
            val canonicalBase = realOrCanonical(basePath)
            if !isUnderRoot(canonicalBase, canonicalRoot) then failed += (path -> "path outside project root")
            else if canonicalBase == canonicalRoot then failed += (path -> "cannot copy project root")
            else if !os.exists(basePath) then failed += (path -> "source path not found")
            // Copying a directory into itself would recurse forever.
            else if canonicalTarget == canonicalBase ||
              canonicalTarget.startsWith(canonicalBase + java.io.File.separator)
            then failed += (path -> "cannot copy path into itself")
            else
              val name = uniqueCopyName(basePath.last, taken.toSet)
              taken += name
              val dest = targetBase / name
              try
                os.copy(basePath, dest)
                copied += ((path, dest.relativeTo(root).toString.replace('\\', '/')))
              catch
                case e: Exception =>
                  // Never leave a half-copied tree behind.
                  try if os.exists(dest, followLinks = false) then os.remove.all(dest)
                  catch case _: Exception => ()
                  failed += (path -> Option(e.getMessage).getOrElse(e.toString))
          catch case e: Exception => failed += (path -> Option(e.getMessage).getOrElse(e.toString))
        }
    catch case e: Exception => failed += (targetDir -> Option(e.getMessage).getOrElse(e.toString))
    (copied.toSeq, failed.toSeq)

  /**
   * Move `src` to `dst`, falling back to copy-then-delete when the OS rejects a
   * cross-volume non-empty directory move with `DirectoryNotEmptyException`.
   * On any failure during copy or source deletion, rolls back `dst` so no partial
   * copy is left behind.
   */
  private[gateway] def moveWithCrossVolumeFallback(
    src: os.Path,
    dst: os.Path,
    moveFn: (os.Path, os.Path) => Unit = (s, d) => os.move(s, d),
    copyFn: (os.Path, os.Path) => Unit = (s, d) => os.copy(s, d),
    deleteFn: os.Path => Unit = p => os.remove.all(p)
  ): Unit =
    try moveFn(src, dst)
    catch
      case _: java.nio.file.DirectoryNotEmptyException =>
        try copyFn(src, dst)
        catch
          case copyErr: Exception =>
            try if os.exists(dst, followLinks = false) then os.remove.all(dst)
            catch case _: Exception => ()
            throw new java.io.IOException(
              s"cross-volume move failed while copying '$src' to '$dst': ${Option(copyErr.getMessage).getOrElse(copyErr.toString)}",
              copyErr
            )
        try deleteFn(src)
        catch
          case delErr: Exception =>
            try if os.exists(dst, followLinks = false) then os.remove.all(dst)
            catch case _: Exception => ()
            throw new java.io.IOException(
              s"cross-volume move failed while removing source '$src' after copy (rolled back '$dst'): ${Option(delErr.getMessage).getOrElse(delErr.toString)}",
              delErr
            )

end FsOps
