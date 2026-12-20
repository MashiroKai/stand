package nebflow.core.project

import munit.FunSuite

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.Comparator

/** 约定名门禁推导（台账 #5608 定稿 §3.2）：四来源 + 行级规则 → 三档候选；缺档如实缺。 */
class DeriveGateCandidatesSpec extends FunSuite:

  private def deleteRecursive(p: Path): Unit =
    if Files.exists(p) then
      val stream = Files.walk(p)
      try
        stream.sorted(Comparator.reverseOrder()).forEach { path =>
          scala.util.Try { path.toFile.setWritable(true); Files.deleteIfExists(path) }
          ()
        }
      finally stream.close()

  private def withRepo(f: Path => Unit): Unit =
    val dir = Files.createTempDirectory("derive-gate-spec-")
    try f(dir)
    finally deleteRecursive(dir)

  private def write(root: Path, rel: String, content: String): Unit =
    val p = root.resolve(rel)
    Files.createDirectories(p.getParent)
    Files.writeString(p, content, StandardCharsets.UTF_8)

  test("package.json scripts：lint/test/build 三档约定名全推出"):
    withRepo { root =>
      write(root, "package.json", """{"scripts":{"build":"node build.mjs","lint:tools":"eslint .","test:scripts":"node --test scripts/tests/*.test.mjs"}}""")
      val c = DeriveGateCandidates.deriveCandidates(root)
      assertEquals(c("fast").command, Some("npm run lint:tools"))
      assertEquals(c("standard").command, Some("npm run test:scripts"))
      assertEquals(c("full").command, Some("npm run build"))
    }

  test("CONTRIBUTING 声明：sbt test 注明 full suite 归全量门，普通 test 声明归标准门"):
    withRepo { root =>
      write(root, "CONTRIBUTING.md", "### Testing\n\n```bash\nsbt test                                  # full suite: ~2000+ cases, expect roughly 35-40 minutes\nnpm run test:scripts                      # fast inner loop\n```\n")
      val c = DeriveGateCandidates.deriveCandidates(root)
      assertEquals(c("full").command, Some("sbt test"))
      // package.json 缺席时标准门从 markdown 声明补位
      assertEquals(c("standard").command, Some("npm run test:scripts"))
    }

  test("Makefile 目标：lint → 快速门；test → 标准门"):
    withRepo { root =>
      write(root, "Makefile", "lint:\n\teslint .\n\ntest:\n\tnode --test\n\nbuild:\n\tnode build.mjs\n")
      val c = DeriveGateCandidates.deriveCandidates(root)
      assertEquals(c("fast").command, Some("make lint"))
      assertEquals(c("standard").command, Some("make test"))
      assertEquals(c("full").command, Some("make build"))
    }

  test("空仓 + build.sbt：全量门回落 sbt test；快速/标准如实缺档"):
    withRepo { root =>
      write(root, "build.sbt", "scalaVersion := \"3.3.3\"\n")
      val c = DeriveGateCandidates.deriveCandidates(root)
      assertEquals(c("fast").command, None)
      assertEquals(c("standard").command, None)
      assertEquals(c("full").command, Some("sbt test"))
      assert(!c("fast").present)
    }

  test("CI workflows run 行的测试命令 → 全量门候选优先"):
    withRepo { root =>
      write(root, ".github/workflows/ci.yml", "jobs:\n  gate:\n    steps:\n      - run: sbt test\n")
      val c = DeriveGateCandidates.deriveCandidates(root)
      assertEquals(c("full").command, Some("sbt test"))
    }

  test("缺文件 / 坏 JSON 一律 fail-soft（空仓全缺档，不抛错）"):
    withRepo { root =>
      write(root, "package.json", "{not json")
      val c = DeriveGateCandidates.deriveCandidates(root)
      assertEquals(c("fast").command, None)
      assertEquals(c("standard").command, None)
      assertEquals(c("full").command, None)
    }

  test("deriveTierCommand：按档取命令；缺档 None"):
    withRepo { root =>
      write(root, "package.json", """{"scripts":{"lint:tools":"eslint ."}}""")
      assertEquals(DeriveGateCandidates.deriveTierCommand(root, GateTiering.Tier.Fast), Some("npm run lint:tools"))
      assertEquals(DeriveGateCandidates.deriveTierCommand(root, GateTiering.Tier.Standard), None)
    }
end DeriveGateCandidatesSpec
