package nebflow.core.project

import munit.CatsEffectSuite

import java.nio.file.Files

/** 交付配置面板可选源（交付配置选择令 2026-12-15 · 批二）：分支名单 + 门禁候选提取规则。 */
class DeliveryConfigHintsSpec extends CatsEffectSuite:

  /** Windows 上 git 对象为只读，删目录前先清只读位（清理失败不影响断言）。 */
  private def rmTree(p: os.Path): Unit =
    try
      if java.nio.file.Files.exists(p.toNIO) then
        import scala.jdk.CollectionConverters.*
        val stream = java.nio.file.Files.walk(p.toNIO)
        try
          stream.iterator().asScala.toList.sortBy(_.toString.length).reverse.foreach { f =>
            try f.toFile.setWritable(true) catch case _: Throwable => ()
            try java.nio.file.Files.deleteIfExists(f) catch case _: Throwable => ()
          }
        finally stream.close()
    catch case _: Throwable => ()

  private def initGitRepo(dir: os.Path): Unit =
    os.makeDir.all(dir)
    os.proc("git", "init").call(cwd = dir)
    os.proc("git", "config", "user.email", "test@example.com").call(cwd = dir)
    os.proc("git", "config", "user.name", "Test").call(cwd = dir)
    os.write.over(dir / "README.md", "hello\n")
    os.proc("git", "add", "README.md").call(cwd = dir)
    os.proc("git", "commit", "-m", "init").call(cwd = dir)

  test("branchNames：列出全部本地分支；非 git 目录 fail-soft 为空") {
    val repo = os.Path(Files.createTempDirectory("nb-hints-branches"))
    try
      initGitRepo(repo)
      os.proc("git", "branch", "feat/base").call(cwd = repo)
      os.proc("git", "branch", "release-1").call(cwd = repo)
      val names = DeliveryConfigHints.branchNames(repo.toNIO)
      assert(names.contains("feat/base"), names.toString)
      assert(names.contains("release-1"), names.toString)
      assert(names.length >= 3, names.toString)
      val plain = os.Path(Files.createTempDirectory("nb-hints-plain"))
      try assertEquals(DeliveryConfigHints.branchNames(plain.toNIO), Nil)
      finally rmTree(plain)
    finally rmTree(repo)
  }

  test("gateCandidates：按来源提取 package.json / Makefile / run-checks.mjs / AGENTS.md / README.md") {
    val ws = os.Path(Files.createTempDirectory("nb-hints-gates"))
    try
      os.write.over(
        ws / "package.json",
        """{"scripts":{"check":"node scripts/run-checks.mjs","_internal":"echo hidden","lint":"eslint ."}}"""
      )
      os.write.over(
        ws / "Makefile",
        "check:\n\techo ok\n.PHONY: check\nVAR := 1\nbuild test: \n\techo both\n"
      )
      os.makeDir.all(ws / "scripts")
      os.write.over(
        ws / "scripts" / "run-checks.mjs",
        """const CHECKS = [
          |  nodeCheck('js-types', 'check-js-types'),
          |  { name: 'select-standard', argv: [process.execPath, 'scripts/check-selector-standard.mjs', '--strict'] },
          |  { name: 'python-gate', argv: [PYTHON, 'scripts/check.py', 'a b'] },
          |  { name: 'dynamic', argv: [process.execPath, 'scripts/' + name + '.mjs'] },
          |];
          |""".stripMargin
      )
      os.write.over(
        ws / "AGENTS.md",
        "跑 `npm run check` 和 `make lint`；还有 `ls -la` 与 `node scripts/build.mjs`。\n```\nsbt test\n```\n"
      )
      os.write.over(ws / "README.md", "Gate: `npm test -- --watch=false`\n")

      val cands = DeliveryConfigHints.gateCandidates(ws.toNIO)
      def has(source: String, label: String, command: String): Boolean =
        cands.exists(c => c.source == source && c.label == label && c.command == command)

      assert(has("package.json", "check", "npm run check"), cands.toString)
      assert(has("package.json", "lint", "npm run lint"), cands.toString)
      assert(!cands.exists(_.label == "_internal"), cands.toString)
      assert(has("Makefile", "check", "make check"), cands.toString)
      assert(has("Makefile", "test", "make test"), cands.toString)
      assert(has("Makefile", "build", "make build"), cands.toString)
      assert(!cands.exists(_.label == "VAR"), cands.toString)
      assert(has("run-checks.mjs", "js-types", "node scripts/check-js-types.mjs"), cands.toString)
      assert(has("run-checks.mjs", "select-standard", "node scripts/check-selector-standard.mjs --strict"), cands.toString)
      assert(has("run-checks.mjs", "python-gate", "python3 scripts/check.py 'a b'"), cands.toString)
      assert(!cands.exists(_.label == "dynamic"), cands.toString)
      assert(has("AGENTS.md", "npm run check", "npm run check"), cands.toString)
      assert(has("AGENTS.md", "make lint", "make lint"), cands.toString)
      assert(has("AGENTS.md", "sbt test", "sbt test"), cands.toString)
      assert(!cands.exists(_.command == "ls -la"), cands.toString)
      assert(!cands.exists(_.command == "node scripts/build.mjs"), cands.toString)
      assert(has("README.md", "npm test -- --watch=false", "npm test -- --watch=false"), cands.toString)
    finally rmTree(ws)
  }

  test("缺失/坏格式文件 fail-soft：空目录与坏 package.json 都返回空候选") {
    val empty = os.Path(Files.createTempDirectory("nb-hints-empty"))
    try assertEquals(DeliveryConfigHints.gateCandidates(empty.toNIO), Nil)
    finally rmTree(empty)
    val broken = os.Path(Files.createTempDirectory("nb-hints-broken"))
    try
      os.write.over(broken / "package.json", "{ not json")
      os.write.over(broken / "Makefile", "  not-a-target\n")
      assertEquals(DeliveryConfigHints.gateCandidates(broken.toNIO), Nil)
    finally rmTree(broken)
  }

  test("非本机项目：branchNamesFor / gateCandidatesFor 都为空（不读对端工作区）") {
    val repo = os.Path(Files.createTempDirectory("nb-hints-remote"))
    try
      initGitRepo(repo)
      os.proc("git", "branch", "feat/base").call(cwd = repo)
      os.write.over(repo / "package.json", """{"scripts":{"check":"node scripts/run-checks.mjs"}}""")
      val remote = ProjectDef(
        name = "remote-proj",
        workspace = repo.toString,
        agentFile = "",
        createdAt = 1L,
        device = Some("other-device-abc")
      )
      assertEquals(DeliveryConfigHints.branchNamesFor(remote, repo.toNIO), Nil)
      assertEquals(DeliveryConfigHints.gateCandidatesFor(remote, repo.toNIO), Nil)
      val local = remote.copy(device = Some("self"))
      assert(DeliveryConfigHints.branchNamesFor(local, repo.toNIO).contains("feat/base"))
      assert(DeliveryConfigHints.gateCandidatesFor(local, repo.toNIO).nonEmpty)
    finally rmTree(repo)
  }
