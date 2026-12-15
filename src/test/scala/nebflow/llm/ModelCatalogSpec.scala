package nebflow.llm

import munit.FunSuite

/**
 * 内置模型能力目录 spec（provider-model-autofill 批 B）：
 *   - 规范化（大小写、数字间点号、单/双前缀、`:tag` 标签、日期后缀及 4 位 MMDD 兜底边界）；
 *   - 候选顺序与「首个命中即停」、未命中 `None`、`-latest` 不剥离；
 *   - 方案 §3.2 的 19 行真实 id 示例表逐行断言；
 *   - vision 只写 true、资源加载与数量阈值、缺失/损坏降级。
 */
class ModelCatalogSpec extends FunSuite:

  test("candidateKeys: lowercase and digit-dot normalization, non-digit dots untouched") {
    assertEquals(ModelCatalog.candidateKeys("claude-sonnet-4.5"), List("claude-sonnet-4-5"))
    assertEquals(ModelCatalog.candidateKeys("Claude-Sonnet-4.5"), List("claude-sonnet-4-5"))
    assertEquals(ModelCatalog.candidateKeys("gpt-5.5"), List("gpt-5-5"))
    assertEquals(ModelCatalog.candidateKeys("gpt-4o-mini"), List("gpt-4o-mini"))
    assertEquals(ModelCatalog.candidateKeys("gemini-3.6-flash"), List("gemini-3-6-flash"))
    assertEquals(ModelCatalog.candidateKeys("llama-3.3-70b-instruct"), List("llama-3-3-70b-instruct"))
    // 首尾空白被去掉
    assertEquals(ModelCatalog.candidateKeys("  gpt-5.5  "), List("gpt-5-5"))
  }

  test("candidateKeys: single and double provider prefixes strip level by level") {
    assertEquals(
      ModelCatalog.candidateKeys("anthropic/claude-sonnet-4.5"),
      List("anthropic/claude-sonnet-4-5", "claude-sonnet-4-5")
    )
    assertEquals(
      ModelCatalog.candidateKeys("openrouter/anthropic/claude-sonnet-4.5"),
      List("openrouter/anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5", "claude-sonnet-4-5")
    )
    assertEquals(
      ModelCatalog.candidateKeys("deepseek/deepseek-v4.1-flash-1214"),
      List(
        "deepseek/deepseek-v4-1-flash-1214",
        "deepseek/deepseek-v4-1-flash",
        "deepseek-v4-1-flash-1214",
        "deepseek-v4-1-flash"
      )
    )
  }

  test("candidateKeys: leading ~ is stripped; -latest is never stripped") {
    assertEquals(
      ModelCatalog.candidateKeys("~anthropic/claude-sonnet-latest"),
      List("anthropic/claude-sonnet-latest", "claude-sonnet-latest")
    )
    assertEquals(
      ModelCatalog.candidateKeys("~deepseek/deepseek-flash-latest"),
      List("deepseek/deepseek-flash-latest", "deepseek-flash-latest")
    )
    val claudeLatest = ModelCatalog.candidateKeys("claude-sonnet-4-5-latest")
    assertEquals(claudeLatest, List("claude-sonnet-4-5-latest"))
    assert(!claudeLatest.contains("claude-sonnet-4-5"), "-latest must not be stripped")
  }

  test("candidateKeys: :tag suffix stripped once at the last colon") {
    assertEquals(
      ModelCatalog.candidateKeys("llama-3.3-70b-instruct:latest"),
      List("llama-3-3-70b-instruct:latest", "llama-3-3-70b-instruct")
    )
    for tag <- List("latest", "free", "batch", "tee") do
      assertEquals(
        ModelCatalog.candidateKeys(s"vendor/model-x:$tag"),
        List(s"vendor/model-x:$tag", s"model-x:$tag", "vendor/model-x", "model-x")
      )
    // 只按最后一个 `:` 切一次
    assertEquals(ModelCatalog.candidateKeys("a:b:c"), List("a:b:c", "a:b"))
  }

  test("candidateKeys: date suffix stripping (-YYYYMMDD, -YYYY-MM-DD, -MMDD fallback)") {
    assertEquals(ModelCatalog.candidateKeys("gpt-4o-mini-2024-07-18"), List("gpt-4o-mini-2024-07-18", "gpt-4o-mini"))
    assertEquals(ModelCatalog.candidateKeys("qwen3.5-plus-20260420"), List("qwen3-5-plus-20260420", "qwen3-5-plus"))
    assertEquals(
      ModelCatalog.candidateKeys("llama-3.3-70b-instruct-1214"),
      List("llama-3-3-70b-instruct-1214", "llama-3-3-70b-instruct")
    )
    // 非法日期不剥离
    assertEquals(ModelCatalog.candidateKeys("model-20251340"), List("model-20251340"))
    assertEquals(ModelCatalog.candidateKeys("model-2024-13-01"), List("model-2024-13-01"))
    assertEquals(ModelCatalog.candidateKeys("model-2024-02-30"), List("model-2024-02-30"))
    // 4 位 MMDD 兜底边界：剩余长度必须 >= 4，且月日字节合法
    assertEquals(ModelCatalog.candidateKeys("abc-1214"), List("abc-1214"), "stem length 3 must not strip")
    assertEquals(ModelCatalog.candidateKeys("abcd-1214"), List("abcd-1214", "abcd"), "stem length 4 strips")
    assertEquals(ModelCatalog.candidateKeys("model-1301"), List("model-1301"), "month 13 invalid")
    assertEquals(ModelCatalog.candidateKeys("model-0001"), List("model-0001"), "month 00 invalid")
    assertEquals(ModelCatalog.candidateKeys("model-1232"), List("model-1232"), "day 32 invalid")
    assertEquals(ModelCatalog.candidateKeys("model-1200"), List("model-1200"), "day 00 invalid")
    assertEquals(ModelCatalog.candidateKeys("model-0229"), List("model-0229", "model"), "leap day 0229 valid")
  }

  test("candidateKeys: no fuzzy / substring matching candidates") {
    val candidates = ModelCatalog.candidateKeys("claude-sonnet-4")
    assertEquals(candidates, List("claude-sonnet-4"))
    assert(!ModelCatalog.candidateKeys("claude-sonnet-4-5-extra").contains("claude-sonnet-4-5"))
  }

  // 方案 §3.2 · 19 行真实 id 示例表（目录快照随包，表值逐行钉住）。
  test("plan §3.2 19-row matching table: rows 1-18 hit with exact values; row 19 misses") {
    val table: List[(String, Option[(String, Long, Long, Boolean)])] = List(
      ("claude-sonnet-4-5-20250929", Some(("claude-sonnet-4-5-20250929", 200000L, 64000L, true))),
      ("Claude-Sonnet-4-5-20250929", Some(("claude-sonnet-4-5-20250929", 200000L, 64000L, true))),
      ("claude-sonnet-4-5", Some(("claude-sonnet-4-5", 200000L, 64000L, true))),
      ("anthropic/claude-sonnet-4.5", Some(("claude-sonnet-4-5", 200000L, 64000L, true))),
      ("openrouter/anthropic/claude-sonnet-4.5", Some(("claude-sonnet-4-5", 200000L, 64000L, true))),
      ("anthropic/claude-sonnet-4.6", Some(("claude-sonnet-4-6", 1000000L, 128000L, true))),
      ("gpt-5.5", Some(("gpt-5-5", 1050000L, 128000L, true))),
      ("gpt-4o-mini-2024-07-18", Some(("gpt-4o-mini", 128000L, 16384L, true))),
      ("gpt-4.1-mini", Some(("gpt-4-1-mini", 1047576L, 32768L, true))),
      ("gemini-3.6-flash", Some(("gemini-3-6-flash", 1048576L, 65536L, true))),
      ("deepseek-v4-pro", Some(("deepseek-v4-pro", 1000000L, 384000L, true))),
      ("deepseek/deepseek-v4.1-flash-1214", Some(("deepseek-v4-1-flash-1214", 1000000L, 384000L, true))),
      ("z-ai/glm-5.4", Some(("glm-5-4", 1048576L, 131072L, true))),
      ("glm-5.4", Some(("glm-5-4", 1048576L, 131072L, true))),
      ("moonshotai/kimi-k3", Some(("kimi-k3", 1048576L, 1048576L, true))),
      ("kimi-k3", Some(("kimi-k3", 1048576L, 1048576L, true))),
      ("qwen3.5-plus-20260420", Some(("qwen3-5-plus", 1000000L, 65536L, true))),
      ("llama-3.3-70b-instruct:latest", Some(("llama-3-3-70b-instruct", 128000L, 8192L, false))),
      ("my-gateway/unknown-model-xyz", None)
    )
    assertEquals(table.length, 19)
    for (rawId, expected) <- table do
      val actual = ModelCatalog.resolve(rawId).map { case (matchedId, entry) =>
        (matchedId, entry.context.get, entry.maxOutput.get, entry.vision)
      }
      assertEquals(actual, expected, s"rawId=$rawId")
  }

  test("OpenRouter ~deepseek/deepseek-flash-latest alias does not match (degradation example)") {
    assertEquals(ModelCatalog.lookup("~deepseek/deepseek-flash-latest"), None)
  }

  test("unmatched id returns None") {
    assertEquals(ModelCatalog.lookup("my-gateway/unknown-model-xyz"), None)
    assertEquals(ModelCatalog.lookup(""), None)
    assertEquals(ModelCatalog.lookup("   "), None)
  }

  test("packaged resource loads with count threshold and required sample keys") {
    val count = ModelCatalog.entryCount
    assert(count >= ModelCatalog.MinCatalogEntries, s"catalog entry count $count < ${ModelCatalog.MinCatalogEntries}")
    val keys = ModelCatalog.current.keys
    for key <- List("gpt-5-5", "claude-sonnet-4-6", "gemini-3-6-flash") do
      assert(keys.contains(key), s"missing required sample key: $key")
  }

  test("vision is only recorded as true; packaged resource never writes vision:false") {
    val stream = Option(getClass.getClassLoader.getResourceAsStream(ModelCatalog.ResourceName))
    assert(stream.isDefined, "packaged model-catalog.json must be present on the classpath")
    val text =
      try new String(stream.get.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8)
      finally stream.get.close()
    assert(!text.contains("\"vision\":false"), "resource must omit vision when not true")

    val parsed = ModelCatalog.parseResource(
      """{"schema":1,"models":{"m-1":{"context":1000},"m-2":{"vision":true},"m-3":{"vision":false}}}"""
    )
    assertEquals(
      parsed,
      Right(
        Map(
          "m-1" -> CatalogEntry(Some(1000L), None, false),
          "m-2" -> CatalogEntry(None, None, true),
          "m-3" -> CatalogEntry(None, None, false)
        )
      )
    )
  }

  test("missing or corrupt catalog resource degrades to empty catalog (no exception)") {
    assert(ModelCatalog.parseResource("{not json").isLeft)
    assert(ModelCatalog.parseResource("[]").isLeft)
    assert(ModelCatalog.parseResource("""{"models":[]}""").isLeft)
    assert(ModelCatalog.parseResource("""{"schema":1}""").isLeft)
    assert(ModelCatalog.parseResource("""{"models":{"m-1":"bad"}}""").isLeft)
    assert(ModelCatalog.parseResource("""{"models":{"m-1":{"context":"bad"}}}""").isLeft)
    assert(ModelCatalog.parseResource("""{"models":{"m-1":{"vision":"yes"}}}""").isLeft)

    // 空目录对象等价于「无目录」：lookup 一律 None，不抛异常。
    val empty = new ModelCatalog(Map.empty)
    assertEquals(empty.lookup("gpt-5.5"), None)
    assertEquals(empty.resolve("anthropic/claude-sonnet-4.5"), None)
  }

  test("data source is injectable: install swaps active catalog, resetToSeed restores packaged seed") {
    val custom = new ModelCatalog(
      Map(
        "custom-model-1" -> CatalogEntry(Some(4096L), Some(512L), true),
        "exact-key" -> CatalogEntry(None, None, false)
      )
    )
    try
      ModelCatalog.install(custom)
      assertEquals(ModelCatalog.lookup("custom-model-1"), Some(CatalogEntry(Some(4096L), Some(512L), true)))
      assertEquals(ModelCatalog.resolve("gpt-5.5"), None, "installed source replaces the seed for lookups")
      assertEquals(ModelCatalog.entryCount, 2)
    finally ModelCatalog.resetToSeed()
    assertEquals(ModelCatalog.resolve("gpt-5.5").map(_._1), Some("gpt-5-5"))
    assert(ModelCatalog.entryCount >= ModelCatalog.MinCatalogEntries)
  }

end ModelCatalogSpec
