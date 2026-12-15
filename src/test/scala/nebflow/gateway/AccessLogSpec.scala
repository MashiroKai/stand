package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.LogRateLimiter
import org.http4s.{HttpApp, Method, Request, Response, Status, Uri}

/**
 * HTTP 访问日志（作者 2026-12-14 20:15 令「补访问日志」）的四条钉子：
 *
 *  1. **格式**：`method` / `path` / `status` / `ms` / `peer` / `coalesced` 全在；
 *  2. **脱敏**：查询串整段不落（`?ticket=` / `?token=` 的值在源头就不存在）；
 *  3. **限速上限**：同 key 单窗放行 `maxPerWindow` 条，其余只计数，欠账落下一行；
 *  4. **不改语义**：响应原样透传，处理器异常照旧抛出（日志侧不吞）。
 */
class AccessLogSpec extends FunSuite:

  private val fixedNow = 1_000_000L

  private def countingClock(): () => Long = () => fixedNow

  private def run(
    app: HttpApp[IO],
    limiter: LogRateLimiter = new LogRateLimiter(20, 1000L, now = countingClock())
  ): (List[String], Either[Throwable, Response[IO]]) =
    val lines = scala.collection.mutable.ListBuffer.empty[String]
    val tapped = AccessLog.tap(msg => lines += msg, limiter, countingClock())(app)
    val req = Request[IO](method = Method.GET, uri = Uri.unsafeFromString("/api/thing"))
    val outcome = tapped.run(req).attempt.unsafeRunSync()
    (lines.toList, outcome)

  test("格式: method/path/status/ms/peer/coalesced 全在，状态码与耗时如实"):
    val app = HttpApp[IO](_ => IO.pure(Response[IO](Status.Ok)))
    val (lines, outcome) = run(app)
    assertEquals(outcome.map(_.status), Right(Status.Ok), "响应必须原样透传")
    assertEquals(lines.size, 1, clues(lines))
    val line = lines.head
    assert(clue(line).contains("http request: "), "固定前缀")
    assert(clue(line).contains("method=GET"))
    assert(clue(line).contains("path=/api/thing"))
    assert(clue(line).contains("status=200"))
    assert(clue(line).contains("ms=0"), "注入时钟固定 ⇒ 耗时读数确定")
    assert(clue(line).contains("peer="), "对端字段必在（无 remoteAddr 记 -）")
    assert(clue(line).contains("coalesced=0"), "首条没有欠账")

  test("脱敏: 查询串（含令牌类参数）整段不落日志"):
    val secret = "SECRET-TOKEN-VALUE-1234"
    val app = HttpApp[IO](_ => IO.pure(Response[IO](Status.Ok)))
    val lines = scala.collection.mutable.ListBuffer.empty[String]
    val tapped = AccessLog.tap(msg => lines += msg, AccessLog.newLimiter(countingClock()), countingClock())(app)
    val req = Request[IO](
      method = Method.GET,
      uri = Uri.unsafeFromString(s"/api/nf-file?ticket=$secret&token=$secret&device=abc")
    )
    tapped.run(req).attempt.unsafeRunSync()
    val line = lines.mkString("\n")
    assert(clue(line).contains("path=/api/nf-file"), "路径部分必须保留（诊断面）")
    assert(!line.contains(secret), s"令牌值绝不能落日志，实际=$line")
    assert(!line.contains("ticket="), s"查询串整段不取，实际=$line")
    assert(!line.contains("device="), s"查询串整段不取，实际=$line")

  test("脱敏: 渲染面只取 path，任何查询片段都不进这一支"):
    val req = Request[IO](method = Method.GET, uri = Uri.unsafeFromString("/api/x?ticket=leak"))
    assertEquals(AccessLog.pathOf(req), "/api/x")
    val rendered = AccessLog.render("GET", AccessLog.pathOf(req), "200", 3L, "127.0.0.1", 0)
    assert(!rendered.contains("leak"), s"行渲染面不得回吐查询串，实际=$rendered")

  test("限速: 同 key 单窗放行上限，其余只计数，欠账落在下一行（保留首条 + 计数）"):
    var t = 0L
    val limiter = new LogRateLimiter(maxPerWindow = 2, windowMs = 1000L, now = () => t)
    val app = HttpApp[IO](_ => IO.pure(Response[IO](Status.Ok)))
    val lines = scala.collection.mutable.ListBuffer.empty[String]
    val tapped = AccessLog.tap(msg => lines += msg, limiter, () => 0L)(app)
    val req = Request[IO](method = Method.GET, uri = Uri.unsafeFromString("/api/hot"))
    (1 to 5).foreach(_ => tapped.run(req).attempt.unsafeRunSync())
    assertEquals(lines.size, 2, clues(lines))
    assert(lines.forall(_.contains("coalesced=0")), clues(lines))
    // 窗口翻页：上一窗吞掉的 3 条作为新窗首条的读数交出去
    t = 1500L
    tapped.run(req).attempt.unsafeRunSync()
    assertEquals(lines.size, 3)
    assert(clue(lines.last).contains("coalesced=3"), "静默窗口的欠账必须交给下一行，不得永久丢失")

  test("不改语义: 处理器抛异常 ⇒ 一行 ERR 读数，异常照旧抛出"):
    val boom = new IllegalStateException("boom")
    val app = HttpApp[IO](_ => IO.raiseError(boom))
    val (lines, outcome) = run(app)
    assert(outcome.isLeft, "异常必须继续上抛（服务器据此渲染 500）")
    assertEquals(outcome.swap.toOption.map(_.getMessage), Some("boom"))
    assertEquals(lines.size, 1)
    assert(clue(lines.head).contains("status=ERR:IllegalStateException"))

  test("pathOf: 空路径记 /，超长路径截断"):
    assertEquals(AccessLog.pathOf(Request[IO](uri = Uri.unsafeFromString("http://h"))), "/")
    val long = "/a" + "b" * 500
    val clipped = AccessLog.pathOf(Request[IO](uri = Uri.unsafeFromString(long)))
    assertEquals(clipped.length, AccessLog.MaxPathChars)

end AccessLogSpec
