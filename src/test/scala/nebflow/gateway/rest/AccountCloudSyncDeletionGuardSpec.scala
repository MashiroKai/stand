package nebflow.gateway.rest

import cats.effect.IO
import cats.syntax.all.*
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.secrets.{AccountCloudSyncHooks, SecretsStore}
import nebflow.gateway.*
import nebflow.neblink.core.*
import org.slf4j.LoggerFactory

import java.util.concurrent.CopyOnWriteArrayList
import scala.concurrent.duration.FiniteDuration
import scala.jdk.CollectionConverters.*
import java.util.concurrent.TimeUnit

/**
 * 2026-12-19 账号云同步删除事故 · 客户端修复 O1–O6 的定向 Spec：
 *   O1 空库/半库保护；O2 批量删除保护；O3 secrets 墓碑仅来自显式删除；
 *   O4 隔离实例保护；O5 拉取端删除前备份 + 中文横幅；O6 登录过期提示。
 */
class AccountCloudSyncDeletionGuardSpec extends CatsEffectSuite:

  private val tempDirs = scala.collection.mutable.ListBuffer.empty[os.Path]

  private def mkTempDir(prefix: String): os.Path =
    val p = os.temp.dir(prefix = prefix)
    tempDirs += p
    p

  override def afterAll(): Unit =
    tempDirs.foreach(p => scala.util.Try(os.remove.all(p)))
    super.afterAll()

  /** 内存模拟 `/api/v1/account/sync`（managed，LWW 同服务端）。 */
  private final class FakeSyncServer extends CloudSyncTransport:
    private val lock = new Object
    private var blobs: Map[String, CloudSyncItem] = Map.empty
    private var rev: Long = 0L
    @volatile var pushBatches: Int = 0
    @volatile var pullCount: Int = 0
    @volatile var failPullErr: Option[String] = None

    def currentBlobs: Map[String, CloudSyncItem] = lock.synchronized(blobs)

    override def syncPull(
      since: Option[String] = None,
      family: Option[String] = None,
      ifNoneMatch: Option[String] = None
    ): IO[Either[String, CloudSyncPullResult]] = IO {
      pullCount += 1
      failPullErr match
        case Some(err) => Left(err)
        case None =>
          lock.synchronized {
            val etag = s"\"v$rev\""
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
        pushBatches += 1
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
        Right(
          CloudSyncPushResult(
            etag = Some(s"\"v$rev\""),
            serverTime = System.currentTimeMillis(),
            appliedCount = applied
          )
        )
      }
    }

    def putRawForTest(item: CloudSyncItem): Unit = lock.synchronized {
      rev += 1L
      blobs = blobs.updated(item.itemKey, item.copy(revision = rev))
    }

  private def withLogCapture[A](io: IO[A]): IO[(A, Vector[String])] =
    val lb = LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME).asInstanceOf[LogbackLogger]
    val appender = new ListAppender[ILoggingEvent]
    IO.delay { appender.start(); lb.addAppender(appender) }
      .bracket { _ =>
        io.map(a => (a, appender.list.asScala.toVector.map(_.getFormattedMessage)))
      } { _ =>
        IO.delay { lb.detachAppender(appender); appender.stop() }
      }

  private def writeSyncState(
    root: os.Path,
    entries: Seq[(String, String, Long, Boolean, Boolean)],
    lastSyncAt: Long = 1000L
  ): Unit =
    val entriesJson = Json.fromFields(entries.map { case (itemKey, devId, ts, deleted, pendingDelete) =>
      itemKey -> Json.obj(
        "family" -> "secrets".asJson,
        "itemKey" -> itemKey.asJson,
        "updatedAt" -> ts.asJson,
        "deviceId" -> devId.asJson,
        "idem" -> s"seed-$itemKey".asJson,
        "deleted" -> deleted.asJson,
        "contentHash" -> "".asJson,
        "pendingDelete" -> pendingDelete.asJson,
        "history" -> Json.arr()
      )
    })
    val st = Json.obj(
      "lastSyncAt" -> lastSyncAt.asJson,
      "lastEtag" -> Json.Null,
      "lastCursor" -> Json.Null,
      "lastError" -> Json.Null,
      "pausedNotice" -> Json.Null,
      "entries" -> entriesJson
    )
    os.write.over(root / AccountCloudSyncService.StateFileName, st.spaces2, createFolders = true)

  private def createSecrets(store: SecretsStore, names: Seq[String]): IO[Unit] =
    names.toList.traverse_ { n =>
      store.create(n, s"value-$n").map(r => assert(r.isRight, s"create $n failed: $r"))
    }

  // ── O1 空库 / 半库保护 ───────────────────────────────────────────────────────

  test("O1 空库保护：本地 secrets 条目数为 0 时禁止推任何 secrets 墓碑并记 WARN") {
    val root = mkTempDir("guard-o1-empty-")
    val cloud = new FakeSyncServer
    val svc = new AccountCloudSyncService(root, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)

    // 账户已知 10 条活跃 secrets（历史状态），其中 2 条已标记显式删除。
    // 本地 secrets 目录为空（新 home / 数据丢失，即 2026-12-19 事故形态）⇒ O1 必须拦住。
    writeSyncState(root, (1 to 10).map(i => (s"account:k$i", "dev-A", 5000L + i, false, i <= 2)))

    for
      (res, logs) <- withLogCapture(svc.syncNow())
      _ = assert(res.isRight, s"sync failed: $res")
      _ = assert(
        !cloud.currentBlobs.values.exists(i => i.family == "secrets" && i.deleted),
        "空本地 secrets 不得推任何 secrets 墓碑"
      )
      _ = assert(logs.exists(_.contains("禁止推送 secrets 墓碑")), s"expected WARN log, got: $logs")
      st = svc.readState()
      _ = assert(st.entries.values.filter(_.pendingDelete).forall(!_.deleted), "pendingDelete 条目不得被标 deleted")
    yield ()
  }

  test("O1 半库保护：本地 secrets 条目数低于账户已知活跃一半时禁止推 secrets 墓碑并记 WARN") {
    val root = mkTempDir("guard-o1-half-")
    val cloud = new FakeSyncServer
    val svc = new AccountCloudSyncService(root, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val store = new SecretsStore(root / "secrets", root)

    // 已知 10 条活跃；本地只有 4 条（< 一半 5）；其中 k5/k6 已显式删除（pendingDelete）
    writeSyncState(
      root,
      (1 to 10).map(i => (s"account:k$i", "dev-A", 5000L + i, false, i == 5 || i == 6))
    )

    for
      _ <- createSecrets(store, (1 to 4).map(i => s"k$i"))
      (res, logs) <- withLogCapture(svc.syncNow())
      _ = assert(res.isRight, s"sync failed: $res")
      _ = assert(
        !cloud.currentBlobs.values.exists(i => i.family == "secrets" && i.deleted),
        "半库状态不得推 secrets 墓碑"
      )
      _ = assert(logs.exists(_.contains("禁止推送 secrets 墓碑")), s"expected WARN log, got: $logs")
    yield ()
  }

  // ── O2 批量删除保护 ──────────────────────────────────────────────────────────

  test("O2 批量删除保护：单次将产生超过 5 条 secrets 墓碑时整次同步拒绝 + WARN + 中文横幅") {
    val root = mkTempDir("guard-o2-batch-")
    val cloud = new FakeSyncServer
    val notices = new CopyOnWriteArrayList[Json]()
    val svc = new AccountCloudSyncService(
      root,
      () => Some(cloud),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L,
      noticeSink = j => notices.add(j)
    )
    val store = new SecretsStore(root / "secrets", root)

    for
      _ <- createSecrets(store, (1 to 12).map(i => s"s$i"))
      r1 <- svc.syncNow()
      _ = assert(r1.isRight, s"first sync failed: $r1")
      _ = assertEquals(cloud.currentBlobs.values.count(i => i.family == "secrets" && !i.deleted), 12)

      // 显式删 6 个：本地剩 6 = 已知 12 的一半 ⇒ 通过 O1；但 6 > 上限 5 ⇒ 触发 O2
      _ <- (1 to 6).toList.traverse_(i =>
        IO {
          os.remove(root / "secrets" / s"s$i")
          svc.markExplicitSecretDeleted(s"s$i")
        }
      )
      (r2, logs) <- withLogCapture(svc.syncNow())
      _ = assert(r2.isLeft, s"batch delete must be refused, got: $r2")
      _ = assert(r2.left.toOption.exists(_.contains("单次上限 5")), s"reason: ${r2.left.toOption}")
      _ = assert(
        !cloud.currentBlobs.values.exists(i => i.family == "secrets" && i.deleted),
        "整次拒绝后云端不得出现 secrets 墓碑"
      )
      _ = assert(logs.exists(_.contains("账号同步已拒绝")), s"expected WARN log, got: $logs")
      _ = assert(
        notices.asScala.exists(j =>
          j.hcursor.downField("type").as[String].toOption.contains("accountSyncNotice") &&
            j.hcursor.downField("text").as[String].toOption.exists(_.contains("本次同步将删除 6 个密钥"))
        ),
        s"expected banner notice, got: ${notices.asScala.toList}"
      )
      _ = assertEquals(
        svc.readState().entries.values.count(e => e.pendingDelete),
        6,
        "拒绝后 pendingDelete 必须保留（不放行也不丢用户本意）"
      )
    yield ()
  }

  // ── O3 显式删除才产生墓碑 ────────────────────────────────────────────────────

  test("O3 secrets 墓碑只能来自显式删除：本地文件消失（推断）不产墓碑；SecretsStore.delete 才产墓碑") {
    val root = mkTempDir("guard-o3-")
    val cloud = new FakeSyncServer
    val svc = new AccountCloudSyncService(root, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val store = new SecretsStore(root / "secrets", root)

    val registerHooks: IO[Unit] = IO.delay {
      AccountCloudSyncHooks.register(
        onSecretChange = (_, _) => (),
        onConfigChange = _ => (),
        onFavoritesChange = _ => (),
        onSecretExplicitDelete = (r, name) => if r == root then svc.markExplicitSecretDeleted(name)
      )
    }
    val resetHooks: IO[Unit] = IO.delay {
      AccountCloudSyncHooks.register(
        onSecretChange = (_, _) => (),
        onConfigChange = _ => (),
        onFavoritesChange = _ => (),
        onSecretExplicitDelete = (_, _) => ()
      )
    }

    val body = for
      _ <- createSecrets(store, Seq("s1", "s2", "s3", "s4"))
      r0 <- svc.syncNow()
      _ = assert(r0.isRight, s"first sync failed: $r0")
      _ <- registerHooks

      // ① 绕过 SecretsStore 直接删文件（模拟「文件不在」的同步推断）⇒ 不得产生墓碑
      _ <- IO(os.remove(root / "secrets" / "s1"))
      r1 <- svc.syncNow()
      _ = assert(r1.isRight, s"sync after raw file removal failed: $r1")
      _ = assert(
        !cloud.currentBlobs.values.exists(i => i.family == "secrets" && i.deleted),
        "同步推断（本地文件不在）绝不产生 secrets 墓碑"
      )
      _ = assert(!svc.readState().entries("account:s1").deleted, "state entry 不得被标 deleted")

      // ② 用户显式删除（SecretsStore.delete → hook → pendingDelete）⇒ 才产生 1 条墓碑
      delRes <- store.delete("s2")
      _ = assert(delRes.isRight, s"SecretsStore.delete failed: $delRes")
      r2 <- svc.syncNow()
      _ = assert(r2.isRight, s"sync after explicit delete failed: $r2")
      tomb = cloud.currentBlobs.get("account:s2")
      _ = assert(tomb.exists(_.deleted), s"expected tombstone for account:s2, got: $tomb")
      _ = assert(
        cloud.currentBlobs.values.count(i => i.family == "secrets" && i.deleted) == 1,
        "只允许显式删除的那 1 条墓碑"
      )
    yield ()

    body.guarantee(resetHooks)
  }

  // ── O4 隔离实例保护 ──────────────────────────────────────────────────────────

  test("O4 隔离实例保护：信号矩阵（隔离标识 ∧ 生产凭据）") {
    val base = AccountSyncIsolationSignals(
      machineRoot = "D:/prod/.stand",
      defaultMachineRoot = "D:/prod/.stand",
      effectivePort = 6138,
      configuredPort = 6138,
      localDeviceId = "prod-dev",
      productionDeviceIds = Set("prod-dev"),
      localCredentialFingerprints = Set("fp-a"),
      productionCredentialFingerprints = Set("fp-a")
    )
    assertEquals(AccountSyncIsolationGuard.refusal(base), None)

    def iso(update: AccountSyncIsolationSignals => AccountSyncIsolationSignals): AccountSyncIsolationSignals =
      update(base)

    // 隔离标识：非生产 home / 随机端口 / 非生产 deviceId
    val isolatedHome = iso(s => s.copy(machineRoot = "D:/stand-tmp/copy"))
    val randomPort = iso(s => s.copy(effectivePort = 6201))
    val nonProdDev = iso(s => s.copy(localDeviceId = "iso-dev"))

    assert(AccountSyncIsolationGuard.isolatedHome(isolatedHome))
    assert(AccountSyncIsolationGuard.nonDefaultPort(randomPort))
    assert(AccountSyncIsolationGuard.nonProductionDeviceId(nonProdDev))

    // 隔离 ∧ 生产凭据（生产设备身份 / 生产登录态）⇒ 拒绝
    List(isolatedHome, randomPort, nonProdDev).foreach { s =>
      val r = AccountSyncIsolationGuard.refusal(s)
      assert(r.isDefined, s"expected refusal for $s")
      assert(r.get.contains(AccountSyncIsolationGuard.RefusalCode), s"refusal must carry code: $r")
    }

    // 隔离但无生产凭据（新 deviceId + 无凭据交集）⇒ 放行
    val cleanIso = base.copy(
      machineRoot = "D:/stand-tmp/fresh",
      effectivePort = 6201,
      localDeviceId = "fresh-dev",
      localCredentialFingerprints = Set.empty,
      productionCredentialFingerprints = Set("fp-a")
    )
    assertEquals(AccountSyncIsolationGuard.refusal(cleanIso), None)

    // 非生产 deviceId + 生产登录态指纹 ⇒ 拒绝
    val stolenLogin = base.copy(
      machineRoot = "D:/stand-tmp/fresh",
      localDeviceId = "fresh-dev",
      localCredentialFingerprints = Set("fp-a")
    )
    assert(AccountSyncIsolationGuard.refusal(stolenLogin).isDefined)
    assert(AccountSyncIsolationGuard.carryingProductionLogin(stolenLogin))
  }

  test("O4 隔离实例保护：guard 从 home 读出生产 deviceId/登录态指纹并拒绝；service 层面拒绝启用") {
    val prodRoot = mkTempDir("guard-o4-prod-")
    val isoRoot = mkTempDir("guard-o4-iso-")
    val prodDeviceJson = Json.obj(
      "deviceId" -> "prod-dev".asJson,
      "registrations" -> Json.obj(
        "neb" -> Json.obj("deviceId" -> "prod-dev".asJson, "deviceSecret" -> "device-secret-prod".asJson)
      )
    )
    val neblinkDeviceJson = Json.obj(
      "deviceId" -> "prod-dev".asJson,
      "logto" -> Json.obj("refreshToken" -> "refresh-prod".asJson, "idToken" -> "id-prod".asJson)
    )
    val neblinkConfigJson = Json.obj("neblinkServer" -> Json.obj("deviceToken" -> "devtok-prod".asJson))
    def writeLoginHome(root: os.Path): Unit =
      os.write.over(root / "device.json", prodDeviceJson.spaces2, createFolders = true)
      os.write.over(root / "neblink" / "device.json", neblinkDeviceJson.spaces2, createFolders = true)
      os.write.over(root / "neblink" / "config.json", neblinkConfigJson.spaces2, createFolders = true)
    writeLoginHome(prodRoot)
    writeLoginHome(isoRoot)

    val prodIds = AccountSyncIsolationGuard.readDeviceIds(prodRoot)
    val prodFps = AccountSyncIsolationGuard.readCredentialFingerprints(prodRoot)
    val isoFps = AccountSyncIsolationGuard.readCredentialFingerprints(isoRoot)
    assertEquals(prodIds, Set("prod-dev"))
    assert(prodFps.nonEmpty && prodFps == isoFps)

    val signals = AccountSyncIsolationSignals(
      machineRoot = isoRoot.toString,
      defaultMachineRoot = prodRoot.toString,
      effectivePort = 6201,
      configuredPort = AccountSyncIsolationGuard.configuredPortFor(isoRoot),
      localDeviceId = "prod-dev",
      productionDeviceIds = prodIds,
      localCredentialFingerprints = isoFps,
      productionCredentialFingerprints = prodFps
    )
    val refusal = AccountSyncIsolationGuard.refusal(signals)
    assert(refusal.exists(_.contains(AccountSyncIsolationGuard.RefusalCode)), s"refusal=$refusal")
    assert(refusal.exists(_.contains("非生产 home")))
    assert(refusal.exists(_.contains("非配置端口")))

    // service 层面：拒绝启用（status.enabled=false / syncNow=Left / 触发全部短路，零 transport 调用）
    val cloud = new FakeSyncServer
    val svc = new AccountCloudSyncService(
      isoRoot,
      () => Some(cloud),
      () => "prod-dev",
      () => "Isolated",
      debounceMs = 10L,
      isolationRefusalProvider = () => refusal
    )
    for
      st <- svc.status()
      _ = assert(!st.enabled, "隔离实例 status.enabled 必须为 false")
      _ = assert(st.lastError.exists(_.contains(AccountSyncIsolationGuard.RefusalCode)), s"lastError=${st.lastError}")
      r <- svc.syncNow()
      _ = assert(r.isLeft, s"隔离实例 syncNow 必须拒绝，got $r")
      _ = svc.triggerLoginSync()
      _ = svc.triggerBackgroundPush()
      _ <- IO.sleep(FiniteDuration(150, TimeUnit.MILLISECONDS))
      _ = assertEquals(cloud.pullCount, 0, "隔离实例不得发起 pull")
      _ = assertEquals(cloud.pushBatches, 0, "隔离实例不得发起 push")
    yield ()
  }

  // ── O5 拉取端保护 ────────────────────────────────────────────────────────────

  test("O5 拉取端保护：远端 secrets 墓碑删除前先备份到 secrets-backup-<ts> 并推中文横幅") {
    val cloud = new FakeSyncServer
    val rootA = mkTempDir("guard-o5-a-")
    val rootB = mkTempDir("guard-o5-b-")
    val noticesB = new CopyOnWriteArrayList[Json]()
    val storeA = new SecretsStore(rootA / "secrets", rootA)
    val svcA = new AccountCloudSyncService(rootA, () => Some(cloud), () => "dev-A", () => "Laptop-A", debounceMs = 10L)
    val svcB = new AccountCloudSyncService(
      rootB,
      () => Some(cloud),
      () => "dev-B",
      () => "Desktop-B",
      debounceMs = 10L,
      noticeSink = j => noticesB.add(j)
    )

    for
      _ <- createSecrets(storeA, Seq("keep1", "dropme"))
      rA1 <- svcA.syncNow()
      _ = assert(rA1.isRight, s"A first sync failed: $rA1")
      rB1 <- svcB.syncNow()
      _ = assert(rB1.isRight, s"B first sync failed: $rB1")
      _ = assertEquals(os.read(rootB / "secrets" / "dropme"), "value-dropme")

      // A 显式删除 dropme（本地剩 1 = 已知 2 的一半 ⇒ O1 放行；1 ≤ 5）
      _ <- IO {
        os.remove(rootA / "secrets" / "dropme")
        svcA.markExplicitSecretDeleted("dropme")
      }
      rA2 <- svcA.syncNow()
      _ = assert(rA2.isRight, s"A tombstone sync failed: $rA2")
      _ = assert(cloud.currentBlobs.get("account:dropme").exists(_.deleted), "A 应已推 dropme 墓碑")
      _ = assert(os.exists(rootB / "secrets" / "dropme"), "B 同步前本地文件仍在")

      rB2 <- svcB.syncNow()
      _ = assert(rB2.isRight, s"B pull tombstone failed: $rB2")
      _ = assert(!os.exists(rootB / "secrets" / "dropme"), "B 应按远端墓碑删除本地文件")
      backups = os.list(rootB).filter(_.last.startsWith("secrets-backup-")).toList
      _ = assertEquals(backups.size, 1, s"expected one backup dir, got: $backups")
      _ = assertEquals(os.read(backups.head / "dropme"), "value-dropme", "备份内容必须与原文件一致")
      frames = noticesB.asScala.toList
      _ = assert(
        frames.exists(j =>
          j.hcursor.downField("type").as[String].toOption.contains("accountSyncNotice") &&
            j.hcursor.downField("code").as[String].toOption.contains("remote-secrets-deleted-backed-up") &&
            j.hcursor
              .downField("text")
              .as[String]
              .toOption
              .exists(t => t.contains("删除了 1 个密钥，已备份") && t.contains("dev-A"))
        ),
        s"expected backup banner notice, got: $frames"
      )
    yield ()
  }

  // ── O6 登录过期提示 ──────────────────────────────────────────────────────────

  test("O6 登录过期：pausedNotice + 中文横幅（只推一次）；成功同步后清除；业务 403 不误报") {
    val root = mkTempDir("guard-o6-")
    val cloud = new FakeSyncServer
    val notices = new CopyOnWriteArrayList[Json]()
    val svc = new AccountCloudSyncService(
      root,
      () => Some(cloud),
      () => "dev-A",
      () => "Laptop-A",
      debounceMs = 10L,
      retryDelaysMs = Vector(3_600_000L),
      noticeSink = j => notices.add(j)
    )

    def loginExpiredFrames: List[Json] =
      notices.asScala.toList.filter(j => j.hcursor.downField("code").as[String].toOption.contains("login-expired"))

    for
      _ <- IO(cloud.failPullErr = Some("HTTP 403: Invalid or expired token"))
      r1 <- svc.syncNow()
      _ = assert(r1.isLeft)
      st1 <- svc.status()
      _ = assertEquals(st1.pausedNotice, Some("账号同步已暂停：登录过期"))
      _ = assert(st1.lastError.exists(_.contains("Invalid or expired token")), s"lastError=${st1.lastError}")
      f1 = loginExpiredFrames
      _ = assertEquals(f1.size, 1, s"expected exactly one login-expired banner, got: $f1")
      _ = assert(
        f1.head.hcursor.downField("type").as[String].toOption.contains("accountSyncNotice") &&
          f1.head.hcursor.downField("text").as[String].toOption.contains("账号同步已暂停：登录过期")
      )

      // 再次失败：不重复推横幅（第 1 条仍是唯一一条）
      r2 <- svc.syncNow()
      _ = assert(r2.isLeft)
      _ = assertEquals(loginExpiredFrames.size, 1, "重复失败不得重复刷屏")

      // 成功同步 ⇒ 暂停提示清除
      _ <- IO(cloud.failPullErr = None)
      r3 <- svc.syncNow()
      _ = assert(r3.isRight, s"sync should recover after login: $r3")
      st3 <- svc.status()
      _ = assertEquals(st3.pausedNotice, None)

      // 业务 403（非登录过期）不得落 pausedNotice
      _ <- IO(cloud.failPullErr = Some("HTTP 403: Account sync not authorized for this device"))
      r4 <- svc.syncNow()
      _ = assert(r4.isLeft)
      st4 <- svc.status()
      _ = assertEquals(st4.pausedNotice, None, "业务 403 不得误报登录过期")
      _ = assert(st4.lastError.exists(_.contains("not authorized")))
    yield ()
  }

  test("isLoginExpiredError 判据：命中 401 / Invalid or expired token / Not logged in，不误伤业务 403") {
    assert(AccountCloudSyncService.isLoginExpiredError("HTTP 403: Invalid or expired token"))
    assert(AccountCloudSyncService.isLoginExpiredError("HTTP 401: Unauthorized"))
    assert(AccountCloudSyncService.isLoginExpiredError("Not logged in"))
    assert(!AccountCloudSyncService.isLoginExpiredError("HTTP 403: Account sync not authorized for this device"))
    assert(!AccountCloudSyncService.isLoginExpiredError("HTTP 500: internal error"))
  }
