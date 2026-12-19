package nebflow.core.executor

import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * #5146：执行器探测面（Bot 资料卡默认执行器下拉的数据源）。
 *
 * 钉死四件：
 *   ① 探测行带契约字段 id / name / installed / version / logo / unavailableReason；
 *   ② 只列本机实际检测到的已装执行器（installedSnapshot / ?installed=1）；
 *   ③ 不可用原因码：not-installed / adapter-pending / disabled（内置恒可用）；
 *   ④ 写校验 validateSelectableId：None/空 ⇒ 跟随全局；未知/不可用拒绝并给人话原因。
 */
class ExecutorOptionsSpec extends CatsEffectSuite:

  override val munitIOTimeout = 60.seconds

  private def withTempDataRoot[A](f: os.Path => A): A =
    val original = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "nb-exec-options-")
    PathUtil.setDataRoot(tmp)
    try f(tmp)
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)

  private def withFakeBin[A](name: String)(f: os.Path => A): A =
    val dir = os.temp.dir(prefix = "nb-exec-options-bin-")
    os.write(dir / name, "#!/bin/sh\n")
    try f(dir)
    finally os.remove.all(dir)

  private val builtin = ExecutorRegistry.DefaultId

  test("snapshot rows carry id/name/installed/version/logo/unavailableReason (built-in always installed)") {
    withTempDataRoot { _ =>
      val rows = ExecutorRegistry.snapshot(pathEnv = "", probeDirs = Nil, versionProbe = _ => None)
      val stand = rows.find(_.id == builtin).getOrElse(fail(s"missing builtin row $builtin"))
      assertEquals(stand.name, stand.displayName)
      assertEquals(stand.installed, true)
      assertEquals(stand.logo, builtin)
      assertEquals(stand.unavailableReason, None)
      assert(stand.version.exists(_.trim.nonEmpty), s"built-in version should be populated: ${stand.version}")

      val claude = rows.find(_.id == "claude-code").getOrElse(fail("missing claude-code row"))
      assertEquals(claude.installed, false)
      assertEquals(claude.unavailableReason, Some("not-installed"))
      assertEquals(claude.version, None)
      assertEquals(claude.name, "Claude Code")
      assertEquals(claude.logo, "claude-code")

      val hermes = rows.find(_.id == "hermes").getOrElse(fail("missing hermes row"))
      assertEquals(hermes.installed, false)
      assertEquals(hermes.unavailableReason, Some("adapter-pending"))
    }
  }

  test("installedSnapshot lists only locally detected executors, with probed version") {
    withTempDataRoot { _ =>
      withFakeBin("claude") { dir =>
        val rows = ExecutorRegistry.snapshot(
          pathEnv = dir.toString,
          probeDirs = Nil,
          versionProbe = p => Some(s"9.9.9 (${new java.io.File(p).getName})")
        )
        val claude = rows.find(_.id == "claude-code").getOrElse(fail("missing claude-code row"))
        assertEquals(claude.installed, true)
        assertEquals(claude.unavailableReason, None)
        assertEquals(claude.version, Some("9.9.9 (claude)"))

        val installed = ExecutorRegistry.installedSnapshot(pathEnv = dir.toString, probeDirs = Nil)
        assertEquals(installed.map(_.id), List(builtin, "claude-code"))
        assert(installed.forall(_.installed), "installedSnapshot must only contain installed rows")
        assert(installed.forall(_.unavailableReason.isEmpty))
      }
    }
  }

  test("disabled executor is reported unavailable with reason 'disabled' and excluded from installedSnapshot") {
    withTempDataRoot { tmp =>
      os.write.over(
        PathUtil.configJsonReadPath(tmp),
        """{"executor": {"disabled": ["claude-code"]}}"""
      )
      withFakeBin("claude") { dir =>
        val rows = ExecutorRegistry.snapshot(pathEnv = dir.toString, probeDirs = Nil, versionProbe = _ => None)
        val claude = rows.find(_.id == "claude-code").getOrElse(fail("missing claude-code row"))
        assertEquals(claude.installed, false)
        assertEquals(claude.unavailableReason, Some("disabled"))
        assertEquals(
          ExecutorRegistry.installedSnapshot(pathEnv = dir.toString, probeDirs = Nil).map(_.id),
          List(builtin)
        )
      }
    }
  }

  test(
    "validateSelectableId: empty ⇒ follow global; known+available accepted (canonicalized); unknown/unavailable rejected"
  ) {
    withTempDataRoot { _ =>
      assertEquals(ExecutorRegistry.validateSelectableId(None, pathEnv = "", probeDirs = Nil), Right(None))
      assertEquals(ExecutorRegistry.validateSelectableId(Some("  "), pathEnv = "", probeDirs = Nil), Right(None))
      // 内置执行器永远可选；历史别名归一为现行 id。
      assertEquals(
        ExecutorRegistry.validateSelectableId(Some(builtin), pathEnv = "", probeDirs = Nil),
        Right(Some(builtin))
      )
      assertEquals(
        ExecutorRegistry.validateSelectableId(Some("nebflow"), pathEnv = "", probeDirs = Nil),
        Right(Some(builtin))
      )

      val unknown = ExecutorRegistry.validateSelectableId(Some("no-such-cli"), pathEnv = "", probeDirs = Nil)
      assert(unknown.left.exists(_.contains("Unknown executor")), unknown.toString)

      val pending = ExecutorRegistry.validateSelectableId(Some("hermes"), pathEnv = "", probeDirs = Nil)
      assert(pending.left.exists(_.contains("adapter pending")), pending.toString)

      val missing = ExecutorRegistry.validateSelectableId(Some("claude-code"), pathEnv = "", probeDirs = Nil)
      assert(missing.left.exists(_.contains("not installed")), missing.toString)

      withFakeBin("claude") { dir =>
        assertEquals(
          ExecutorRegistry.validateSelectableId(Some("claude-code"), pathEnv = dir.toString, probeDirs = Nil),
          Right(Some("claude-code"))
        )
      }
    }
  }
