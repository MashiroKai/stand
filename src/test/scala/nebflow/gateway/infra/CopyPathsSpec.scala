package nebflow.gateway.infra

import munit.FunSuite
import nebflow.gateway.*

import java.nio.file.Files as JFiles

/**
 * filetree-batch A（2026-12-12）: explorer 复制/粘贴端点。
 *  判据：目标目录必须在项目根内、绝不覆盖（冲突自动改名）、
 *  逐项故障隔离（坏项进 failed，其余照落）。
 */
class CopyPathsSpec extends FunSuite:

  private def withTempRoot(f: os.Path => Unit): Unit =
    val tmp = os.Path(JFiles.createTempDirectory("nb-copy-paths").toString)
    try f(tmp)
    finally os.remove.all(tmp)

  // ---------- success paths ----------

  test("copyPathsSafely copies a file into the target directory") {
    withTempRoot { root =>
      os.write(root / "a.txt", "payload")
      os.makeDir.all(root / "dest")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("a.txt"), "dest", root)
      assertEquals(failed, Nil)
      assertEquals(copied, Seq(("a.txt", "dest/a.txt")))
      assertEquals(os.read(root / "dest" / "a.txt"), "payload")
      // copy, not move: the source stays
      assertEquals(os.read(root / "a.txt"), "payload")
    }
  }

  test("copyPathsSafely copies a whole directory tree recursively") {
    withTempRoot { root =>
      os.makeDir.all(root / "pkg" / "inner")
      os.write(root / "pkg" / "inner" / "f.txt", "deep")
      os.makeDir.all(root / "dest")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("pkg"), "dest", root)
      assertEquals(failed, Nil)
      assertEquals(copied, Seq(("pkg", "dest/pkg")))
      assertEquals(os.read(root / "dest" / "pkg" / "inner" / "f.txt"), "deep")
    }
  }

  test("copyPathsSafely copies into the project root when targetDir is empty") {
    withTempRoot { root =>
      os.makeDir.all(root / "src")
      os.write(root / "src" / "a.txt", "x")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("src/a.txt"), "", root)
      assertEquals(failed, Nil)
      assertEquals(copied, Seq(("src/a.txt", "a.txt")))
      assert(os.exists(root / "a.txt"))
    }
  }

  // ---------- collision: never overwrite, auto-unique ----------

  test("copyPathsSafely never overwrites: collision gets a ' copy' name") {
    withTempRoot { root =>
      os.write(root / "a.txt", "mine")
      os.makeDir.all(root / "dest")
      os.write(root / "dest" / "a.txt", "existing")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("a.txt"), "dest", root)
      assertEquals(failed, Nil)
      assertEquals(copied, Seq(("a.txt", "dest/a copy.txt")))
      assertEquals(os.read(root / "dest" / "a.txt"), "existing")
      assertEquals(os.read(root / "dest" / "a copy.txt"), "mine")
    }
  }

  test("uniqueCopyName returns the raw name when free and mirrors the frontend collision law") {
    assertEquals(FsOps.uniqueCopyName("a.txt", Set.empty), "a.txt")
    assertEquals(FsOps.uniqueCopyName("a.txt", Set("a.txt")), "a copy.txt")
    assertEquals(FsOps.uniqueCopyName("a.txt", Set("a.txt", "a copy.txt")), "a copy 2.txt")
    assertEquals(FsOps.uniqueCopyName("a.txt", Set("a.txt", "a copy.txt", "a copy 2.txt")), "a copy 3.txt")
    assertEquals(FsOps.uniqueCopyName(".gitignore", Set(".gitignore")), ".gitignore copy")
    assertEquals(FsOps.uniqueCopyName("noext", Set("noext")), "noext copy")
  }

  // ---------- guards ----------

  test("copyPathsSafely rejects a target directory outside the project root") {
    withTempRoot { root =>
      os.write(root / "a.txt", "x")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("a.txt"), "../outside", root)
      assertEquals(copied, Nil)
      assertEquals(failed, Seq("../outside" -> "target directory outside project root"))
      assert(os.exists(root / "a.txt"))
    }
  }

  test("copyPathsSafely rejects a ../ traversal source") {
    withTempRoot { root =>
      val outside = root / os.up / "nb-copy-outside.txt"
      os.write.over(outside, "keep")
      try
        os.makeDir.all(root / "dest")
        val (copied, failed) = FsOps.copyPathsSafely(Seq("../nb-copy-outside.txt"), "dest", root)
        assertEquals(copied, Nil)
        assertEquals(failed, Seq("../nb-copy-outside.txt" -> "path outside project root"))
        assert(!os.exists(root / "dest" / "nb-copy-outside.txt"))
      finally os.remove(outside)
    }
  }

  test("copyPathsSafely rejects symlinks resolving outside the project root") {
    withTempRoot { root =>
      nebflow.SymlinkProbe.assumeSymlinks()
      val outsideDir = os.Path(JFiles.createTempDirectory("nb-copy-outside").toString)
      try
        os.write(outsideDir / "f.txt", "outside")
        os.symlink(root / "link", outsideDir)
        os.makeDir.all(root / "dest")
        val (copied, failed) = FsOps.copyPathsSafely(Seq("link"), "dest", root)
        assertEquals(copied, Nil)
        assertEquals(failed, Seq("link" -> "path outside project root"))
      finally os.remove.all(outsideDir)
    }
  }

  test("copyPathsSafely rejects copying a directory into itself or its subtree") {
    withTempRoot { root =>
      os.makeDir.all(root / "sub" / "inner")
      val (c1, f1) = FsOps.copyPathsSafely(Seq("sub"), "sub", root)
      assertEquals(c1, Nil)
      assertEquals(f1, Seq("sub" -> "cannot copy path into itself"))
      val (c2, f2) = FsOps.copyPathsSafely(Seq("sub"), "sub/inner", root)
      assertEquals(c2, Nil)
      assertEquals(f2, Seq("sub" -> "cannot copy path into itself"))
    }
  }

  test("copyPathsSafely refuses to copy the project root itself") {
    withTempRoot { root =>
      os.makeDir.all(root / "dest")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("."), "dest", root)
      assertEquals(copied, Nil)
      assertEquals(failed, Seq("." -> "cannot copy project root"))
    }
  }

  test("copyPathsSafely reports a missing source per item and still copies the rest") {
    withTempRoot { root =>
      os.write(root / "ok.txt", "fine")
      os.makeDir.all(root / "dest")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("vanished.txt", "ok.txt"), "dest", root)
      assertEquals(copied, Seq(("ok.txt", "dest/ok.txt")))
      assertEquals(failed, Seq("vanished.txt" -> "source path not found"))
      assert(os.exists(root / "dest" / "ok.txt"))
    }
  }

  test("copyPathsSafely gives each same-named batch item its own unique name") {
    withTempRoot { root =>
      os.makeDir.all(root / "d1")
      os.makeDir.all(root / "d2")
      os.write(root / "d1" / "a.txt", "one")
      os.write(root / "d2" / "a.txt", "two")
      os.makeDir.all(root / "dest")
      val (copied, failed) = FsOps.copyPathsSafely(Seq("d1/a.txt", "d2/a.txt"), "dest", root)
      assertEquals(failed, Nil)
      assertEquals(copied.map(_._2), Seq("dest/a.txt", "dest/a copy.txt"))
      assertEquals(os.read(root / "dest" / "a.txt"), "one")
      assertEquals(os.read(root / "dest" / "a copy.txt"), "two")
    }
  }

end CopyPathsSpec
