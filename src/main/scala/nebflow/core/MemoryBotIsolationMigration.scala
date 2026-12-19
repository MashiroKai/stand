package nebflow.core

import cats.effect.IO
import nebflow.shared.{MemoryPaths, NebflowLogger, PathUtil}

/**
 * M1a (2026-12-19): boot-time idempotent migration to per-bot `Memory.md` indexes.
 *
 * - Global `<dataRoot>/Memory.md` is copied verbatim to
 *   `<dataRoot>/bots/bot-default/Memory.md` when the per-bot file does not exist
 *   yet (existing per-bot file is never overwritten). If no global file exists,
 *   the default Bot starts from an empty file.
 * - Every other existing Bot gets an empty `bots/<botId>/Memory.md` when missing.
 * - The legacy global `Memory.md` and `Soul.md` are kept untouched as read-only
 *   backups and are no longer write targets.
 * - Second run performs zero file writes (idempotent).
 */
object MemoryBotIsolationMigration:

  private val log = NebflowLogger.forName("stand.memory.bot-isolation")

  enum Outcome:
    case DefaultCopied(bytes: Long)
    case DefaultEmptyCreated
    case DefaultAlreadyExists

  /** Pure-ish boot migration; returns what happened to the default Bot's index. */
  def run(dataRoot: os.Path, botIds: List[String]): Outcome =
    val global = dataRoot / "Memory.md"
    val botsDir = dataRoot / "bots"
    val defaultPath = botsDir / MemoryPaths.DefaultBotId / "Memory.md"
    val outcome =
      if os.exists(defaultPath) then Outcome.DefaultAlreadyExists
      else if os.isFile(global) then
        val bytes = os.read.bytes(global)
        os.makeDir.all(defaultPath / os.up)
        os.write.over(defaultPath, bytes, createFolders = true)
        Outcome.DefaultCopied(bytes.length.toLong)
      else
        os.makeDir.all(defaultPath / os.up)
        os.write.over(defaultPath, "", createFolders = true)
        Outcome.DefaultEmptyCreated
    val others = botIds.map(_.trim).filter(id => id.nonEmpty && id != MemoryPaths.DefaultBotId).distinct
    others.foreach { id =>
      if MemoryPaths.isValidBotId(id) then
        val p = botsDir / id / "Memory.md"
        if !os.exists(p) then
          os.makeDir.all(p / os.up)
          os.write.over(p, "", createFolders = true)
    }
    outcome

  end run

  /** Boot entry point: never throws / never blocks startup. */
  def runAtBoot(
    botStore: BotStore = BotStore.default,
    dataRoot: => os.Path = PathUtil.dataRoot
  ): IO[Unit] =
    botStore.list.attempt
      .flatMap { listed =>
        val warnIO = listed match
          case Left(err) => log.warn(s"MemoryBotIsolationMigration: bot list failed (non-fatal): ${err.getMessage}")
          case Right(_) => IO.unit
        val ids = listed.toOption.getOrElse(Nil).map(_.id)
        warnIO *> IO.blocking(run(dataRoot, ids)).flatMap {
          case Outcome.DefaultCopied(bytes) =>
            log.info(
              s"MemoryBotIsolationMigration: copied global Memory.md to bots/${MemoryPaths.DefaultBotId}/Memory.md ($bytes bytes); global kept read-only"
            )
          case Outcome.DefaultEmptyCreated =>
            log.info(s"MemoryBotIsolationMigration: created empty bots/${MemoryPaths.DefaultBotId}/Memory.md")
          case Outcome.DefaultAlreadyExists => IO.unit
        }
      }
      .handleErrorWith { err =>
        log.warn(s"MemoryBotIsolationMigration failed (non-fatal): ${err.getMessage}")
      }

end MemoryBotIsolationMigration
