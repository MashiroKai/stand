package nebflow.llm.providers

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import munit.FunSuite
import nebflow.llm.*
import nebflow.shared.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentLinkedQueue

/**
 * #5431 提交 E（2026-12-19，可单独丢弃）：
 *
 *   1. glm-5.x 的家族上限按型号放开到 128000（依据等级：多家接入商文档一致写
 *      GLM-5.4 单次最大输出 128K、思考与正文共用该额度；官方原文未直接打开）；
 *      glm-4.x（含 flash 档）/4.5/4.6 保持 32768 不动。
 *   2. max_tokens 400 自愈：某型号请求若因 max_tokens 被端点 400，进程内记住该
 *      (provider, model) 并降到 32768 重试一次（流面/非流面同律）；后续同型号
 *      请求直接走 32768。非 max_tokens 的 400 绝不盲重试。
 *
 * 桩服务器（真实 HttpServer + LlmInterface 全链）：max_tokens 超过桩允许值即回
 * 400 + 上游措辞，否则回 200 SSE/JSON；捕获每个请求体用于逐字节断言。
 */
class MaxTokensDownshiftSpec extends FunSuite:

  private val anthropicSse =
    Seq(
      "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_mock\",\"usage\":{\"input_tokens\":10,\"output_tokens\":0}}}\n\n",
      "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"OK\"}}\n\n",
      "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
      "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n",
      "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
      "data: [DONE]\n\n"
    ).mkString

  private val anthropicJson =
    """{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"OK"}],""" +
      """"stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":2}}"""

  private val thinkingHigh: Option[Json] =
    Some(Json.obj("type" -> "enabled".asJson, "budget_tokens" -> 32768.asJson))

  override def beforeEach(context: BeforeEach): Unit =
    AnthropicAdapter.clearMaxTokensDownshifted()

  override def afterAll(): Unit =
    AnthropicAdapter.clearMaxTokensDownshifted()

  private def maxTokensOf(body: String): Option[Int] =
    parse(body).toOption.flatMap(_.hcursor.downField("max_tokens").as[Int].toOption)

  private def budgetTokensOf(body: String): Option[Int] =
    parse(body).toOption.flatMap(_.hcursor.downField("thinking").downField("budget_tokens").as[Int].toOption)

  // ── 1. glm-5.x 家族帽按型号放开到 128000（wire 级）──────────────────────────

  test("#5431-E glm-5.x 家族帽 128000；glm-4.x/4.5/4.6 保持 32768（wire body 级）") {
    val adapter = AnthropicAdapter("http://localhost:0", "k", null)
    val hi = List(Message(MessageRole.User, Left("hi")))
    def bodyOf(model: String, thinking: Option[Json]): Json =
      adapter.bodyOf(
        SendMessageParams(messages = hi, model = model, thinking = thinking, contextWindow = Some(1000000)),
        streaming = false
      )
    for
      model <- List("glm-5.4", "glm-5.3-flash", "GLM-5.3", "zhipu/glm-5.4")
    do
      val b = bodyOf(model, thinkingHigh)
      assertEquals(
        b.hcursor.downField("max_tokens").as[Int].toOption,
        Some(128000),
        s"$model high thinking ⇒ max_tokens 128000 (family cap opened)"
      )
      val p = SendMessageParams(messages = hi, model = model, thinking = thinkingHigh, contextWindow = Some(1000000))
      val (eff, _) = adapter.outputBudgetFor(p)
      assertEquals(eff, 32768, s"$model high budget stays 32768 under 128000 cap (reserve holds)")
      assert(128000 - eff >= Defaults.OutputReserveTokens)

    for model <- List("glm-4.6", "glm-4.5", "glm-4.5-flash", "glm-4-flash") do
      val b = bodyOf(model, thinkingHigh)
      assertEquals(
        b.hcursor.downField("max_tokens").as[Int].toOption,
        Some(32768),
        s"$model must keep the conservative 32768 family cap"
      )
      assertEquals(
        b.hcursor.downField("thinking").downField("budget_tokens").as[Int].toOption,
        None,
        s"$model is Toggle face: budget_tokens not on wire"
      )
  }

  // ── 2. 桩服务器：max_tokens 400 自愈 ────────────────────────────────────────

  /**
   * 桩服务器：`maxAllowed` 为桩能接受的 max_tokens 上限（<= 它回 200，否则回 400
   * 并在报文里点名 max_tokens）。`alwaysError` 提供时无视 max_tokens 一律 400。
   */
  private def startStub(
    captured: ConcurrentLinkedQueue[String],
    maxAllowed: Int,
    streaming: Boolean,
    alwaysError: Option[String] = None
  ): IO[HttpServer] =
    IO.blocking {
      val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
      server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool())
      server.createContext(
        "/v1/messages",
        (exchange: HttpExchange) =>
          val body = new String(exchange.getRequestBody.readAllBytes(), StandardCharsets.UTF_8)
          captured.add(body)
          val requested = maxTokensOf(body).getOrElse(0)
          alwaysError match
            case Some(msg) =>
              val bytes = msg.getBytes(StandardCharsets.UTF_8)
              exchange.getResponseHeaders.add("Content-Type", "application/json")
              exchange.sendResponseHeaders(400, bytes.length.toLong)
              exchange.getResponseBody.write(bytes)
              exchange.close()
            case None if requested > maxAllowed =>
              val msg =
                s"""{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens is too large: $requested. This model supports at most $maxAllowed completion tokens."}}"""
              val bytes = msg.getBytes(StandardCharsets.UTF_8)
              exchange.getResponseHeaders.add("Content-Type", "application/json")
              exchange.sendResponseHeaders(400, bytes.length.toLong)
              exchange.getResponseBody.write(bytes)
              exchange.close()
            case None =>
              val resp = (if streaming then anthropicSse else anthropicJson).getBytes(StandardCharsets.UTF_8)
              exchange.getResponseHeaders.add(
                "Content-Type",
                if streaming then "text/event-stream" else "application/json"
              )
              if streaming then
                exchange.sendResponseHeaders(200, 0)
                exchange.getResponseBody.write(resp)
              else
                exchange.sendResponseHeaders(200, resp.length.toLong)
                exchange.getResponseBody.write(resp)
              exchange.close()
      )
      server.start()
      server
    }

  private def llmRequest(model: String, thinking: Option[Json], sid: String): LlmRequest =
    LlmRequest(
      messages = List(Message(MessageRole.User, Left("hi"))),
      sessionId = sid,
      agentId = sid,
      thinking = thinking,
      agentModel = Some(AgentModelConfig(preferred = Some(s"p/$model")))
    )

  private def withHandle[A](
    server: HttpServer,
    model: String
  )(run: LlmHandle[IO] => IO[A]): A =
    (for
      configRef <- Ref.of[IO, NebflowServiceConfig](
        NebflowServiceConfig(
          llm = ServiceLlmConfig(
            providers = Map(
              "p" -> ProviderConfig(
                baseUrl = s"http://127.0.0.1:${server.getAddress.getPort}",
                apiKey = "test",
                protocol = LlmProtocol.Anthropic,
                models = List(ModelConfig(model, contextWindow = 1000000))
              )
            )
          )
        )
      )
      sessionOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      triple <- LlmInterface.createLlm(sessionOverrides, None, Some(configRef))
      (handle, _, _, release) = triple
      out <- run(handle).guarantee(release)
    yield out).unsafeRunSync()

  test("#5431-E 桩 400 自愈（流面）：glm-5.4 首次 128000 被 400 ⇒ 记型号降 32768 重试一次；后续直接 32768") {
    val captured = new ConcurrentLinkedQueue[String]()
    val server = startStub(captured, maxAllowed = 32768, streaming = true).unsafeRunSync()
    try
      // 第一次回合：128000 → 400 → 记住型号 + 32768 重试 → 200
      val first = withHandle(server, "glm-5.4")(h =>
        h.sendStream(llmRequest("glm-5.4", thinkingHigh, "e-downshift-stream-1")).compile.toList.attempt
      )
      assert(first.isRight, s"downshifted retry must succeed, got $first")
      assertEquals(
        first.toOption.get.collect { case StreamChunk.TextDelta(d) => d }.mkString,
        "OK"
      )
      assert(AnthropicAdapter.isMaxTokensDownshifted("p", "glm-5.4"), "model must be remembered in-process")
      val bodies1 = {
        val it = captured.iterator()
        val buf = List.newBuilder[String]
        while it.hasNext do buf += it.next()
        buf.result()
      }
      assertEquals(bodies1.size, 2, s"exactly one retry (2 wire requests), got ${bodies1.size}")
      assertEquals(maxTokensOf(bodies1(0)), Some(128000), "first request carries the released glm-5.x cap")
      assertEquals(maxTokensOf(bodies1(1)), Some(32768), "retry is downshifted to 32768")

      // 第二次回合（新 LlmInterface 实例也生效——记住是进程内的，不在单实例里）：
      // 直接发 32768，桩不再 400，无需重试。
      val second = withHandle(server, "glm-5.4")(h =>
        h.sendStream(llmRequest("glm-5.4", thinkingHigh, "e-downshift-stream-2")).compile.toList.attempt
      )
      assert(second.isRight, s"second turn must succeed directly, got $second")
      val bodies2 = {
        val it = captured.iterator()
        val buf = List.newBuilder[String]
        while it.hasNext do buf += it.next()
        buf.result()
      }
      assertEquals(bodies2.size, 3, "second turn sends once (no retry)")
      assertEquals(maxTokensOf(bodies2(2)), Some(32768), "learned downshift applies to later turns directly")
    finally
      server.stop(0)
      AnthropicAdapter.clearMaxTokensDownshifted()
  }

  test("#5431-E 桩 400 自愈（非流面 + Budget 面）：claude-x 首次 160768 被 400 ⇒ 重试 32768 且 budget_tokens 降到 24576") {
    val captured = new ConcurrentLinkedQueue[String]()
    val server = startStub(captured, maxAllowed = 32768, streaming = false).unsafeRunSync()
    try
      val out = withHandle(server, "claude-x")(h =>
        h.send(llmRequest("claude-x", thinkingHigh, "e-downshift-nonstream")).attempt
      )
      assert(out.isRight, s"non-stream downshifted retry must succeed, got $out")
      val bodies = {
        val it = captured.iterator()
        val buf = List.newBuilder[String]
        while it.hasNext do buf += it.next()
        buf.result()
      }
      assertEquals(bodies.size, 2, s"exactly one retry (2 wire requests), got ${bodies.size}")
      assertEquals(maxTokensOf(bodies(0)), Some(160768), "first request carries the unclamped raised cap")
      assertEquals(budgetTokensOf(bodies(0)), Some(32768))
      assertEquals(maxTokensOf(bodies(1)), Some(32768), "retry downshifts max_tokens to 32768")
      assertEquals(
        budgetTokensOf(bodies(1)),
        Some(24576),
        "retry also lowers wire budget_tokens to 32768 − OutputReserveTokens (structural guarantee holds)"
      )
    finally
      server.stop(0)
      AnthropicAdapter.clearMaxTokensDownshifted()
  }

  test("#5431-E 非 max_tokens 的 400 绝不重试（无双发、不记型号）") {
    val captured = new ConcurrentLinkedQueue[String]()
    val server = startStub(
      captured,
      maxAllowed = 32768,
      streaming = true,
      alwaysError = Some("""{"error":{"type":"invalid_request_error","message":"Model \"glm-5.4\" is not supported"}}""")
    ).unsafeRunSync()
    try
      val out = withHandle(server, "glm-5.4")(h =>
        h.sendStream(llmRequest("glm-5.4", thinkingHigh, "e-downshift-other400")).compile.toList.attempt
      )
      assert(out.isLeft, "non-max_tokens 400 must surface as an error")
      // 上层 interface 的既有 Format 重试（round 1/2、2/2）与本适配器自愈无关：
      // 关键判据是适配器没有降档重试——没有任何一条 wire 请求是 32768，也没记型号。
      val bodies = {
        val it = captured.iterator()
        val buf = List.newBuilder[String]
        while it.hasNext do buf += it.next()
        buf.result()
      }
      assert(bodies.nonEmpty, "stub must have recorded at least the original request")
      assert(
        bodies.forall(b => maxTokensOf(b).contains(128000)),
        s"adapter must NOT downshift-retry an unrelated 400 (all requests stay 128000): ${bodies.map(maxTokensOf)}"
      )
      assert(!AnthropicAdapter.isMaxTokensDownshifted("p", "glm-5.4"), "must not remember a downshift for unrelated 400")
    finally
      server.stop(0)
      AnthropicAdapter.clearMaxTokensDownshifted()
  }

end MaxTokensDownshiftSpec
