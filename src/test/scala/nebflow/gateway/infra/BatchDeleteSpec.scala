package nebflow.gateway.infra

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.gateway.*

import java.nio.file.Files as JFiles

class BatchDeleteSpec extends FunSuite:

  private def withTempRoot(f: os.Path => Unit): Unit =
    val tmp = os.Path(JFiles.createTempDirectory("nb-batch-delete").toString)
    var primary: Throwable = null
    try f(tmp)
    catch
      case t: Throwable =>
        primary = t
        throw t
    finally
      try os.remove.all(tmp)
      catch
        case cleanup: Throwable =>
          // Cleanup must never mask a real assertion failure.
          if primary != null then primary.addSuppressed(cleanup) else throw cleanup

  private def createDirLinkOrSkip(link: os.Path, targetDir: os.Path): Unit =
    if scala.util.Properties.isWin then
      // Windows：真实 junction（cmd /c mklink /J），免特权且与目录符号链同解析语义。
      nebflow.testsupport.WinLinks.runMklinkJunction(link.toNIO, targetDir.toNIO)
    else
      try JFiles.createSymbolicLink(link.toNIO, targetDir.toNIO)
      catch
        case _: UnsupportedOperationException | _: java.nio.file.FileSystemException | _: SecurityException =>
          assume(false, s"directory symlinks are not supported on this platform/filesystem ($link)")

  test("deletePathsSafely deletes files and directories under root") {
    withTempRoot { root =>
      os.write(root / "a.txt", "x")
      os.makeDir.all(root / "sub")
      os.write(root / "sub" / "b.txt", "y")
      val (deleted, failed) = FsOps.deletePathsSafely(List("a.txt", "sub"), root).unsafeRunSync()
      assertEquals(deleted, List("a.txt", "sub"))
      assert(failed.isEmpty)
      assert(!os.exists(root / "a.txt"))
      assert(!os.exists(root / "sub"))
    }
  }

  test("deletePathsSafely rejects ../ traversal outside root") {
    withTempRoot { root =>
      val outside = root / os.up / "nb-outside-marker.txt"
      os.write.over(outside, "keep me")
      val (deleted, failed) = FsOps
        .deletePathsSafely(List("../nb-outside-marker.txt", "ok.txt"), root)
        .unsafeRunSync()
      try
        // traversal rejected; the second (nonexistent) path still completes
        // as a no-op success — mirrors single deletePath semantics
        assertEquals(deleted, List("ok.txt"))
        assertEquals(failed.map(_._1), List("../nb-outside-marker.txt"))
        assert(failed.head._2.nonEmpty)
        // traversal rejection must keep the outside file intact
        assert(os.exists(outside))
      finally os.remove(outside)
    }
  }

  test("deletePathsSafely refuses to delete the project root itself") {
    withTempRoot { root =>
      val (deleted, failed) = FsOps.deletePathsSafely(List(".", ""), root).unsafeRunSync()
      assert(deleted.isEmpty)
      assert(failed.nonEmpty)
      assert(os.exists(root))
    }
  }

  test("deletePathsSafely aggregates per-item failures without aborting the batch") {
    withTempRoot { root =>
      os.write(root / "keep.txt", "x")
      // first path already gone (vanished), second is fine
      val (deleted, failed) = FsOps.deletePathsSafely(List("vanished.txt", "keep.txt"), root).unsafeRunSync()
      // vanished paths delete as no-op success (mirrors single deletePath semantics)
      assertEquals(deleted, List("vanished.txt", "keep.txt"))
      assert(failed.isEmpty)
      assert(!os.exists(root / "keep.txt"))
    }
  }

  test("resolveGuardedForDelete accepts nested paths and rejects directory links resolving outside root") {
    withTempRoot { root =>
      os.makeDir.all(root / "d1" / "d2")
      os.write(root / "d1" / "d2" / "f.txt", "x")
      val nested = root / "d1" / "d2" / "f.txt"
      assertEquals(
        FsOps.resolveGuardedForDelete("d1/d2/f.txt", root).map(_.toString),
        Right(nested.toString)
      )
      // craft a directory link (Windows junction / POSIX symlink) pointing outside the root:
      // containment resolution must reject both an existing and a missing tail.
      val outsideDir = os.Path(JFiles.createTempDirectory("nb-outside").toString)
      val link = root / "link"
      try
        os.write(outsideDir / "victim.txt", "keep me")
        createDirLinkOrSkip(link, outsideDir)

        val existingTail = FsOps.resolveGuardedForDelete("link/victim.txt", root)
        assert(existingTail.isLeft, s"directory link escape (existing tail) must be rejected, got $existingTail")
        assert(
          existingTail.swap.exists(_.contains("outside project root")),
          s"rejection reason must be readable: $existingTail"
        )

        val missingTail = FsOps.resolveGuardedForDelete("link/anything", root)
        assert(missingTail.isLeft, s"directory link escape (missing tail) must be rejected, got $missingTail")
        assert(
          missingTail.swap.exists(_.contains("outside project root")),
          s"rejection reason must be readable: $missingTail"
        )

        // batch delete shares the same guard: nothing escapes and the outside target stays intact
        val (deleted, failed) = FsOps.deletePathsSafely(List("link/victim.txt", "link/anything"), root).unsafeRunSync()
        assert(deleted.isEmpty, s"nothing may be deleted through an escaping directory link: $deleted")
        assertEquals(failed.map(_._1), List("link/victim.txt", "link/anything"))
        assert(os.exists(outsideDir / "victim.txt"), "outside target must stay intact")
      finally
        // 清理顺序铁律：先删链接本体（NIO delete 删 reparse 点、不穿透），再删外置目标 ——
        // 否则悬空 junction 会让 withTempRoot 的 os.remove.all(root) 在 walk 时爆 DirectoryNotEmpty。
        JFiles.deleteIfExists(link.toNIO)
        os.remove.all(outsideDir)
    }
  }

  test("deletePathsSafely is safe on empty batch") {
    withTempRoot { root =>
      val (deleted, failed) = FsOps.deletePathsSafely(Nil, root).unsafeRunSync()
      assert(deleted.isEmpty)
      assert(failed.isEmpty)
    }
  }

end BatchDeleteSpec
