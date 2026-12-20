package nebflow.gateway.rest

import cats.effect.IO
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.secrets.{ConfigCredentialStore, SecretsStore}
import nebflow.gateway.*
import nebflow.neblink.core.*
import nebflow.shared.PathUtil

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import scala.concurrent.duration.*

/**
 * 账号云同步的**真 HTTP 端到端**用例 —— 堵住「客户端只对着内存桩跑」这条集成缝。
 *
 * 修前缺口：`AccountCloudSyncSpec` 的传输层是 JVM 内的 `InMemoryManagedSyncServer`，
 * `syncPull/syncPush` 的 HTTP 编解码、鉴权头、非 2xx 原因透传、以及收藏族是否真能被
 * `CloudSyncCodec.AllowedFamilies` 放行（`encodePushRequest` 会**静默丢弃**白名单外的族）
 * 全都不在覆盖里。本件起**真 HTTP 服务端桩**（JDK `HttpServer`，按 neblink-server
 * `/api/v1/account/sync` 契约与鉴权方式 = `Authorization: Bearer <device session token>`），
 * 客户端用**真实传输层** [[nebflow.neblink.core.NeblinkClient]]（`sessionTokenOverride`
 * 注入设备会话令牌，其余传输面全真）走完整条链：
 *
 *   A 机登录触发 → 真 PUT 推送 → B 机（另一个 home）真 GET 拉取 → 物化回本机档
 *
 * 覆盖面：`llm_config`（含凭据引用）、`secrets`（account 与 device 两种 scope）、
 * `favorites`（account 作用域跨设备 + device 作用域隔离 + 删除墓碑）。
 * 另有两条失败面用例：403 原因透传到调用方与诊断档、低频重试（成功即停、不风暴）。
 *
 * 隔离纪律：数据根 / 机器根一律临时目录（绝不用宿主真实数据目录），桩端口用 0 由系统分配，
 * 用毕即关；零外联、不碰真实实例与生产 `D:\stand-data`。
 */
