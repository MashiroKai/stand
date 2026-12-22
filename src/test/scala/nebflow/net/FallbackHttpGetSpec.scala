package nebflow.net

import munit.FunSuite
import nebflow.shared.DirectProxyFallback

import java.net.ConnectException
import java.net.http.{HttpRequest, HttpTimeoutException}
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong

/**
 * `FallbackHttpGet` 单测（provider-model-autofill 批 B2）：直连优先 / 连接类失败同
 * 请求代理重试 / 无代理或两腿均败静默 Left / HTTP 状态失败不重试代理 / 回退激活期
 * 代理优先 / 预算切分与耗尽 / 响应体上限（注入假 resolver/transport/clock，无真网）。
 */
class FallbackHttpGetSpec extends FunSuite:

  private val DirectProxy = ProxyEndpoint("127.0.0.1", 7890)

  private final class StubResolver(endpoint: Option[ProxyEndpoint]) extends ProxyResolver:
    def resolve: Option[ProxyEndpoint] = endpoint
    override def resolveFor(host: String): Option[ProxyEndpoint] = endpoint

  private final class FakeTransport(handler: (HttpPolicy, HttpRequest) => RawResponse) extends HttpTransport:
    val calls = new CopyOnWriteArrayList[HttpPolicy]()

    def send(policy: HttpPolicy, request: HttpRequest, maxBytes: Long): RawResponse =
      calls.add(policy)
      handler(policy, request)
    def callCount: Int = calls.size()

  private def faceLeg(policy: HttpPolicy): String = policy.proxyFace match
    case HttpProxyFace.Bypass => "direct"
    case HttpProxyFace.Explicit(_, _) => "proxy"
    case other => s"other:$other"

  private def newFallback(clock: AtomicLong): DirectProxyFallback =
    new DirectProxyFallback(
      channel = "model-catalog-refresh-spec",
      thresholdFn = () => 2,
      cooldownMsFn = () => 300_000L,
      enabledFn = () => true,
      clockMs = () => clock.get()
    )

  private def ok(status: Int, body: String): RawResponse =
    RawResponse(status, body.getBytes(java.nio.charset.StandardCharsets.UTF_8))

  test("direct 2xx returns body and never touches the proxy leg") {
    val clock = new AtomicLong(1000L)
    val transport = new FakeTransport((_, _) => ok(200, """{"ok":true}"""))
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(Some(DirectProxy)),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assertEquals(result.map(_.body), Right("""{"ok":true}"""))
    assertEquals(result.map(_.leg), Right("direct"))
    assertEquals(transport.callCount, 1)
    assertEquals(faceLeg(transport.calls.get(0)), "direct")
    assert(transport.calls.get(0).name.endsWith("-direct"))
  }

  test("direct connect failure retries the system proxy once inside the same call (leg=proxy)") {
    val clock = new AtomicLong(1000L)
    val transport = new FakeTransport((policy, _) =>
      if faceLeg(policy) == "direct" then throw new ConnectException("connection refused")
      else ok(200, "via-proxy")
    )
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(Some(DirectProxy)),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assertEquals(result.map(r => (r.body, r.leg)), Right(("via-proxy", "proxy")))
    assertEquals(transport.callCount, 2)
    assertEquals(faceLeg(transport.calls.get(0)), "direct")
    assertEquals(faceLeg(transport.calls.get(1)), "proxy")
    assertEquals(transport.calls.get(1).proxyFace, HttpProxyFace.Explicit("127.0.0.1", 7890))
  }

  test("direct connect failure without a proxy degrades to Left without throwing") {
    val clock = new AtomicLong(1000L)
    val transport = new FakeTransport((_, _) => throw new ConnectException("no route"))
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(None),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assert(result.isLeft)
    assertEquals(result.left.toOption.map(_.stage), Some("transport:ConnectException"))
    assertEquals(transport.callCount, 1)
  }

  test("both legs failing returns Left (no throw)") {
    val clock = new AtomicLong(1000L)
    val transport = new FakeTransport((_, _) => throw new ConnectException("down"))
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(Some(DirectProxy)),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assert(result.isLeft)
    assertEquals(transport.callCount, 2)
  }

  test("HTTP non-2xx is an http-status failure and is not retried via proxy") {
    for code <- List(404, 500) do
      val clock = new AtomicLong(1000L)
      val transport = new FakeTransport((_, _) => ok(code, "err"))
      val result = FallbackHttpGet.get(
        "https://models.dev/api.json",
        FetchConfig(timeoutMs = 4000L, channel = "c"),
        resolver = new StubResolver(Some(DirectProxy)),
        clockMs = () => clock.get(),
        fallback = newFallback(clock),
        transport = transport
      )
      assertEquals(result.left.toOption.map(_.stage), Some(s"http-status:$code"))
      assertEquals(transport.callCount, 1, s"HTTP $code must not retry through proxy")
  }

  test("fallback-active prefers the proxy leg first") {
    val clock = new AtomicLong(1000L)
    val fb = newFallback(clock)
    // activate fallback (threshold 2)
    fb.recordFailure(new ConnectException("x"), proxyAvailable = true)
    fb.recordFailure(new ConnectException("x"), proxyAvailable = true)
    assert(fb.isFallbackActive)
    val transport = new FakeTransport((_, _) => ok(200, "proxy-first"))
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(Some(DirectProxy)),
      clockMs = () => clock.get(),
      fallback = fb,
      transport = transport
    )
    assertEquals(result.map(_.leg), Right("proxy"))
    assertEquals(transport.callCount, 1)
    assertEquals(faceLeg(transport.calls.get(0)), "proxy")
    assert(!fb.isFallbackActive, "a successful request clears the fallback state")
  }

  test("total budget is shared: exhausted direct leg leaves no budget for the proxy retry") {
    val clock = new AtomicLong(1000L)
    val transport = new FakeTransport((_, _) =>
      clock.addAndGet(5000L) // blow the whole 4000ms budget
      throw new ConnectException("timeout-like")
    )
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(Some(DirectProxy)),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assert(result.isLeft)
    assertEquals(transport.callCount, 1, "no proxy retry once the total budget is exhausted")
  }

  test("direct leg request timeout is capped at half the total budget") {
    val clock = new AtomicLong(1000L)
    var directTimeoutMs = -1L
    val transport = new FakeTransport((policy, req) =>
      if faceLeg(policy) == "direct" then
        val opt = req.timeout()
        directTimeoutMs = if opt.isPresent then opt.get().toMillis else -1L
      ok(200, "x")
    )
    FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(Some(DirectProxy)),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assertEquals(directTimeoutMs, 2000L)
  }

  test("response larger than maxBytes is rejected as body-too-large") {
    val clock = new AtomicLong(1000L)
    val big = new FakeTransport((_, _) => RawResponse(200, new Array[Byte](64)))
    val r1 = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c", maxBytes = 16L),
      resolver = new StubResolver(None),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = big
    )
    assertEquals(r1.left.toOption.map(_.stage), Some("body-too-large"))

    val throwing = new FakeTransport((_, _) => throw new FallbackHttpGet.BodyTooLargeException(16L))
    val r2 = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c", maxBytes = 16L),
      resolver = new StubResolver(None),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = throwing
    )
    assertEquals(r2.left.toOption.map(_.stage), Some("body-too-large"))
  }

  test("empty body and invalid URL are classified without touching the network") {
    val clock = new AtomicLong(1000L)
    val empty = new FakeTransport((_, _) => RawResponse(200, Array.emptyByteArray))
    val r1 = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 4000L, channel = "c"),
      resolver = new StubResolver(None),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = empty
    )
    assertEquals(r1.left.toOption.map(_.stage), Some("body-empty"))

    val neverCalled = new FakeTransport((_, _) => fail("transport must not be called for invalid URLs"))
    for bad <- List("ftp://models.dev/api.json", "not a url", "https:///nohost") do
      val r = FallbackHttpGet.get(
        bad,
        FetchConfig(timeoutMs = 4000L, channel = "c"),
        resolver = new StubResolver(None),
        clockMs = () => clock.get(),
        fallback = newFallback(clock),
        transport = neverCalled
      )
      assertEquals(r.left.toOption.map(_.stage), Some("invalid-url"), s"url=$bad")
    assertEquals(neverCalled.callCount, 0)
  }

  test("timeout exception is reported as transport:HttpTimeoutException") {
    val clock = new AtomicLong(1000L)
    val transport = new FakeTransport((_, _) => throw new HttpTimeoutException("timed out"))
    val result = FallbackHttpGet.get(
      "https://models.dev/api.json",
      FetchConfig(timeoutMs = 1000L, channel = "c"),
      resolver = new StubResolver(None),
      clockMs = () => clock.get(),
      fallback = newFallback(clock),
      transport = transport
    )
    assertEquals(result.left.toOption.map(_.stage), Some("transport:HttpTimeoutException"))
  }

end FallbackHttpGetSpec
