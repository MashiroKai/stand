package nebflow.gateway

import munit.FunSuite

/**
 * bu-owner-restore-20261213：接管/直连失败的 `code` 投影（前端 fallback 卡分档的数据源）。
 *
 * 契约：`error` 中文原文不动（既有前端/日志契约），本函数只加性给出机器可读码；
 * 归属类失败必须稳定映射到 `browser-session-unowned`（前端据此说「引擎刚重启过，
 * 这个页面需要重开一次」），未登记的其它原因一律 `browser-stream-failed`（不猜）。
 */
class TakeoverFailureCodeSpec extends FunSuite:

  test("归属类失败：无主 / 异主 / 已被接管各有独立码") {
    assertEquals(WebSocketRoutes.takeoverFailureCode("该浏览器会话没有归属记录"), "browser-session-unowned")
    assertEquals(WebSocketRoutes.takeoverFailureCode("浏览器会话归属不匹配"), "browser-session-owner-mismatch")
    assertEquals(WebSocketRoutes.takeoverFailureCode("浏览器会话已有接管"), "browser-session-busy")
  }

  test("请求侧失败与未知原因：稳定兜底，不因空值抛异常") {
    assertEquals(WebSocketRoutes.takeoverFailureCode("请求不存在"), "takeover-request-missing")
    assertEquals(WebSocketRoutes.takeoverFailureCode("接管输入未授权"), "takeover-input-unauthorized")
    assertEquals(WebSocketRoutes.takeoverFailureCode("接管查询未授权"), "takeover-query-unauthorized")
    assertEquals(WebSocketRoutes.takeoverFailureCode("画面流故障，接管已停止"), "browser-stream-failed")
    assertEquals(WebSocketRoutes.takeoverFailureCode(""), "browser-stream-failed")
    assertEquals(WebSocketRoutes.takeoverFailureCode(null), "browser-stream-failed")
    assertEquals(WebSocketRoutes.takeoverFailureCode("  该浏览器会话没有归属记录  "), "browser-session-unowned")
  }

end TakeoverFailureCodeSpec
