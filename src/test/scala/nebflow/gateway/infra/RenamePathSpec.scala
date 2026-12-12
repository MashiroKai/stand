package nebflow.gateway.infra

import munit.FunSuite
import nebflow.gateway.*

import java.nio.file.Files as JFiles

/**
 * filetree-batch A（2026-12-12）: explorer 重命名端点的工作区边界校验。
 *  判据与 MovePathSpec 同族：源与目标都必须落在项目根内、绝不覆盖、
 *  名字必须是单一路径段（含分隔符一律拒绝，不当移动解释）。
 */
class RenamePathSpec extends FunSuite:

  private def withTempRoot(f: os.Path => Unit): Unit =
    val tmp = os.Path(JFiles.createTempDirectory("nb-rename-path").toString)
    try f(tmp)
    finally os.remove.all(tmp)

  // ---------- success paths ----------

  test("renamePathSafely renames a file in place and reports the relative new path") {
    withTempRoot { root =>
      os.write(root / "old.txt", "payload")
      assertEquals(FsOps.renamePathSafely("old.txt", "new.txt", root), Right("new.txt"))
      assert(!os.exists(root / "old.txt"))
      assertEquals(os.read(root / "new.txt"), "payload")
    }
  }

  test("renamePathSafely renames a directory inside a nested parent") {
    withTempRoot { root =>
      os.makeDir.all(root / "src" / "olddir")
      os.write(root / "src" / "olddir" / "a.txt", "x")
      assertEquals(
        FsOps.renamePathSafely("src/olddir", "newdir", root),
        Right("src/newdir")
      )
      assertEquals(os.read(root / "src" / "newdir" / "a.txt"), "x")
    }
  }

  // ---------- guards ----------

  test("renamePathSafely rejects ../ traversal of the source path") {
    withTempRoot { root =>
      val outside = root / os.up / "nb-rename-outside.txt"
      os.write.over(outside, "keep")
      try
        assertEquals(
          FsOps.renamePathSafely("../nb-rename-outside.txt", "renamed.txt", root),
          Left("path outside project root")
        )
        assert(os.exists(outside))
      finally os.remove(outside)
    }
  }

  test("renamePathSafely rejects symlinks resolving outside the project root") {
    withTempRoot { root =>
      nebflow.SymlinkProbe.assumeSymlinks()
      val outsideDir = os.Path(JFiles.createTempDirectory("nb-rename-outside").toString)
      try
        os.write(outsideDir / "f.txt", "outside")
        val link = root / "link"
        os.symlink(link, outsideDir)
        assertEquals(FsOps.renamePathSafely("link", "link2", root), Left("path outside project root"))
        assert(os.exists(outsideDir / "f.txt"))
      finally os.remove.all(outsideDir)
    }
  }

  test("renamePathSafely refuses to rename the project root itself") {
    withTempRoot { root =>
      assertEquals(FsOps.renamePathSafely(".", "x", root), Left("cannot rename project root"))
      assertEquals(FsOps.renamePathSafely("", "x", root), Left("cannot rename project root"))
    }
  }

  test("renamePathSafely rejects empty, dotted and separator names") {
    withTempRoot { root =>
      os.write(root / "a.txt", "x")
      assertEquals(FsOps.renamePathSafely("a.txt", "   ", root), Left("name must not be empty"))
      assertEquals(FsOps.renamePathSafely("a.txt", ".", root), Left("invalid name"))
      assertEquals(FsOps.renamePathSafely("a.txt", "..", root), Left("invalid name"))
      assertEquals(
        FsOps.renamePathSafely("a.txt", "sub/b.txt", root),
        Left("name must not contain a path separator")
      )
      assertEquals(
        FsOps.renamePathSafely("a.txt", "sub\\b.txt", root),
        Left("name must not contain a path separator")
      )
      assert(os.exists(root / "a.txt"))
    }
  }

  test("renamePathSafely reports a missing source") {
    withTempRoot { root =>
      assertEquals(FsOps.renamePathSafely("vanished.txt", "x.txt", root), Left("source path not found"))
    }
  }

  test("renamePathSafely never overwrites an existing destination") {
    withTempRoot { root =>
      os.write(root / "a.txt", "mine")
      os.write(root / "b.txt", "theirs")
      assertEquals(FsOps.renamePathSafely("a.txt", "b.txt", root), Left("destination already exists"))
      assertEquals(os.read(root / "a.txt"), "mine")
      assertEquals(os.read(root / "b.txt"), "theirs")
    }
  }

  test("renamePathSafely rejects a no-op rename") {
    withTempRoot { root =>
      os.write(root / "a.txt", "x")
      assertEquals(FsOps.renamePathSafely("a.txt", "a.txt", root), Left("name unchanged"))
    }
  }

  test("renamePathSafely allows a case-only rename") {
    withTempRoot { root =>
      os.write(root / "case.txt", "x")
      assertEquals(FsOps.renamePathSafely("case.txt", "CASE.txt", root), Right("CASE.txt"))
      assert(os.exists(root / "CASE.txt"))
    }
  }

  // ---------- sibling prefix boundary (C:\proj vs C:\project2) ----------

  test("renamePathSafely rejects a sibling directory sharing the root prefix") {
    val parent = os.Path(JFiles.createTempDirectory("nb-rename-prefix").toString)
    try
      val root = parent / "proj"
      val sibling = parent / "project2"
      os.makeDir.all(root)
      os.makeDir.all(sibling)
      os.write(sibling / "secret.txt", "keep")
      assertEquals(
        FsOps.renamePathSafely("../project2/secret.txt", "x.txt", root),
        Left("path outside project root")
      )
      assert(os.exists(sibling / "secret.txt"))
    finally os.remove.all(parent)
  }

end RenamePathSpec
