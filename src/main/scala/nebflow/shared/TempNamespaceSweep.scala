package nebflow.shared

import cats.effect.IO

import java.nio.file.{Files, LinkOption, Path}

import scala.concurrent.duration.FiniteDuration
import scala.jdk.CollectionConverters.*
import scala.util.control.NonFatal

/**
 * Bash 溢写日志治理批（作者拍板 2026-12-14 · 提案
 * `brain/evidence/bash-spill-log-ttl-proposal__20261213_235541.md`）：系统临时区
 * Stand 自有命名空间的 7 天 TTL 清扫，两腿：
 *   - **A1** `stand-bash-*.log`——Bash 工具超长输出溢写镜像（shell.scala
 *     `OutputSpill`）。只写不删的历史欠账（本机曾积 1616 个 / 4.6 GB，其中至少
 *     3 个含明文 apiKey）；落盘位置与回执路径形态不变，只补「过期即回收」。
 *   - `stand-evidence-process-*` 孤儿进程根——资格判定单源在
 *     [[EvidenceTemp.sweepOrphanProcessRoots]]（对应进程已退出，或整树 7 天无人写）。
 *
 * 🔴 命名空间纪律（硬约束）：tempRoot 是所有子进程共享的临时区（本机顶层 16.6 万
 * 项、其中 16.6 万项是外来文件），**绝不整目录按时间扫**——两腿都严格锚定 Stand
 * 自有名字前缀，其余任何文件 / 目录一字节不动；且只扫顶层单层（溢写文件与进程根
 * 都直落 tmpdir 根，无子目录形态，递归既无必要又扩误伤面）。
 *
 * 时点：启动一次 + 每 24 小时（GatewayMain 挂载，与 EvidenceTempSweep /
 * WorkspaceTmpSweep 同形）；启动腿 fire-and-forget（首轮要清历史积压，可能秒级，
 * 绝不拖 boot）。删除失败（Windows 文件占用等）逐项告警计数不计——单文件失败绝不
 * 拖垮整轮清扫，也不抛穿调用方。
 */
object TempNamespaceSweep:

  private val logger = NebflowLogger.forName("nebflow.shared.temp-namespace")

  /** A1 命名空间：Bash 溢写镜像文件（`OutputSpill.newFileName` 是唯一生成源）。 */
  val BashSpillPrefix: String = "stand-bash-"
  val BashSpillSuffix: String = ".log"

  /** 作者拍板：7 天 TTL（与 EvidenceTemp / WorkspaceTmpSweep 同一窗口）。 */
  val TtlMillis: Long = 7L * 24 * 60 * 60 * 1000

  final case class Report(bashSpillFiles: Int, evidenceOrphanRoots: Int):
    def total: Int = bashSpillFiles + evidenceOrphanRoots

  private def tempRoot: Path = Path.of(System.getProperty("java.io.tmpdir")).toAbsolutePath.normalize()

  /** 一轮清扫（可注入 now 供测试回放）。返回各类回收数，供日志与 spec 断言。 */
  def sweep(nowMillis: Long = System.currentTimeMillis()): Report =
    Report(sweepBashSpillFiles(nowMillis), EvidenceTemp.sweepOrphanProcessRoots(nowMillis))

  /** A1 腿：tempRoot 顶层 `stand-bash-*.log` 且 mtime 早于 TTL 前 ⇒ 删除。 */
  private def sweepBashSpillFiles(nowMillis: Long): Int =
    val root = tempRoot
    if !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS) then 0
    else
      val cutoff = nowMillis - TtlMillis
      val stream = Files.list(root)
      try
        stream
          .iterator()
          .asScala
          .filter { p =>
            val n = p.getFileName.toString
            n.startsWith(BashSpillPrefix) && n.endsWith(BashSpillSuffix) &&
            Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)
          }
          .count { p =>
            try
              if Files.getLastModifiedTime(p, LinkOption.NOFOLLOW_LINKS).toMillis <= cutoff then
                Files.deleteIfExists(p) // 并发消失也计回收（目的态一致）
                true
              else false
            catch
              case NonFatal(e) =>
                logger.warn(
                  s"[temp-namespace] expired bash spill file not removable (kept, will retry next sweep): " +
                    s"${p.getFileName} — ${e.getClass.getSimpleName}: ${e.getMessage}"
                )
                false
          }
      finally stream.close()

    end if

  end sweepBashSpillFiles

  /** 启动腿 + 周期腿共用的一轮（带汇总日志；失败告警不抛）。 */
  def sweepOnce(): IO[Unit] =
    IO.blocking {
      val r = sweep()
      if r.total > 0 then Some(r) else None
    }.flatMap {
      case Some(r) =>
        logger.info(
          s"[temp-namespace] TTL sweep (ttl=7d): removed ${r.bashSpillFiles} expired stand-bash-*.log file(s), " +
            s"${r.evidenceOrphanRoots} orphan evidence process root(s)"
        )
      case None => IO.unit
    }.handleErrorWith(e => logger.warn(s"[temp-namespace] TTL sweep failed: ${e.getMessage}"))

  /**
   * 周期腿：首轮在一个完整 `interval` 之后（启动腿已即时扫过一次），此后每
   * `interval` 一轮——同 [[EvidenceTempSweep]] 形态；失败在 [[sweepOnce]] 内吸收。
   */
  def launch(interval: FiniteDuration): IO[Unit] =
    def loop: IO[Unit] = IO.sleep(interval) *> sweepOnce() *> IO.defer(loop)
    loop

end TempNamespaceSweep
