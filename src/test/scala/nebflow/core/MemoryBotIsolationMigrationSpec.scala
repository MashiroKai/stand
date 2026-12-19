package nebflow.core

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.MemoryPaths

/** M1a (2026-12-19): boot-time idempotent per-bot Memory.md isolation migration. */
class MemoryBotIsolationMigrationSpec extends FunSuite:

  test("copies global Memory.md verbatim to bot-default and leaves global untouched"):
    val root = os.temp.dir(prefix = "nb-mem-bot-mig-copy")
    val globalContent = "- 场景 → stand profile user.K1\n"
    os.write(root / "Memory.md", globalContent)
    val outcome = MemoryBotIsolationMigration.run(root, List("bot-default", "bot-beta"))
    assertEquals(
      outcome,
      MemoryBotIsolationMigration.Outcome.DefaultCopied(globalContent.getBytes("UTF-8").length.toLong)
    )
    assertEquals(os.read(root / "bots" / "bot-default" / "Memory.md"), globalContent)
    assertEquals(os.read(root / "Memory.md"), globalContent, "global old file kept read-only backup")
    val beta = root / "bots" / "bot-beta" / "Memory.md"
    assert(os.exists(beta), "other Bots start with an empty file")
    assertEquals(os.size(beta), 0L)

  test("existing per-bot Memory.md is never overwritten (including empty default)"):
    val root = os.temp.dir(prefix = "nb-mem-bot-mig-existing")
    os.write(root / "Memory.md", "- 旧全局 → stand profile user.K1\n")
    val defaultPath = root / "bots" / "bot-default" / "Memory.md"
    os.makeDir.all(defaultPath / os.up)
    os.write(defaultPath, "") // empty existing file must stay empty
    val betaPath = root / "bots" / "bot-beta" / "Memory.md"
    os.makeDir.all(betaPath / os.up)
    os.write(betaPath, "- Beta 自己的 → stand profile user.K2\n")

    val outcome = MemoryBotIsolationMigration.run(root, List("bot-default", "bot-beta"))
    assertEquals(outcome, MemoryBotIsolationMigration.Outcome.DefaultAlreadyExists)
    assertEquals(os.read(defaultPath), "", "existing empty default not overwritten by global copy")
    assertEquals(os.read(betaPath), "- Beta 自己的 → stand profile user.K2\n")

  test("missing global creates empty bot-default file; unsafe bot ids skipped"):
    val root = os.temp.dir(prefix = "nb-mem-bot-mig-empty")
    val outcome = MemoryBotIsolationMigration.run(root, List("bot-default", "../evil", "bot-ok"))
    assertEquals(outcome, MemoryBotIsolationMigration.Outcome.DefaultEmptyCreated)
    val defaultPath = root / "bots" / "bot-default" / "Memory.md"
    assert(os.exists(defaultPath))
    assertEquals(os.size(defaultPath), 0L)
    assert(os.exists(root / "bots" / "bot-ok" / "Memory.md"))
    assert(!os.exists(root / "bots" / "evil" / "Memory.md"))

  test("second run is idempotent (zero writes) and preserves files"):
    val root = os.temp.dir(prefix = "nb-mem-bot-mig-idem")
    val globalContent = "- 场景 → stand profile user.K1\n"
    os.write(root / "Memory.md", globalContent)
    val first = MemoryBotIsolationMigration.run(root, List("bot-default", "bot-beta"))
    assertEquals(
      first,
      MemoryBotIsolationMigration.Outcome.DefaultCopied(globalContent.getBytes("UTF-8").length.toLong)
    )
    val defaultPath = root / "bots" / "bot-default" / "Memory.md"
    val betaPath = root / "bots" / "bot-beta" / "Memory.md"
    val defaultMtime = os.mtime(defaultPath)
    val betaMtime = os.mtime(betaPath)
    // Fill beta with content; second run must not touch the existing file.
    os.write.over(betaPath, "- Beta 自己的 → stand profile user.K2\n")
    val betaMtime2 = os.mtime(betaPath)
    val second = MemoryBotIsolationMigration.run(root, List("bot-default", "bot-beta"))
    assertEquals(second, MemoryBotIsolationMigration.Outcome.DefaultAlreadyExists)
    assertEquals(os.mtime(defaultPath), defaultMtime, "default file untouched on rerun")
    assertEquals(os.mtime(betaPath), betaMtime2, "beta file untouched on rerun")
    assertEquals(os.read(defaultPath), globalContent)
    assertEquals(os.read(betaPath), "- Beta 自己的 → stand profile user.K2\n")
    assert(betaMtime > 0L)

  test("runAtBoot migrates and creates files for bots listed in bots.json"):
    val root = os.temp.dir(prefix = "nb-mem-bot-mig-boot")
    os.write(root / "Memory.md", "- 场景 → stand profile user.K1\n")
    val botsDir = root / "bots"
    os.makeDir.all(botsDir)
    os.write(
      botsDir / "bots.json",
      """{"bots":[{"id":"bot-default","name":"Stand","isDefault":true,"sessionId":"bot-sess-bot-default"},{"id":"bot-beta","name":"Beta","isDefault":false,"sessionId":"bot-sess-bot-beta"}]}"""
    )
    val store = new BotStore(botsDir / "bots.json")
    MemoryBotIsolationMigration.runAtBoot(store, root).unsafeRunSync()
    assert(os.exists(root / "bots" / "bot-default" / "Memory.md"))
    assert(os.exists(root / "bots" / "bot-beta" / "Memory.md"))
    assertEquals(os.read(root / "bots" / "bot-default" / "Memory.md"), "- 场景 → stand profile user.K1\n")
    assert(MemoryPaths.isValidBotId("bot-beta"))

end MemoryBotIsolationMigrationSpec
