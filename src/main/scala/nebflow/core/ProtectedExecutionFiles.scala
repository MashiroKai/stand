package nebflow.core

import java.nio.file.{FileSystems, Files, LinkOption, Path}

/**
 * Narrow execution-only write exclusion for protected engine state.
 *
 * The cooperative authority lock protects authority commits; it does not stop a
 * JVM file tool or shell process from rewriting authority/task/transcript bytes.
 * Protected tool contexts therefore carry the engine roots and reject writes
 * into a root or into an ancestor that a recursive operation could remove.
 * Multiply linked regular files are rejected conservatively because another
 * name may sit outside every root while sharing the protected inode.
 * This is a data-integrity boundary, not a general sandbox.
 *
 * Windows hard-link degradation (2026-12-18): the multiply-linked probe reads the
 * `unix:nlink` file attribute. The default Windows filesystem provider has no
 * `unix` attribute view and pure JDK exposes no NTFS link count (`basic`/`dos`
 * views carry none), so the probe cannot run there without a native dependency
 * or a per-write external process (`fsutil hardlink list`), neither of which is
 * acceptable in the write path. On such a filesystem we explicitly degrade to
 * **allow and record once** (never throw): the primary guard — canonical
 * engine-root / ancestor prefix exclusion — still runs, while treating an
 * unknown link count as "multiply linked" (deny) would reject every overwrite
 * of an existing non-symlink file in protected contexts and break Write/Edit
 * outright. The residual risk (a hard link created inside a protected workspace
 * to an engine-state file on the same volume) is accepted and logged once per
 * JVM. Platforms that support `unix:nlink` keep the exact previous behavior.
 */
final class ProtectedExecutionFiles private (roots: List[Path]):
  import ProtectedExecutionFiles.*

  def checkWrite(raw: Path): Either[String, Path] =
    val resolved = canonicalTarget(raw)
    val normalized = raw.toAbsolutePath.normalize()
    val multiplyLinked = Files.exists(normalized, LinkOption.NOFOLLOW_LINKS) &&
      !Files.isSymbolicLink(normalized) &&
      hardLinkCount(normalized).exists(_ > 1)
    if multiplyLinked then Left(s"engine-state-write-denied: $resolved has multiple hard links")
    else
      roots.find(root => resolved == root || resolved.startsWith(root) || root.startsWith(resolved)) match
        case Some(root) => Left(s"engine-state-write-denied: $resolved (engine root $root)")
        case None => Right(resolved)

object ProtectedExecutionFiles:
  val disabled: ProtectedExecutionFiles = new ProtectedExecutionFiles(Nil)

  private val logger = nebflow.shared.NebflowLogger.forName("stand.protected-execution")

  /** Filesystems exposing the POSIX `unix` attribute view (Linux/macOS). */
  private val unixViewSupported: Boolean =
    try FileSystems.getDefault.supportedFileAttributeViews().contains("unix")
    catch case _: Throwable => false

  private val degradedLogged = new java.util.concurrent.atomic.AtomicBoolean(false)

  private def logDegradationOnce(reason: String): Unit =
    if degradedLogged.compareAndSet(false, true) then
      try
        logger.warnSync(
          s"ProtectedExecutionFiles: hard-link (unix:nlink) check degraded to allow ($reason); " +
            "canonical engine-root prefix exclusion remains enforced"
        )
      catch case _: Throwable => ()

  /**
   * Hard-link count of an existing non-symlink path, or None when the platform
   * cannot report one. Unsupported means "not known to be multiply linked"
   * (allow + record), never an exception at the write gate.
   */
  private def hardLinkCount(path: Path): Option[Int] =
    if !unixViewSupported then
      logDegradationOnce("no 'unix' attribute view on this filesystem")
      None
    else
      try Some(Files.getAttribute(path, "unix:nlink").asInstanceOf[Integer].intValue())
      catch
        case _: UnsupportedOperationException | _: IllegalArgumentException =>
          logDegradationOnce("'unix:nlink' attribute unavailable")
          None

  def apply(roots: Iterable[Path]): ProtectedExecutionFiles =
    new ProtectedExecutionFiles(roots.toList.map(canonicalRoot).distinct)

  /**
   * Engine roots must land in the same canonical form as canonicalTarget's
   * resolution (macOS /var → /private/var), or the prefix comparison misses.
   */
  private def canonicalRoot(root: Path): Path =
    val absolute = root.toAbsolutePath.normalize()
    if Files.exists(absolute, LinkOption.NOFOLLOW_LINKS) then absolute.toRealPath() else absolute

  /** Resolve existing symlink components before comparing against engine roots. */
  private def canonicalTarget(raw: Path): Path =
    val absolute = raw.toAbsolutePath.normalize()
    var probe = absolute
    while probe != null && !Files.exists(probe, LinkOption.NOFOLLOW_LINKS) do probe = probe.getParent
    if probe == null then absolute
    else
      val real = probe.toRealPath()
      if probe == absolute then real
      else real.resolve(probe.relativize(absolute)).normalize()
end ProtectedExecutionFiles
