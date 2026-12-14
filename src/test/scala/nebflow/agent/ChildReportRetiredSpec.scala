package nebflow.agent

import munit.FunSuite

/**
 * 删除钉（retire-report-block PR A，A10）：子会话中间进度通道整条退役
 * （作者裁定 2026-12-14 21:24 ④「直接砍掉」）。
 *
 * 旧断言（`ChildReportSpec` / `ChildReportRoutingSpec` / `ChildReportRecoveryProtocolSpec` /
 * `ChildReportWriteAheadSpec` / `ChildProgressNoWakeSpec`，五份共 30+ 条）钉的是**已删除
 * 物的行为**——留着就是把尸体写成「在册」。本 spec 把这条不变式翻过来：五个符号在
 * 生产面**零引用**（含动态拼装的名字串），文件真的不在了，父会话侧的过程件分流入口
 * （`isProgressNotice` / `splitProgressNotices`）也不再存在。
 *
 * 任一命中 ⇒ 红：「有人把通道偷偷装回去了」。
 */
class ChildReportRetiredSpec extends FunSuite:

  private val root = os.pwd
  private val mainScala = root / "src" / "main" / "scala"
  private val testScala = root / "src" / "test" / "scala"

  private def scalaSourcesUnder(dir: os.Path): List[os.Path] =
    if !os.exists(dir) then Nil
    else os.walk(dir).filter(p => os.isFile(p) && p.ext == "scala").toList

  /** 生产 + 测试源码全文（删除钉自己要提这些名字，故本文件排除）。 */
  private lazy val corpus: List[(String, String)] =
    (scalaSourcesUnder(mainScala) ++ scalaSourcesUnder(testScala))
      .filterNot(_.last == "ChildReportRetiredSpec.scala")
      .map(p => (p.toString, os.read(p)))

  private val retiredSymbols = List(
    "ChildReportJournal",
    "ChildReport",
    "routeChildProgress",
    "parkChildReport",
    "isProgressNotice",
    "splitProgressNotices"
  )

  test("五个已删除符号在生产与测试源码里零引用（精确引用计数 = 0）") {
    retiredSymbols.foreach { sym =>
      val hits = corpus.filter((_, body) => body.contains(sym)).map(_._1)
      assertEquals(hits, Nil, s"$sym must have zero references; found in: ${hits.mkString(", ")}")
    }
  }

  test("动态拼装反查：'child-report' 事件源 / journal 目录名不再有生产写入面") {
    // 事件源字符串与数据根目录名（两处都是运行期拼出来的，静态符号搜不到）。
    val producers = corpus.collect {
      case (path, body) if body.contains("\"child-report\"") || body.contains("child-report-journal") => path
    }
    assertEquals(producers, Nil, s"no producer may name the retired channel; found in: ${producers.mkString(", ")}")
  }

  test("两个源文件已删除（在册即复活）") {
    assertEquals(os.exists(mainScala / "nebflow" / "agent" / "ChildReport.scala"), false)
    assertEquals(os.exists(mainScala / "nebflow" / "agent" / "ChildReportJournal.scala"), false)
    List(
      "ChildReportSpec.scala",
      "ChildReportRoutingSpec.scala",
      "ChildReportRecoveryProtocolSpec.scala",
      "ChildReportWriteAheadSpec.scala",
      "ChildProgressNoWakeSpec.scala"
    ).foreach { name =>
      assertEquals(os.exists(testScala / "nebflow" / "agent" / name), false, s"$name must stay deleted")
    }
  }

  test("state 槽位退役：ExecutionContext 不再有 childReportSlot") {
    val stateFile = os.read(mainScala / "nebflow" / "actor" / "AgentState.scala")
    assert(!stateFile.contains("childReportSlot"), "the per-turn slot field must be gone")
  }

  test("父会话侧的分流入口退役：过程件与唤醒件的二选一不再存在（每一件都是真事件）") {
    val drains = os.read(mainScala / "nebflow" / "agent" / "TurnBoundaryDrains.scala")
    assert(!drains.contains("progress"), s"no progress-notice judgement may survive: $drains".take(200))
    val mailbox = os.read(mainScala / "nebflow" / "agent" / "MailboxDrain.scala")
    assert(!mailbox.contains("Absorbed"), "the absorb state must be gone with its producer")
    assert(!mailbox.contains("mailbox-progress-absorbed"), "no absorb log line may survive")
  }
end ChildReportRetiredSpec
