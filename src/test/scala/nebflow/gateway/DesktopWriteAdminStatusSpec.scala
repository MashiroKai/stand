package nebflow.gateway

import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.desktop.DesktopWriteGate

/*
 * cu-stage2（2026-12-02）· 写类管理面状态载荷（急停钮/解锁/会话计数面板的数据契约）。
 *
 * 只测 statusJson 纯函数（路由臂是薄接线：withAuth + JSON 解码 + 委托 KillSwitch/
 * DesktopWriteBreaker——状态转移判定已在 DesktopWriteGateSpec 钉死）。
 * 钉死：
 *  1. 键集契约：enabled/killAll/stoppedSessions/sessions 四键恒在；cu-bu-gaps-20261213
 *     起同屏给出可配上限三键（sessionLimit / Default / Min / Max）与生效上限读数
 *     —— 面板要能自己校验输入，不靠服务端 400 猜。
 *  2. sessions 行：session/approved/limit/consecFail/consecFailLimit/pausedForSec/stopped，
 *     其中 limit 是**当前生效上限**（随配置变，不再是常量）。
 *  3. 急停态读数：killAll/stopped 随 KillSwitch 状态翻转；测试零跨测残留（beforeEach 复位）。
 */
class DesktopWriteAdminStatusSpec extends FunSuite:

  override def beforeEach(context: munit.BeforeEach): Unit =
    DesktopWriteGate.DesktopWriteBreaker.reset()
    DesktopWriteGate.DesktopWriteBreaker.clockMillis = () => System.currentTimeMillis()
    DesktopWriteGate.KillSwitch.reset()
    DesktopWriteGate.AllowAll.reset()
    DesktopWriteGate.sessionLimitOverride = None

  test("statusJson：空态——核心键恒在，sessions 空，killAll=false，allowAll=false") {
    val j = DesktopWriteAdminRoutes.statusJson(enabled = false)
    assert(j.hcursor.downField("enabled").as[Boolean].toOption.contains(false))
    assert(j.hcursor.downField("killAll").as[Boolean].toOption.contains(false))
    assert(j.hcursor.downField("allowAll").as[Boolean].toOption.contains(false))
    assert(j.hcursor.downField("allowedSessions").as[List[String]].toOption.contains(Nil))
    assert(j.hcursor.downField("stoppedSessions").as[List[String]].toOption.contains(Nil))
    assert(j.hcursor.downField("sessions").as[List[io.circe.Json]].toOption.contains(Nil))
  }

  test("statusJson：可配上限读数（生效值 + 缺省/区间）—— 面板输入校验的数据源") {
    val j = DesktopWriteAdminRoutes.statusJson(enabled = true, sessionLimit = 7)
    assertEquals(j.hcursor.downField("sessionLimit").as[Int].toOption, Some(7))
    assertEquals(
      j.hcursor.downField("sessionLimitDefault").as[Int].toOption,
      Some(DesktopWriteGate.DefaultSessionLimit)
    )
    assertEquals(j.hcursor.downField("sessionLimitMin").as[Int].toOption, Some(DesktopWriteGate.SessionLimitMin))
    assertEquals(j.hcursor.downField("sessionLimitMax").as[Int].toOption, Some(DesktopWriteGate.SessionLimitMax))
    // 确认卡时限按实现值如实给出（设计稿 120s 与实现 300s 的口径差在面板上明示，不在代码里偷改）。
    assertEquals(
      j.hcursor.downField("cardTimeoutSec").as[Long].toOption,
      Some(DesktopWriteGate.ConfirmTimeoutMs / 1000L)
    )
  }

  test("statusJson：会话行字段齐备（approved/limit/consecFail/pausedForSec/stopped/allowAll）＋急停/放行态读数") {
    DesktopWriteGate.DesktopWriteBreaker.recordApproved("s-1")
    DesktopWriteGate.DesktopWriteBreaker.recordApproved("s-1")
    DesktopWriteGate.DesktopWriteBreaker.recordExecuted("s-1", ok = false)
    DesktopWriteGate.KillSwitch.stopSession("s-1")
    DesktopWriteGate.KillSwitch.stopAll()
    DesktopWriteGate.AllowAll.enableSession("s-1")
    DesktopWriteGate.AllowAll.enableAll()
    val j = DesktopWriteAdminRoutes.statusJson(enabled = true, sessionLimit = 5)
    assert(j.hcursor.downField("enabled").as[Boolean].toOption.contains(true))
    assert(j.hcursor.downField("killAll").as[Boolean].toOption.contains(true))
    assert(j.hcursor.downField("allowAll").as[Boolean].toOption.contains(true))
    assertEquals(j.hcursor.downField("stoppedSessions").as[List[String]].toOption, Some(List("s-1")))
    assertEquals(j.hcursor.downField("allowedSessions").as[List[String]].toOption, Some(List("s-1")))
    val rows = j.hcursor.downField("sessions").as[List[io.circe.Json]].toOption.getOrElse(Nil)
    assertEquals(rows.length, 1)
    val row = rows.head
    assertEquals(row.hcursor.downField("session").as[String].toOption, Some("s-1"))
    assertEquals(row.hcursor.downField("approved").as[Int].toOption, Some(2))
    assertEquals(row.hcursor.downField("limit").as[Int].toOption, Some(5))
    assertEquals(row.hcursor.downField("consecFail").as[Int].toOption, Some(1))
    assertEquals(
      row.hcursor.downField("consecFailLimit").as[Int].toOption,
      Some(DesktopWriteGate.ConsecutiveFailureLimit)
    )
    assertEquals(row.hcursor.downField("pausedForSec").as[Long].toOption, Some(0L))
    assertEquals(row.hcursor.downField("stopped").as[Boolean].toOption, Some(true))
    assertEquals(row.hcursor.downField("allowAll").as[Boolean].toOption, Some(true))
  }

  test("parseSettings：定向写只收 enabled/sessionLimit 两键的严格形态") {
    assertEquals(
      DesktopWriteAdminRoutes.parseSettings(
        io.circe.parser.parse("""{"enabled":true,"sessionLimit":7}""").toOption.get
      ),
      Right((Some(true), Some(7)))
    )
    // 单键更新（另一个键不动）是合法输入。
    assertEquals(
      DesktopWriteAdminRoutes.parseSettings(io.circe.parser.parse("""{"enabled":false}""").toOption.get),
      Right((Some(false), None))
    )
    assertEquals(
      DesktopWriteAdminRoutes.parseSettings(io.circe.parser.parse("""{"sessionLimit":1}""").toOption.get),
      Right((None, Some(1)))
    )
  }

  test("parseSettings：空意图书 400（不落盘）；越界与类型不符一律拒收，不静默钳位") {
    val empty = DesktopWriteAdminRoutes.parseSettings(io.circe.Json.obj())
    assert(empty.isLeft, s"空对象必须拒收：$empty")
    val unknownOnly =
      DesktopWriteAdminRoutes.parseSettings(io.circe.parser.parse("""{"bogus":1}""").toOption.get)
    assert(unknownOnly.isLeft, s"只给未知键等同空意图：$unknownOnly")
    for bad <- List("""{"sessionLimit":0}""", """{"sessionLimit":51}""", """{"sessionLimit":-3}""") do
      val r = DesktopWriteAdminRoutes.parseSettings(io.circe.parser.parse(bad).toOption.get)
      assert(r.isLeft, s"越界必须拒收：$bad → $r")
      assert(r.left.exists(_.contains("1..50")), s"错误文案要给区间：$bad → $r")
    // 字符串数字是类型不符（写入口不跟着 circe 的宽松解码走）。
    val quoted = DesktopWriteAdminRoutes.parseSettings(io.circe.parser.parse("""{"sessionLimit":"5"}""").toOption.get)
    assert(quoted.isLeft, s"字符串数字必须拒收：$quoted")
    val quotedBool =
      DesktopWriteAdminRoutes.parseSettings(io.circe.parser.parse("""{"enabled":"true"}""").toOption.get)
    assert(quotedBool.isLeft, s"字符串布尔必须拒收：$quotedBool")
  }

end DesktopWriteAdminStatusSpec
