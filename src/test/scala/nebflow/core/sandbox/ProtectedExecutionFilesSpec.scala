package nebflow.core.sandbox

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.ProtectedExecutionFiles
import nebflow.core.tools.{ToolContext, WriteTool}

import java.nio.file.Files

/** Protected file tools must not write authority/task state behind the authority. */
class ProtectedExecutionFilesSpec extends CatsEffectSuite:

  private val unixNlinkSupported: Boolean =
    java.nio.file.FileSystems.getDefault.supportedFileAttributeViews().contains("unix")

  /**
   * 必在 Windows 上执行的触发条件用例：目标文件已存在且不是符号链接。
   * 修复前 checkWrite 无条件读 `unix:nlink`，Windows 上每次对已存在文件的写检查
   * 都抛 UnsupportedOperationException（连放行的普通工作区写也一样）。
   */
  test("existing non-symlink target is decided without platform attribute exceptions") {
    for
      root <- IO.blocking(os.temp.dir(prefix = "protected-existing-target-"))
      _ <- (IO
        .blocking {
          val engine = root / "engine"
          val workspace = root / "workspace"
          os.makeDir.all(engine)
          os.makeDir.all(workspace)
          os.write(engine / "state.json", "{}")
          os.write(workspace / "existing.txt", "old")
          val guard = ProtectedExecutionFiles(List(engine.toNIO))
          val existing = workspace / "existing.txt"
          assert(Files.exists(existing.toNIO, java.nio.file.LinkOption.NOFOLLOW_LINKS))
          assert(!Files.isSymbolicLink(existing.toNIO))
          assert(
            guard.checkWrite(existing.toNIO).isRight,
            "writing an existing ordinary file must be allowed without throwing"
          )
          val engineFile = engine / "state.json"
          val denied = guard.checkWrite(engineFile.toNIO)
          assert(denied.isLeft, "existing engine-state file stays denied")
          assert(
            denied.swap.exists(_.startsWith("engine-state-write-denied")),
            s"denial reason must be readable: $denied"
          )
        })
        .guarantee(IO.blocking(os.remove.all(root)))
    yield ()
  }

  test("protected file and shell operations cannot mutate engine state through aliases or ancestors") {
    for
      root <- IO.blocking(os.temp.dir(prefix = "protected-engine-files-"))
      _ <- (IO.blocking {
        os.makeDir.all(root / "engine" / "authority")
        os.makeDir.all(root / "engine" / "tasks")
        os.makeDir.all(root / "workspace")
        os.write(root / "engine" / "authority" / "commit.json", "{}")
      } *> IO.blocking {
        val engine = root / "engine"
        val authority = engine / "authority"
        val tasks = engine / "tasks"
        val workspace = root / "workspace"
        val guard = ProtectedExecutionFiles(List(engine.toNIO, tasks.toNIO))

        assert(guard.checkWrite((authority / "commit.json").toNIO).isLeft, "authority bytes are engine state")
        assert(guard.checkWrite((tasks / "tasks.json").toNIO).isLeft, "task projection files are engine state")
        assert(guard.checkWrite(engine.toNIO).isLeft, "an engine root itself is protected")
        assert(guard.checkWrite(root.toNIO).isLeft, "an ancestor whose removal destroys the root is protected")

        os.write(workspace / "result.txt", "ok")
        assert(guard.checkWrite((workspace / "result.txt").toNIO).isRight)
        assert(guard.checkWrite((workspace / "new.txt").toNIO).isRight)

        val engineLink = workspace / "engine-link"
        // 非管理员 Windows 无 createSymbolicLink 特权 ⇒ directory link 落 junction
        // （与符号链同解析语义；ProtectedExecutionFiles 的 toRealPath 同样解析 junction）。
        nebflow.testsupport.WinLinks.linkDirOrJunction(engineLink.toNIO, engine.toNIO)
        try
          assert(
            guard.checkWrite((engineLink / "commit.json").toNIO).isLeft,
            "symlink components resolve before the engine-root comparison"
          )
        finally Files.deleteIfExists(engineLink.toNIO)

        os.write(workspace / "plain.txt", "plain")
        Files.createLink((workspace / "plain-link.txt").toNIO, (workspace / "plain.txt").toNIO)
        if unixNlinkSupported then
          assert(
            guard.checkWrite((workspace / "plain-link.txt").toNIO).isLeft,
            "a multiply linked file is rejected conservatively"
          )
        else
          // Windows: 无 unix 属性视图 ⇒ 硬链接计数显式降级为「放行并记录一次」
          // （见 ProtectedExecutionFiles 类注释），根前缀/别名主闸仍生效。
          assert(
            guard.checkWrite((workspace / "plain-link.txt").toNIO).isRight,
            "hard-link count unavailable on this filesystem ⇒ degraded to allow"
          )

        val context =
          ToolContext(projectRoot = workspace.toString, protectedExecutionRoots = List(engine.toNIO, tasks.toNIO))
        assert(
          WriteTool
            .call(
              JsonObject(
                "file_path" -> (authority / "commit.json").toString.asJson,
                "content" -> "{\"changed\":true}".asJson
              ),
              context
            )
            .unsafeRunSync()
            .isLeft,
          "WriteTool must reject engine state even with the legacy sandbox off"
        )
        assert(
          WriteTool
            .call(
              JsonObject("file_path" -> (workspace / "written.txt").toString.asJson, "content" -> "business".asJson),
              context
            )
            .unsafeRunSync()
            .isRight,
          "WriteTool must keep ordinary workspace writes available"
        )
        assertEquals(os.read(authority / "commit.json"), "{}", "engine bytes stayed unchanged")
      }).guarantee(IO.blocking(os.remove.all(root)))
    yield ()
  }
end ProtectedExecutionFilesSpec
