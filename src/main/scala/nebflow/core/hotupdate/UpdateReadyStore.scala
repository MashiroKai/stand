package nebflow.core.hotupdate

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.NebflowLogger

import java.nio.file.StandardCopyOption

/**
 * 待装区里那份「已下载 + 已校验」的包的身份（B1）。
 *
 * 为什么落盘：作者要的流程是「先下载，下载好了再弹窗等确认」。这个「等」可能跨小时、
 * 跨面板关闭、跨浏览器关闭，甚至跨进程重启（选「稍后」之后）。所以它不是内存变量，
 * 而是一份**磁盘状态**——本件就是那份状态的形状。
 *
 * 字段口径：
 *   · `version`  = 目标版本（清单的 `version`，已剥前导 v）；
 *   · `channel`  = 取件通道（stable / beta）；
 *   · `jarPath`  = 已就位包的绝对路径（待装区）；
 *   · `sha256` / `sizeBytes` = 清单声明值，且是**实测校验通过**的那一份；
 *   · `downloadedAt` = 落盘时刻（epoch ms）；
 *   · `later`    = 用户点过「稍后」（下次启动提示一次的依据）；
 *   · `source`   = 哪个入口发起的准备（settings / cli / website / relay …）。
 */
final case class PreparedUpdate(
  version: String,
  channel: String,
  jarPath: String,
  sha256: String,
  sizeBytes: Long,
  downloadedAt: Long,
  later: Boolean,
  source: String
)

object PreparedUpdate:
  def toJson(p: PreparedUpdate): Json =
    Json.obj(
      "version" -> p.version.asJson,
      "channel" -> p.channel.asJson,
      "jarPath" -> p.jarPath.asJson,
      "sha256" -> p.sha256.asJson,
      "sizeBytes" -> p.sizeBytes.asJson,
      "downloadedAt" -> p.downloadedAt.asJson,
      "later" -> p.later.asJson,
      "source" -> p.source.asJson
    )

  def fromJson(j: Json): Option[PreparedUpdate] =
    val c = j.hcursor
    for
      version <- c.downField("version").as[String].toOption.filter(_.trim.nonEmpty)
      jarPath <- c.downField("jarPath").as[String].toOption.filter(_.trim.nonEmpty)
      sha <- c.downField("sha256").as[String].toOption.filter(_.trim.nonEmpty)
    yield PreparedUpdate(
      version = version.trim,
      channel = c.downField("channel").as[String].toOption.getOrElse("stable"),
      jarPath = jarPath.trim,
      sha256 = sha.trim,
      sizeBytes = c.downField("sizeBytes").as[Long].toOption.getOrElse(0L),
      downloadedAt = c.downField("downloadedAt").as[Long].toOption.getOrElse(0L),
      later = c.downField("later").as[Boolean].toOption.getOrElse(false),
      source = c.downField("source").as[String].toOption.getOrElse("unknown")
    )

/**
 * 待装区状态库（B1）：`<installDir>/update-state.json` 的读/写/清，外加**布局判定**
 * （版本目录布局 vs 扁平布局）。
 *
 * 纪律：
 *   · 磁盘是唯一事实源（进程重启后「已下载待确认」还在；不引入第二个内存副本）；
 *   · 写必须**原子**（先写 `.tmp` 再 move）：半个 JSON 比没有 JSON 更坏；
 *   · 读坏文件 ⇒ WARN + None（不抛、不假装有包）。
 */
class UpdateReadyStore(
  val installDir: os.Path,
  stateFileName: String = "update-state.json"
):

  private val logger = NebflowLogger.forName("nebflow.hotupdate")

  def stateFile: os.Path = installDir / stateFileName

  /** 版本目录布局（`<install>/versions/<ver>/`）在场 ⇒ 用版本目录；否则扁平布局。 */
  def usesVersionedLayout: Boolean = os.isDir(installDir / "versions")

  /**
   * 该版本的包应落到的位置。两种布局都支持（作者署名的本机就是扁平布局：
   * `versions/` 不存在，jar 与启动器同目录）。
   * 包名与 install.sh / 启动器同源：[[nebflow.core.hotrestart.InstallPointer.jarName]]。
   */
  def destinationFor(version: String): os.Path =
    val name = nebflow.core.hotrestart.InstallPointer.jarName(version)
    if usesVersionedLayout then installDir / "versions" / version / name
    else installDir / name

  def read: IO[Option[PreparedUpdate]] =
    IO.blocking {
      if os.exists(stateFile) then
        io.circe.parser.parse(os.read(stateFile)).toOption.flatMap(PreparedUpdate.fromJson)
      else None
    }.handleErrorWith(e =>
      logger.warn(s"[hotupdate] ready-state read failed ${stateFile.toString}: ${msg(e)}").as(None)
    )

  def write(p: PreparedUpdate): IO[Unit] =
    IO.blocking {
      os.makeDir.all(installDir)
      val tmp = os.Path(stateFile.toString + ".tmp")
      os.write.over(tmp, PreparedUpdate.toJson(p).noSpaces, createFolders = true)
      java.nio.file.Files.move(
        tmp.toNIO,
        stateFile.toNIO,
        StandardCopyOption.REPLACE_EXISTING,
        StandardCopyOption.ATOMIC_MOVE
      )
      ()
    }.handleErrorWith(e =>
      logger.warn(s"[hotupdate] ready-state write failed ${stateFile.toString}: ${msg(e)}")
    )

  def clear: IO[Unit] =
    IO.blocking(if os.exists(stateFile) then os.remove(stateFile)).void
      .handleErrorWith(e => logger.warn(s"[hotupdate] ready-state clear failed: ${msg(e)}"))

  /** 记「用户选了稍后」（保留包，只翻标记）。 */
  def markLater: IO[Option[PreparedUpdate]] =
    read.flatMap {
      case Some(p) if !p.later => write(p.copy(later = true)).as(Some(p.copy(later = true)))
      case other => IO.pure(other)
    }

  /**
   * 把落盘状态还原成可安装的件——**要求文件真的还在、大小对得上**。
   * 文件被删 / 被截断 ⇒ 视为没有包（调用方据此回「没有可装的包」，绝不伪造）。
   */
  def stagedJar(p: PreparedUpdate): IO[Option[RemoteUpdateAction.StagedJar]] =
    IO.blocking {
      val path = os.Path(p.jarPath)
      if os.exists(path) && os.isFile(path) then
        val size = os.size(path)
        Option.when(p.sizeBytes <= 0 || size == p.sizeBytes)(RemoteUpdateAction.StagedJar(path, p.sha256, size))
      else None
    }.handleErrorWith(_ => IO.pure(None))

  private def msg(e: Throwable): String = Option(e.getMessage).getOrElse(e.toString)

end UpdateReadyStore
