package nebflow.llm

import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import munit.FunSuite
import nebflow.net.{FetchError, FetchOk}
import nebflow.shared.PathUtil

import java.net.ConnectException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.atomic.{AtomicInteger, AtomicLong}

/**
 * `ModelCatalogRefresh` 单测（provider-model-autofill 批 B2；注入配置 / 时钟 / 假拉
 * 取器 / 临时 dataRoot，不碰真网）：
 *   - 本地命中路径不触发刷新（路由侧零出站，本 spec 钉刷新器闸与冷路径）；
 *   - 未命中触发一次拉取 → 投影 → 原子写缓存 → 热切换快照 → 二次命中；
 *   - TTL 内不重复拉取、过 TTL 再试；
 *   - 拉取失败 / 投影校验不过静默降级（不改缓存、不换快照、lastAttempt 更新）；
 *   - 并发 single-flight 只打一次上游；
 *   - 总闸 enabled=false、角色门关闭均零出站；写缓存失败只 warn 仍换快照；
 *   - 缓存/文档保留 MIT 元数据字段。
 */
class ModelCatalogRefreshSpec extends FunSuite:

  private val fixtureRawBody: String =
    """{
      |  "acme": {"models": {
      |    "fixture-model-1": {"limit": {"context": 321000, "output": 12000}, "modalities": {"input": ["text", "image"]}},
      |    "fixture-model-2": {"limit": {"context": 64000, "output": 4000}}
      |  }},
      |  "gateway": {"models": {
      |    "vendor/skipped-model": {"limit": {"context": 999, "output": 999}},
      |    "UTSC/deepseek-flash": {"limit": {"context": 111, "output": 111}}
      |  }}
      |}""".stripMargin

  private def fetchOk(body: String, leg: String = "direct"): FetchOk =
    FetchOk(body, leg, body.getBytes(StandardCharsets.UTF_8).length, 5L)

  private def withEnv[A](
    config: ModelCatalogRefreshConfig,
    fetch: ModelCatalogRefresh.Fetcher,
    writeCache: ModelCatalogRefresh.CacheWriter = null,
    gateAllowed: () => Boolean = () => true
  )(
    f: (os.Path, AtomicLong, AtomicInteger) => A
  ): A =
    val root = os.temp.dir(prefix = "model-catalog-refresh-")
    val original = PathUtil.dataRoot
    val clock = new AtomicLong(1_000_000L)
    val calls = new AtomicInteger(0)
    PathUtil.setDataRoot(root)
    ModelCatalog.resetToSeed()
    val countingFetch: ModelCatalogRefresh.Fetcher = (url, timeoutMs) =>
      calls.incrementAndGet()
      fetch(url, timeoutMs)
    try
      if writeCache == null then
        ModelCatalogRefresh.installForTest(config, countingFetch, () => clock.get(), gateAllowed = gateAllowed)
      else
        ModelCatalogRefresh.installForTest(
          config,
          countingFetch,
          () => clock.get(),
          writeCache = writeCache,
          gateAllowed = gateAllowed
        )
      f(root, clock, calls)
    finally
      ModelCatalogRefresh.resetForTest()
      ModelCatalog.resetToSeed()
      PathUtil.setDataRoot(original)
      os.remove.all(root)

  private val fastConfig = ModelCatalogRefreshConfig(
    enabled = true,
    ttlSec = 600L,
    timeoutMs = 4000L,
    sourceUrl = "https://models.dev/api.json",
    minEntries = 2
  )

  test("default config values follow the v2 plan (enabled / 600s / 4000ms / models.dev)") {
    val cfg = ModelCatalogRefreshConfig()
    assertEquals(cfg.enabled, true)
    assertEquals(cfg.ttlSec, 600L)
    assertEquals(cfg.timeoutMs, 4000L)
    assertEquals(cfg.sourceUrl, "https://models.dev/api.json")
    assertEquals(cfg.minEntries, ModelCatalog.MinCatalogEntries)
    assertEquals(ModelCatalogRefreshConfig.EnabledKey, "nebflow.modelCatalog.refresh.enabled")
    assertEquals(ModelCatalogRefreshConfig.TtlSecKey, "nebflow.modelCatalog.refresh.ttlSec")
    assertEquals(ModelCatalogRefreshConfig.TimeoutMsKey, "nebflow.modelCatalog.refresh.timeoutMs")
    assertEquals(ModelCatalogRefreshConfig.SourceUrlKey, "nebflow.modelCatalog.refresh.sourceUrl")
    assert(ModelCatalogRefresh.withinTtl(nowMs = 1_599_999L, lastAttemptMs = 1_000_000L, ttlSec = 600L))
    assert(!ModelCatalogRefresh.withinTtl(nowMs = 1_600_000L, lastAttemptMs = 1_000_000L, ttlSec = 600L))
    assert(!ModelCatalogRefresh.withinTtl(nowMs = 1_000_000L, lastAttemptMs = 0L, ttlSec = 600L))
  }

  test(
    "miss triggers one refresh: projection writes the cache atomically, swaps the snapshot and the second lookup hits"
  ) {
    withEnv(fastConfig, (_, _) => Right(fetchOk(fixtureRawBody))) { (root, clock, calls) =>
      assertEquals(ModelCatalog.lookup("fixture-model-1"), None, "seed does not know the fixture model")
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 1)
      val resolved = ModelCatalog.resolve("fixture-model-1")
      assertEquals(resolved.map(_._1), Some("fixture-model-1"))
      assertEquals(resolved.flatMap(_._2.context), Some(321000L))
      assertEquals(resolved.flatMap(_._2.maxOutput), Some(12000L))
      assertEquals(resolved.map(_._2.vision), Some(true))
      // slash ids are skipped by projection
      assertEquals(ModelCatalog.lookup("vendor/skipped-model"), None)
      assertEquals(ModelCatalog.lookup("UTSC/deepseek-flash"), None, "projection skips gateway alias entries")
      // cache file written with MIT metadata + sha of body
      val cachePath = root / ModelCatalog.CacheFileName
      assert(os.exists(cachePath), "cache file must be created")
      val cacheText = os.read(cachePath)
      val top = io.circe.parser.parse(cacheText).toOption.flatMap(_.asObject).get
      assertEquals(top("schema").flatMap(_.asNumber).flatMap(_.toInt), Some(1))
      assertEquals(top("license").flatMap(_.asString), Some("MIT"))
      assertEquals(top("sourceCopyright").flatMap(_.asString), Some("Copyright (c) 2025 models.dev"))
      assertEquals(top("source").flatMap(_.asString), Some("https://models.dev/api.json"))
      assert(top("fetchedAt").flatMap(_.asString).exists(_.matches("\\d{4}-\\d{2}-\\d{2}")))
      val expectedSha = MessageDigest
        .getInstance("SHA-256")
        .digest(fixtureRawBody.getBytes(StandardCharsets.UTF_8))
        .map(b => f"${b & 0xff}%02x")
        .mkString
      assertEquals(top("sourceSha256").flatMap(_.asString), Some(expectedSha))
      assertEquals(ModelCatalogRefresh.lastAttemptAt, clock.get())
      // cache survives a fresh load (cache > seed)
      ModelCatalog.resetToSeed()
      assertEquals(ModelCatalog.resolve("fixture-model-1").map(_._1), Some("fixture-model-1"))
    }
  }

  test("TTL blocks repeated refreshes inside the window and allows one after it expires") {
    withEnv(fastConfig, (_, _) => Right(fetchOk(fixtureRawBody))) { (_, clock, calls) =>
      val t0 = clock.get()
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 1)
      assertEquals(ModelCatalogRefresh.lastAttemptAt, t0)

      clock.set(t0 + 599_000L)
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 1, "within TTL must not hit upstream again")

      clock.set(t0 + 600_000L)
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 2, "after TTL expires a new refresh is allowed")
    }
  }

  test("fetch failure degrades silently: no throw, no cache file, snapshot unchanged, TTL still recorded") {
    withEnv(fastConfig, (_, _) => Left(FetchError.Transport(new ConnectException("offline"), "direct"))) {
      (root, clock, calls) =>
        ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
        assertEquals(calls.get(), 1)
        assert(!os.exists(root / ModelCatalog.CacheFileName), "failed refresh must not write the cache")
        assertEquals(ModelCatalog.resolve("fixture-model-1"), None, "snapshot must stay unchanged")
        assertEquals(ModelCatalog.resolve("gpt-5.5").map(_._1), Some("gpt-5-5"), "seed still serves local hits")
        assertEquals(ModelCatalogRefresh.lastAttemptAt, clock.get(), "failure still counts for TTL")
        ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
        assertEquals(calls.get(), 1, "TTL suppresses retry after failure")
    }
  }

  test("projection validation failure (too few entries) rejects the refresh silently") {
    val strictConfig = fastConfig.copy(minEntries = 10)
    withEnv(strictConfig, (_, _) => Right(fetchOk(fixtureRawBody))) { (root, _, calls) =>
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 1)
      assert(!os.exists(root / ModelCatalog.CacheFileName))
      assertEquals(ModelCatalog.resolve("fixture-model-1"), None)
    }
  }

  test("invalid JSON body / non-object source rejects the refresh silently") {
    withEnv(fastConfig, (_, _) => Right(fetchOk("{not json"))) { (root, _, _) =>
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assert(!os.exists(root / ModelCatalog.CacheFileName))
      assertEquals(ModelCatalog.resolve("fixture-model-1"), None)
    }
  }

  test("enabled=false disables outbound refresh entirely") {
    withEnv(fastConfig.copy(enabled = false), (_, _) => Right(fetchOk(fixtureRawBody))) { (_, _, calls) =>
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 0)
      assertEquals(ModelCatalogRefresh.lastAttemptAt, 0L)
    }
  }

  test("executor role gate closed skips outbound refresh while local lookup keeps working") {
    withEnv(fastConfig, (_, _) => Right(fetchOk(fixtureRawBody)), gateAllowed = () => false) { (_, _, calls) =>
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assertEquals(calls.get(), 0)
      assertEquals(ModelCatalogRefresh.lastAttemptAt, 0L)
      assertEquals(ModelCatalog.resolve("gpt-5.5").map(_._1), Some("gpt-5-5"))
    }
  }

  test("concurrent callers share one single-flight refresh") {
    withEnv(
      fastConfig,
      (_, _) =>
        Thread.sleep(150)
        Right(fetchOk(fixtureRawBody))
    ) { (_, _, calls) =>
      val fibers = List.fill(8)(ModelCatalogRefresh.refreshIfAllowed())
      fibers.parSequence.unsafeRunSync()
      assertEquals(calls.get(), 1, "N concurrent misses must hit upstream exactly once")
      assertEquals(ModelCatalog.resolve("fixture-model-1").map(_._1), Some("fixture-model-1"))
    }
  }

  test("cache write failure still swaps the in-memory snapshot and does not fail the refresh") {
    val failingWrite: ModelCatalogRefresh.CacheWriter = (_, _) => throw new java.io.IOException("read-only")
    withEnv(fastConfig, (_, _) => Right(fetchOk(fixtureRawBody)), writeCache = failingWrite) { (root, _, _) =>
      ModelCatalogRefresh.refreshIfAllowed().unsafeRunSync()
      assert(!os.exists(root / ModelCatalog.CacheFileName))
      assertEquals(ModelCatalog.resolve("fixture-model-1").map(_._1), Some("fixture-model-1"), "snapshot still swapped")
    }
  }

end ModelCatalogRefreshSpec
