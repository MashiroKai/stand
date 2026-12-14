package nebflow.core.project

import munit.FunSuite

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Paths}
import scala.util.Try

/** 交付配置读写单点的行为面（#4801 批）：读宽容 / 写 CAS / A→B 校验 / 字段保全。 */
class DeliveryConfigStoreSpec extends FunSuite:

  private def initRepo(dir: os.Path): Unit =
    os.makeDir.all(dir)
    os.proc("git", "init").call(cwd = dir)
    os.proc("git", "config", "user.email", "test@example.com").call(cwd = dir)
    os.proc("git", "config", "user.name", "Test").call(cwd = dir)
    os.write.over(dir / "README.md", "hello\n")
    os.proc("git", "add", "README.md").call(cwd = dir)
    os.proc("git", "commit", "-m", "init").call(cwd = dir)

  private def withRepo(testName: String)(f: os.Path => Unit): Unit =
    val dir = os.temp.dir(prefix = s"delivery-config-$testName-")
    initRepo(dir)
    Try(f(dir))
    cleanupTemp(dir)

  /** git 落盘的对象文件在 Windows 上是只读的——先放开写位再删，删除保持 best-effort。 */
  private def cleanupTemp(dir: os.Path): Unit =
    def relax(p: java.io.File): Unit =
      if p.isDirectory then
        val kids = Option(p.listFiles()).toList.flatten
        kids.foreach(relax)
      val _ = p.setWritable(true)
    relax(dir.toIO)
    Try(os.remove.all(dir))

  private def wsPath(dir: os.Path) = Paths.get(dir.toString)
  private def readPolicy(dir: os.Path) =
    Files.readString(DeliveryConfigStore.primaryRoot(wsPath(dir)).resolve(".nebflow/branch-policy.json"), StandardCharsets.UTF_8)

  private def readOk(dir: os.Path): DeliveryConfigStore.DeliveryConfig =
    DeliveryConfigStore.read(wsPath(dir)) match
      case Right(c) => c
      case Left(err) => fail(s"read 应成功：$err")

  private def writeOk(dir: os.Path, v: Int, patch: DeliveryConfigStore.WritePatch): DeliveryConfigStore.DeliveryConfig =
    DeliveryConfigStore.write(wsPath(dir), v, patch) match
      case Right(c) => c
      case Left(err) => fail(s"write 应成功：$err")

  private def writeRejected(dir: os.Path, v: Int, patch: DeliveryConfigStore.WritePatch): String =
    DeliveryConfigStore.write(wsPath(dir), v, patch) match
      case Left(err) => err
      case Right(c) => fail(s"write 应被拒：${c.mode} v${c.version}")

  test("read: 文件缺失 = 缺省配置（mode A / version 1 / 目标线 main）"):
    withRepo("missing") { dir =>
      val c = readOk(dir)
      assertEquals(c.version, 1)
      assertEquals(c.mode, "A")
      assertEquals(c.integrationLine, "main")
      assertEquals(c.fileExists, false)
    }

  test("primaryRoot: git 仓 = git-common-dir 上级；非 git 目录 = 工作区原地"):
    withRepo("primary-root") { dir =>
      assertEquals(DeliveryConfigStore.primaryRoot(wsPath(dir)), dir.toNIO.toAbsolutePath.normalize)
      val plain = os.temp.dir(prefix = "delivery-config-plain-")
      assertEquals(DeliveryConfigStore.primaryRoot(Paths.get(plain.toString)), plain.toNIO.toAbsolutePath.normalize)
      os.remove.all(plain)
    }

  test("write: 首次落盘（version 1→2）+ 读回一致"):
    withRepo("first-write") { dir =>
      val c = writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base"), developmentLine = Some("feat/base"))
      )
      assertEquals(c.version, 2)
      assertEquals(c.integrationLine, "feat/base")
      val back = readOk(dir)
      assertEquals(back.version, 2)
      assertEquals(back.mode, "A")
      assertEquals(back.fileExists, true)
    }

  test("write: 版本 CAS 过期 = 显式拒绝（人话）"):
    withRepo("cas") { dir =>
      writeOk(dir, 1, DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base")))
      val reason = writeRejected(dir, 1, DeliveryConfigStore.WritePatch(mode = Some("B"), acceptCheck = Some(Some("make check"))))
      assert(reason.contains("刷新"), reason)
    }

  test("write: A→B 门禁未配 = 拒绝；配上 = 落盘 B + acceptCheck"):
    withRepo("switch") { dir =>
      writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base"), developmentLine = Some("feat/base"))
      )
      val reason = writeRejected(dir, 2, DeliveryConfigStore.WritePatch(mode = Some("B")))
      assert(reason.contains("门禁"), reason)
      val b = writeOk(dir, 2, DeliveryConfigStore.WritePatch(mode = Some("B"), acceptCheck = Some(Some("python scripts/accept-check.py"))))
      assertEquals(b.mode, "B")
      assertEquals(b.acceptCheck, Some("python scripts/accept-check.py"))
      assert(readPolicy(dir).contains("\"mode\" : \"B\""))
    }

  test("write: acceptCheck 可清空；清空后 B 再被拒"):
    withRepo("gate-clear") { dir =>
      writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base"), acceptCheck = Some(Some("make check")))
      )
      val cleared = writeOk(dir, 2, DeliveryConfigStore.WritePatch(acceptCheck = Some(None)))
      assertEquals(cleared.acceptCheck, None)
      assert(!readPolicy(dir).contains("acceptCheck"))
      val reason = writeRejected(dir, 3, DeliveryConfigStore.WritePatch(mode = Some("B")))
      assert(reason.contains("门禁"), reason)
    }

  test("write: 非法 mode 显式拒绝；未知字段原样保全"):
    withRepo("unknown") { dir =>
      writeOk(dir, 1, DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base")))
      val reason = writeRejected(dir, 2, DeliveryConfigStore.WritePatch(mode = Some("C")))
      assert(reason.contains("A"), reason)
      // 未知字段保全
      val file = DeliveryConfigStore.primaryRoot(wsPath(dir)).resolve(".nebflow/branch-policy.json")
      Files.writeString(file, Files.readString(file).replaceAll("\\}\\s*$", ",\"customKey\": 7}\n"))
      val kept = writeOk(dir, 2, DeliveryConfigStore.WritePatch(acceptCheck = Some(Some("make check"))))
      assertEquals(kept.version, 3)
      assert(readPolicy(dir).contains("customKey"), readPolicy(dir))
    }
