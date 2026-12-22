package nebflow.core.mcp

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite

/**
 * Behavior lock for the Python stdio UTF-8 fix (email card mojibake, author
 * report 2026-12-22): a Python MCP child without UTF-8 mode encoded stdio in
 * the Windows ANSI code page (GBK on Chinese Windows), so plugin-side string
 * constants (card title / labels / actions) arrived as GBK bytes and decoded
 * into U+FFFD mojibake under the host's fixed-UTF-8 stdout reader. The fix
 * forces PYTHONUTF8=1 + PYTHONIOENCODING=utf-8 onto every StdioTransport child
 * AFTER the plugin env (node children ignore both vars).
 *
 * These tests spawn a real `python3` mock MCP server; they skip when no
 * python3 is on PATH (same spirit as other optional-runtime gates).
 */
class StdioTransportSpec extends FunSuite:

  private lazy val pythonAvailable: Boolean =
    try
      val p = new java.lang.ProcessBuilder("python3", "--version").redirectErrorStream(true).start()
      val finished = p.waitFor(15, java.util.concurrent.TimeUnit.SECONDS)
      if !finished then p.destroyForcibly()
      finished && p.exitValue() == 0
    catch case _: Throwable => false

  /** Mock MCP server: echoes back its own stdout encoding plus fixed Chinese constants. */
  private val mockServer: String =
    """import sys, json
      |for line in sys.stdin:
      |    req = json.loads(line)
      |    resp = {'jsonrpc': '2.0', 'id': req['id'], 'result': {
      |        'stdout_encoding': sys.stdout.encoding,
      |        'label': '收件人',
      |        'title': '确认发送邮件',
      |        'echoed': req.get('params', {}).get('value', '')}}
      |    sys.stdout.write(json.dumps(resp, ensure_ascii=False) + '\n')
      |    sys.stdout.flush()
      |""".stripMargin

  private def roundTrip(env: Map[String, String]): JsonRpcResponse =
    val transport = StdioTransport("python3", List("-c", mockServer), env).unsafeRunSync()
    try
      val req = JsonRpcRequest(
        id = Json.fromInt(1),
        method = "tools/call",
        params = Some(io.circe.JsonObject("value" -> Json.fromString("中文参数回显：主题与正文")))
      )
      transport.send(req).unsafeRunSync()
    finally transport.close().unsafeRunSync()

  override def munitIgnore: Boolean = false

  test("python MCP child speaks UTF-8 over stdio (forced PYTHONUTF8/PYTHONIOENCODING)") {
    assume(pythonAvailable, "python3 not available on PATH — skipping live stdio encoding test")
    val resp = roundTrip(Map.empty)
    val result = resp.result.getOrElse(fail("no result from mock server"))
    val encoding = result.hcursor.downField("stdout_encoding").as[String].getOrElse("")
    assertEquals(encoding.toLowerCase, "utf-8", "child Python stdout encoding must be utf-8")
    // Plugin-side constants survive the round trip as real Chinese (no U+FFFD mojibake).
    assertEquals(result.hcursor.downField("title").as[String].getOrElse(""), "确认发送邮件")
    assertEquals(result.hcursor.downField("label").as[String].getOrElse(""), "收件人")
  }

  test("host-written UTF-8 params round-trip intact (value channel)") {
    assume(pythonAvailable, "python3 not available on PATH — skipping live stdio encoding test")
    val resp = roundTrip(Map.empty)
    val echoed = resp.result
      .getOrElse(fail("no result"))
      .hcursor
      .downField("echoed")
      .as[String]
      .getOrElse("")
    assertEquals(echoed, "中文参数回显：主题与正文")
  }

  test("plugin-declared PYTHONIOENCODING cannot re-break the protocol (forced after plugin env)") {
    assume(pythonAvailable, "python3 not available on PATH — skipping live stdio encoding test")
    val resp = roundTrip(Map("PYTHONIOENCODING" -> "gbk", "SOME_MARKER" -> "kept"))
    val result = resp.result.getOrElse(fail("no result from mock server"))
    val encoding = result.hcursor.downField("stdout_encoding").as[String].getOrElse("")
    assertEquals(encoding.toLowerCase, "utf-8", "forced injection must override plugin-declared PYTHONIOENCODING")
  }

end StdioTransportSpec
