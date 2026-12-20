package nebflow.core.project

// NebflowToolsProvisionSpec — .stand/tools/ 卫生脚本自动装配单测（cac5c9936：隐藏状态目录 .nebflow → .stand）
// （nebflow-tools-autoprovision 批，2026-12-14）。覆盖幂等四态 + 清单面 + 打包装配源：
//   - 空工作区 → 三脚本就位（逐字节）+ 清单记录版本与 sha256（created=true ×3）
//   - 哈希相同复跑 → created=false、脚本与清单逐字节不变、只读盘兜底证明（试写必炸）
//   - 用户改过的文件 → 保留不覆盖、WARN 登记、清单条目不动（绝不误记用户字节为基线）
//   - 版本前进 → 未改过的文件原位替换为新版（updated），内容同版的件仍不重写
//   - --force → 用户改动件被接管覆盖（detail 标注 force）
//   - workspace 缺失 → 跳过不复活（created=false 单读数，盘上零写入）
//   - ClasspathToolsSource → jar/classpath 打包面真实可读（三脚本非空且带 node 头）
import cats.effect.IO
import munit.CatsEffectSuite

import java.security.MessageDigest
import scala.concurrent.duration.*

class NebflowToolsProvisionSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 30.seconds

  private val root: os.Path = os.pwd / "target" / "test-nebflow-tools-provision"

  private val v1Content = Map(
    "check-root-hygiene.mjs" -> "#!/usr/bin/env node\n// v1 hygiene\n",
    "gen-root-index.mjs" -> "#!/usr/bin/env node\n// v1 index\n",
    "gen-root-whitelist.mjs" -> "#!/usr/bin/env node\n// v1 whitelist\n"
  )
  // v2 = 版本前进批：hygiene / whitelist 换内容，index 与 v1 同字节（验证同版件不重写）
  private val v2Content = Map(
    "check-root-hygiene.mjs" -> "#!/usr/bin/env node\n// v2 hygiene\n",
    "gen-root-index.mjs" -> "#!/usr/bin/env node\n// v1 index\n",
    "gen-root-whitelist.mjs" -> "#!/usr/bin/env node\n// v2 whitelist\n"
  )

  private def sourceOf(engineVersion: String, contents: Map[String, String]): NebflowToolsProvision.ToolsSource =
    new NebflowToolsProvision.ToolsSource:
      def version: String = engineVersion
      def content(name: String): Option[Array[Byte]] = contents.get(name).map(_.getBytes("UTF-8"))

  private val v1 = sourceOf("1.0.0-test", v1Content)
  private val v2 = sourceOf("2.0.0-test", v2Content)

  private def ws(name: String): os.Path =
    val dir = root / name
    os.remove.all(dir)
    os.makeDir.all(dir)
    dir

  private def sha(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  /** 跨平台只读位（POSIX 视图缺席时走 Windows DOS readonly 属性）。 */
  private def setReadonly(p: os.Path, ro: Boolean): Unit =
    val nio = p.toNIO
    val posix = java.nio.file.Files.getFileAttributeView(nio, classOf[java.nio.file.attribute.PosixFileAttributeView])
    if posix != null then
      posix.setPermissions(
        java.nio.file.attribute.PosixFilePermissions.fromString(if ro then "r--r--r--" else "rw-rw-rw-")
      )
    else
      val dos = java.nio.file.Files.getFileAttributeView(nio, classOf[java.nio.file.attribute.DosFileAttributeView])
      if dos != null then dos.setReadOnly(ro)
      else fail(s"no POSIX/DOS attribute view for $p — cannot pin read-only bit")

  override def afterAll(): Unit =
    os.remove.all(root)

  test("空工作区：三脚本逐字节就位 + 清单记录版本与逐件 sha256（created=true ×3）") {
    val dir = ws("empty-ws")
    for rep <- NebflowToolsProvision.provision(dir, v1)
    yield
      assertEquals(rep.items.map(_.created), List(true, true, true), "三件全装入")
      assert(rep.userModified.isEmpty)
      NebflowToolsProvision.ScriptNames.foreach { name =>
        val target = dir / ".stand" / "tools" / name
        assert(os.exists(target), s"$name 必须就位")
        assertEquals(os.read.bytes(target).toSeq, v1Content(name).getBytes("UTF-8").toSeq, s"$name 逐字节等于源")
      }
      val manifest = os.read(dir / ".stand" / "tools" / "nebflow-tools-manifest.json")
      assert(manifest.contains("\"schema\" : \"nebflow-tools-manifest/1\"") || manifest.contains("\"schema\":\"nebflow-tools-manifest/1\""), "清单 schema")
      assert(manifest.contains("1.0.0-test"), "清单记录已装版本")
      val parsed = io.circe.parser.parse(manifest).fold(e => throw e, identity)
      val files = parsed.hcursor.get[io.circe.Json]("files").fold(e => throw e, identity)
      NebflowToolsProvision.ScriptNames.foreach { name =>
        val entry = files.hcursor.get[io.circe.Json](name).fold(e => throw e, identity)
        val shaField = entry.hcursor.get[String]("sha256").fold(e => throw e, identity)
        assertEquals(shaField, sha(v1Content(name).getBytes("UTF-8")), s"清单 $name sha256")
        assertEquals(entry.hcursor.get[String]("version").fold(e => throw e, identity), "1.0.0-test", s"清单 $name version")
      }
    end for
  }

  test("哈希相同复跑：created=false、脚本与清单逐字节不变；只读盘兜底证明（试写必炸）") {
    val dir = ws("no-rewrite")
    for
      _ <- NebflowToolsProvision.provision(dir, v1)
      scriptBefore = NebflowToolsProvision.ScriptNames.map(n => n -> os.read.bytes(dir / ".stand" / "tools" / n))
      manifestBefore = os.read.bytes(dir / ".stand" / "tools" / "nebflow-tools-manifest.json")
      rep <- NebflowToolsProvision.provision(dir, v1)
    yield
      assertEquals(rep.items.map(_.created), List(false, false, false), "复跑零写盘")
      assert(rep.items.forall(_.detail.contains("content hash unchanged")), "读数标注 not rewritten")
      NebflowToolsProvision.ScriptNames.foreach { name =>
        assertEquals(os.read.bytes(dir / ".stand" / "tools" / name).toSeq, scriptBefore.find(_._1 == name).get._2.toSeq, s"$name 字节不变")
      }
      assertEquals(os.read.bytes(dir / ".stand" / "tools" / "nebflow-tools-manifest.json").toSeq, manifestBefore.toSeq, "清单逐字节不变（无 updatedAt 搅动）")
      // 只读盘兜底证明：三脚本置只读后再装配 —— 若实现真的尝试重写会抛（测试即红）；
      // skip 语义则安然通过。结束前恢复可写（afterAll 清理可跑）。
      val scriptPaths = NebflowToolsProvision.ScriptNames.map(n => dir / ".stand" / "tools" / n)
      scriptPaths.foreach(setReadonly(_, ro = true))
      try
        val rep2 = NebflowToolsProvision.provisionSync(dir, v1)
        assertEquals(rep2.items.map(_.created), List(false, false, false), "只读盘下依旧零写盘")
      finally scriptPaths.foreach(setReadonly(_, ro = false))
    end for
  }

  test("用户改过的文件：保留不覆盖、WARN 登记、清单条目不动（绝不误记用户字节为基线）") {
    val dir = ws("user-modified")
    val target = dir / ".stand" / "tools" / "gen-root-index.mjs"
    val userBytes = "#!/usr/bin/env node\n// user edit — 别动我\n".getBytes("UTF-8")
    for
      _ <- NebflowToolsProvision.provision(dir, v1)
      manifestAfterInstall = os.read.bytes(dir / ".stand" / "tools" / "nebflow-tools-manifest.json")
      _ <- IO(os.write.over(target, userBytes))
      rep <- NebflowToolsProvision.provision(dir, v1)
    yield
      assertEquals(os.read.bytes(target).toSeq, userBytes.toSeq, "用户改动逐字节保留")
      val indexItem = rep.items.find(_.item == "gen-root-index.mjs").get
      assertEquals(indexItem.created, false, "不覆盖")
      assert(indexItem.detail.contains("user-modified"), "读数标注 kept")
      assertEquals(rep.userModified, List("gen-root-index.mjs"), "WARN 面登记")
      assertEquals(
        os.read.bytes(dir / ".stand" / "tools" / "nebflow-tools-manifest.json").toSeq,
        manifestAfterInstall.toSeq,
        "清单逐字节不动 —— 用户字节绝不进已装基线"
      )
    end for
  }

  test("版本前进：未改过的文件原位替换（updated），同版件不重写；清单 sha 随新版本前进") {
    val dir = ws("version-advance")
    for
      _ <- NebflowToolsProvision.provision(dir, v1)
      rep <- NebflowToolsProvision.provision(dir, v2)
    yield
      val byName = rep.items.map(i => i.item -> i).toMap
      val hygiene = byName("check-root-hygiene.mjs")
      assertEquals(hygiene.created, true, "版本前进且未改 ⇒ 更新")
      assert(hygiene.detail.contains("updated to 2.0.0-test"))
      assertEquals(
        os.read.bytes(dir / ".stand" / "tools" / "check-root-hygiene.mjs").toSeq,
        v2Content("check-root-hygiene.mjs").getBytes("UTF-8").toSeq,
        "盘上为新版字节"
      )
      val whitelist = byName("gen-root-whitelist.mjs")
      assertEquals(whitelist.created, true)
      val index = byName("gen-root-index.mjs")
      assertEquals(index.created, false, "v2 与 v1 同字节的件不重写")
      assert(index.detail.contains("content hash unchanged"))
      val manifest = os.read(dir / ".stand" / "tools" / "nebflow-tools-manifest.json")
      assert(manifest.contains("2.0.0-test"), "清单版本前进")
      assert(manifest.contains(sha(v2Content("check-root-hygiene.mjs").getBytes("UTF-8"))), "清单 sha 已前进")
      assert(rep.userModified.isEmpty)
    end for
  }

  test("--force：用户改动件被接管覆盖（detail 标注 force），其余件照常幂等") {
    val dir = ws("force-refresh")
    val target = dir / ".stand" / "tools" / "check-root-hygiene.mjs"
    val userBytes = "// my local tweak\n".getBytes("UTF-8")
    for
      _ <- NebflowToolsProvision.provision(dir, v1)
      _ <- IO(os.write.over(target, userBytes))
      rep <- NebflowToolsProvision.provision(dir, v1, force = true)
    yield
      assertEquals(os.read.bytes(target).toSeq, v1Content("check-root-hygiene.mjs").getBytes("UTF-8").toSeq, "--force 接管为源字节")
      val item = rep.items.find(_.item == "check-root-hygiene.mjs").get
      assertEquals(item.created, true)
      assert(item.detail.contains("force refresh"))
      assertEquals(rep.userModified, Nil, "force 后无保留件")
      val unchanged = rep.items.find(_.item == "gen-root-index.mjs").get
      assertEquals(unchanged.created, false, "未改件照常 skip")
    end for
  }

  test("workspace 缺失：跳过不复活（created=false 单读数，盘上零写入）") {
    val missing = root / "ws-gone"
    os.remove.all(missing)
    for rep <- NebflowToolsProvision.provision(missing, v1)
    yield
      assertEquals(rep.items.map(_.created), List(false), "零写盘")
      assert(rep.items.head.detail.contains("workspace missing"), "读数明示跳过原因")
      assert(!os.exists(missing), "绝不复活已删工作区")
      assert(rep.userModified.isEmpty)
    end for
  }

  test("ClasspathToolsSource：jar/classpath 打包面真实可读（三脚本非空且带 node 头）") {
    for rep <- IO(NebflowToolsProvision.provisionSync(ws("classpath-source"), NebflowToolsProvision.ClasspathToolsSource))
    yield
      assert(rep.version.nonEmpty, "版本串来自 VERSION 资源")
      NebflowToolsProvision.ScriptNames.foreach { name =>
        val bytes = NebflowToolsProvision.ClasspathToolsSource.content(name)
        assert(bytes.isDefined, s"$name 必须在 classpath（构建期 unmanagedResources 打包腿）")
        val text = new String(bytes.get, "UTF-8")
        assert(text.startsWith("#!"), s"$name 带 node 头")
        assert(text.length > 500, s"$name 非空壳")
      }
      assertEquals(rep.items.map(_.created), List(true, true, true), "classpath 源可在真实工作区完成装配")
    end for
  }
end NebflowToolsProvisionSpec
