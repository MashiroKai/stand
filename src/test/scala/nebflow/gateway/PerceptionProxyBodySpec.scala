package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import com.sun.net.httpserver.HttpServer
import munit.FunSuite
import org.http4s.{Method, Request, Uri}
import org.http4s.headers

import java.net.InetSocketAddress
import java.util.concurrent.Executors

/**
 * 代理腿体形钉（2026-12-15，作者报「邮件确认卡片还原真实场景」的根因之一）：
 * `PerceptionRoutes.proxy` 必须**逐字节**转发上游 daemon 的响应体。
 *
 * 缺陷实录：`Response.withEntity(respBody: String)` + `Content-Type: application/json`
 * 会走 JSON 编码器，把上游 `{"draftId":"x"}` 包成 JSON 字符串 `"{\"draftId\":\"x\"}"`
 * ⇒ 控制台 `JSON.parse` 得 string ⇒ 快照卡取不到 `doc` ⇒ 卡片空白。真链路实测：
 * `evidence/probe-proxy-raw.mjs`（status=200，`JSON.parse(raw)` 返回 string，再解一层才得对象）。
 *
 * 本钉的判据 = 「本侧体 == 上游体」逐字节相等（字符串是 JSON 编码后的产物，必然不等）。
 */
class PerceptionProxyBodySpec extends FunSuite:

  private val upstreamBody =
    """{"draftId":"draft-p1","state":"pending","stale":false,"doc":{"to":["a@b.com"],"cc":["c@d.com"],"bcc":["e@f.com"],"subject":"对账","bodyHtml":"<p>hi</p>"},"attachmentStats":[{"name":"报价单.pdf","size":49152}]}"""

  private def withUpstream(status: Int, body: String)(f: Int => Unit): Unit =
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext(
      "/",
      (ex: com.sun.net.httpserver.HttpExchange) =>
        ex.getRequestBody.readAllBytes()
        val bytes = body.getBytes("UTF-8")
        ex.getResponseHeaders.add("Content-Type", "application/json")
        ex.sendResponseHeaders(status, bytes.length)
        ex.getResponseBody.write(bytes)
        ex.close()
    )
    server.start()
    try f(server.getAddress.getPort)
    finally server.stop(0)

  test("proxy 原样转发上游 JSON 体：本侧体逐字节等于上游体（不再包一层字符串）") {
    withUpstream(200, upstreamBody) { port =>
      nebflow.perception.PerceptionClient
        .bind(nebflow.perception.PerceptionClient.Endpoint(port, "tok-test"))
        .unsafeRunSync()
      try
        // pathInfo 已剥离 /api 挂载前缀：代理腿自己补回（与真实装配同形）。
        val req = Request[IO](Method.GET, Uri.unsafeFromString("/perception/mail/drafts/draft-p1"))
        val resp = PerceptionRoutes.proxy(req).unsafeRunSync()
        val out = resp.bodyText.compile.string.unsafeRunSync()
        assertEquals(resp.status.code, 200)
        assertEquals(out, upstreamBody, "代理体必须与上游体逐字节相同")
        // 反向判据：二次编码的产物是 JSON 字符串——本钉必须挡住它。
        val parsed = io.circe.parser.parse(out).fold(e => fail(s"代理体不是合法 JSON：$out ($e)"), identity)
        assert(parsed.isObject, s"代理体必须是 JSON 对象，实得：$out")
        assertEquals(
          resp.headers.get[headers.`Content-Type`].map(m => m.mediaType.mainType + "/" + m.mediaType.subType),
          Some("application/json")
        )
      finally nebflow.perception.PerceptionClient.unbind().unsafeRunSync()
    }
  }

  test("proxy 原样转发非 JSON 体：文本仍逐字节透传（content-type 随体形判定）") {
    val text = "boom: daemon said no"
    withUpstream(500, text) { port =>
      nebflow.perception.PerceptionClient
        .bind(nebflow.perception.PerceptionClient.Endpoint(port, "tok-test"))
        .unsafeRunSync()
      try
        val req =
          Request[IO](Method.POST, Uri.unsafeFromString("/perception/mail/send")).withEntity("""{"draftId":"d"}""")
        val resp = PerceptionRoutes.proxy(req).unsafeRunSync()
        assertEquals(resp.status.code, 500)
        assertEquals(resp.bodyText.compile.string.unsafeRunSync(), text)
        assertEquals(
          resp.headers.get[headers.`Content-Type`].map(m => m.mediaType.mainType + "/" + m.mediaType.subType),
          Some("text/plain")
        )
      finally nebflow.perception.PerceptionClient.unbind().unsafeRunSync()
    }
  }

  test("daemon 未 docked：proxy 回 503 daemon-unavailable（既有降级语义不变）") {
    nebflow.perception.PerceptionClient.unbind().unsafeRunSync()
    val req = Request[IO](Method.GET, Uri.unsafeFromString("/perception/mail/drafts/draft-x"))
    val resp = PerceptionRoutes.proxy(req).unsafeRunSync()
    assertEquals(resp.status.code, 503)
    assert(resp.bodyText.compile.string.unsafeRunSync().contains("daemon-unavailable"))
  }
