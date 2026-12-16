package nebflow.gateway.rest

import cats.effect.IO
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.secrets.{AccountCloudSyncHooks, ConfigCredentialStore, SecretsCatalog, SecretsStore}
import nebflow.gateway.*
import nebflow.neblink.core.*
import nebflow.shared.PathUtil
import org.slf4j.LoggerFactory

import java.util.concurrent.atomic.{AtomicBoolean, AtomicInteger}
import scala.jdk.CollectionConverters.*

class AccountCloudSyncSpec extends CatsEffectSuite:

  private val tempDirs = scala.collection.mutable.ListBuffer.empty[os.Path]

  private def mkTempDir(prefix: String): os.Path =
    val p = os.temp.dir(prefix = prefix)
    tempDirs += p
    p

  override def afterAll(): Unit =
    tempDirs.foreach(p => scala.util.Try(os.remove.all(p)))
    super.afterAll()

  /** 内存模拟 `neblink-server` `/api/v1/account/sync`（`mode: "managed"`）。 */
  private final class InMemoryManagedSyncServer extends CloudSyncTransport:
    private val lock = new Object
    private var blobs: Map[String, CloudSyncItem] = Map.empty
    private var rev: Long = 0L
    @volatile var pushCount: Int = 0

    def currentBlobs: Map[String, CloudSyncItem] = lock.synchronized(blobs)

    override def syncPull(
      since: Option[String] = None,
      family: Option[String] = None,
      ifNoneMatch: Option[String] = None
    ): IO[Either[String, CloudSyncPullResult]] = IO {
      lock.synchronized {
        val etag = s"\"v$rev\""
        if ifNoneMatch.contains(etag) then
          Right(
            CloudSyncPullResult(
              notModified = true,
              etag = Some(etag),
              serverTime = System.currentTimeMillis(),
              items = Nil
            )
          )
        else
          val items = blobs.values.filter(i => family.forall(_ == i.family)).toList.sortBy(_.revision)
          Right(
            CloudSyncPullResult(
              notModified = false,
              etag = Some(etag),
              serverTime = System.currentTimeMillis(),
              items = items
            )
          )
      }
    }

    override def syncPush(items: List[CloudSyncPushItem]): IO[Either[String, CloudSyncPushResult]] = IO {
      lock.synchronized {
        pushCount += 1
        var applied = 0
        items.foreach { in =>
          val cur = blobs.get(in.itemKey)
          val wins = cur.forall(c =>
            AccountCloudSyncService.compareRank(in.updatedAt, in.deviceId, in.idem, c.updatedAt, c.deviceId, c.idem) > 0
          )
          if wins then
            rev += 1L
            blobs = blobs.updated(
              in.itemKey,
              CloudSyncItem(in.family, in.itemKey, in.payload, in.deleted, in.updatedAt, in.deviceId, in.idem, rev)
            )
            applied += 1
        }
        val etag = s"\"v$rev\""
        Right(CloudSyncPushResult(etag = Some(etag), serverTime = System.currentTimeMillis(), appliedCount = applied))
      }
    }

    def putRawForTest(item: CloudSyncItem): Unit = lock.synchronized {
      rev += 1L
      blobs = blobs.updated(item.itemKey, item.copy(revision = rev))
    }

  test("CloudSyncCodec: managed mode JSON request/response contract roundtrip") {
    val reqJson = CloudSyncCodec.encodePushRequest(
      List(
        CloudSyncPushItem(
          family = "llm_config",
          itemKey = "llm:provider:deepseek",
          payload = Some(Json.obj("providerId" -> "deepseek".asJson)),
          deleted = false,
          updatedAt = 1796875000000L,
          deviceId = "dev-A",
          idem = "idem-1"
        )
      )
    )
    val parsedReq = io.circe.parser.parse(reqJson).toOption.get
    assertEquals(parsedReq.hcursor.downField("mode").as[String].toOption, Some("managed"))
    val items = parsedReq.hcursor.downField("items").as[List[Json]].toOption.get
    assertEquals(items.size, 1)
    assertEquals(items.head.hcursor.downField("mode").as[String].toOption, Some("managed"))
    assertEquals(items.head.hcursor.downField("itemKey").as[String].toOption, Some("llm:provider:deepseek"))

    val pullBody =
      """{"mode":"managed","etag":"\"v1\"","serverTime":1796875000100,"items":[{"family":"secrets","itemKey":"account:oss","mode":"managed","payload":{"name":"oss","value":"s1"},"deleted":false,"updatedAt":1796875000050,"deviceId":"dev-A","idem":"idem-2","revision":1}]}"""
    val pulled = CloudSyncCodec.decodePullResult(pullBody, None).toOption.get
    assertEquals(pulled.items.size, 1)
    assertEquals(pulled.items.head.itemKey, "account:oss")
    assertEquals(pulled.items.head.payload.flatMap(_.hcursor.downField("name").as[String].toOption), Some("oss"))
  }

  test(
    "Two-device automatic silent sync (no master password): LLM config + account secrets sync, device-scoped secrets stay isolated"
  ) {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-dev-a-")
    val rootB = mkTempDir("sync-dev-b-")

    val credRef = ConfigCredentialStore.mint(rootA, "sk-llm-provider-key-A")
    val cfgJson = Json.obj(
      "llm" -> Json.obj(
        "providers" -> Json.obj(
          "openai-main" -> Json.obj(
            "protocol" -> "openai".asJson,
            "baseUrl" -> "https://api.openai.com/v1".asJson,
            "apiKey" -> credRef.asJson,
            "models" -> Json.arr(Json.obj("id" -> "gpt-4o".asJson, "contextWindow" -> 128000.asJson))
          )
        )
      )
    )
    os.write.over(rootA / "nebflow.json", cfgJson.spaces2)

    val storeA = new SecretsStore(rootA / "secrets", rootA)
    val storeB = new SecretsStore(rootB / "secrets", rootB)

    for
      _ <- storeA.create("shared-oss-key", "oss-secret-value")
      _ <- storeA.setMetadata("shared-oss-key", None, Some("Shared OSS"), List("cloud"), Some("account"), None, None)
      _ <- storeA.create("dev-a-local-ssh", "ssh-key-only-for-A")
      _ <- storeA.setMetadata(
        "dev-a-local-ssh",
        None,
        Some("Device A only"),
        List("local"),
        Some("device"),
        Some("dev-A"),
        Some("Laptop-A")
      )

      svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
      svcB = new AccountCloudSyncService(rootB, () => Some(cloud), () => "dev-B", () => "Desktop-B", debounceMs = 10L)

      // No master password required: syncNow() pushes A and pulls into B silently
      stA <- svcA.syncNow()
      _ = assert(stA.isRight, s"syncA failed: $stA")
      _ = assertEquals(stA.toOption.get.mode, "managed")
      _ = assert(stA.toOption.get.enabled)

      stB <- svcB.syncNow()
      _ = assert(stB.isRight, s"syncB failed: $stB")

      // Verify Device B received LLM config & account-scoped secrets, NOT dev-a-local-ssh
      cfgB = io.circe.parser.parse(os.read(nebflow.shared.PathUtil.configJsonReadPath(rootB))).toOption.get
      _ = assertEquals(
        cfgB.hcursor
          .downField("llm")
          .downField("providers")
          .downField("openai-main")
          .downField("baseUrl")
          .as[String]
          .toOption,
        Some("https://api.openai.com/v1")
      )
      _ = assertEquals(ConfigCredentialStore.resolveManaged(rootB, credRef, "test"), "sk-llm-provider-key-A")
      _ = assertEquals(os.read(rootB / "secrets" / "shared-oss-key"), "oss-secret-value")
      _ = assert(
        !os.exists(rootB / "secrets" / "dev-a-local-ssh"),
        "Device A exclusive secret must NOT land on Device B"
      )

      // Device B creates its own device-exclusive secret -> Device A must NOT receive it
      _ <- storeB.create("dev-b-gpu-token", "gpu-token-B-only")
      _ <- storeB.setMetadata(
        "dev-b-gpu-token",
        None,
        Some("Device B only"),
        Nil,
        Some("device"),
        Some("dev-B"),
        Some("Desktop-B")
      )
      _ <- svcB.syncNow()
      _ <- svcA.syncNow()
      _ = assert(
        !os.exists(rootA / "secrets" / "dev-b-gpu-token"),
        "Device B exclusive secret must NOT land on Device A"
      )
    yield ()
  }

  test("Debounced background push & login sync trigger silently without echo") {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-debounce-a-")
    val rootB = mkTempDir("sync-debounce-b-")
    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 40L)
    val svcB = new AccountCloudSyncService(rootB, () => Some(cloud), () => "dev-B", () => "Desktop-B", debounceMs = 40L)

    AccountCloudSyncHooks.register(
      onSecretChange = (r, _) => if r == rootA then svcA.triggerBackgroundPush(),
      onConfigChange = r => if r == rootA then svcA.triggerBackgroundPush()
    )

    val storeA = new SecretsStore(rootA / "secrets", rootA)
    for
      _ <- storeA.create("k1", "v1")
      _ <- storeA.create("k2", "v2")
      _ <- IO.sleep(scala.concurrent.duration.FiniteDuration(200, java.util.concurrent.TimeUnit.MILLISECONDS))
      // Rapid writes coalesced into a single debounced push
      _ = assertEquals(cloud.pushCount, 1)

      // Trigger login sync on Device B
      _ = svcB.triggerLoginSync()
      _ <- IO.sleep(scala.concurrent.duration.FiniteDuration(150, java.util.concurrent.TimeUnit.MILLISECONDS))
      _ = assertEquals(os.read(rootB / "secrets" / "k1"), "v1")
      _ = assertEquals(os.read(rootB / "secrets" / "k2"), "v2")
    yield ()
  }

  test("LWW conflict resolution keeps deterministic winner and records loser in history") {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-lww-a-")
    val storeA = new SecretsStore(rootA / "secrets", rootA)
    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)

    for
      _ <- storeA.create("shared-key", "local-newer-value")
      _ <- svcA.syncNow()
      st1 = svcA.readState()
      localEntry = st1.entries("account:shared-key")

      olderRemote = CloudSyncItem(
        family = "secrets",
        itemKey = "account:shared-key",
        payload = Some(Json.obj("name" -> "shared-key".asJson, "value" -> "older-val".asJson)),
        deleted = false,
        updatedAt = localEntry.updatedAt - 5000L,
        deviceId = "dev-Z",
        idem = "older-idem",
        revision = 99L
      )
      _ = cloud.putRawForTest(olderRemote)
      _ <- svcA.syncNow()
      _ = assertEquals(os.read(rootA / "secrets" / "shared-key"), "local-newer-value")
      st2 = svcA.readState()
      _ = assert(st2.entries("account:shared-key").history.exists(_.idem == "older-idem"))
    yield ()
  }

  // ── 收藏并入账号云同步（作者 2026-12-14 裁定「并入同一套云同步」）────────────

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

  test("Favorites ride the same sync engine: account scope travels, device-local stays home, delete tombstones") {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-fav-a-")
    val rootB = mkTempDir("sync-fav-b-")
    // account 作用域路径：不在本机专属根（数据根 / 主目录 / 临时目录）之下 ⇒ 跨设备走
    val sharedDoc = "Z:/stand-shared/docs/handbook.md"
    // device 作用域路径：落在本机数据根（rootA 在临时目录下）⇒ 只对 A 机有意义
    val localOnly = (rootA / "vault" / "local-only.md").toString
    writeFavorites(rootA, sharedDoc -> "Handbook", localOnly -> "Local only")

    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val svcB = new AccountCloudSyncService(rootB, () => Some(cloud), () => "dev-B", () => "Desktop-B", debounceMs = 10L)

    for
      stA <- svcA.syncNow()
      _ = assert(stA.isRight, s"syncA failed: $stA")
      keys = cloud.currentBlobs.keySet
      _ = assert(keys.exists(_.startsWith("favorites:account:")), s"account favorite not pushed: $keys")
      _ = assert(keys.exists(_.startsWith("favorites:device:dev-A:")), s"device favorite not pushed: $keys")
      _ = assertEquals(stA.toOption.get.syncedFavoriteCount, 2)

      stB <- svcB.syncNow()
      _ = assert(stB.isRight, s"syncB failed: $stB")
      _ = assertEquals(favoritePaths(rootB), Vector(sharedDoc), "device-local favorite must NOT land on device B")

      // A 机取消收藏 → 墓碑下发 → B 机消失
      _ = writeFavorites(rootA)
      _ <- svcA.syncNow()
      _ <- svcB.syncNow()
      _ = assertEquals(favoritePaths(rootB), Vector.empty[String], "delete must propagate through the tombstone")

      // 不复活：B 再同步、A 再拉，B 仍无该条
      _ <- svcB.syncNow()
      _ <- svcA.syncNow()
      _ = assertEquals(favoritePaths(rootB), Vector.empty[String], "tombstone must not be resurrected")
    yield ()
  }

  test("Sync failure carries the server reason and retries at low frequency until success") {
    val root = mkTempDir("sync-retry-")
    val failReason = "HTTP 403: Account sync not authorized for this device"
    val attempts = new java.util.concurrent.atomic.AtomicInteger(0)
    // 前两次失败（模拟服务端鉴权面未修好），第 3 次起成功（修好后自愈）
    val flaky = new CloudSyncTransport:
      private val inner = new InMemoryManagedSyncServer
      private def tripped: Boolean = attempts.incrementAndGet() <= 2
      override def syncPull(
        since: Option[String] = None,
        family: Option[String] = None,
        ifNoneMatch: Option[String] = None
      ): IO[Either[String, CloudSyncPullResult]] =
        if tripped then IO.pure(Left(failReason)) else inner.syncPull(since, family, ifNoneMatch)
      override def syncPush(items: List[CloudSyncPushItem]): IO[Either[String, CloudSyncPushResult]] =
        inner.syncPush(items)

    val svc = new AccountCloudSyncService(
      root,
      () => Some(flaky),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L,
      retryDelaysMs = Vector(60L, 120L)
    )
    val store = new SecretsStore(root / "secrets", root)
    for
      _ <- store.create("k1", "v1")
      first <- svc.syncNow()
      _ = assert(first.isLeft, s"first sync must fail: $first")
      _ = assertEquals(first.swap.toOption.get, failReason, "server reason must reach the caller verbatim")
      _ = assertEquals(svc.readState().lastError, Some(failReason), "reason must be persisted for the diagnostic route")
      statusAfterFailure <- svc.status()
      _ = assertEquals(statusAfterFailure.lastError, Some(failReason))
      _ <- IO.sleep(scala.concurrent.duration.FiniteDuration(600, java.util.concurrent.TimeUnit.MILLISECONDS))
      st = svc.readState()
      _ = assertEquals(st.lastError, None, "retry must clear lastError once the server accepts")
      _ = assert(st.lastSyncAt.isDefined, "retry must land a successful sync")
      _ = assertEquals(os.read(root / "secrets" / "k1"), "v1")
      _ = assert(attempts.get() <= 4, s"retry storm: ${attempts.get()} attempts for one failure ladder")
    yield ()
  }

  test("Push failure keeps local items pending so the next sync really uplinks them") {
    val root = mkTempDir("sync-pushfail-")
    val inner = new InMemoryManagedSyncServer
    val pushDown = new java.util.concurrent.atomic.AtomicBoolean(true)
    val flaky = new CloudSyncTransport:
      override def syncPull(
        since: Option[String] = None,
        family: Option[String] = None,
        ifNoneMatch: Option[String] = None
      ): IO[Either[String, CloudSyncPullResult]] = inner.syncPull(since, family, ifNoneMatch)
      override def syncPush(items: List[CloudSyncPushItem]): IO[Either[String, CloudSyncPushResult]] =
        if pushDown.get() then IO.pure(Left("HTTP 503: upstream unavailable")) else inner.syncPush(items)
    val svc = new AccountCloudSyncService(
      root,
      () => Some(flaky),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L,
      retryDelaysMs = Vector(60_000L)
    )
    val store = new SecretsStore(root / "secrets", root)
    for
      _ <- store.create("k1", "v1")
      failed <- svc.syncNow()
      _ = assert(failed.isLeft, s"push must fail while the leg is down: $failed")
      _ = assert(inner.currentBlobs.isEmpty, "nothing must land while the push leg is down")
      // 推送失败后 contentHash 不得记成新值，否则条目会被判「已同步」而永不上行
      _ = assert(
        svc.readState().entries.get("account:k1").forall(e => e.deleted || e.contentHash.isEmpty),
        s"failed push must not record the content hash: ${svc.readState().entries.get("account:k1")}"
      )
      _ <- store.create("k2", "v2")
      _ = pushDown.set(false)
      ok <- svc.syncNow()
      _ = assert(ok.isRight, s"the next sync must succeed: $ok")
      keys = inner.currentBlobs.keySet
      _ = assert(keys.contains("account:k1"), s"k1 must uplink after the failed push: $keys")
      _ = assert(keys.contains("account:k2"), s"k2 must uplink too: $keys")
    yield ()
  }

  test("CloudSyncCodec.describeHttpFailure surfaces the server reason instead of a bare status line") {
    assertEquals(
      CloudSyncCodec.describeHttpFailure(403, """{"error":"Invalid or expired token","code":"unauthorized"}"""),
      "HTTP 403: Invalid or expired token"
    )
    assertEquals(CloudSyncCodec.describeHttpFailure(403, "   "), "HTTP 403")
    assertEquals(CloudSyncCodec.describeHttpFailure(500, "upstream\nexploded"), "HTTP 500: upstream exploded")
    val long = "x" * 400
    assertEquals(
      CloudSyncCodec.describeHttpFailure(502, long),
      "HTTP 502: " + long.take(CloudSyncCodec.MaxFailureReasonChars) + "…"
    )
    // 既有自愈判据（NeblinkClient.sessionRecoverable）要求的形态：`HTTP 403` + 体含 token
    val tokenRejected = CloudSyncCodec.describeHttpFailure(403, """{"error":"Invalid or expired token"}""")
    assert(tokenRejected.startsWith("HTTP 403"), tokenRejected)
    assert(tokenRejected.toLowerCase.contains("token"), tokenRejected)
  }

  test("SecretsCatalog backward compatibility & SecretsStore scope metadata") {
    val root = mkTempDir("sync-catalog-compat-")
    os.makeDir.all(root / "secrets")
    os.write(root / "secrets" / "legacy-key", "v1")
    os.write(
      root / "secrets-meta.json",
      """{"version":2,"secrets":{"legacy-key":{"description":"old entry","tags":["legacy"]}}}"""
    )
    val loaded = SecretsCatalog.load(root)
    assertEquals(loaded("legacy-key").scope, SecretsCatalog.ScopeAccount)
    assertEquals(loaded("legacy-key").deviceId, None)

    val store = new SecretsStore(root / "secrets", root)
    for
      _ <- store.create("dev-only-key", "v2")
      _ <- store.setMetadata("dev-only-key", None, None, Nil, Some("device"), Some("dev-123"), Some("My-PC"))
      listRes <- store.list()
      entries = listRes.toOption.get
      devEntry = entries.find(_.name == "dev-only-key").get
      _ = assertEquals(devEntry.scope, "device")
      _ = assertEquals(devEntry.deviceId, Some("dev-123"))
      _ = assertEquals(devEntry.deviceName, Some("My-PC"))
    yield ()
  }

  // ── 设置面板配置并入账号云同步（STT / TTS / imagegen，`panel` 族）────────────

  /** 挂一个 logback 根 ListAppender：返回执行结果 + 期间全部日志行（安全断言用）。 */
  private def withLogCapture[A](io: IO[A]): IO[(A, Vector[String])] =
    val lb = LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME).asInstanceOf[LogbackLogger]
    val appender = new ListAppender[ILoggingEvent]
    IO.delay { appender.start(); lb.addAppender(appender) }
      .bracket { _ =>
        io.map(a => (a, appender.list.asScala.toVector.map(_.getFormattedMessage)))
      } { _ =>
        IO.delay { lb.detachAppender(appender); appender.stop() }
      }

  private def readJsonFile(f: os.Path): Json =
    io.circe.parser.parse(os.read(f)).toOption.get

  test("panel payload codec refuses plaintext apiKey / malformed refs (fail-closed)") {
    assert(
      AccountCloudSyncService
        .decodeSttPanelPayload(
          Json.obj("endpoint" -> "https://stt.example.test/t".asJson, "apiKey" -> "sk-plaintext-123".asJson)
        )
        .isEmpty
    )
    assert(
      AccountCloudSyncService.decodeSttPanelPayload(Json.obj("apiKeyRef" -> "sk-plaintext-123".asJson)).isEmpty
    )
    assert(
      AccountCloudSyncService
        .decodeTtsPanelPayload(
          Json.obj("endpoint" -> "https://tts.example.test/t".asJson, "apiKey" -> "sk-plaintext-456".asJson)
        )
        .isEmpty
    )
    assert(
      AccountCloudSyncService
        .decodeSttPanelPayload(Json.obj("endpoint" -> "https://stt.example.test/t".asJson, "enabled" -> false.asJson))
        .isDefined
    )
  }

  test(
    "STT config syncs over panel family: plaintext apiKey is minted into the secrets channel, device B materializes stt-config.json, hot-reloads, and logs never carry the key"
  ) {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-stt-a-")
    val rootB = mkTempDir("sync-stt-b-")
    val sttSecret = "sk-stt-cloud-secret-9911"
    val endpoint = "http://100.64.0.12:8000/v1/audio/transcriptions"

    // 设备 A：存量形态的 stt-config.json（apiKey 还是明文）
    os.write.over(
      SttService.configPathFor(rootA),
      Json
        .obj(
          "apiKey" -> sttSecret.asJson,
          "model" -> "moss-asr".asJson,
          "endpoint" -> endpoint.asJson,
          "enabled" -> true.asJson
        )
        .noSpaces,
      createFolders = true
    )

    // 设备 B 的热更回调：被调时验证「密钥已先落盘 + 配置文件已写回引用」
    val reloadCount = new AtomicInteger(0)
    val reloadSawSecret = new AtomicBoolean(false)
    val reloadSawConfig = new AtomicBoolean(false)
    SpeechConfigReload.registerStt(
      rootB,
      () =>
        reloadCount.incrementAndGet()
        val cfgFile = SttService.configPathFor(rootB)
        if os.isFile(cfgFile) then
          val ref = readJsonFile(cfgFile).hcursor.downField("apiKey").as[String].toOption.getOrElse("")
          reloadSawConfig.set(ref.startsWith("secret:"))
          val name = ref.stripPrefix("secret:")
          val secretFile = rootB / "secrets" / name
          if name.nonEmpty && os.isFile(secretFile) && os.read(secretFile) == sttSecret then reloadSawSecret.set(true)
    )

    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val svcB = new AccountCloudSyncService(rootB, () => Some(cloud), () => "dev-B", () => "Desktop-B", debounceMs = 10L)
    val prevDataRoot = PathUtil.dataRoot

    val body = for
      resA <- withLogCapture(svcA.syncNow())
      (stA, logsA) = resA
      _ <- IO {
        assert(stA.isRight, s"syncA failed: $stA")
        // 配置载荷含明文字段 + 引用指针，绝不含 apiKey 明文
        val panelBlob = cloud.currentBlobs.get(AccountCloudSyncService.panelItemKey("speech.stt"))
        assert(panelBlob.isDefined, s"panel:speech.stt not pushed: ${cloud.currentBlobs.keySet}")
        val payload = panelBlob.get.payload.get
        val rendered = payload.noSpaces
        assert(!rendered.contains(sttSecret), s"plaintext apiKey leaked into panel payload: $rendered")
        assert(rendered.contains(""""apiKeyRef":""""), s"apiKeyRef pointer missing: $rendered")
        assertEquals(payload.hcursor.downField("endpoint").as[String].toOption, Some(endpoint))
        assertEquals(payload.hcursor.downField("model").as[String].toOption, Some("moss-asr"))
        assertEquals(payload.hcursor.downField("enabled").as[Boolean].toOption, Some(true))
        val ref = payload.hcursor.downField("apiKeyRef").as[String].toOption.getOrElse("")
        assert(ConfigCredentialStore.isManagedReference(ref), s"apiKeyRef is not a managed reference: $ref")
        // 值本身走既有 secrets 族（config-<uuid> 条目）
        val secretKey = "account:" + ref.stripPrefix("secret:")
        assert(cloud.currentBlobs.contains(secretKey), s"secret entry missing: ${cloud.currentBlobs.keySet}")
        assertEquals(
          cloud.currentBlobs(secretKey).payload.flatMap(_.hcursor.downField("value").as[String].toOption),
          Some(sttSecret)
        )
        // A 本地文件被就地改写为引用指针（不再留明文）
        val localA = readJsonFile(SttService.configPathFor(rootA))
        assertEquals(localA.hcursor.downField("apiKey").as[String].toOption, Some(ref))
        assert(!os.read(SttService.configPathFor(rootA)).contains(sttSecret))
      }
      resB <- withLogCapture(svcB.syncNow())
      (stB, logsB) = resB
      _ <- IO {
        assert(stB.isRight, s"syncB failed: $stB")
        assertEquals(cloud.pushCount, 1, "B's pull must not echo-push materialized STT config back")
        val cfgFileB = SttService.configPathFor(rootB)
        assert(os.isFile(cfgFileB), "device B did not materialize stt-config.json")
        val cfgTextB = os.read(cfgFileB)
        assert(!cfgTextB.contains(sttSecret), s"plaintext apiKey leaked into B stt-config.json: $cfgTextB")
        val cfgB = readJsonFile(cfgFileB)
        assertEquals(cfgB.hcursor.downField("endpoint").as[String].toOption, Some(endpoint))
        assertEquals(cfgB.hcursor.downField("model").as[String].toOption, Some("moss-asr"))
        assertEquals(cfgB.hcursor.downField("enabled").as[Boolean].toOption, Some(true))
        val refB = cfgB.hcursor.downField("apiKey").as[String].toOption.getOrElse("")
        assert(ConfigCredentialStore.isManagedReference(refB), s"B apiKey is not a managed reference: $refB")
        // apiKey 从 secret 通道落盘并可解析
        assertEquals(os.read(rootB / "secrets" / refB.stripPrefix("secret:")), sttSecret)
        assertEquals(ConfigCredentialStore.resolveManaged(rootB, refB, "test"), sttSecret)
        // 热更回调被触发，且回调当时密钥文件已在位（secrets 先于 panel 合并）
        assert(reloadCount.get() >= 1, "STT hot reload hook was not invoked")
        assert(reloadSawConfig.get(), "hot reload saw no stt-config.json with managed reference")
        assert(reloadSawSecret.get(), "hot reload ran before the secret file materialized")
        // 日志红线：两机同步全程日志不含 apiKey 明文
        val allLogs = logsA ++ logsB
        assert(allLogs.forall(l => !l.contains(sttSecret)), "plaintext apiKey appeared in logs")
        // 同步状态档只存 hash，不含明文
        assert(!os.read(rootA / AccountCloudSyncService.StateFileName).contains(sttSecret))
        assert(!os.read(rootB / AccountCloudSyncService.StateFileName).contains(sttSecret))
      }
      _ <- IO.delay(PathUtil.setDataRoot(rootB))
      svcOpt <- SttService.create()
      _ <- IO {
        svcOpt match
          case Some(svc) =>
            assertEquals(svc.endpoint, endpoint)
            assertEquals(svc.model, "moss-asr")
            assertEquals(svc.enabled, true)
          case None => fail("SttService.create() returned None after cloud materialization")
      }
      // 删除墓碑：A 删 stt-config.json → B 机文件消失并触发热更
      _ <- IO.delay(os.remove(SttService.configPathFor(rootA)))
      _ <- svcA.syncNow()
      beforeDeleteReload = reloadCount.get()
      _ <- svcB.syncNow()
      _ <- IO {
        assert(!os.exists(SttService.configPathFor(rootB)), "tombstone did not remove device B stt-config.json")
        assert(reloadCount.get() > beforeDeleteReload, "tombstone did not trigger STT hot reload")
      }
    yield ()
    body.guarantee(IO.delay {
      SpeechConfigReload.clear(rootA)
      SpeechConfigReload.clear(rootB)
      PathUtil.setDataRoot(prevDataRoot)
    })
  }

  // ── 联网工具配置并入账号云同步（stand.json `search` 节，`panel:websearch`）──

  test("websearch panel payload codec refuses plaintext keys / malformed refs (fail-closed)") {
    def decode(j: Json) = AccountCloudSyncService.decodeWebsearchPanelPayload(j)
    val goodRef = "secret:config-" + "a" * 32
    val goodSection = Json.obj("providers" -> Json.obj("zhipu" -> Json.obj("type" -> "zhipu".asJson)))

    // 明文 key 槽位（顶层 apiKey / fetchApiKey / provider apiKey）一律拒收
    assert(decode(goodSection.mapObject(_.add("apiKey", "sk-plain-top".asJson))).isEmpty)
    assert(decode(goodSection.mapObject(_.add("fetchApiKey", "sk-plain-fetch".asJson))).isEmpty)
    assert(
      decode(
        Json.obj(
          "providers" -> Json.obj("zhipu" -> Json.obj("type" -> "zhipu".asJson, "apiKey" -> "sk-plain-prov".asJson))
        )
      ).isEmpty
    )
    // 引用字段必须是托管引用（`secret:config-<32hex>`）或合法名字指针
    assert(decode(Json.obj("apiKeyRef" -> "sk-plain-not-a-ref".asJson)).isEmpty)
    assert(decode(Json.obj("fetchApiKeyRef" -> "secret:config-short".asJson)).isEmpty)
    assert(
      decode(
        Json.obj("providers" -> Json.obj("zhipu" -> Json.obj("type" -> "zhipu".asJson, "apiKeyRef" -> "sk-raw".asJson)))
      ).isEmpty
    )
    assert(decode(Json.obj("keyRef" -> "secret:bad-shape".asJson)).isEmpty)
    // 合法形态可往返，且规范编码幂等
    val cfg = AccountCloudSyncService.WebsearchPanelConfig(
      enabled = Some(true),
      activeProvider = Some("zhipu"),
      keyRef = Some("named-key"),
      apiKeyRef = Some(goodRef),
      providers = Map(
        "zhipu" -> AccountCloudSyncService.WebsearchProviderConfig(
          `type` = "zhipu",
          baseUrl = Some("https://open.bigmodel.cn/api/paas/v4"),
          plan = Some("payg"),
          apiKeyRef = Some(goodRef)
        )
      )
    )
    val payload = AccountCloudSyncService.encodeWebsearchPanelPayload(cfg)
    assert(!payload.noSpaces.contains("sk-plain"))
    assertEquals(decode(payload), Some(cfg))
    assertEquals(decode(payload).map(AccountCloudSyncService.encodeWebsearchPanelPayload), Some(payload))
    // 物化节用运行时字段名（apiKey/fetchApiKey/provider.apiKey），仍过 ConfigService 校验
    val section = AccountCloudSyncService.websearchSectionJson(cfg)
    assertEquals(section.hcursor.downField("apiKey").as[String].toOption, Some(goodRef))
    assertEquals(
      section.hcursor.downField("providers").downField("zhipu").downField("apiKey").as[String].toOption,
      Some(goodRef)
    )
    assert(AccountCloudSyncService.validateWebsearchPanelConfig(cfg).isRight)
  }

  test(
    "websearch config syncs over panel:websearch: plaintext keys are minted into the secrets channel, device B materializes search section, hot-reloads, edits propagate upstream, tombstone removes it, and logs never carry keys"
  ) {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-websearch-a-")
    val rootB = mkTempDir("sync-websearch-b-")
    val zhipuSecret = "sk-search-zhipu-fixture-01"
    val fetchSecret = "sk-search-fetch-fixture-02"
    val legacySecret = "sk-search-legacy-fixture-03"
    val namedSecret = "named-search-secret-fixture"
    val engine = "search_std"

    // 设备 A：存量形态的 stand.json `search` 节（三处 key 都还是明文）
    val searchA = Json.obj(
      "enabled" -> true.asJson,
      "provider" -> "deepseek".asJson,
      "engine" -> engine.asJson,
      "baseUrl" -> "https://api.deepseek.com".asJson,
      "apiKey" -> legacySecret.asJson,
      "keyRef" -> "named-search-key".asJson,
      "fetchProvider" -> "deepseek".asJson,
      "fetchApiKey" -> fetchSecret.asJson,
      "activeProvider" -> "zhipu".asJson,
      "providers" -> Json.obj(
        "zhipu" -> Json.obj(
          "type" -> "zhipu".asJson,
          "apiKey" -> zhipuSecret.asJson,
          "plan" -> "payg".asJson,
          "baseUrl" -> "https://open.bigmodel.cn/api/paas/v4".asJson
        )
      )
    )
    os.write.over(
      PathUtil.configJsonWritePath(rootA),
      Json.obj("search" -> searchA).spaces2,
      createFolders = true
    )
    os.makeDir.all(rootA / "secrets")
    os.write(rootA / "secrets" / "named-search-key", namedSecret)

    // 设备 B 的热更回调：被调时验证「密钥已先落盘 + search 节已写回引用」
    val reloadCount = new AtomicInteger(0)
    val reloadSawConfig = new AtomicBoolean(false)
    val reloadSawSecrets = new AtomicBoolean(false)
    WebSearchConfigReload.register(
      rootB,
      () =>
        reloadCount.incrementAndGet()
        val cfgFile = PathUtil.configJsonReadPath(rootB)
        if os.isFile(cfgFile) then
          io.circe.parser.parse(os.read(cfgFile)).toOption.foreach { root =>
            root.hcursor.downField("search").focus.foreach { sec =>
              val ref = sec.hcursor
                .downField("providers")
                .downField("zhipu")
                .downField("apiKey")
                .as[String]
                .toOption
                .getOrElse("")
              if ConfigCredentialStore.isManagedReference(ref) then
                reloadSawConfig.set(true)
                val name = ref.stripPrefix("secret:")
                val secretFile = rootB / "secrets" / name
                if os.isFile(secretFile) && os.read(secretFile) == zhipuSecret then reloadSawSecrets.set(true)
            }
          }
    )

    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val svcB = new AccountCloudSyncService(rootB, () => Some(cloud), () => "dev-B", () => "Desktop-B", debounceMs = 10L)
    val prevDataRoot = PathUtil.dataRoot
    val cfgFileA = PathUtil.configJsonWritePath(rootA)
    val cfgFileB = PathUtil.configJsonWritePath(rootB)

    val body = for
      resA <- withLogCapture(svcA.syncNow())
      (stA, logsA) = resA
      refs <- IO {
        assert(stA.isRight, s"syncA failed: $stA")
        val itemKey = AccountCloudSyncService.panelItemKey("websearch")
        val panelBlob = cloud.currentBlobs.get(itemKey)
        assert(panelBlob.isDefined, s"panel:websearch not pushed: ${cloud.currentBlobs.keySet}")
        val payload = panelBlob.get.payload.get
        val rendered = payload.noSpaces
        List(zhipuSecret, fetchSecret, legacySecret, namedSecret).foreach { s =>
          assert(!rendered.contains(s), s"plaintext key leaked into panel payload: $rendered")
        }
        assert(payload.hcursor.downField("apiKey").focus.isEmpty, s"plaintext apiKey slot present: $rendered")
        assert(payload.hcursor.downField("fetchApiKey").focus.isEmpty, s"plaintext fetchApiKey slot present: $rendered")
        assert(
          payload.hcursor.downField("providers").downField("zhipu").downField("apiKey").focus.isEmpty,
          s"plaintext provider apiKey slot present: $rendered"
        )
        val topRef = payload.hcursor.downField("apiKeyRef").as[String].toOption.getOrElse("")
        val fetchRef = payload.hcursor.downField("fetchApiKeyRef").as[String].toOption.getOrElse("")
        val provRef = payload.hcursor
          .downField("providers")
          .downField("zhipu")
          .downField("apiKeyRef")
          .as[String]
          .toOption
          .getOrElse("")
        List(topRef, fetchRef, provRef).foreach { ref =>
          assert(ConfigCredentialStore.isManagedReference(ref), s"ref is not a managed reference: $ref")
          val secretKey = "account:" + ref.stripPrefix("secret:")
          assert(
            cloud.currentBlobs.contains(secretKey),
            s"secret entry missing: $secretKey / ${cloud.currentBlobs.keySet}"
          )
        }
        assertEquals(
          cloud
            .currentBlobs("account:" + topRef.stripPrefix("secret:"))
            .payload
            .flatMap(
              _.hcursor.downField("value").as[String].toOption
            ),
          Some(legacySecret)
        )
        assertEquals(
          cloud
            .currentBlobs("account:" + fetchRef.stripPrefix("secret:"))
            .payload
            .flatMap(
              _.hcursor.downField("value").as[String].toOption
            ),
          Some(fetchSecret)
        )
        assertEquals(
          cloud
            .currentBlobs("account:" + provRef.stripPrefix("secret:"))
            .payload
            .flatMap(
              _.hcursor.downField("value").as[String].toOption
            ),
          Some(zhipuSecret)
        )
        // 名字指针原样走，值走 secrets 族
        assertEquals(payload.hcursor.downField("keyRef").as[String].toOption, Some("named-search-key"))
        assertEquals(payload.hcursor.downField("activeProvider").as[String].toOption, Some("zhipu"))
        assert(cloud.currentBlobs.contains("account:named-search-key"))
        // A 本地节被就地改写为托管引用指针（不再留明文）
        val cfgA = readJsonFile(cfgFileA)
        val secA = cfgA.hcursor.downField("search")
        assertEquals(secA.downField("apiKey").as[String].toOption, Some(topRef))
        assertEquals(secA.downField("fetchApiKey").as[String].toOption, Some(fetchRef))
        assertEquals(
          secA.downField("providers").downField("zhipu").downField("apiKey").as[String].toOption,
          Some(provRef)
        )
        assert(!os.read(cfgFileA).contains(zhipuSecret))
        assert(!os.read(cfgFileA).contains(fetchSecret))
        assert(!os.read(cfgFileA).contains(legacySecret))
        (topRef, fetchRef, provRef)
      }
      topRef = refs._1
      fetchRef = refs._2
      provRef = refs._3
      resB <- withLogCapture(svcB.syncNow())
      (stB, logsB) = resB
      _ <- IO {
        assert(stB.isRight, s"syncB failed: $stB")
        assertEquals(cloud.pushCount, 1, "B's pull must not echo-push materialized websearch config back")
        assert(os.isFile(cfgFileB), "device B did not materialize stand.json")
        val textB = os.read(cfgFileB)
        List(zhipuSecret, fetchSecret, legacySecret, namedSecret).foreach { s =>
          assert(!textB.contains(s), s"plaintext key leaked into B stand.json: $textB")
        }
        val secB = readJsonFile(cfgFileB).hcursor.downField("search")
        assertEquals(secB.downField("enabled").as[Boolean].toOption, Some(true))
        assertEquals(secB.downField("provider").as[String].toOption, Some("deepseek"))
        assertEquals(secB.downField("engine").as[String].toOption, Some(engine))
        assertEquals(secB.downField("baseUrl").as[String].toOption, Some("https://api.deepseek.com"))
        assertEquals(secB.downField("keyRef").as[String].toOption, Some("named-search-key"))
        assertEquals(secB.downField("fetchProvider").as[String].toOption, Some("deepseek"))
        assertEquals(secB.downField("activeProvider").as[String].toOption, Some("zhipu"))
        assertEquals(secB.downField("apiKey").as[String].toOption, Some(topRef))
        assertEquals(secB.downField("fetchApiKey").as[String].toOption, Some(fetchRef))
        val zhipuB = secB.downField("providers").downField("zhipu")
        assertEquals(zhipuB.downField("type").as[String].toOption, Some("zhipu"))
        assertEquals(zhipuB.downField("plan").as[String].toOption, Some("payg"))
        assertEquals(zhipuB.downField("baseUrl").as[String].toOption, Some("https://open.bigmodel.cn/api/paas/v4"))
        assertEquals(zhipuB.downField("apiKey").as[String].toOption, Some(provRef))
        // 密钥值经 secrets 族落盘且可解析
        assertEquals(ConfigCredentialStore.resolveManaged(rootB, topRef, "test"), legacySecret)
        assertEquals(ConfigCredentialStore.resolveManaged(rootB, fetchRef, "test"), fetchSecret)
        assertEquals(ConfigCredentialStore.resolveManaged(rootB, provRef, "test"), zhipuSecret)
        assertEquals(os.read(rootB / "secrets" / "named-search-key"), namedSecret)
        // 热更回调触发，回调当时密钥已先落盘（secrets 先于 panel 合并）
        assert(reloadCount.get() >= 1, "websearch hot reload hook was not invoked")
        assert(reloadSawConfig.get(), "hot reload saw no search section with managed references")
        assert(reloadSawSecrets.get(), "hot reload ran before the secret file materialized")
        // 日志 / 状态档红线
        val allLogs = logsA ++ logsB
        List(zhipuSecret, fetchSecret, legacySecret, namedSecret).foreach { s =>
          assert(allLogs.forall(l => !l.contains(s)), s"plaintext key appeared in logs")
        }
        assert(!os.read(rootA / AccountCloudSyncService.StateFileName).contains(zhipuSecret))
        assert(!os.read(rootB / AccountCloudSyncService.StateFileName).contains(zhipuSecret))
      }
      // 生效面：SearchProviderResolver 热读配置并解析出真 key（无需重启）
      _ <- IO.delay(PathUtil.setDataRoot(rootB))
      _ <- IO {
        val searchCfg = nebflow.llm.SearchProviderResolver.loadStandaloneSearchConfig()
        assert(searchCfg.isDefined, "SearchProviderResolver.loadStandaloneSearchConfig() returned None on B")
        assertEquals(searchCfg.get.provider, "zhipu")
        assertEquals(searchCfg.get.apiKey, zhipuSecret)
        val fetchCfg = nebflow.llm.SearchProviderResolver.loadStandaloneFetchConfig()
        assert(fetchCfg.isDefined, "SearchProviderResolver.loadStandaloneFetchConfig() returned None on B")
        assertEquals(fetchCfg.get.apiKey, zhipuSecret)
      }
      // 本地修改同样上行：A 改 engine → B 收敛
      _ <- IO {
        val j = readJsonFile(cfgFileA)
        val sec = j.hcursor.downField("search").focus.get.mapObject(_.add("engine", "search_pro".asJson))
        os.write.over(cfgFileA, j.mapObject(_.add("search", sec)).spaces2)
      }
      stA2 <- svcA.syncNow()
      _ <- IO {
        assert(stA2.isRight, s"syncA2 failed: $stA2")
        assertEquals(cloud.pushCount, 2, "A's local edit must push once")
        // 已托管引用不再被重新铸造（无重复 config-<uuid>）
        val secA = readJsonFile(cfgFileA).hcursor.downField("search")
        assertEquals(secA.downField("apiKey").as[String].toOption, Some(topRef))
      }
      stB2 <- svcB.syncNow()
      _ <- IO {
        assert(stB2.isRight, s"syncB2 failed: $stB2")
        assertEquals(cloud.pushCount, 2, "B's pull after A's edit must not echo-push")
        assertEquals(
          readJsonFile(cfgFileB).hcursor.downField("search").downField("engine").as[String].toOption,
          Some("search_pro")
        )
      }
      // 删除墓碑：A 删 `search` 节 → B 节消失并触发热更
      _ <- IO {
        val j = readJsonFile(cfgFileA)
        os.write.over(cfgFileA, j.mapObject(_.remove("search")).spaces2)
      }
      stA3 <- svcA.syncNow()
      beforeDeleteReload = reloadCount.get()
      stB3 <- svcB.syncNow()
      _ <- IO {
        assert(stA3.isRight, s"syncA3 failed: $stA3")
        assert(stB3.isRight, s"syncB3 failed: $stB3")
        assertEquals(cloud.pushCount, 3, "A's delete must push a tombstone once")
        val cfgB = readJsonFile(cfgFileB)
        assert(
          cfgB.hcursor.downField("search").focus.isEmpty,
          s"tombstone did not remove device B search section: $cfgB"
        )
        assert(reloadCount.get() > beforeDeleteReload, "tombstone did not trigger websearch hot reload")
      }
      stB4 <- svcB.syncNow()
      _ <- IO {
        assert(stB4.isRight, s"syncB4 failed: $stB4")
        assertEquals(cloud.pushCount, 3, "tombstone must not be re-pushed by B")
        assert(readJsonFile(cfgFileB).hcursor.downField("search").focus.isEmpty)
      }
    yield ()
    body.guarantee(IO.delay {
      WebSearchConfigReload.clear(rootA)
      WebSearchConfigReload.clear(rootB)
      PathUtil.setDataRoot(prevDataRoot)
    })
  }

  test("TTS config and imagegen section ride the same panel family; keys only travel via the secrets channel") {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-tts-img-a-")
    val rootB = mkTempDir("sync-tts-img-b-")
    val ttsSecret = "sk-tts-cloud-secret-2233"
    val imagegenSecret = "zhipu-imagegen-secret-4455"

    os.write.over(
      TtsService.configPathFor(rootA),
      Json
        .obj(
          "apiKey" -> ttsSecret.asJson,
          "model" -> "mimo-v2.5-tts".asJson,
          "endpoint" -> "https://api.example.test/v1/chat/completions".asJson,
          "voices" -> Json.obj("zh" -> "冰糖".asJson, "en" -> "Mia".asJson)
        )
        .noSpaces,
      createFolders = true
    )
    val imagegenSection = Json.obj(
      "enabled" -> true.asJson,
      "defaultProvider" -> "zhipu".asJson,
      "providers" -> Json.obj(
        "zhipu" -> Json.obj(
          "type" -> "cogview".asJson,
          "model" -> "cogview-3-flash".asJson,
          "baseUrl" -> "https://open.bigmodel.cn/api/paas/v4".asJson,
          "keyRef" -> "zhipu-key".asJson
        )
      )
    )
    os.write.over(
      PathUtil.configJsonWritePath(rootA),
      Json.obj("imagegen" -> imagegenSection).spaces2,
      createFolders = true
    )
    os.makeDir.all(rootA / "secrets")
    os.write(rootA / "secrets" / "zhipu-key", imagegenSecret)

    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val svcB = new AccountCloudSyncService(rootB, () => Some(cloud), () => "dev-B", () => "Desktop-B", debounceMs = 10L)
    val prevDataRoot = PathUtil.dataRoot

    val body = for
      stA <- svcA.syncNow()
      _ <- IO {
        assert(stA.isRight, s"syncA failed: $stA")
        val keys = cloud.currentBlobs.keySet
        assert(keys.contains(AccountCloudSyncService.panelItemKey("speech.tts")), s"tts panel missing: $keys")
        assert(keys.contains(AccountCloudSyncService.panelItemKey("imagegen")), s"imagegen panel missing: $keys")
        val ttsRendered = cloud.currentBlobs(AccountCloudSyncService.panelItemKey("speech.tts")).payload.get.noSpaces
        assert(!ttsRendered.contains(ttsSecret), s"plaintext tts apiKey leaked into panel payload: $ttsRendered")
        assert(ttsRendered.contains(""""apiKeyRef":""""), ttsRendered)
        val imgRendered = cloud.currentBlobs(AccountCloudSyncService.panelItemKey("imagegen")).payload.get.noSpaces
        assert(!imgRendered.contains(imagegenSecret), s"imagegen secret value leaked into panel payload: $imgRendered")
        assert(imgRendered.contains(""""keyRef":"zhipu-key""""), imgRendered)
        assert(keys.contains("account:zhipu-key"), s"imagegen keyRef secret missing: $keys")
        // A 本地 tts 文件被改写为引用指针
        val localTtsA = readJsonFile(TtsService.configPathFor(rootA))
        assert(
          localTtsA.hcursor.downField("apiKey").as[String].toOption.exists(ConfigCredentialStore.isManagedReference)
        )
        assert(!os.read(TtsService.configPathFor(rootA)).contains(ttsSecret))
      }
      stB <- svcB.syncNow()
      _ <- IO {
        assert(stB.isRight, s"syncB failed: $stB")
        assertEquals(cloud.pushCount, 1, "B's pull must not echo-push materialized TTS/imagegen back")
        val ttsFileB = TtsService.configPathFor(rootB)
        assert(os.isFile(ttsFileB), "device B did not materialize tts-config.json")
        assert(!os.read(ttsFileB).contains(ttsSecret))
        val ttsB = readJsonFile(ttsFileB)
        assertEquals(ttsB.hcursor.downField("model").as[String].toOption, Some("mimo-v2.5-tts"))
        assertEquals(
          ttsB.hcursor.downField("endpoint").as[String].toOption,
          Some("https://api.example.test/v1/chat/completions")
        )
        assertEquals(ttsB.hcursor.downField("voices").downField("zh").as[String].toOption, Some("冰糖"))
        val ttsRefB = ttsB.hcursor.downField("apiKey").as[String].toOption.getOrElse("")
        assert(ConfigCredentialStore.isManagedReference(ttsRefB), s"B tts apiKey is not a managed reference: $ttsRefB")
        assertEquals(ConfigCredentialStore.resolveManaged(rootB, ttsRefB, "test"), ttsSecret)

        val cfgB = readJsonFile(PathUtil.configJsonReadPath(rootB))
        val imgB = cfgB.hcursor.downField("imagegen")
        assertEquals(imgB.downField("enabled").as[Boolean].toOption, Some(true))
        assertEquals(imgB.downField("defaultProvider").as[String].toOption, Some("zhipu"))
        assertEquals(
          imgB.downField("providers").downField("zhipu").downField("type").as[String].toOption,
          Some("cogview")
        )
        assertEquals(
          imgB.downField("providers").downField("zhipu").downField("keyRef").as[String].toOption,
          Some("zhipu-key")
        )
        assertEquals(os.read(rootB / "secrets" / "zhipu-key"), imagegenSecret)
      }
      _ <- IO.delay(PathUtil.setDataRoot(rootB))
      ttsService <- TtsService.create()
      _ <- IO {
        assert(ttsService.isDefined, "TtsService.create() returned None after cloud materialization")
      }
    yield ()
    body.guarantee(IO.delay(PathUtil.setDataRoot(prevDataRoot)))
  }

  test(
    "unreadable local panel config (bad JSON / validation failure) keeps previous entries and never tombstones them"
  ) {
    val cloud = new InMemoryManagedSyncServer
    val rootA = mkTempDir("sync-unreadable-a-")
    val sttFile = SttService.configPathFor(rootA)
    val ttsFile = TtsService.configPathFor(rootA)
    val cfgFile = PathUtil.configJsonWritePath(rootA)
    os.write.over(
      sttFile,
      Json
        .obj(
          "endpoint" -> "https://stt.example.test/t".asJson,
          "model" -> "m1".asJson,
          "enabled" -> true.asJson
        )
        .noSpaces,
      createFolders = true
    )
    os.write.over(
      ttsFile,
      Json.obj("endpoint" -> "https://tts.example.test/t".asJson, "model" -> "t1".asJson).noSpaces,
      createFolders = true
    )
    os.write.over(
      cfgFile,
      Json
        .obj(
          "imagegen" -> Json.obj(
            "enabled" -> true.asJson,
            "defaultProvider" -> "zhipu".asJson,
            "providers" -> Json.obj(
              "zhipu" -> Json.obj("type" -> "cogview".asJson, "model" -> "cogview-3".asJson)
            )
          ),
          "search" -> Json.obj(
            "providers" -> Json.obj("zhipu" -> Json.obj("type" -> "zhipu".asJson))
          )
        )
        .spaces2,
      createFolders = true
    )

    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val keys = List("speech.stt", "speech.tts", "imagegen", "websearch").map(AccountCloudSyncService.panelItemKey)
    val body = for
      r1 <- svcA.syncNow()
      _ <- IO {
        assert(r1.isRight, s"initial sync failed: $r1")
        keys.foreach(k =>
          assert(
            cloud.currentBlobs.get(k).exists(b => !b.deleted && b.payload.isDefined),
            s"missing initial blob $k: ${cloud.currentBlobs.keySet}"
          )
        )
      }
      before = keys.map(k => k -> cloud.currentBlobs(k)).toMap
      pushesBefore = cloud.pushCount
      // 本地配置变得不可读：STT 坏 JSON，TTS 根非对象，imagegen/search 校验不过（未知 provider 类型）。
      _ <- IO.delay {
        os.write.over(sttFile, "{not valid json")
        os.write.over(ttsFile, "[1,2,3]")
        os.write.over(
          cfgFile,
          Json
            .obj(
              "imagegen" -> Json.obj(
                "enabled" -> true.asJson,
                "providers" -> Json.obj(
                  "p" -> Json.obj("type" -> "no-such-adapter".asJson, "model" -> "x".asJson)
                )
              ),
              "search" -> Json.obj(
                "providers" -> Json.obj("p" -> Json.obj("type" -> "no-such-search".asJson))
              )
            )
            .spaces2
        )
      }
      r2 <- svcA.syncNow()
      _ <- IO {
        assert(r2.isRight, s"second sync failed: $r2")
        keys.foreach { k =>
          val b = cloud.currentBlobs(k)
          assert(!b.deleted, s"unreadable local config must not tombstone $k: $b")
          assertEquals(b.payload, before(k).payload, s"payload changed for unreadable $k")
          val entry = svcA.readState().entries.get(k)
          assert(entry.exists(e => !e.deleted), s"local sync state entry $k must stay active: $entry")
        }
        assertEquals(cloud.pushCount, pushesBefore, "unreadable configs must not trigger any push")
      }
    yield ()
    body
  }

end AccountCloudSyncSpec
