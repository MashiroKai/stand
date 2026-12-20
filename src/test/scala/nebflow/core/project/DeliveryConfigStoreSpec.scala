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

  test("write: protectedTargets 写入已有字段（trim + 去重保序），不带时保持原值"):
    withRepo("protected") { dir =>
      val c = writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(
          integrationLine = Some("feat/base"),
          protectedTargets = Some(List("  main  ", "release*", "main", "hotfix-*"))
        )
      )
      assertEquals(c.protectedTargets, List("main", "release*", "hotfix-*"))
      val json = readPolicy(dir)
      assert(json.contains("\"protectedTargets\""), json)
      assert(!json.contains("protectedPush"), s"no new structure added: $json")
      // 老调用方不带 protectedTargets：保持原值不动（版本照常 +1）
      val kept = writeOk(dir, 2, DeliveryConfigStore.WritePatch(acceptCheck = Some(Some("make check"))))
      assertEquals(kept.protectedTargets, List("main", "release*", "hotfix-*"))
      assertEquals(kept.version, 3)
      // 显式空数组 = 清空保护目标
      val cleared = writeOk(dir, 3, DeliveryConfigStore.WritePatch(protectedTargets = Some(Nil)))
      assertEquals(cleared.protectedTargets, Nil)
      assertEquals(readOk(dir).protectedTargets, Nil)
    }

  test("write: protectedTargets 非法项整笔拒绝（空白 / 超长），不静默丢弃、不落盘"):
    withRepo("protected-invalid") { dir =>
      writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(
          integrationLine = Some("feat/base"),
          protectedTargets = Some(List("main", "release*"))
        )
      )
      val before = readPolicy(dir)
      val emptyReason = writeRejected(
        dir, 2,
        DeliveryConfigStore.WritePatch(protectedTargets = Some(List("main", "   ")))
      )
      assert(emptyReason.contains("第 2 项"), emptyReason)
      assert(emptyReason.contains("为空"), emptyReason)
      val longReason = writeRejected(
        dir, 2,
        DeliveryConfigStore.WritePatch(protectedTargets = Some(List("x" * 121)))
      )
      assert(longReason.contains("太长"), longReason)
      assertEquals(readOk(dir).version, 2, "rejected writes must not bump version")
      assertEquals(readPolicy(dir), before, "rejected writes must not touch the file")
    }

  test("write: protectedTargets 只接受精确分支名或单个 * 结尾前缀（hotfix/* 等写法整笔拒绝）"):
    withRepo("protected-pattern") { dir =>
      val ok = writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(
          integrationLine = Some("feat/base"),
          protectedTargets = Some(List("release*", "hotfix-*", "feat/base", "main"))
        )
      )
      assertEquals(ok.protectedTargets, List("release*", "hotfix-*", "feat/base", "main"))
      val before = readPolicy(dir)
      val v = readOk(dir).version
      for bad <- List("hotfix/*", "feat/*", "*", "release**", "a*b") do
        val reason = writeRejected(
          dir, v,
          DeliveryConfigStore.WritePatch(protectedTargets = Some(List("main", bad)))
        )
        assert(reason.contains("写法不支持"), s"$bad => $reason")
        assert(reason.contains("精确分支名"), reason)
        assert(reason.contains("单个 * 结尾"), reason)
      assertEquals(readOk(dir).version, v, "rejected patterns must not bump version")
      assertEquals(readPolicy(dir), before, "rejected patterns must not touch the file")
    }

  // ── 台账 #5608（2026-12-20）：gateSource 三态 / 档位三元组 / 耗时写回 ──

  test("read: 老配置缺 gateSource/gateBudgetMs/gateDurationMs 字段不报错（缺省 manual / 15 分钟）"):
    withRepo("legacy-fields") { dir =>
      writeOk(dir, 1, DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base")))
      val c = readOk(dir)
      assertEquals(c.gateSource, "manual")
      assertEquals(c.gateBudgetMs, 15L * 60L * 1000L)
      assertEquals(c.gateDurationMs, None)
    }

  test("write: gateSource 三态可写；域外值人话拒绝"):
    withRepo("gate-source") { dir =>
      writeOk(dir, 1, DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base")))
      for s <- List("manual", "derived-verified", "derived-unverified") do
        val c = writeOk(dir, readOk(dir).version, DeliveryConfigStore.WritePatch(gateSource = Some(s)))
        assertEquals(c.gateSource, s)
      val before = readPolicy(dir)
      val reason = writeRejected(dir, readOk(dir).version, DeliveryConfigStore.WritePatch(gateSource = Some("derived-guessed")))
      assert(reason.contains("derived-verified"), reason)
      assertEquals(readPolicy(dir), before, "rejected gateSource must not touch the file")
    }

  test("write: gateTier 只接受 auto/fast/standard/full；gateBudgetMs 非负（0 = 不限）"):
    withRepo("gate-tier-values") { dir =>
      writeOk(dir, 1, DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base")))
      for t <- List("auto", "fast", "standard", "full") do
        val c = writeOk(dir, readOk(dir).version, DeliveryConfigStore.WritePatch(gateTier = Some(t)))
        assertEquals(c.gateTier, t)
      val badTier = writeRejected(dir, readOk(dir).version, DeliveryConfigStore.WritePatch(gateTier = Some("gigantic")))
      assert(badTier.contains("固定档"), badTier)
      val ok0 = writeOk(dir, readOk(dir).version, DeliveryConfigStore.WritePatch(gateBudgetMs = Some(0L)))
      assertEquals(ok0.gateBudgetMs, 0L)
      val badBudget = writeRejected(dir, readOk(dir).version, DeliveryConfigStore.WritePatch(gateBudgetMs = Some(-1L)))
      assert(badBudget.contains("负数"), badBudget)
      // 老值 two-tier-format-affected-tests 不经写路径触碰就原样保留（写校验只管显式写入）
      val file = DeliveryConfigStore.primaryRoot(wsPath(dir)).resolve(".nebflow/branch-policy.json")
      Files.writeString(file, Files.readString(file).replaceAll("\\}\\s*$", ",\"gateTier\": \"two-tier-format-affected-tests\"}\n"))
      assertEquals(readOk(dir).gateTier, "two-tier-format-affected-tests", "legacy gateTier values read back untouched")
    }

  test("write: derived-verified 登记档可切 B（手填 acceptCheck 之外的等价门禁登记）"):
    withRepo("derived-b") { dir =>
      writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(integrationLine = Some("feat/base"), developmentLine = Some("feat/base"))
      )
      // 无 acceptCheck、无登记档 ⇒ 仍拒绝
      val reason = writeRejected(dir, 2, DeliveryConfigStore.WritePatch(mode = Some("B")))
      assert(reason.contains("门禁"), reason)
      // derived-verified + 具体档位 ⇒ 放行
      val b = writeOk(
        dir, 2,
        DeliveryConfigStore.WritePatch(mode = Some("B"), gateTier = Some("fast"), gateSource = Some("derived-verified"))
      )
      assertEquals(b.mode, "B")
      assertEquals(b.gateTier, "fast")
      assertEquals(b.gateSource, "derived-verified")
      // derived-unverified 不算登记 ⇒ 清空 acceptCheck 后切不回（已是 B 则 humanReason 不再拦——验证 unverified 单独写入不报错即可）
      val unv = writeOk(dir, 3, DeliveryConfigStore.WritePatch(gateSource = Some("derived-unverified")))
      assertEquals(unv.gateSource, "derived-unverified")
    }

  test("recordGateDuration: 原位写回 gateDurationMs[<tier>]，不 bump version，其他字段保全"):
    withRepo("record-duration") { dir =>
      writeOk(
        dir, 1,
        DeliveryConfigStore.WritePatch(
          integrationLine = Some("feat/base"),
          gateTier = Some("fast"),
          gateSource = Some("derived-verified")
        )
      )
      val vBefore = readOk(dir).version
      DeliveryConfigStore.recordGateDuration(wsPath(dir), "fast", 331000L)
      val c = readOk(dir)
      assertEquals(c.version, vBefore, "duration write-back must not bump version")
      assertEquals(c.gateDurationMs, Some(Map("fast" -> 331000L)))
      assertEquals(c.gateSource, "derived-verified", "other fields preserved")
      // 第二档写回合流进同一对象；非法档位 / 非正值 = 忽略
      DeliveryConfigStore.recordGateDuration(wsPath(dir), "standard", 2802000L)
      DeliveryConfigStore.recordGateDuration(wsPath(dir), "gigantic", 5L)
      DeliveryConfigStore.recordGateDuration(wsPath(dir), "full", 0L)
      val c2 = readOk(dir)
      assertEquals(c2.gateDurationMs, Some(Map("fast" -> 331000L, "standard" -> 2802000L)))
    }
