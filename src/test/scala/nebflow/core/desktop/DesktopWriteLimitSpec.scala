package nebflow.core.desktop

import cats.effect.unsafe.implicits.global
import munit.FunSuite

/**
 * cu-bu-gaps-20261213（作者 2026-12-13 拍板 P2 方案 A）：每会话写类上限**可配**。
 *
 * 钉死三条：
 *   ① 缺省 = 3（`DefaultSessionLimit`）：缺文件 / 缺键 / 类型不符 / 解析失败一律回落缺省
 *      （fail-closed，不因配置写坏而放宽）；
 *   ② 越界钳位 1–50（`clampSessionLimit`）：0 与负数按 1，超大值按 50——上限这条安全语义
 *      永远存在，不存在「无上限」档；
 *   ③ 封闸读的是**当前生效值**：同一个会话，limit=3 时第 4 次被拒，limit=5 时放行，
 *      报错文案带的是生效值本身（面板与回执不会各说一个数）。
 */
class DesktopWriteLimitSpec extends FunSuite:

  private def cfg(section: String): Option[String] =
    Some(s"""{"desktop":{"write":{$section}}}""")

  override def beforeEach(context: munit.BeforeEach): Unit =
    DesktopWriteGate.DesktopWriteBreaker.reset()
    DesktopWriteGate.DesktopWriteBreaker.clockMillis = () => System.currentTimeMillis()
    DesktopWriteGate.sessionLimitOverride = None

  test("缺省与非法输入：缺文件/缺键/类型不符/坏 JSON 一律回落缺省 3（fail-closed）") {
    assertEquals(DesktopWriteGate.DefaultSessionLimit, 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(None), 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(Some("{}")), 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(Some("""{"desktop":{}}""")), 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(Some("""{"desktop":{"write":{}}}""")), 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":\"5\"")), 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":null")), 3)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(Some("not json")), 3)
  }

  test("合法值直读；越界钳位到 1–50（上限语义不因配置写坏而消失）") {
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":7")), 7)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":1")), 1)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":50")), 50)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":0")), 1)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":-9")), 1)
    assertEquals(DesktopWriteGate.sessionLimitFromConfigText(cfg("\"sessionLimit\":999999")), 50)
    assertEquals(DesktopWriteGate.clampSessionLimit(0), 1)
    assertEquals(DesktopWriteGate.clampSessionLimit(51), 50)
    assertEquals(DesktopWriteGate.clampSessionLimit(3), 3)
  }

  test("封闸读当前生效上限：3 次上限时第 4 次被拒，5 次上限时放行；文案带生效值") {
    val sid = "cu-limit-s1"
    (1 to 3).foreach(_ => DesktopWriteGate.DesktopWriteBreaker.recordApproved(sid))
    assertEquals(
      DesktopWriteGate.DesktopWriteBreaker.blockedCode(sid, 3),
      Some(DesktopWriteGate.CodeBreakerLimit)
    )
    assertEquals(DesktopWriteGate.DesktopWriteBreaker.blockedCode(sid, 5), None)
    // 缺省参 = 缺省上限（既有单参调用语义不变）。
    assertEquals(
      DesktopWriteGate.DesktopWriteBreaker.blockedCode(sid),
      Some(DesktopWriteGate.CodeBreakerLimit)
    )

    DesktopWriteGate.sessionLimitOverride = Some(5)
    assertEquals(DesktopWriteGate.sessionLimit.unsafeRunSync(), 5)
    // 越界装配点同样钳位（测试不得绕过安全边界）。
    DesktopWriteGate.sessionLimitOverride = Some(999)
    assertEquals(DesktopWriteGate.sessionLimit.unsafeRunSync(), 50)
  }

  test("上限下调到已执行次数以下 ⇒ 立刻停手（面板提示的语义基础）") {
    val sid = "cu-limit-s2"
    (1 to 4).foreach(_ => DesktopWriteGate.DesktopWriteBreaker.recordApproved(sid))
    assertEquals(DesktopWriteGate.DesktopWriteBreaker.blockedCode(sid, 5), None)
    assertEquals(
      DesktopWriteGate.DesktopWriteBreaker.blockedCode(sid, 4),
      Some(DesktopWriteGate.CodeBreakerLimit)
    )
    assertEquals(
      DesktopWriteGate.DesktopWriteBreaker.blockedCode(sid, 3),
      Some(DesktopWriteGate.CodeBreakerLimit)
    )
  }

  test("卡面派生使用传入的生效上限（不写死缺省值）") {
    val sid = "cu-limit-card"
    DesktopWriteGate.DesktopWriteBreaker.recordApproved(sid)
    val extra = DesktopWriteGate.cardExtra(sid, 7)
    assertEquals(extra("breakerLimit").flatMap(_.asNumber).flatMap(_.toInt), Some(7))
    assertEquals(extra("sessionCount").flatMap(_.asNumber).flatMap(_.toInt), Some(2))
    // 纯函数直调（无配置上下文）回落缺省。
    assertEquals(
      DesktopWriteGate.cardExtra(sid)("breakerLimit").flatMap(_.asNumber).flatMap(_.toInt),
      Some(DesktopWriteGate.DefaultSessionLimit)
    )
  }

end DesktopWriteLimitSpec
