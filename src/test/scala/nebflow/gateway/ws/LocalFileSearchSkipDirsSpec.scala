package nebflow.gateway.ws

import munit.FunSuite
import nebflow.gateway.WebSocketRoutes
import nebflow.shared.Branding

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * `cac5c9936` 把 WebSocketRoutes.skipDirs 里的 ".nebflow" 改成 ".stand"（与紧随其后的
 * Branding.homeDirName 重复）⇒ 本地附件搜索遍历不再跳过 legacy ".nebflow" 目录。
 * 本 spec 钉住：遍历时新旧两个品牌状态目录都被跳过，普通目录不受影响。
 */
class LocalFileSearchSkipDirsSpec extends FunSuite:

  private def sha256Hex(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map(b => String.format("%02x", b)).mkString

  test("R-5: skipDirs 同时含 .nebflow 与 canonical Branding.homeDirName"):
    assert(WebSocketRoutes.skipDirs.contains(".nebflow"), s"缺 legacy .nebflow：${WebSocketRoutes.skipDirs}")
    assert(WebSocketRoutes.skipDirs.contains(".stand"))
    assert(WebSocketRoutes.skipDirs.contains(Branding.homeDirName))

  test("R-5: 遍历时 .stand 与 .nebflow 两个目录都被跳过（目录内同名同内容文件不被找到）"):
    val root = os.temp.dir(prefix = "nb-local-search-skip-")
    val bytes = "legacy-payload\n".getBytes(StandardCharsets.UTF_8)
    os.makeDir.all(root / ".stand")
    os.write.over(root / ".stand" / "target.bin", bytes)
    os.makeDir.all(root / ".nebflow")
    os.write.over(root / ".nebflow" / "target.bin", bytes)
    assertEquals(
      WebSocketRoutes.findLocalFile("target.bin", sha256Hex(bytes), bytes.length.toLong, List(root.toString)),
      None,
      "files under .stand / .nebflow must not be found by the local file walk"
    )

  test("R-5: 正控——未被跳过的普通目录里的同名同内容文件仍能找到"):
    val root = os.temp.dir(prefix = "nb-local-search-ok-")
    val bytes = "payload\n".getBytes(StandardCharsets.UTF_8)
    os.makeDir.all(root / "keep")
    val expected = root / "keep" / "target.bin"
    os.write.over(expected, bytes)
    val found = WebSocketRoutes.findLocalFile("target.bin", sha256Hex(bytes), bytes.length.toLong, List(root.toString))
    assert(found.isDefined, "positive control must find the file in a normal dir")
    assertEquals(os.Path(found.get).toNIO.toAbsolutePath.normalize, expected.toNIO.toAbsolutePath.normalize)
