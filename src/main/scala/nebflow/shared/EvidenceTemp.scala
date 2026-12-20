package nebflow.shared

import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*

import java.nio.file.{Files, LinkOption, Path, StandardCopyOption, StandardOpenOption}
import java.security.MessageDigest
import java.time.format.DateTimeFormatter
import java.time.{Instant, LocalDate, ZoneOffset}
import java.util.{HexFormat, UUID}

import scala.jdk.CollectionConverters.*
import scala.util.control.NonFatal

/** Short-lived evidence isolated from the repository; never treats system temp as durable storage. */
object EvidenceTemp:
  private val Namespace = "stand-evidence"
  private val TtlMillis = 7L * 24 * 60 * 60 * 1000
  private val DateFormat = DateTimeFormatter.BASIC_ISO_DATE
  private val SafeSegment = "[A-Za-z0-9][A-Za-z0-9._-]{0,79}".r

  private def validSegment(value: String): Boolean = value != "." && value != ".." && SafeSegment.matches(value)
  private def tempRoot: Path = Path.of(System.getProperty("java.io.tmpdir")).toAbsolutePath.normalize()
  private val owner = UUID.randomUUID().toString
  private val ownedRoots = scala.collection.mutable.Map.empty[Path, (Path, AnyRef)]

  /**
   * 进程内根的身份：POSIX 用 fileKey（dev/ino，防符号链接换体）；Windows NTFS 的 fileKey()
   * 返回 null，退化用 real-path 字符串（同一 JVM 内该目录身份已由 toRealPath 固定）。修复
   * 基点缺陷：Windows 上 createBatch 因 fileKey 恒 null 而全线不可用（EvidenceTempSpec 7/8 红）。
   */
  private def identityOf(path: Path, attrs: java.nio.file.attribute.BasicFileAttributes): AnyRef =
    val key = attrs.fileKey()
    if key != null then key else path.toString

  private def ownedRoot(create: Boolean): Option[Path] = synchronized {
    val tmp = tempRoot
    def createRoot(): Option[Path] =
      Files.createDirectories(tmp)
      // Bash 溢写治理批（作者拍板 2026-12-14）：根名携带 pid——孤儿进程根清扫
      // （[[sweepOrphanProcessRoots]]）据此判「对应进程已退出」；PID 复用误判只会
      // 误判「存活」（保守不删，落回 mtime 腿），不会误删。
      val root = Files.createTempDirectory(tmp, s"$Namespace-process-${ProcessHandle.current.pid()}-").toRealPath()
      val key = identityOf(
        root,
        Files.readAttributes(root, classOf[java.nio.file.attribute.BasicFileAttributes], LinkOption.NOFOLLOW_LINKS)
      )
      ownedRoots.put(tmp, (root, key))
      Some(root)
    ownedRoots.get(tmp) match
      case Some((root, key)) =>
        val attrs = scala.util
          .Try(
            Files.readAttributes(root, classOf[java.nio.file.attribute.BasicFileAttributes], LinkOption.NOFOLLOW_LINKS)
          )
          .toOption
        // 修复基点缺陷：失效命中（根被外部清走/身份不符）原实现直接产出 None，
        // 此后的 createBatch 恒「evidence root unavailable」——改为清缓存后重建。
        attrs.collect { case a if a.isDirectory && identityOf(root, a) == key => root } match
          case Some(valid) => Some(valid)
          case None if create => ownedRoots.remove(tmp); createRoot()
          case None => None
      case None if create => createRoot()
      case None => None
    end match
  }

  private def namespacePath: Path =
    ownedRoot(false).getOrElse(throw new IllegalArgumentException("no owned evidence root"))

  /** Create a unique batch under the process platform temp directory. */
  def createBatch(project: String, task: String): Path =
    require(validSegment(project), "invalid evidence project segment")
    require(validSegment(task), "invalid evidence task segment")
    Files.createDirectories(tempRoot)
    val namespace = ownedRoot(true).getOrElse(throw new IllegalStateException("evidence root unavailable"))
    val namespaceReal = namespace.toRealPath()
    val projectRoot = namespaceReal.resolve(project)
    Files.createDirectories(projectRoot)
    require(Files.isDirectory(projectRoot, LinkOption.NOFOLLOW_LINKS), "evidence project must not be a symlink")
    val projectReal = projectRoot.toRealPath()
    require(projectReal.getParent == namespaceReal, "evidence project escaped namespace")
    val batch = s"$task-${UUID.randomUUID()}"
    val day = projectReal.resolve(batch).resolve(LocalDate.now(ZoneOffset.UTC).format(DateFormat))
    Files.createDirectories(day)
    val dayReal = day.toRealPath()
    require(dayReal.startsWith(projectReal) && dayReal != projectReal, "evidence batch escaped namespace")
    val manifest = Json.obj(
      "createdAt" -> Instant.now().toString.asJson,
      "project" -> project.asJson,
      "batch" -> batch.asJson,
      "owner" -> owner.asJson
    )
    Files.writeString(
      dayReal.resolve("manifest.json"),
      manifest.noSpaces + "\n",
      StandardOpenOption.CREATE_NEW,
      StandardOpenOption.WRITE
    )
    Files.writeString(dayReal.resolve(".active"), "active\n", StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
    dayReal

  end createBatch

  /** Mark a completed batch inactive. A missing/invalid manifest is never eligible for sweep. */
  def finishBatch(batchDir: Path): Unit =
    val real = checkedBatch(batchDir)
    Files.deleteIfExists(real.resolve(".active"))

  /** Explicit, caller-authorized promotion; a sibling JSON records provenance and integrity. */
  def promote(batchDir: Path, relativeName: String, destination: Path, retentionReason: String): Path =
    require(retentionReason.trim.nonEmpty, "retention reason is required")
    val source = checkedFile(batchDir, relativeName)
    val batch = checkedBatch(batchDir)
    val target = destination.toAbsolutePath.normalize()
    require(!target.startsWith(namespacePath), "promotion destination must be durable and outside temp evidence")
    Option(target.getParent).foreach(p => Files.createDirectories(p))
    Files.copy(source, target, StandardCopyOption.COPY_ATTRIBUTES)
    val digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(target)))
    val metadata = Json.obj(
      "sourceBatch" -> batch.getParent.getFileName.toString.asJson,
      "sourceProject" -> batch.getParent.getParent.getFileName.toString.asJson,
      "sourceFile" -> source.getFileName.toString.asJson,
      "sha256" -> digest.asJson,
      "promotedAt" -> Instant.now().toString.asJson,
      "retentionReason" -> retentionReason.trim.asJson
    )
    Files.writeString(
      Path.of(target.toString + ".meta.json"),
      metadata.noSpaces + "\n",
      StandardOpenOption.CREATE_NEW,
      StandardOpenOption.WRITE
    )
    target

  end promote

  private def checkedBatch(batchDir: Path): Path =
    val base = batchDir.toAbsolutePath.normalize().toRealPath()
    val root = namespacePath.toRealPath()
    require(base.startsWith(root) && base != root, "batch outside evidence namespace")
    val manifest = base.resolve("manifest.json")
    require(Files.isRegularFile(manifest, LinkOption.NOFOLLOW_LINKS), "batch manifest missing")
    val cursor = parse(Files.readString(manifest)).toOption.map(_.hcursor)
    require(
      base.getNameCount == root.getNameCount + 3 && cursor.exists(c =>
        c.get[String]("project").toOption.contains(base.getParent.getParent.getFileName.toString) &&
          c.get[String]("batch").toOption.contains(base.getParent.getFileName.toString) &&
          c.get[String]("owner").toOption.contains(owner)
      ),
      "batch ownership mismatch"
    )
    base

  end checkedBatch

  private def checkedFile(batchDir: Path, relativeName: String): Path =
    val rel = Path.of(relativeName)
    require(!rel.isAbsolute && !rel.iterator().asScala.exists(_.toString == ".."), "invalid evidence relative path")
    val base = checkedBatch(batchDir)
    val target = base.resolve(rel).normalize()
    require(target.startsWith(base) && target != base, "evidence path escaped batch")
    val real = target.toRealPath()
    require(
      real.startsWith(base) && Files.isRegularFile(real, LinkOption.NOFOLLOW_LINKS),
      "evidence target is not a contained regular file"
    )
    real

  /** Best-effort, fail-closed cleanup of old, inactive batches with valid manifests. */
  def sweep(nowMillis: Long = System.currentTimeMillis()): Int =
    val namespace = ownedRoot(false)
    if namespace.isEmpty then 0
    else
      val root = namespace.get
      val stream = Files.list(root)
      try
        stream
          .iterator()
          .asScala
          .filter(p => Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS))
          .map { project =>
            try
              val projectReal = project.toRealPath()
              if projectReal.getParent != root then 0
              else
                val batches = Files.list(projectReal)
                try
                  batches
                    .iterator()
                    .asScala
                    .map { batch =>
                      try
                        if !Files.isDirectory(batch, LinkOption.NOFOLLOW_LINKS) then 0
                        else
                          val batchReal = batch.toRealPath()
                          if batchReal.getParent != projectReal then 0
                          else
                            val dates = Files.list(batchReal)
                            try
                              dates
                                .iterator()
                                .asScala
                                .map { date =>
                                  try
                                    if !Files.isDirectory(date, LinkOption.NOFOLLOW_LINKS) || Files.exists(
                                        date.resolve(".active"),
                                        LinkOption.NOFOLLOW_LINKS
                                      )
                                    then 0
                                    else
                                      val dateReal = date.toRealPath()
                                      val manifest = dateReal.resolve("manifest.json")
                                      if dateReal.getParent != batchReal || !Files.isRegularFile(
                                          manifest,
                                          LinkOption.NOFOLLOW_LINKS
                                        )
                                      then 0
                                      else
                                        val json = parse(Files.readString(manifest)).toOption.map(_.hcursor)
                                        val belongs = json.exists(c =>
                                          c.get[String]("project")
                                            .toOption
                                            .contains(projectReal.getFileName.toString) &&
                                            c.get[String]("batch").toOption.contains(batchReal.getFileName.toString) &&
                                            c.get[String]("owner").toOption.contains(owner)
                                        )
                                        val created = json
                                          .flatMap(_.get[String]("createdAt").toOption)
                                          .flatMap(s => scala.util.Try(Instant.parse(s).toEpochMilli).toOption)
                                        created
                                          .filter(t => belongs && t <= nowMillis - TtlMillis && t <= nowMillis)
                                          .map { _ =>
                                            deleteTree(dateReal); 1
                                          }
                                          .getOrElse(0)
                                      end if
                                  catch case NonFatal(_) => 0
                                }
                                .sum
                            finally dates.close()
                            end try
                          end if
                      catch case NonFatal(_) => 0
                    }
                    .sum
                finally batches.close()
                end try
              end if
            catch case NonFatal(_) => 0
          }
          .sum
      finally stream.close()

      end try

    end if

  end sweep

  /**
   * 先子后父整树删除。Windows 上 git 打包工件（plugin-install 证据树携带 .git
   * 克隆，pack-*.idx 由 git 置为只读）直接删抛 AccessDenied——清只读位后重试一次
   * （只读位只在 Windows 阻断删除；POSIX 上 setWritable 无害，重试照常幂等）。
   * 本清理只作用于 Stand 自有命名空间内的路径，不存在误改外来文件的暴露面。
   */
  private def deleteTree(root: Path): Unit =
    val walk = Files.walk(root)
    try
      walk
        .iterator()
        .asScala
        .toList
        .sortBy(_.getNameCount)
        .reverse
        .foreach { p =>
          try Files.deleteIfExists(p)
          catch
            case _: java.io.IOException if p.toFile.setWritable(true) =>
              Files.deleteIfExists(p)
        }
    finally walk.close()

  /**
   * 孤儿进程根回收（Bash 溢写治理批 · 作者拍板 2026-12-14 Q3「清理已退出进程的
   * stand-evidence-process-* 孤儿目录」）：[[sweep]] 只清**本进程**自己的根
   * （manifest owner 匹配），守护进程重启后旧根无人认领——本方法补上这格。
   *
   * 资格判定（对 tempRoot 顶层每个 `stand-evidence-process-` 目录，**严格不动**
   * 其他任何名字——含共享遗留命名空间 `stand-evidence`；本进程自己的根无条件跳过，
   * 这是「不误删本进程」硬约束）：
   *   1. 名字携带 pid（本批起新根 `stand-evidence-process-<pid>-<rand>`）且
   *      `ProcessHandle.of(pid)` 已死 ⇒ 对应进程已退出 ⇒ 整根回收，不限 mtime
   *      （PID 复用只会误判「存活」⇒ 保守不删、落回 mtime 腿，不会误删）；
   *   2. 其余（无 pid 的历史根 / pid 仍存活）⇒ 整树最大 mtime 早于 Ttl 前才回收
   *      （7 天无人写 = 即使进程仍活着也早已不用；目录 mtime 不随深层写入刷新，
   *      必须递归取最大值，不能只看根目录自身）。
   *
   * 删除失败（Windows 文件占用等）逐项吞并计 0——尽力面，绝不抛穿清扫调用方。
   */
  def sweepOrphanProcessRoots(nowMillis: Long = System.currentTimeMillis()): Int =
    val tmp = tempRoot
    if !Files.isDirectory(tmp, LinkOption.NOFOLLOW_LINKS) then 0
    else
      val own = ownedRoot(false)
      val stream = Files.list(tmp)
      try
        stream
          .iterator()
          .asScala
          .filter { p =>
            val n = p.getFileName.toString
            n.startsWith(s"$Namespace-process-") && Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS)
          }
          .map { root =>
            try
              val real = root.toRealPath()
              val tmpReal = tmp.toRealPath()
              if real.getParent != tmpReal then 0
              else if own.exists(o => o.toRealPath() == real) then 0 // 本进程自己的根，无条件保留
              else if orphanEligible(real, root.getFileName.toString, nowMillis) then
                deleteTree(real)
                1
              else 0
            catch case NonFatal(_) => 0
          }
          .sum
      finally stream.close()

    end if

  end sweepOrphanProcessRoots

  /**
   * 单个进程根的回收资格（见 [[sweepOrphanProcessRoots]] 的两条腿）。
   *
   * 新旧形态判别走**短横线**：本批起新根 `stand-evidence-process-<pid>-<rand>`
   * （pid 段后必有一个短横线）；历史根是 `Files.createTempDirectory` 的无符号随机
   * 尾（纯数字、无短横线，且常超出 Long 有界——如 `…6606503`）。若按「取数字段当
   * pid」解析历史根，约半数随机值会落进 Long 有界区被误判成 pid ⇒ ProcessHandle
   * 查无 ⇒ 误判「进程已退出」⇒ 活进程的根被整树误删。所以：无短横线 = 历史
   * 根，一律只走 mtime 腿；有短横线且 pid 段可解析为正数 = 新根，才启用 pid 腿。
   */
  private def orphanEligible(realRoot: Path, name: String, nowMillis: Long): Boolean =
    val rest = name.substring(s"$Namespace-process-".length)
    val pidOpt = rest.indexOf('-') match
      case -1 => None // 历史根形态（纯随机尾，无短横线）——绝不按 pid 解析
      case i => rest.take(i).toLongOption.filter(_ > 0)
    pidOpt match
      case Some(pid) if !ProcessHandle.of(pid).map[Boolean](_.isAlive).orElse(false) => true // 进程已退出
      case _ =>
        newestMtime(realRoot) match
          case Some(newest) => newest <= nowMillis - TtlMillis
          case None => false // 整树不可读 = fail-closed 不删

  /** 整树最大 mtime（目录自身计入；不可读项跳过；整树不可读 = None）。 */
  private def newestMtime(root: Path): Option[Long] =
    try
      var newest = Long.MinValue
      val walk = Files.walkFileTree(
        root,
        new java.nio.file.SimpleFileVisitor[Path]:
          override def preVisitDirectory(
            dir: Path,
            attrs: java.nio.file.attribute.BasicFileAttributes
          ): java.nio.file.FileVisitResult =
            newest = math.max(newest, attrs.lastModifiedTime().toMillis)
            java.nio.file.FileVisitResult.CONTINUE

          override def visitFile(
            file: Path,
            attrs: java.nio.file.attribute.BasicFileAttributes
          ): java.nio.file.FileVisitResult =
            newest = math.max(newest, attrs.lastModifiedTime().toMillis)
            java.nio.file.FileVisitResult.CONTINUE

          override def visitFileFailed(
            file: Path,
            e: java.io.IOException
          ): java.nio.file.FileVisitResult = java.nio.file.FileVisitResult.CONTINUE
      )
      // walkFileTree 至少访问根自身；拿到此分支即说明树可读。
      if newest == Long.MinValue then None else Some(newest)
    catch case NonFatal(_) => None

  end newestMtime
end EvidenceTemp