class AccountCloudSyncHttpE2ESpec extends CatsEffectSuite:

  // ── 真 HTTP 服务端桩（neblink-server `/api/v1/account/sync` 契约）────────────

  /**
   * 托管同步桩：认设备会话令牌，按 LWW（`updatedAt` → `deviceId` → `idem`）合并上行，
   * 支持 `If-None-Match` → 304，可开关「一律 403 + 指定原因」用于失败面用例。
   */
  private final class SyncStubServer:
    private val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    private val lock = new Object
    private var blobs: Map[String, Json] = Map.empty
    private var rev: Long = 0L
    private val gets = new java.util.concurrent.atomic.AtomicInteger(0)
    private val puts = new java.util.concurrent.atomic.AtomicInteger(0)

    @volatile var rejectAll: Boolean = false
    @volatile var rejectBody: String = """{"error":"Account sync not authorized for this device","code":"forbidden"}"""

    def url: String = s"http://127.0.0.1:${server.getAddress.getPort}"
    def pullCount: Int = gets.get()
    def pushCount: Int = puts.get()
    def storedKeys: Set[String] = lock.synchronized(blobs.keySet)

    def start(): SyncStubServer =
      server.createContext("/api/v1/account/sync", ex => handle(ex))
      server.start()
      this

    def stop(): Unit = server.stop(0)

    private def etagNow: String = lock.synchronized("\"v" + rev + "\"")

    private def respond(ex: HttpExchange, status: Int, body: String): Unit =
      ex.getResponseHeaders.add("ETag", etagNow)
      if status == 304 then
        ex.sendResponseHeaders(304, -1)
        ex.close()
      else
        val bytes = body.getBytes(StandardCharsets.UTF_8)
        ex.getResponseHeaders.add("Content-Type", "application/json")
        ex.sendResponseHeaders(status, bytes.length.toLong)
        val out = ex.getResponseBody
        out.write(bytes)
        out.close()

    private def handle(ex: HttpExchange): Unit =
      // 先排空请求体（JDK HttpServer 的 keep-alive 要求）
      val body = new String(ex.getRequestBody.readAllBytes(), StandardCharsets.UTF_8)
      val auth = Option(ex.getRequestHeaders.getFirst("Authorization")).getOrElse("")
      // 计数在鉴权闸之前：拒收的请求同样算一次尝试（重试用例读的就是「真的又打了一次」）。
      if ex.getRequestMethod == "GET" then gets.incrementAndGet()
      else if ex.getRequestMethod == "PUT" then puts.incrementAndGet()
      if rejectAll || !auth.startsWith("Bearer tok-") then respond(ex, 403, rejectBody)
      else
        ex.getRequestMethod match
          case "GET" =>
            val current = etagNow
            val inm = Option(ex.getRequestHeaders.getFirst("If-None-Match")).getOrElse("")
            if inm == current then respond(ex, 304, "")
            else
              val items = lock.synchronized(blobs.values.toVector)
              respond(
                ex,
                200,
                Json
                  .obj(
                    "mode" -> CloudSyncCodec.SyncModeManaged.asJson,
                    "etag" -> current.asJson,
                    "serverTime" -> System.currentTimeMillis().asJson,
                    "items" -> Json.arr(items*)
                  )
                  .noSpaces
              )
          case "PUT" =>
            val items = io.circe.parser
              .parse(body)
              .toOption
              .flatMap(_.hcursor.downField("items").as[List[Json]].toOption)
              .getOrElse(Nil)
            val applied = lock.synchronized {
              var n = 0
              items.foreach { in =>
                val c = in.hcursor
                val key = c.downField("itemKey").as[String].toOption.getOrElse("")
                if key.nonEmpty then
                  val inRank = (
                    c.downField("updatedAt").as[Long].toOption.getOrElse(0L),
                    c.downField("deviceId").as[String].toOption.getOrElse(""),
                    c.downField("idem").as[String].toOption.getOrElse("")
                  )
                  val wins = blobs.get(key).forall { cur =>
                    val cc = cur.hcursor
                    val curRank = (
                      cc.downField("updatedAt").as[Long].toOption.getOrElse(0L),
                      cc.downField("deviceId").as[String].toOption.getOrElse(""),
                      cc.downField("idem").as[String].toOption.getOrElse("")
                    )
                    Ordering.Tuple3(Ordering.Long, Ordering.String, Ordering.String).compare(inRank, curRank) > 0
                  }
                  if wins then
                    rev += 1L
                    blobs = blobs.updated(
                      key,
                      in.deepMerge(
                        Json.obj("mode" -> CloudSyncCodec.SyncModeManaged.asJson, "revision" -> rev.asJson)
                      )
                    )
                    n += 1
              }
              n
            }
            respond(
              ex,
              200,
              Json
                .obj(
                  "mode" -> CloudSyncCodec.SyncModeManaged.asJson,
                  "etag" -> etagNow.asJson,
                  "serverTime" -> System.currentTimeMillis().asJson,
                  "applied" -> applied.asJson
                )
                .noSpaces
            )
          case _ => respond(ex, 405, """{"error":"method not allowed"}""")

  // ── 夹具 ────────────────────────────────────────────────────────────────

  private val tempDirs = scala.collection.mutable.ListBuffer.empty[os.Path]

  private def mkTempDir(prefix: String): os.Path =
    val p = os.temp.dir(prefix = prefix)
    tempDirs += p
    p

  override def afterAll(): Unit =
    tempDirs.foreach(p => scala.util.Try(os.remove.all(p)))
    super.afterAll()

  /** 真实传输层（`NeblinkClient`）+ 注入的设备会话令牌；自动登录停摆 = 失败面用例不重登。 */
  private def mkClient(url: String, token: String): NeblinkClient =
    new NeblinkClient(
      NeblinkServerConfig(url = url, networkId = "n1", secret = "s"),
      0,
      autoLoginParked = IO.pure(true),
      sessionTokenOverride = Some(token)
    )

  /** 写一份本机收藏档（形态 = `/api/canvas-favorites` 落盘的那一份）。 */
  private def writeFavorites(root: os.Path, entries: (String, String)*): Unit =
    val list = entries.map { case (p, title) =>
      Json.obj("path" -> p.asJson, "title" -> title.asJson, "savedAt" -> 1796875000000L.asJson)
    }
    os.write.over(
      root / CanvasFavoritesRoutes.StoreFileName,
      Json.obj("version" -> 1.asJson, "list" -> Json.arr(list*)).spaces2,
      createFolders = true
    )

  private def favoritePaths(root: os.Path): Vector[String] =
    CanvasFavoritesRoutes.readEntries(root).flatMap(_.hcursor.downField("path").as[String].toOption)

  /** 轮询等待（只在测试里用；非阻塞 IO.sleep + deadline，条件成立即返回）。 */
  private def waitUntil(timeoutMs: Long, what: String)(cond: => Boolean): IO[Unit] =
    val deadline = System.currentTimeMillis() + timeoutMs
    def loop: IO[Unit] =
      IO.delay(cond).flatMap { ok =>
        if ok then IO.unit
        else if System.currentTimeMillis() >= deadline then
          IO.raiseError(new AssertionError(s"timed out waiting for $what"))
        else IO.sleep(20.millis) *> loop
      }
    loop

  /**
   * 可选的「两份 home」证据落盘：仅当传入 `-Dstand.e2e.evidence=<dir>` 时把指定的档复制出去
   * （默认零副作用、测试仍然自清临时目录）。用于人工过目「A 机加收藏 → B 机出现；A 机删 →
   * B 机消失」的盘面快照。
   */
  private def dumpEvidence(files: (String, os.Path)*): Unit =
    Option(System.getProperty("stand.e2e.evidence"))
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(os.Path(_))
      .foreach { out =>
        os.makeDir.all(out)
        files.foreach { case (name, p) =>
          if os.exists(p) then
            os.copy.over(p, out / name, createFolders = true)
            println(s"[e2e-evidence] $name <= $p")
        }
      }

  private def readProviderBaseUrl(root: os.Path): Option[String] =
    io.circe.parser
      .parse(os.read(PathUtil.configJsonReadPath(root)))
      .toOption
      .flatMap(
        _.hcursor
          .downField("llm")
          .downField("providers")
          .downField("openai-main")
          .downField("baseUrl")
          .as[String]
          .toOption
      )

  // ── 用例 ────────────────────────────────────────────────────────────────

  test(
    "real HTTP end-to-end: login trigger pushes, a second home pulls and materializes llm + account/device secrets + favorites (with delete)"
  ) {
    val stub = new SyncStubServer().start()
    val rootA = mkTempDir("e2e-http-a-")
    val rootB = mkTempDir("e2e-http-b-")

    val credRef = ConfigCredentialStore.mint(rootA, "sk-e2e-provider-key")
    val cfg = Json.obj(
      "llm" -> Json.obj(
        "providers" -> Json.obj(
          "openai-main" -> Json.obj(
            "protocol" -> "openai".asJson,
            "baseUrl" -> "https://api.example.test/v1".asJson,
            "apiKey" -> credRef.asJson,
            "models" -> Json.arr(Json.obj("id" -> "gpt-4o".asJson, "contextWindow" -> 128000.asJson))
          )
        )
      )
    )
    os.write.over(PathUtil.configJsonWritePath(rootA), cfg.spaces2, createFolders = true)

    val storeA = new SecretsStore(rootA / "secrets", rootA)
    // account 作用域路径（不在本机专属根之下）⇒ 跨设备走
    val sharedDoc = "Z:/stand-shared/docs/handbook.md"
    // device 作用域路径（落在 A 的数据根 = 临时目录之下）⇒ 只在 A 机有意义
    val localOnly = (rootA / "vault" / "local-only.md").toString
    writeFavorites(rootA, sharedDoc -> "Handbook", localOnly -> "Local only")

    val clientA = mkClient(stub.url, "tok-A")
    val clientB = mkClient(stub.url, "tok-B")
    val svcA = new AccountCloudSyncService(
      rootA,
      () => Some(clientA),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L
    )
    val svcB = new AccountCloudSyncService(
      rootB,
      () => Some(clientB),
      () => "dev-B",
      () => "Desktop-B",
      debounceMs = 10L
    )

    val body = for
      _ <- storeA.create("shared-oss-key", "oss-secret-value")
      _ <- storeA.setMetadata("shared-oss-key", None, Some("Shared OSS"), List("cloud"), Some("account"), None, None)
      _ <- storeA.create("dev-a-local-ssh", "ssh-key-only-for-A")
      _ <- storeA.setMetadata(
        "dev-a-local-ssh",
        None,
        Some("Device A only"),
        Nil,
        Some("device"),
        Some("dev-A"),
        Some("Laptop-A")
      )

      // ① 登录触发（生产路径 = NeblinkService.setRelayClient(Some) → triggerLoginSync）
      _ = svcA.triggerLoginSync()
      _ <- waitUntil(5000L, "login-triggered push over real HTTP")(stub.pushCount > 0)
      _ <- waitUntil(5000L, "device A sync to land")(svcA.readState().lastSyncAt.isDefined)

      storedAfterPush = stub.storedKeys
      _ = assert(
        storedAfterPush.exists(_.startsWith("favorites:account:")),
        s"favorites family dropped on the wire (whitelist?): $storedAfterPush"
      )
      _ = assert(storedAfterPush.exists(_.startsWith("favorites:device:dev-A:")), storedAfterPush.toString)
      _ = assert(storedAfterPush.exists(_.startsWith("account:shared-oss-key")), storedAfterPush.toString)
      _ = assert(storedAfterPush.exists(_.startsWith("llm:provider:openai-main")), storedAfterPush.toString)

      // ② 另一个 home（B 机）真 GET 拉取 + 物化
      stB <- svcB.syncNow()
      _ = assert(stB.isRight, s"B sync failed: $stB")
      _ = assertEquals(readProviderBaseUrl(rootB), Some("https://api.example.test/v1"))
      _ = assertEquals(ConfigCredentialStore.resolveManaged(rootB, credRef, "test"), "sk-e2e-provider-key")
      _ = assertEquals(os.read(rootB / "secrets" / "shared-oss-key"), "oss-secret-value")
      _ = assert(
        !os.exists(rootB / "secrets" / "dev-a-local-ssh"),
        "device-scoped secret of A must NOT materialize on B"
      )
      _ = assertEquals(
        favoritePaths(rootB),
        Vector(sharedDoc),
        "account favorite must materialize on B; device-local favorite must stay on A"
      )
      _ = dumpEvidence(
        "A-canvas-favorites-after-push.json" -> (rootA / CanvasFavoritesRoutes.StoreFileName),
        "B-canvas-favorites-after-pull.json" -> (rootB / CanvasFavoritesRoutes.StoreFileName),
        "A-account-cloud-sync.json" -> (rootA / AccountCloudSyncService.StateFileName)
      )

      // ③ A 机取消收藏 → 墓碑上行 → B 机从物化档里消失
      _ = writeFavorites(rootA)
      _ <- svcA.syncNow()
      _ <- svcB.syncNow()
      _ = assertEquals(favoritePaths(rootB), Vector.empty[String], "delete must propagate through the tombstone")
      _ = dumpEvidence(
        "A-canvas-favorites-after-delete.json" -> (rootA / CanvasFavoritesRoutes.StoreFileName),
        "B-canvas-favorites-after-delete.json" -> (rootB / CanvasFavoritesRoutes.StoreFileName)
      )
      _ <- svcB.syncNow()
      _ <- svcA.syncNow()
      _ = assertEquals(favoritePaths(rootB), Vector.empty[String], "tombstone must not be resurrected")
    yield ()

    body.guarantee(IO.delay(stub.stop()))
  }

  test("real HTTP 403 carries the server reason verbatim and the low-frequency retry recovers, then stops") {
    val stub = new SyncStubServer().start()
    val root = mkTempDir("e2e-http-retry-")
    stub.rejectAll = true
    val svc = new AccountCloudSyncService(
      root,
      () => Some(mkClient(stub.url, "tok-A")),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L,
      retryDelaysMs = Vector(80L, 160L)
    )
    val store = new SecretsStore(root / "secrets", root)
    val body = for
      _ <- store.create("k1", "v1")
      first <- svc.syncNow()
      err = first.swap.toOption.getOrElse("")
      _ = assert(err.startsWith("HTTP 403"), s"status line missing: $err")
      _ = assert(err.contains("not authorized"), s"server reason did not reach the caller: $err")
      _ = assertEquals(svc.readState().lastError, Some(err), "lastError (diagnostic route) must carry the reason")
      beforeRecovery = stub.pullCount
      _ = stub.rejectAll = false
      _ <- waitUntil(5000L, "retry to clear lastError")(svc.readState().lastError.isEmpty)
      afterRecovery = stub.pullCount
      _ = assert(afterRecovery > beforeRecovery, "retry must actually re-hit the server")
      _ <- IO.sleep(scala.concurrent.duration.FiniteDuration(500, java.util.concurrent.TimeUnit.MILLISECONDS))
      _ = assertEquals(stub.pullCount, afterRecovery, "success must stop the retry ladder (no storm)")
      _ = assertEquals(os.read(root / "secrets" / "k1"), "v1")
    yield ()
    body.guarantee(IO.delay(stub.stop()))
  }

  test("real HTTP 403 with a token-rejection body now satisfies the existing self-heal predicate") {
    val stub = new SyncStubServer().start()
    val root = mkTempDir("e2e-http-tokenrej-")
    stub.rejectAll = true
    stub.rejectBody = """{"error":"Invalid or expired token","code":"unauthorized"}"""
    val svc = new AccountCloudSyncService(
      root,
      () => Some(mkClient(stub.url, "tok-A")),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L,
      retryDelaysMs = Vector(10_000L)
    )
    val body = for
      first <- svc.syncNow()
      err = first.swap.toOption.getOrElse("")
      // 既有自愈判据（NeblinkClient.sessionRecoverable）= `HTTP 403` + 体含 token；
      // 修前只剩 "HTTP 403"，这条判据永远不成立 ⇒ 会话被踢后同步面再也自愈不了。
      _ = assert(err.startsWith("HTTP 403"), err)
      _ = assert(err.toLowerCase.contains("token"), s"self-heal predicate input missing: $err")
      _ = assertEquals(stub.pullCount, 1, "a single attempt; no re-login loop (parked session)")
    yield ()
    body.guarantee(IO.delay(stub.stop()))
  }

  test("real HTTP: STT config rides the server-allowed panel family and its apiKey rides the secrets family") {
    val stub = new SyncStubServer().start()
    val rootA = mkTempDir("e2e-http-stt-a-")
    val rootB = mkTempDir("e2e-http-stt-b-")
    val secret = "sk-e2e-http-stt-secret-7788"
    val endpoint = "http://100.64.0.9:8000/v1/audio/transcriptions"
    os.write.over(
      SttService.configPathFor(rootA),
      Json
        .obj(
          "apiKey" -> secret.asJson,
          "endpoint" -> endpoint.asJson,
          "model" -> "moss-asr".asJson,
          "enabled" -> true.asJson
        )
        .noSpaces,
      createFolders = true
    )
    val svcA = new AccountCloudSyncService(
      rootA,
      () => Some(mkClient(stub.url, "tok-A")),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L
    )
    val svcB = new AccountCloudSyncService(
      rootB,
      () => Some(mkClient(stub.url, "tok-B")),
      () => "dev-B",
      () => "Desktop-B",
      debounceMs = 10L
    )
    val body = for
      stA <- svcA.syncNow()
      _ = assert(stA.isRight, s"syncA failed: $stA")
      keys = stub.storedKeys
      _ = assert(
        keys.contains("panel:speech.stt"),
        s"panel family silently dropped on the wire (CloudSyncCodec whitelist?): $keys"
      )
      _ = assert(keys.exists(_.startsWith("account:config-")), s"secret channel entry missing: $keys")
      stB <- svcB.syncNow()
      _ = assert(stB.isRight, s"syncB failed: $stB")
      cfgB = io.circe.parser
        .parse(os.read(SttService.configPathFor(rootB)))
        .toOption
        .get
      _ = assertEquals(cfgB.hcursor.downField("endpoint").as[String].toOption, Some(endpoint))
      _ = assertEquals(cfgB.hcursor.downField("model").as[String].toOption, Some("moss-asr"))
      refB = cfgB.hcursor.downField("apiKey").as[String].toOption.getOrElse("")
      _ = assert(ConfigCredentialStore.isManagedReference(refB), s"B apiKey not a managed reference: $refB")
      _ = assertEquals(ConfigCredentialStore.resolveManaged(rootB, refB, "test"), secret)
      _ = assert(!os.read(SttService.configPathFor(rootB)).contains(secret))
    yield ()
    body.guarantee(IO.delay(stub.stop()))
  }

  test("real HTTP: websearch config rides the server-allowed panel family and its apiKey rides the secrets family") {
    val stub = new SyncStubServer().start()
    val rootA = mkTempDir("e2e-http-websearch-a-")
    val rootB = mkTempDir("e2e-http-websearch-b-")
    val secret = "sk-search-e2e-fixture-42"
    val baseUrl = "https://open.bigmodel.cn/api/paas/v4"
    val searchSection = Json.obj(
      "enabled" -> true.asJson,
      "activeProvider" -> "zhipu".asJson,
      "providers" -> Json.obj(
        "zhipu" -> Json.obj(
          "type" -> "zhipu".asJson,
          "apiKey" -> secret.asJson,
          "plan" -> "payg".asJson,
          "baseUrl" -> baseUrl.asJson
        )
      )
    )
    os.write.over(
      PathUtil.configJsonWritePath(rootA),
      Json.obj("search" -> searchSection).spaces2,
      createFolders = true
    )
    val svcA = new AccountCloudSyncService(
      rootA,
      () => Some(mkClient(stub.url, "tok-A")),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L
    )
    val svcB = new AccountCloudSyncService(
      rootB,
      () => Some(mkClient(stub.url, "tok-B")),
      () => "dev-B",
      () => "Desktop-B",
      debounceMs = 10L
    )
    val body = for
      stA <- svcA.syncNow()
      _ = assert(stA.isRight, s"syncA failed: $stA")
      keys = stub.storedKeys
      _ = assert(
        keys.contains("panel:websearch"),
        s"panel family silently dropped on the wire (CloudSyncCodec whitelist?): $keys"
      )
      _ = assert(keys.exists(_.startsWith("account:config-")), s"secret channel entry missing: $keys")
      stB <- svcB.syncNow()
      _ = assert(stB.isRight, s"syncB failed: $stB")
      cfgB = io.circe.parser
        .parse(os.read(PathUtil.configJsonReadPath(rootB)))
        .toOption
        .get
      secB = cfgB.hcursor.downField("search")
      _ = assertEquals(secB.downField("activeProvider").as[String].toOption, Some("zhipu"))
      zhipuB = secB.downField("providers").downField("zhipu")
      _ = assertEquals(zhipuB.downField("type").as[String].toOption, Some("zhipu"))
      _ = assertEquals(zhipuB.downField("baseUrl").as[String].toOption, Some(baseUrl))
      refB = zhipuB.downField("apiKey").as[String].toOption.getOrElse("")
      _ = assert(ConfigCredentialStore.isManagedReference(refB), s"B apiKey not a managed reference: $refB")
      _ = assertEquals(ConfigCredentialStore.resolveManaged(rootB, refB, "test"), secret)
      _ = assert(!os.read(PathUtil.configJsonReadPath(rootB)).contains(secret))
    yield ()
    body.guarantee(IO.delay(stub.stop()))
  }

end AccountCloudSyncHttpE2ESpec
