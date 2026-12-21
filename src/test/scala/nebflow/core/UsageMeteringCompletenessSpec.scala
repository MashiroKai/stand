package nebflow.core

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.{Message, MessageRole}

/**
 * token 用量记账完整性批（2026-12-19，作者裁定口径）核心单测：
 *   · 估算调用（usageSource=estimated）计入 total 并在聚合里单列；
 *   · 失败尝试（status=failed）写估算记录但默认不计入 total/会话合计，单列 failed*；
 *   · cacheWrite / reasoning 未上报 = None（不写 0），聚合 cacheWriteReported 区分；
 *   · provider 别名读时归一并入 zhipu（不改写 jsonl）；
 *   · Schema 5→6 升级前旧缓存文件保留为 .v5.bak（不删），重建结果与全量重算一致；
 *   · UsageEstimator 校准系数存在且对各 provider 产出正估算。
 */
class UsageMeteringCompletenessSpec extends FunSuite:

  private def rec(
    ts: Long = 1000L,
    provider: String = "zhipu",
    model: String = "glm-5.4",
    agent: String = "Nebula",
    sessionId: Option[String] = Some("s1"),
    input: Int = 1000,
    output: Int = 100,
    cacheRead: Int = 500,
    cacheWrite: Option[Long] = None,
    reasoning: Option[Long] = None,
    usageSource: String = LlmUsageRecord.UsageSourceProvider,
    status: String = LlmUsageRecord.StatusOk
  ): LlmUsageRecord =
    LlmUsageRecord(
      timestamp = ts,
      provider = provider,
      model = model,
      agent = agent,
      sessionId = sessionId,
      inputTokens = input,
      outputTokens = output,
      cacheReadTokens = cacheRead,
      cacheWriteTokens = cacheWrite,
      reasoningTokens = reasoning,
      usageSource = usageSource,
      status = status
    )

  test("estimated success is counted in total and split out; failed attempt is separate and excluded from total") {
    val dir = os.temp.dir()
    val s = new UsageRecordStore(dir)
    s.record(rec(ts = 1000L, input = 1000, output = 100, usageSource = LlmUsageRecord.UsageSourceProvider))
      .unsafeRunSync()
    s.record(
      rec(
        ts = 2000L,
        input = 400,
        output = 40,
        cacheWrite = Some(20L),
        reasoning = Some(10L),
        usageSource = LlmUsageRecord.UsageSourceEstimated
      )
    ).unsafeRunSync()
    s.record(
      rec(
        ts = 3000L,
        input = 999,
        output = 99,
        usageSource = LlmUsageRecord.UsageSourceEstimated,
        status = LlmUsageRecord.StatusFailed
      )
    ).unsafeRunSync()

    val agg = s.aggregate(Some("provider"), None, None).unsafeRunSync()
    val full = s.aggregateFull(Some("provider"), None, None).unsafeRunSync()
    assertEquals(agg, full)
    assertEquals(agg.totalInput, 1400L, "failed attempt must not enter totalInput")
    assertEquals(agg.totalOutput, 140L)
    assertEquals(agg.count, 2, "failed attempt is not a successful call")
    assertEquals(agg.estimatedCount, 1)
    assertEquals(agg.estimatedInput, 400L)
    assertEquals(agg.estimatedOutput, 40L)
    assertEquals(agg.failedCount, 1)
    assertEquals(agg.failedInput, 999L)
    assertEquals(agg.failedOutput, 99L)
    // 未上报 cacheWrite（第一条）= None；第二条 Some(20) ⇒ 合计 20 且 reported=true
    assertEquals(agg.totalCacheWrite, 20L)
    assert(agg.totalCacheWriteReported)
    assertEquals(agg.totalReasoning, Some(10L))
    val b = agg.buckets.find(_.key == "zhipu").get
    assertEquals(b.estimatedCount, 1)
    assertEquals(b.failedCount, 1)
    assert(b.cacheWriteReported)
    assertEquals(b.reasoningTokens, Some(10L))
  }

  test("unreported cacheWrite/reasoning stay None (never 0) and render as unreported flag") {
    val dir = os.temp.dir()
    val s = new UsageRecordStore(dir)
    s.record(rec(ts = 1000L, cacheWrite = None, reasoning = None)).unsafeRunSync()
    val agg = s.aggregate(Some("provider"), None, None).unsafeRunSync()
    assert(!agg.totalCacheWriteReported, "no record reported cacheWrite ⇒ reported=false")
    assertEquals(agg.totalReasoning, None)
    val b = agg.buckets.head
    assert(!b.cacheWriteReported)
    assertEquals(b.reasoningTokens, None)
    // legacy line with cacheWriteTokens:0 decodes as None (not a reported zero)
    val dir2 = os.temp.dir()
    os.write.over(
      dir2 / "usage-records.jsonl",
      """{"timestamp":1,"provider":"zhipu","model":"m","agent":"a","sessionId":null,"inputTokens":2,"outputTokens":3,"cacheReadTokens":0,"cacheWriteTokens":0}""" + "\n",
      createFolders = true
    )
    val legacy = new UsageRecordStore(dir2).loadAll().unsafeRunSync().head
    assertEquals(legacy.cacheWriteTokens, None)
    assertEquals(legacy.reasoningTokens, None)
    assertEquals(legacy.usageSource, "provider")
    assertEquals(legacy.status, "ok")
  }

  test("provider alias (Zai → zhipu) is normalized at read time without rewriting jsonl") {
    val dir = os.temp.dir()
    val s = new UsageRecordStore(dir)
    s.record(rec(ts = 1000L, provider = "zhipu", input = 100, cacheRead = 0)).unsafeRunSync()
    s.record(rec(ts = 2000L, provider = "Zai", input = 200, cacheRead = 0)).unsafeRunSync()
    s.record(rec(ts = 3000L, provider = "z.ai", input = 300, cacheRead = 0)).unsafeRunSync()
    val before = os.read(dir / "usage-records.jsonl")
    val agg = s.aggregate(Some("provider"), None, None).unsafeRunSync()
    assertEquals(agg.buckets.map(_.key), List("zhipu"))
    assertEquals(agg.buckets.head.inputTokens, 600L)
    val filtered = s.aggregate(None, None, None, provider = Some("Zai")).unsafeRunSync()
    assertEquals(filtered.totalInput, 600L)
    assertEquals(os.read(dir / "usage-records.jsonl"), before, "jsonl bytes must not be rewritten")
  }

  test("sessionUsage excludes failed attempts and includes estimated success") {
    val dir = os.temp.dir()
    val s = new UsageRecordStore(dir)
    val sid = Some("delegate-abc")
    s.record(rec(ts = 1000L, sessionId = sid, input = 1000, output = 100, cacheRead = 500, cacheWrite = Some(10L)))
      .unsafeRunSync()
    s.record(
      rec(
        ts = 2000L,
        sessionId = sid,
        input = 300,
        output = 30,
        cacheRead = 0,
        usageSource = LlmUsageRecord.UsageSourceEstimated
      )
    ).unsafeRunSync()
    s.record(
      rec(
        ts = 3000L,
        sessionId = sid,
        input = 5000,
        output = 500,
        cacheRead = 0,
        usageSource = LlmUsageRecord.UsageSourceEstimated,
        status = LlmUsageRecord.StatusFailed
      )
    ).unsafeRunSync()
    val sum = s.sessionUsage("delegate-abc").unsafeRunSync().get
    assertEquals(sum.inputTokens, 1300L)
    assertEquals(sum.outputTokens, 130L)
    assertEquals(sum.totalTokens, 1430L)
    assertEquals(sum.cacheWriteTokens, 10L)
    assertEquals(sum.rounds, 2)
    assertEquals(sum.netTokens, 930L, "net = max(0, input - cacheRead) + output")
  }

  test("legacy schema v5 cache is backed up as .v5.bak before rebuild; rebuilt aggregate == full recompute") {
    val dir = os.temp.dir()
    val s = new UsageRecordStore(dir)
    s.record(rec(ts = 1000L, input = 100, output = 10, cacheRead = 0)).unsafeRunSync()
    // Prime a valid v6 cache, then rewrite it as a stale v5 file (simulating upgrade).
    s.aggregate(Some("provider"), None, None).unsafeRunSync()
    assert(os.exists(dir / "usage-agg-v1.json"))
    val stale = io.circe.parser
      .parse(os.read(dir / "usage-agg-v1.json"))
      .toOption
      .get
      .mapObject(_.add("schemaVersion", io.circe.Json.fromInt(5)))
      .noSpaces
    os.write.over(dir / "usage-agg-v1.json", stale)
    val s2 = new UsageRecordStore(dir)
    val agg = s2.aggregate(Some("provider"), None, None).unsafeRunSync()
    val full = s2.aggregateFull(Some("provider"), None, None).unsafeRunSync()
    assertEquals(agg, full)
    assertEquals(agg.totalInput, 100L)
    val bak = dir / "usage-agg-v1.json.v5.bak"
    assert(os.exists(bak), s"old cache must be preserved as backup; dir=${os.list(dir).map(_.last)}")
    assertEquals(os.read(bak), stale, "backup must be byte-identical to the pre-upgrade cache")
    val rebuilt = io.circe.parser.parse(os.read(dir / "usage-agg-v1.json")).toOption.get
    assertEquals(rebuilt.hcursor.get[Int]("schemaVersion").toOption, Some(UsageAggCache.SchemaVersion))
  }

  test("UsageEstimator is calibrated per provider and monotonic in message bytes / output chars") {
    val msgs = List(Message(MessageRole.User, Left("x" * 4000)))
    val zhipu = UsageEstimator.estimateInputTokens("zhipu", msgs)
    val utsc = UsageEstimator.estimateInputTokens("UTSC", msgs)
    val qoder = UsageEstimator.estimateInputTokens("QoderCN", msgs)
    assert(zhipu > utsc && utsc > 0, s"zhipu=$zhipu utsc=$utsc")
    assert(qoder > 0, s"qoder=$qoder")
    assertEquals(UsageEstimator.estimateInputTokens("zhipu", Nil), 0)
    assertEquals(UsageEstimator.estimateOutputTokensFromChars("zhipu", 0), 0)
    assert(UsageEstimator.estimateOutputTokensFromChars("zhipu", 1000) > 0)
    assert(UsageEstimator.estimateOutputTokens("UTSC", "hello", Some("thinking"), Nil) > 0)
    // calibrated medians from production pairs (evidence/calibration.json)
    assertEquals(UsageEstimator.TokensPerByteByProvider("zhipu"), 0.682)
    assertEquals(UsageEstimator.TokensPerByteByProvider("UTSC"), 0.387)
    assertEquals(UsageEstimator.TokensPerCharByProvider("UTSC"), 0.328)
  }
