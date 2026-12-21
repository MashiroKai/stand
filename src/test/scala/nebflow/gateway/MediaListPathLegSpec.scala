package nebflow.gateway

import nebflow.core.media.MediaIndexStore

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * /api/media 列表行本地文件腿（收藏真腿接线 2026-12-20）验收：
 *  - upload 存储 + 文件确在 ⇒ Some(本地绝对路径)；
 *  - 文件缺失 / archive / external ⇒ None（响应不给 path 字段，前端置灰 + 原因）；
 *  - social_mirror 已镜像落盘 ⇒ Some(该文件本地绝对路径)；未落盘 / ref 无 path ⇒ None；
 *  - 位置序按 locationsFor 优先级（upload 在前）取第一个可用腿；
 *  - path 口径 = 本地绝对路径（收藏身份既有口径 favKeyOf 只认 absPath 形）。
 */
class MediaListPathLegSpec extends munit.FunSuite:

  private def withRoot(fn: os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = "media-path-leg-spec-")
    try fn(dir)
    finally
      try os.remove.all(dir)
      catch case _: Throwable => () // Windows 文件句柄短暂滞留时容忍残留临时目录

  private def loc(storage: String, ref: String): MediaIndexStore.LocationRow =
    MediaIndexStore.LocationRow(
      sha256 = "sha-leg",
      storage = storage,
      ref = ref,
      refHash = MediaIndexStore.sha256Hex(storage + "\u0000" + ref),
      sessionKey = "s1"
    )

  private def writeRel(root: os.Path, rel: String, tag: String): Unit =
    val p = rel.split("/").foldLeft(root)(_ / _)
    os.makeDir.all(p / os.up)
    os.write.over(p, s"fake-png-$tag-".getBytes(StandardCharsets.UTF_8), createFolders = true)

  test("upload + 文件确在 ⇒ Some(本地绝对路径)；反斜杠 ref 同指一文件"):
    withRoot { root =>
      writeRel(root, "uploads/s1/a.png", "u1")
      val expected = (root / "uploads" / "s1" / "a.png").toNIO.toAbsolutePath.normalize().toString
      assertEquals(
        MediaRoutes.localMediaPath(root, List(loc("upload", "uploads\\s1\\a.png"))),
        Some(expected)
      )
    }

  test("upload + 文件缺失 ⇒ None"):
    withRoot { root =>
      assertEquals(MediaRoutes.localMediaPath(root, List(loc("upload", "uploads/s1/missing.png"))), None)
    }

  test("archive / external 不构成独立本地文件 ⇒ None"):
    withRoot { root =>
      val archiveRef = """{"file":"archives/chat.ndjson","byteOffset":10,"byteLength":64,"mediaType":"image/png"}"""
      writeRel(root, "archives/chat.ndjson", "arch")
      assertEquals(MediaRoutes.localMediaPath(root, List(loc("archive", archiveRef))), None)
      assertEquals(MediaRoutes.localMediaPath(root, List(loc("external", "https://example.invalid/x.png"))), None)
    }

  test("social_mirror 已镜像 ⇒ Some(ref.path)；未落盘 / ref 无 path ⇒ None"):
    withRoot { root =>
      val mirrored =
        """{"conversationId":"c1","attachmentId":"att-1","name":"x.png","path":"social-media/c1/att-1-x.png"}"""
      val noPath = """{"conversationId":"c1","attachmentId":"att-2","name":"y.png"}"""
      writeRel(root, "social-media/c1/att-1-x.png", "sm")
      val mirrorAbs = (root / "social-media" / "c1" / "att-1-x.png").toNIO.toAbsolutePath.normalize().toString
      assertEquals(MediaRoutes.localMediaPath(root, List(loc("social_mirror", mirrored))), Some(mirrorAbs))
      assertEquals(MediaRoutes.localMediaPath(root, List(loc("social_mirror", noPath))), None)
      assertEquals(
        MediaRoutes.localMediaPath(root, List(loc("social_mirror", mirrored.replace("att-1-x", "missing")))),
        None
      )
    }

  test("位置序优先级：upload 在前取 upload，upload 缺文件再落到已镜像 social_mirror"):
    withRoot { root =>
      val mirror =
        """{"conversationId":"c1","attachmentId":"att-1","name":"x.png","path":"social-media/c1/att-1-x.png"}"""
      writeRel(root, "social-media/c1/att-1-x.png", "pri")
      // locationsFor 的 ORDER BY = upload → archive → social_mirror；此处按同序给行
      val mirrorAbs = (root / "social-media" / "c1" / "att-1-x.png").toNIO.toAbsolutePath.normalize().toString
      assertEquals(
        MediaRoutes.localMediaPath(
          root,
          List(loc("archive", """{"file":"a.ndjson","byteOffset":0,"byteLength":8}"""), loc("social_mirror", mirror))
        ),
        Some(mirrorAbs)
      )
      writeRel(root, "uploads/s1/a.png", "u2")
      assertEquals(
        MediaRoutes.localMediaPath(
          root,
          List(loc("upload", "uploads/s1/a.png"), loc("social_mirror", mirror))
        ),
        Some((root / "uploads" / "s1" / "a.png").toNIO.toAbsolutePath.normalize().toString)
      )
    }

  test("空位置表 ⇒ None（空 sha 行不给 path 字段）"):
    withRoot { root =>
      assertEquals(MediaRoutes.localMediaPath(root, Nil), None)
    }
