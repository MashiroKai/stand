package nebflow.core.delegate

import munit.FunSuite
import nebflow.shared.PathUtil

class DelegateTerminalStandbySpec extends FunSuite:

  private val tempRoot: os.Path = os.pwd / "target" / "test-dt-standby"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  nebflow.ForceRemove.removeAll(tempRoot)
  os.makeDir.all(tempRoot)

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    nebflow.ForceRemove.removeAll(tempRoot / "delegates")

  private def seedRecord(id: String): Unit =
    DelegateRegistry.put(
      DelegateRegistry.Record(
        id = id,
        executor = "nebflow",
        cwd = tempRoot.toString,
        project = None,
        taskId = Some("94"),
        parentSessionId = "nebula-root",
        title = "seeded",
        createdAt = 1L
      )
    )

  test("parkStandby persists structured wait fields and clearStandby removes them") {
    val id = "delegate-sb-fields"
    seedRecord(id)
    DelegateRegistry.updateReport(id, "standby", "等 Mail", "")
    assert(DelegateRegistry.parkStandby(id, Some("  root approval  "), Some(1_700_000_000_000L)).isRight)
    val parked = DelegateRegistry.find(id)
    assertEquals(parked.flatMap(_.waitFor), Some("root approval"))
    assertEquals(parked.flatMap(_.waitUntil), Some(1_700_000_000_000L))
    assert(parked.flatMap(_.standbySince).isDefined)
    assertEquals(DelegateRegistry.clearStandby(id), Right(()))
    val cleared = DelegateRegistry.find(id)
    assertEquals(cleared.flatMap(_.standbySince), None)
    assertEquals(cleared.flatMap(_.reportStatus), None)
    assertEquals(cleared.flatMap(_.reportDetail), None)
    assertEquals(cleared.flatMap(_.waitFor), None)
    assertEquals(cleared.flatMap(_.waitUntil), None)
  }

  test("a fresh non-standby report clears standby and structured wait fields") {
    val id = "delegate-sb-supersede"
    seedRecord(id)
    DelegateRegistry.updateReport(id, "standby", "等 Mail", "")
    assert(DelegateRegistry.parkStandby(id, Some("approval"), Some(123L)).isRight)
    DelegateRegistry.updateReport(id, "finish", "干完了", "")
    val rec = DelegateRegistry.find(id)
    assertEquals(rec.flatMap(_.standbySince), None)
    assertEquals(rec.flatMap(_.waitFor), None)
    assertEquals(rec.flatMap(_.waitUntil), None)
    assertEquals(rec.flatMap(_.reportStatus), Some("finish"))
  }

end DelegateTerminalStandbySpec
