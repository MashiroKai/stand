package nebflow.shared.killgate

import java.nio.file.Files
import munit.FunSuite

/**
 * 校准集落盘（#4670 P6 / design §13「校准集」）的**行为断言**。
 *
 * 两条口径必须钉死，否则这个文件会变成「谁也不敢依赖的旁路」：
 *  - JSONL 是**逐行合法 JSON**（判官原话里有引号/换行/中文都不能把行破掉）；
 *  - 写失败**绝不抛**（校准集是调参资产，不许把生死决定搞挂）。
 */
class KillDecisionLogSpec extends FunSuite:

  private def withFile[A](body: java.nio.file.Path => A): A =
    val dir = Files.createTempDirectory("killgate-decisions")
    val file = dir.resolve("nested").resolve("decisions.jsonl")
    val prev = sys.props.get("nebflow.killgate.decisionsFile")
    sys.props.update("nebflow.killgate.decisionsFile", file.toString)
    try body(file)
    finally
      prev match
        case Some(v) => sys.props.update("nebflow.killgate.decisionsFile", v)
        case None    => sys.props.remove("nebflow.killgate.decisionsFile")

  test("a recorded sample is one JSON line with the forensic fields and survives hostile text") {
    withFile { file =>
      KillDecisionLog.record(
        "release",
        "cardId" -> "c-1",
        "clickedBy" -> "user:kill-gate-card",
        "suspectId" -> "s-1",
        "kind" -> "Delegate",
        "judgeReason" -> """判官说 "该杀"，理由是换行
第二行""".replace("\n", "\\n")
      )
      val lines = KillDecisionLog.readAll()
      assertEquals(lines.size, 1)
      // 单行 + 合法 JSON 的首末形态（parser 用 io.circe 读得动是最终判据，这里断言结构）
      assert(lines.head.startsWith("{\"ts\":\""), lines.head)
      assert(lines.head.contains("\"decision\":\"release\""), lines.head)
      assert(lines.head.contains("\"judgeReason\":\"判官说 \\\"该杀\\\"，理由是换行\\\\n第二行\""), lines.head)
      assert(lines.head.endsWith("}"), lines.head)
    }
  }

  test("a second sample appends (the calibration set is cumulative, never overwritten)") {
    withFile { file =>
      KillDecisionLog.record("approve", "cardId" -> "c-1", "suspectId" -> "s-1")
      KillDecisionLog.record("release", "cardId" -> "c-2", "suspectId" -> "s-2")
      val lines = KillDecisionLog.readAll()
      assertEquals(lines.size, 2)
      assert(lines(0).contains("\"approve\""), lines(0))
      assert(lines(1).contains("\"release\""), lines(1))
      assert(Files.size(file) > 0)
    }
  }

  test("a write failure is swallowed (a broken calibration path must never break a kill decision)") {
    val prev = sys.props.get("nebflow.killgate.decisionsFile")
    // 用一个**已存在的普通文件**当父目录：createDirectories 必然抛 FileAlreadyExistsException。
    val blocker = Files.createTempFile("killgate-blocker", ".txt")
    sys.props.update("nebflow.killgate.decisionsFile", blocker.resolve("decisions.jsonl").toString)
    try
      KillDecisionLog.record("approve", "cardId" -> "c-9")
      assertEquals(KillDecisionLog.readAll(), Nil)
    finally
      prev match
        case Some(v) => sys.props.update("nebflow.killgate.decisionsFile", v)
        case None    => sys.props.remove("nebflow.killgate.decisionsFile")
  }
end KillDecisionLogSpec
