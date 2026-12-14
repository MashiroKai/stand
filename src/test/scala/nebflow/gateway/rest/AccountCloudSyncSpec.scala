package nebflow.gateway.rest

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.secrets.{AccountCloudSyncHooks, ConfigCredentialStore, SecretsCatalog, SecretsStore}
import nebflow.gateway.*
import nebflow.neblink.core.*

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

end AccountCloudSyncSpec
