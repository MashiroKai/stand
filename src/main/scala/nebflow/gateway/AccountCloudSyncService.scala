package nebflow.gateway

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject, parser}
import nebflow.core.secrets.{AccountCloudSyncHooks, ConfigCredentialStore, SecretsAudit, SecretsCatalog, SecretsStore}
import nebflow.core.{AtomicJson, CredentialFileAcl}
import nebflow.neblink.core.*
import nebflow.service.ConfigService
import nebflow.shared.{ImageGenConfig, NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{Files, StandardCopyOption, StandardOpenOption}
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock
import java.util.concurrent.{ConcurrentHashMap, Executors, ScheduledFuture, TimeUnit}

import scala.util.control.NonFatal

/**
 * 账号级 LLM 配置、密钥与文档收藏全自动静默云端同步引擎（免独立主密码，服务端托管加密）。
 *
 * 核心行为：
 *   1. 账号登录态就绪（`NeblinkService.setRelayClient(Some(...))`）后自动静默拉取云端快照并与本地合并；
 *   2. 本地修改 `llm.providers` / `secrets/` / 收藏档后自动静默防抖推送到 `neblink-server`
 *      （`GET / PUT /api/v1/account/sync`，`mode: "managed"`，沿用现有 Bearer token）；
 *   3. 设备标识与作用域严格隔离：`account:<name>` / `favorites:account:<键>` 跨设备通用；
 *      `device:<deviceId>:<name>` / `favorites:device:<deviceId>:<键>` 仅属于指定设备，
 *      拉取同步时严格过滤，绝不把 A 设备的专属项落入 B 设备；
 *   4. 冲突策略：LWW（`updatedAt` → `deviceId` → `idem`）自动收敛，落败版本保留进 `history`（最多 8 版）；
 *   5. 收藏（作者 2026-12-14 裁定「并入同一套云同步」）与模型配置、密钥共用这条通道：
 *      本机收集 → 云端 LWW/墓碑合并 → 拉取后物化回 `<dataRoot>/canvas-favorites.json`
 *      （前端读的 `/api/canvas-favorites` 就是这份物化结果，界面零改动）；
 *   5b. 设置面板配置（`panel` 族，条目键 `panel:<section>`）同样走这条通道：
 *      `speech.stt`（stt-config.json）、`speech.tts`（tts-config.json）、
 *      `imagegen`（stand.json 顶层 imagegen 节）、`websearch`（stand.json 顶层
 *      search 节——联网工具配置）。明文字段进配置载荷；apiKey 只以托管引用指针
 *      （`apiKeyRef` / `fetchApiKeyRef`）随载荷走，值走既有 `secrets` 族；
 *      拉取物化后经 [[SpeechConfigReload]] / [[WebSearchConfigReload]] 热更运行时服务
 *      （无需重启/手配）；
 *   6. 失败不再无声卡死：非 2xx 把服务端原因带进 `lastError` 与日志（不再只剩 `HTTP 403`），
 *      并按 [[AccountCloudSyncService.DefaultRetryDelaysMs]] 低频重试（成功即停、单飞不叠加）；
 *   7. 严禁在任何日志/报错中打印密钥明文或 payload 明文。
 */
final class AccountCloudSyncService(
  val dataRoot: os.Path,
  transportProvider: () => Option[CloudSyncTransport],
  localDeviceIdProvider: () => String,
  localDeviceNameProvider: () => String,
  val debounceMs: Long = AccountCloudSyncService.DefaultDebounceMs,
  /**
   * 失败重试梯（毫秒；最后一档为稳态节奏）。缺省 60s → 5min → 15min 后稳在 15min：
   * 依据 = 与既有分钟级通道 [[AccountSyncPoll]] 的 60s / 300s 节奏同源，稳态 15min
   * ⇒ 单设备 ≤4 次/小时；且 403 的根因在服务端鉴权面（重试改不了它），高频重试无收益
   * 只会造噪。单飞（同时只有一个待发重试）+ 成功即清零 ⇒ 不叠加、不风暴。
   */
  val retryDelaysMs: Vector[Long] = AccountCloudSyncService.DefaultRetryDelaysMs,
  /** 界面横幅出口（WS 帧 `accountSyncNotice`；缺省 no-op，生产由 registry 注入 wsHub 广播）。 */
  val noticeSink: Json => Unit = _ => (),
  /**
   * 隔离实例保护（事故修复 O4）：返回 `Some(拒绝理由)` ⇒ 账号同步直接拒绝启用
   * （`syncNow` 返回 Left、状态 `enabled=false`、后台触发全部短路）。缺省 None（测试面）。
   */
  val isolationRefusalProvider: () => Option[String] = () => None,
  /** 单次同步允许产生的 secrets 墓碑上限（超过 ⇒ 整次同步拒绝并告警，事故修复 O2）。 */
  val maxSecretsTombstonesPerSync: Int = AccountCloudSyncService.MaxSecretsTombstonesPerSync
):

  import AccountCloudSyncService.*

  private val logger = NebflowLogger.forName("stand.account-sync")
  private val lock = new ReentrantLock()
  private val isolationRefusal: Option[String] = isolationRefusalProvider()
  if isolationRefusal.isDefined then logger.warnSync(s"[account-sync] ${isolationRefusal.get}")

  private val scheduler = Executors.newSingleThreadScheduledExecutor { r =>
    val t = new Thread(r, "stand-account-sync")
    t.setDaemon(true)
    t
  }
  private val pendingPushRef = new AtomicReference[Option[ScheduledFuture[?]]](None)
  private val pendingRetryRef = new AtomicReference[Option[ScheduledFuture[?]]](None)
  private val retryAttemptRef = new AtomicReference[Int](0)

  def stateFile: os.Path = dataRoot / StateFileName

  def readState(): SyncState =
    val f = stateFile
    if !os.isFile(f) then SyncState()
    else decodeState(os.read(f)).getOrElse(SyncState())

  private def writeState(st: SyncState): Unit =
    AtomicJson.writeSyncRestricted(stateFile, encodeState(st))

  /**
   * 用户显式删除密钥（`SecretsStore.delete` 成功路径经
   * [[AccountCloudSyncHooks.notifySecretExplicitlyDeleted]] 到达）：在同步状态里把
   * 该密钥对应条目标记为 `pendingDelete=true`（事故修复 O3）。下一次同步只对带此
   * 标记的 secrets 条目生成墓碑——同步推断（本地文件不在）永不产生 secrets 墓碑。
   * 无对应活跃条目（从未同步过的密钥）时忽略（本机删除已落盘，无需上行）。
   */
  def markExplicitSecretDeleted(name: String): Unit =
    if isolationRefusal.isEmpty then
      try
        lock.lock()
        try
          val st = readState()
          val localDevId = localDeviceIdProvider()
          val keys = List(s"account:$name", s"device:$localDevId:$name")
          val hits = keys.filter(k => st.entries.get(k).exists(e => e.family == FamilySecrets && !e.deleted))
          if hits.nonEmpty then
            val nextEntries = hits.foldLeft(st.entries) { (m, k) =>
              m.updated(k, m(k).copy(pendingDelete = true))
            }
            writeState(st.copy(entries = nextEntries))
        finally lock.unlock()
      catch
        case NonFatal(e) =>
          logger.warnSync(s"[account-sync] markExplicitSecretDeleted failed: ${e.getClass.getSimpleName}")

  def status(): IO[SyncStatus] = IO.defer {
    val st = readState()
    val devId = localDeviceIdProvider()
    val devName = localDeviceNameProvider()
    val llmCount = st.entries.values.count(e => !e.deleted && e.family == FamilyLlmConfig)
    val secCount = st.entries.values.count(e => !e.deleted && e.family == FamilySecrets)
    val favCount = st.entries.values.count(e => !e.deleted && e.family == FamilyFavorites)
    val panelCount = st.entries.values.count(e => !e.deleted && e.family == FamilyPanel)
    IO.pure(
      SyncStatus(
        enabled = isolationRefusal.isEmpty,
        mode = CloudSyncCodec.SyncModeManaged,
        connected = transportProvider().isDefined,
        deviceId = devId,
        deviceName = devName,
        lastSyncAt = st.lastSyncAt,
        lastError = st.lastError.orElse(isolationRefusal),
        syncedLlmCount = llmCount,
        syncedSecretCount = secCount,
        syncedFavoriteCount = favCount,
        syncedPanelCount = panelCount,
        pausedNotice = st.pausedNotice
      )
    )
  }

  /** 执行一次完整的双向静默同步（Pull + 设备作用域过滤 + LWW 合并 + Push 本地增量/墓碑）。 */
  def syncNow(): IO[Either[String, SyncStatus]] = IO.defer {
    // #5401 ①（2026-12-19 批）设备身份冲突闸：复制身份 / 同机活实例冲突 ⇒ 零出站
    // （不 pull、不 push），只记 lastError（诊断可见），**不**排重试（每次触发都重新判，
    // 冲突解除即恢复）。默认根恒放行。
    nebflow.neblink.identity.DeviceIdentityConflict.checkAuto("account-sync").flatMap {
      case Some(reason) =>
        IO.blocking {
          lock.lock()
          try writeState(readState().copy(lastError = Some(reason)))
          finally lock.unlock()
        } *> IO.pure(Left(reason))
      case None => syncNowUnguarded()
    }
  }

  /** 身份冲突闸放行后的同步主体（#5401-A 拆面，列车合入收编）；隔离实例拒绝（O4）在闸后再判。 */
  private def syncNowUnguarded(): IO[Either[String, SyncStatus]] = IO.defer {
    isolationRefusal match
      case Some(refusal) => IO.pure(Left(refusal))
      case None =>
        transportProvider() match
          case None => IO.pure(Left("NebLink cloud transport is not available"))
          case Some(tr) =>
            val st0 = readState()
            for
              pullRes <- tr.syncPull(since = st0.lastCursor, ifNoneMatch = st0.lastEtag)
              res <- pullRes match
                case Left(err) => settleFailure(err)
                case Right(pulled) =>
                  IO.blocking {
                    lock.lock()
                    try
                      val currentSt = readState()
                      val afterPull = applyPulledItems(currentSt, pulled)
                      // 收藏物化回本机档（前端读的那一份）；失败与成功都已在 applyPulledItems 内落盘。
                      val delta = collectLocalDelta(afterPull)
                      (afterPull, delta)
                    finally lock.unlock()
                  }.flatMap { case (stAfterPull, delta) =>
                    delta.refusal match
                      case Some(reason) =>
                        // 批量删除保护（事故修复 O2）：整次同步拒绝，不推任何条目、不安排重试
                        // （重试只会重复告警；待本机状态变化/用户再次触发时再评估）。
                        IO.blocking {
                          lock.lock()
                          try writeState(stAfterPull.copy(lastError = Some(reason)))
                          finally lock.unlock()
                        } *> IO.pure(Left(reason))
                      case None =>
                        val stCollected = delta.state
                        val pushItems = delta.items
                        if pushItems.isEmpty then
                          IO.blocking {
                            lock.lock()
                            try
                              val finalSt = stCollected.copy(
                                lastSyncAt = Some(pulled.serverTime),
                                lastEtag = pulled.etag.orElse(stCollected.lastEtag),
                                lastError = None,
                                pausedNotice = None
                              )
                              writeState(finalSt)
                            finally lock.unlock()
                          } *> clearRetry() *> status().map(Right(_))
                        else
                          tr.syncPush(pushItems).flatMap {
                            case Left(pushErr) =>
                              // 🔴 推送失败的条目必须保持「待推送」：回写**收集前**的档（stAfterPull），
                              // 只叠 lastError。否则 contentHash 已被记成新值 ⇒ 重试与后续同步都会
                              // 判为「已同步」而永不上行（无声卡死的另一半）。
                              writePushFailure(stAfterPull, pushErr) *> IO.delay(scheduleRetry()) *>
                                IO.pure(Left(pushErr))
                            case Right(pushed) =>
                              IO.blocking {
                                lock.lock()
                                try
                                  val finalSt = stCollected.copy(
                                    lastSyncAt = Some(pushed.serverTime),
                                    lastEtag = pushed.etag.orElse(pulled.etag).orElse(stCollected.lastEtag),
                                    lastError = None,
                                    pausedNotice = None
                                  )
                                  writeState(finalSt)
                                finally lock.unlock()
                              } *> clearRetry() *> status().map(Right(_))
                          }
                  }
            yield res
  }

  /**
   * 失败收口：把服务端给的原因记进档（诊断路由可见）+ 安排一次低频重试。
   * 登录过期（HTTP 401 / Invalid or expired token / Not logged in）额外落 `pausedNotice`
   * 并推一条中文横幅（事故修复 O6；只在首次进入过期态时推，避免重试刷屏）。
   */
  private def settleFailure(err: String): IO[Either[String, SyncStatus]] =
    IO.blocking {
      lock.lock()
      try
        val st = readState()
        val expired = isLoginExpiredError(err)
        val next = st.copy(
          lastError = Some(err),
          pausedNotice = if expired then Some(LoginExpiredNoticeText) else st.pausedNotice
        )
        writeState(next)
        expired && st.pausedNotice.forall(_ != LoginExpiredNoticeText)
      finally lock.unlock()
    }.flatMap { firstTime =>
      if firstTime then IO.delay(emitNotice(NoticeCodeLoginExpired, "warn", LoginExpiredNoticeText)) else IO.unit
    } *> IO.delay(scheduleRetry()) *> IO.pure(Left(err))

  /** 推送失败收口：回写收集前状态（保持待推送）+ lastError + 登录过期提示。 */
  private def writePushFailure(base: SyncState, err: String): IO[Unit] =
    IO.blocking {
      lock.lock()
      try
        val expired = isLoginExpiredError(err)
        val next = base.copy(
          lastError = Some(err),
          pausedNotice = if expired then Some(LoginExpiredNoticeText) else base.pausedNotice
        )
        writeState(next)
        expired && base.pausedNotice.forall(_ != LoginExpiredNoticeText)
      finally lock.unlock()
    }.flatMap { firstTime =>
      if firstTime then IO.delay(emitNotice(NoticeCodeLoginExpired, "warn", LoginExpiredNoticeText)) else IO.unit
    }

  /** 界面横幅出口（WS 帧 `accountSyncNotice`）；sink 异常绝不打断同步。 */
  private def emitNotice(code: String, level: String, text: String): Unit =
    val frame = Json.obj(
      "type" -> "accountSyncNotice".asJson,
      "code" -> code.asJson,
      "level" -> level.asJson,
      "text" -> text.asJson,
      "timestamp" -> System.currentTimeMillis().asJson
    )
    try noticeSink(frame)
    catch case NonFatal(e) => logger.warnSync(s"[account-sync] notice sink failed: ${e.getClass.getSimpleName}")

  /**
   * 失败后安排一次低频重试（单飞：重复失败只留最新的一个待发任务，不叠加）。
   * 重试走与登录/防抖推送同一条 [[syncNow]] 腿 ⇒ 与手动触发互斥、语义零分叉。
   */
  private def scheduleRetry(): Unit =
    if transportProvider().isDefined && retryDelaysMs.nonEmpty then
      try
        val attempt = retryAttemptRef.getAndUpdate(n => if n < Int.MaxValue then n + 1 else n)
        val delay = retryDelaysMs(math.min(attempt, retryDelaysMs.size - 1))
        pendingRetryRef.getAndSet(None).foreach(_.cancel(false))
        val future = scheduler.schedule(
          new Runnable:
            override def run(): Unit =
              pendingRetryRef.set(None)
              runSyncSafe("retry")
          ,
          math.max(0L, delay),
          TimeUnit.MILLISECONDS
        )
        pendingRetryRef.set(Some(future))
      catch case _: Throwable => ()

  /** 成功即停：取消待发重试、清零重试阶梯（任何一次成功都回到最短节奏）。 */
  private def clearRetry(): IO[Unit] = IO.delay {
    pendingRetryRef.getAndSet(None).foreach(_.cancel(false))
    retryAttemptRef.set(0)
  }

  /** 账号登录态就绪后非阻塞触发静默拉取+合并同步（新触发 = 重试阶梯从头算）。 */
  def triggerLoginSync(): Unit =
    if isolationRefusal.isEmpty && transportProvider().isDefined then
      try
        pendingRetryRef.getAndSet(None).foreach(_.cancel(false))
        retryAttemptRef.set(0)
        scheduler.execute(() => runSyncSafe("login"))
      catch case _: Throwable => ()

  /** 本地写钩子触发的防抖静默推送（多次连续写入合并为单次远端同步）。 */
  def triggerBackgroundPush(): Unit =
    if isolationRefusal.isEmpty && transportProvider().isDefined then
      try
        val prev = pendingPushRef.getAndSet(None)
        prev.foreach(_.cancel(false))
        val delay = math.max(0L, debounceMs)
        val future = scheduler.schedule(
          new Runnable:
            override def run(): Unit =
              pendingPushRef.set(None)
              runSyncSafe("push")
          ,
          delay,
          TimeUnit.MILLISECONDS
        )
        pendingPushRef.set(Some(future))
      catch case _: Throwable => ()

  /** 登出时取消尚未执行的防抖推送与待发重试任务。 */
  def cancelPendingPush(): Unit =
    pendingPushRef.getAndSet(None).foreach(_.cancel(false))
    pendingRetryRef.getAndSet(None).foreach(_.cancel(false))

  private def runSyncSafe(reason: String): Unit =
    try
      import cats.effect.unsafe.implicits.global
      syncNow().unsafeRunSync() match
        case Left(err) => logger.warnSync(s"[account-sync:$reason] sync deferred: $err")
        case Right(_) => ()
    catch case e: Throwable => logger.warnSync(s"[account-sync:$reason] sync error: ${e.getClass.getSimpleName}")

  // ── Pull 解码 + 设备作用域隔离 + LWW 合并 ─────────────────────────────────

  /** 拉取侧删除本地密钥前的备份跟踪器（一次同步一份；备份目录惰性创建）。 */
  private final class PullSecretBackupTracker:
    var dir: Option[os.Path] = None
    var count: Int = 0
    val deviceIds: scala.collection.mutable.Set[String] = scala.collection.mutable.Set.empty[String]

  private def applyPulledItems(state: SyncState, pulled: CloudSyncPullResult): SyncState =
    if pulled.notModified || pulled.items.isEmpty then state
    else
      val localDevId = localDeviceIdProvider()
      var st = state
      // 收藏物化缓冲：一次同步里所有收藏变更合并成一次本机档写入（少一次 atomic move）。
      val favUpserts = scala.collection.mutable.ListBuffer.empty[Json]
      val favRemovals = scala.collection.mutable.Set.empty[String]
      // 拉取侧 secrets 墓碑删除前的备份（事故修复 O5）：本地文件存在 ⇒ 先备份再删。
      val backupTracker = new PullSecretBackupTracker
      // 🔴 落盘次序：`secrets` 族必须先于 `panel` 族合并——配置载荷只带 apiKey 引用
      // 指针（`secret:config-<uuid>`），引用目标（secrets/config-<uuid>）及
      // imagegen 的 keyRef 密钥文件都在同一批 secrets 条目里；先落密钥再物化
      // 配置/触发热更，才能保证回调里的 SttService.create() 解析得到 key。
      val orderedItems = pulled.items.sortBy(i => if i.family == FamilySecrets then 0 else 1)
      orderedItems.foreach { item =>
        if item.family == FamilySecrets then
          parseSecretItemKey(item.itemKey) match
            case Some((scope, targetDevIdOpt, secretName)) =>
              // 🔴 设备作用域强隔离：非本机 device 专属密钥绝不落地本机
              val allowedForThisDevice = scopeAllowed(scope, targetDevIdOpt, localDevId)
              if allowedForThisDevice then
                st = mergeRemoteSecret(st, item, secretName, scope, targetDevIdOpt, backupTracker)
            case None =>
              logger.warnSync(s"[account-sync] skipping unknown secret itemKey: ${item.itemKey}")
        else if item.family == FamilyLlmConfig then
          parseLlmItemKey(item.itemKey) match
            case Some(providerId) =>
              st = mergeRemoteLlmProvider(st, item, providerId)
            case None =>
              logger.warnSync(s"[account-sync] skipping unknown llm_config itemKey: ${item.itemKey}")
        else if item.family == FamilyFavorites then
          parseFavoriteItemKey(item.itemKey) match
            case Some((scope, targetDevIdOpt, favKey)) =>
              // 🔴 同一份强隔离：只落 account 面与**本机** device 面的收藏
              val allowedForThisDevice = scopeAllowed(scope, targetDevIdOpt, localDevId)
              if allowedForThisDevice then
                st = mergeRemoteFavorite(st, item, favKey, scope, targetDevIdOpt, favUpserts, favRemovals)
            case None =>
              logger.warnSync(s"[account-sync] skipping unknown favorites itemKey: ${item.itemKey}")
        else if item.family == FamilyPanel then
          parsePanelItemKey(item.itemKey) match
            case Some(section) => st = mergeRemotePanel(st, item, section)
            case None =>
              logger.warnSync(s"[account-sync] skipping unknown panel itemKey: ${item.itemKey}")
      }
      if backupTracker.count > 0 then
        val dirPath = backupTracker.dir.map(_.toString).getOrElse("")
        val devLabel =
          if backupTracker.deviceIds.size == 1 then
            val d = backupTracker.deviceIds.head
            s"设备 ${if d.length > 8 then d.take(8) else d} "
          else "其他设备"
        val text = s"${devLabel}删除了 ${backupTracker.count} 个密钥，已备份至 $dirPath"
        logger.warnSync(
          s"[account-sync] $text（远端 deviceIds=${backupTracker.deviceIds.mkString(",")}）"
        )
        emitNotice(NoticeCodeRemoteSecretsDeletedBackedUp, "warn", text)
      if favUpserts.nonEmpty || favRemovals.nonEmpty then
        AccountCloudSyncHooks.withSuppressed {
          CanvasFavoritesRoutes.materializeSynced(dataRoot, favUpserts.toVector, favRemovals.toSet)
        }
      st

  /**
   * 远端 secrets 墓碑删除本地文件前的备份（事故修复 O5）：本地文件存在 ⇒ 复制到
   * `<dataRoot>/secrets-backup-<时间戳>/`（0600 限权）再删。备份失败 ⇒ 返回 false，
   * 调用方**不删**本地文件（fail-closed，下次同步再试）。
   */
  private def backupLocalSecretBeforeDelete(
    tracker: PullSecretBackupTracker,
    secretName: String,
    remoteDeviceId: String
  ): Boolean =
    val src = (dataRoot / "secrets" / secretName).toNIO
    if !Files.isRegularFile(src) then true
    else
      try
        val dir = tracker.dir.getOrElse {
          val stamp = java.time.format.DateTimeFormatter
            .ofPattern("yyyyMMdd-HHmmss")
            .format(java.time.LocalDateTime.now())
          val d = dataRoot / s"secrets-backup-$stamp"
          Files.createDirectories(d.toNIO)
          CredentialFileAcl.restrictDirectory(d.toNIO)
          tracker.dir = Some(d)
          d
        }
        val dst = dir.toNIO.resolve(secretName)
        Files.copy(src, dst, StandardCopyOption.REPLACE_EXISTING)
        CredentialFileAcl.restrict(dst)
        tracker.count += 1
        if remoteDeviceId.nonEmpty then tracker.deviceIds += remoteDeviceId
        true
      catch
        case NonFatal(e) =>
          logger.warnSync(s"[account-sync] secrets 拉取删除前备份失败: ${e.getClass.getSimpleName}")
          false

  private def mergeRemoteSecret(
    st: SyncState,
    item: CloudSyncItem,
    secretName: String,
    scope: String,
    targetDevIdOpt: Option[String],
    backupTracker: PullSecretBackupTracker
  ): SyncState =
    val existingOpt = st.entries.get(item.itemKey)
    val cmp = existingOpt
      .map(e => compareRank(item.updatedAt, item.deviceId, item.idem, e.updatedAt, e.deviceId, e.idem))
      .getOrElse(1)
    if cmp < 0 then
      val updatedEntry = existingOpt.get.withHistory(
        SyncHistoryEntry(item.updatedAt, item.deviceId, item.idem, item.deleted, existingOpt.get.deviceId)
      )
      st.copy(entries = st.entries.updated(item.itemKey, updatedEntry))
    else if cmp == 0 then st
    else
      val history = existingOpt
        .map(e =>
          (SyncHistoryEntry(e.updatedAt, e.deviceId, e.idem, e.deleted, item.deviceId) +: e.history).take(MaxHistory)
        )
        .getOrElse(Vector.empty)
      if item.deleted then
        // 事故修复 O5：远端 secrets 墓碑落地前先把本地文件备份到
        // `<dataRoot>/secrets-backup-<时间戳>/` 再删；备份失败则保留本地文件（fail-closed）。
        if backupLocalSecretBeforeDelete(backupTracker, secretName, item.deviceId) then
          AccountCloudSyncHooks.withSuppressed {
            deleteLocalSecret(secretName)
          }
          val entry = LocalSyncEntry(
            family = FamilySecrets,
            itemKey = item.itemKey,
            updatedAt = item.updatedAt,
            deviceId = item.deviceId,
            idem = item.idem,
            deleted = true,
            contentHash = "",
            history = history
          )
          st.copy(entries = st.entries.updated(item.itemKey, entry))
        else
          logger.warnSync(s"[account-sync] 拉取删除前备份失败，保留本地密钥 ${item.itemKey}")
          st
      else
        item.payload.flatMap(decodeSecretPayload) match
          case None =>
            logger.warnSync(s"[account-sync] invalid remote secret payload for ${item.itemKey}")
            st
          case Some(sec) =>
            AccountCloudSyncHooks.withSuppressed {
              writeLocalSecret(sec.copy(scope = scope, deviceId = targetDevIdOpt.orElse(sec.deviceId)))
            }
            val entry = LocalSyncEntry(
              family = FamilySecrets,
              itemKey = item.itemKey,
              updatedAt = item.updatedAt,
              deviceId = item.deviceId,
              idem = item.idem,
              deleted = false,
              contentHash = sha256Hex(encodeSecretPayload(sec).noSpaces),
              history = history
            )
            st.copy(entries = st.entries.updated(item.itemKey, entry))

  private def mergeRemoteLlmProvider(
    st: SyncState,
    item: CloudSyncItem,
    providerId: String
  ): SyncState =
    val existingOpt = st.entries.get(item.itemKey)
    val cmp = existingOpt
      .map(e => compareRank(item.updatedAt, item.deviceId, item.idem, e.updatedAt, e.deviceId, e.idem))
      .getOrElse(1)
    if cmp < 0 then
      val updatedEntry = existingOpt.get.withHistory(
        SyncHistoryEntry(item.updatedAt, item.deviceId, item.idem, item.deleted, existingOpt.get.deviceId)
      )
      st.copy(entries = st.entries.updated(item.itemKey, updatedEntry))
    else if cmp == 0 then st
    else
      val history = existingOpt
        .map(e =>
          (SyncHistoryEntry(e.updatedAt, e.deviceId, e.idem, e.deleted, item.deviceId) +: e.history).take(MaxHistory)
        )
        .getOrElse(Vector.empty)
      if item.deleted then
        AccountCloudSyncHooks.withSuppressed {
          removeLocalLlmProvider(providerId)
        }
        val entry = LocalSyncEntry(
          family = FamilyLlmConfig,
          itemKey = item.itemKey,
          updatedAt = item.updatedAt,
          deviceId = item.deviceId,
          idem = item.idem,
          deleted = true,
          contentHash = "",
          history = history
        )
        st.copy(entries = st.entries.updated(item.itemKey, entry))
      else
        item.payload.flatMap(_.hcursor.downField("config").focus) match
          case None =>
            logger.warnSync(s"[account-sync] invalid remote llm_config payload for ${item.itemKey}")
            st
          case Some(providerJson) =>
            val canonical = Json.obj("providerId" -> providerId.asJson, "config" -> providerJson)
            AccountCloudSyncHooks.withSuppressed {
              upsertLocalLlmProvider(providerId, providerJson)
            }
            val entry = LocalSyncEntry(
              family = FamilyLlmConfig,
              itemKey = item.itemKey,
              updatedAt = item.updatedAt,
              deviceId = item.deviceId,
              idem = item.idem,
              deleted = false,
              contentHash = sha256Hex(canonical.noSpaces),
              history = history
            )
            st.copy(entries = st.entries.updated(item.itemKey, entry))

  /**
   * 收藏条目的 pull 侧合并（LWW + 墓碑；落败版本进 `history`）。
   *
   * 与密钥/模型配置的差别只有一处：赢下来之后不是写 `secrets/` 或 `nebflow.json`，
   * 而是把结果**缓冲**下来，由 [[applyPulledItems]] 末尾一次性物化回
   * `<dataRoot>/canvas-favorites.json`（前端 `/api/canvas-favorites` 读的就是它）。
   */
  private def mergeRemoteFavorite(
    st: SyncState,
    item: CloudSyncItem,
    favKey: String,
    scope: String,
    targetDevIdOpt: Option[String],
    upserts: scala.collection.mutable.ListBuffer[Json],
    removals: scala.collection.mutable.Set[String]
  ): SyncState =
    val existingOpt = st.entries.get(item.itemKey)
    val cmp = existingOpt
      .map(e => compareRank(item.updatedAt, item.deviceId, item.idem, e.updatedAt, e.deviceId, e.idem))
      .getOrElse(1)
    if cmp < 0 then
      val updatedEntry = existingOpt.get.withHistory(
        SyncHistoryEntry(item.updatedAt, item.deviceId, item.idem, item.deleted, existingOpt.get.deviceId)
      )
      st.copy(entries = st.entries.updated(item.itemKey, updatedEntry))
    else if cmp == 0 then st
    else
      val history = existingOpt
        .map(e =>
          (SyncHistoryEntry(e.updatedAt, e.deviceId, e.idem, e.deleted, item.deviceId) +: e.history).take(MaxHistory)
        )
        .getOrElse(Vector.empty)
      if item.deleted then
        // 墓碑：本机档里按归一键删掉（A 机删了 ⇒ B 机也不再有；不会又被推回来）。
        removals += favKey
        val entry = LocalSyncEntry(
          family = FamilyFavorites,
          itemKey = item.itemKey,
          updatedAt = item.updatedAt,
          deviceId = item.deviceId,
          idem = item.idem,
          deleted = true,
          contentHash = "",
          history = history
        )
        st.copy(entries = st.entries.updated(item.itemKey, entry))
      else
        item.payload.flatMap(decodeFavoritePayload) match
          case None =>
            logger.warnSync(s"[account-sync] invalid remote favorites payload for ${item.itemKey}")
            st
          case Some((path, title, savedAt)) =>
            val payloadJson = encodeFavoritePayload(scope, targetDevIdOpt, path, title, savedAt)
            upserts += Json.obj("path" -> path.asJson, "title" -> title.asJson, "savedAt" -> savedAt.asJson)
            val entry = LocalSyncEntry(
              family = FamilyFavorites,
              itemKey = item.itemKey,
              updatedAt = item.updatedAt,
              deviceId = item.deviceId,
              idem = item.idem,
              deleted = false,
              contentHash = sha256Hex(payloadJson.noSpaces),
              history = history
            )
            st.copy(entries = st.entries.updated(item.itemKey, entry))

  /**
   * 设置面板配置条目的 pull 侧合并（LWW + 墓碑；落败版本进 `history`）。
   *
   * 赢下来之后物化回本机盘面并触发热更缝（[[SpeechConfigReload]]）；
   * `contentHash` 记在**规范重编码**后的载荷上（与收集侧同一份编码 ⇒ 无回声推送）。
   */
  private def mergeRemotePanel(
    st: SyncState,
    item: CloudSyncItem,
    section: String
  ): SyncState =
    val existingOpt = st.entries.get(item.itemKey)
    val cmp = existingOpt
      .map(e => compareRank(item.updatedAt, item.deviceId, item.idem, e.updatedAt, e.deviceId, e.idem))
      .getOrElse(1)
    if cmp < 0 then
      val updatedEntry = existingOpt.get.withHistory(
        SyncHistoryEntry(item.updatedAt, item.deviceId, item.idem, item.deleted, existingOpt.get.deviceId)
      )
      st.copy(entries = st.entries.updated(item.itemKey, updatedEntry))
    else if cmp == 0 then st
    else
      val history = existingOpt
        .map(e =>
          (SyncHistoryEntry(e.updatedAt, e.deviceId, e.idem, e.deleted, item.deviceId) +: e.history).take(MaxHistory)
        )
        .getOrElse(Vector.empty)
      if item.deleted then
        AccountCloudSyncHooks.withSuppressed {
          deleteLocalPanel(section)
        }
        val entry = LocalSyncEntry(
          family = FamilyPanel,
          itemKey = item.itemKey,
          updatedAt = item.updatedAt,
          deviceId = item.deviceId,
          idem = item.idem,
          deleted = true,
          contentHash = "",
          history = history
        )
        st.copy(entries = st.entries.updated(item.itemKey, entry))
      else
        item.payload.flatMap(materializeRemotePanel(section, _)) match
          case None =>
            logger.warnSync(s"[account-sync] invalid remote panel payload for ${item.itemKey}")
            st
          case Some(canonical) =>
            val entry = LocalSyncEntry(
              family = FamilyPanel,
              itemKey = item.itemKey,
              updatedAt = item.updatedAt,
              deviceId = item.deviceId,
              idem = item.idem,
              deleted = false,
              contentHash = sha256Hex(canonical.noSpaces),
              history = history
            )
            st.copy(entries = st.entries.updated(item.itemKey, entry))

  // ── Push 本地增量收集 ─────────────────────────────────────────────────────

  private def collectLocalDelta(state: SyncState): LocalDelta =
    val localDevId = localDeviceIdProvider()
    val localDevName = localDeviceNameProvider()
    val now = System.currentTimeMillis()
    val out = scala.collection.mutable.ListBuffer.empty[CloudSyncPushItem]
    var entries = state.entries

    // 1. 收集本机设置面板配置（STT / TTS / imagegen）。放在 secrets 之前：
    //    STT/TTS 的 apiKey 若仍是存量明文，本步就地铸成 `config-<uuid>` 托管引用
    //    并回写本地文件 ⇒ 下一步的 secrets 采集同一轮即把它带上行（值只走
    //    secrets 族，配置载荷只带 apiKeyRef 指针）。
    val activePanelKeys = scala.collection.mutable.Set.empty[String]
    entries = collectPanelDelta(entries, localDevId, now, out, activePanelKeys)

    // 2. 收集本地 LLM providers
    val localProviders = readLocalLlmProviders()
    val activeLlmKeys = scala.collection.mutable.Set.empty[String]
    localProviders.foreach { case (pid, pJson) =>
      val itemKey = llmItemKey(pid)
      activeLlmKeys += itemKey
      val payloadJson = Json.obj("providerId" -> pid.asJson, "config" -> pJson)
      val hash = sha256Hex(payloadJson.noSpaces)
      val prev = entries.get(itemKey)
      if prev.forall(e => e.deleted || e.contentHash != hash) then
        val ts = math.max(now, prev.map(_.updatedAt + 1L).getOrElse(now))
        val idem = java.util.UUID.randomUUID().toString.take(12)
        out += CloudSyncPushItem(FamilyLlmConfig, itemKey, Some(payloadJson), deleted = false, ts, localDevId, idem)
        entries = entries.updated(
          itemKey,
          LocalSyncEntry(
            FamilyLlmConfig,
            itemKey,
            ts,
            localDevId,
            idem,
            deleted = false,
            hash,
            prev.map(_.history).getOrElse(Vector.empty)
          )
        )
    }

    // 3. 收集本地 Secrets（含 config-<uuid> 与具名密钥）
    val localSecrets = readLocalSecrets(localDevId, localDevName)
    val activeSecretKeys = scala.collection.mutable.Set.empty[String]
    localSecrets.foreach { sec =>
      val itemKey = secretItemKey(sec.scope, sec.deviceId.getOrElse(localDevId), sec.name)
      activeSecretKeys += itemKey
      val payloadJson = encodeSecretPayload(sec)
      val hash = sha256Hex(payloadJson.noSpaces)
      val prev = entries.get(itemKey)
      if prev.forall(e => e.deleted || e.contentHash != hash) then
        val ts = math.max(now, prev.map(_.updatedAt + 1L).getOrElse(now))
        val idem = java.util.UUID.randomUUID().toString.take(12)
        out += CloudSyncPushItem(FamilySecrets, itemKey, Some(payloadJson), deleted = false, ts, localDevId, idem)
        entries = entries.updated(
          itemKey,
          LocalSyncEntry(
            FamilySecrets,
            itemKey,
            ts,
            localDevId,
            idem,
            deleted = false,
            hash,
            prev.map(_.history).getOrElse(Vector.empty),
            pendingDelete = false
          )
        )
      else if prev.exists(_.pendingDelete) then
        // 本地文件还在（重新建回 / 未真正删掉）⇒ 撤销「待删」标记，不产生墓碑。
        entries = entries.updated(itemKey, prev.get.copy(pendingDelete = false))
    }

    // 4. 收集本地收藏（物化档 = 前端读的那一份；按 path 归一键做条目键）
    val localFavs = readLocalFavorites()
    val activeFavKeys = scala.collection.mutable.Set.empty[String]
    localFavs.foreach { entry =>
      val path = entry.hcursor.downField("path").as[String].getOrElse("")
      val title = entry.hcursor.downField("title").as[String].getOrElse("")
      val savedAt = entry.hcursor.downField("savedAt").as[Long].getOrElse(0L)
      val favKey = CanvasFavoritesRoutes.canonicalFavKey(path)
      if favKey.nonEmpty then
        // 🔴 本机专属路径（数据根 / 用户主目录 / 临时目录下的条目）按设备作用域隔离：
        // 它们在别的设备上不是「同一个文件」，同步过去只会得到死链。
        val scope = favoriteScopeOf(path)
        val devIdOpt = if scope == SecretsCatalog.ScopeDevice then Some(localDevId) else None
        val itemKey = favoriteItemKey(scope, localDevId, favKey)
        activeFavKeys += itemKey
        val payloadJson = encodeFavoritePayload(scope, devIdOpt, path, title, savedAt)
        val hash = sha256Hex(payloadJson.noSpaces)
        val prev = entries.get(itemKey)
        if prev.forall(e => e.deleted || e.contentHash != hash) then
          val ts = math.max(now, prev.map(_.updatedAt + 1L).getOrElse(now))
          val idem = java.util.UUID.randomUUID().toString.take(12)
          out += CloudSyncPushItem(FamilyFavorites, itemKey, Some(payloadJson), deleted = false, ts, localDevId, idem)
          entries = entries.updated(
            itemKey,
            LocalSyncEntry(
              FamilyFavorites,
              itemKey,
              ts,
              localDevId,
              idem,
              deleted = false,
              hash,
              prev.map(_.history).getOrElse(Vector.empty)
            )
          )
    }

    // 5. 检测本地已删除项 → 发送墓碑（仅针对之前在本机活跃且属于本机作用域的条目）
    //    🔴 2026-12-19 删除事故修复：
    //      O3  secrets 族的墓碑只能由用户显式删除产生（`SecretsStore.delete` →
    //          `pendingDelete=true`）；同步推断（本地文件不在）永不生成 secrets 墓碑。
    //      O1  空库/半库保护：本地 secrets 条目数为 0 或低于账户已知活跃条目数的一半 ⇒
    //          丢弃全部 secrets 墓碑并记 WARN（只影响 secrets；其它族照旧）。
    //      O2  批量删除保护：单次同步将产生超过 `maxSecretsTombstonesPerSync` 条 secrets
    //          墓碑 ⇒ 整次同步拒绝（不推任何条目）+ WARN + 界面横幅。
    val activeAll = activePanelKeys ++ activeLlmKeys ++ activeSecretKeys ++ activeFavKeys
    val pendingSecretTombstones = scala.collection.mutable.ListBuffer.empty[(String, LocalSyncEntry)]
    entries.foreach { case (k, e) =>
      if !e.deleted && !activeAll.contains(k) then
        if ownedByThisDevice(e.family, k, localDevId) then
          if e.family == FamilySecrets then
            if e.pendingDelete then pendingSecretTombstones += (k -> e)
          else
            val ts = math.max(now, e.updatedAt + 1L)
            val idem = java.util.UUID.randomUUID().toString.take(12)
            out += CloudSyncPushItem(e.family, k, None, deleted = true, ts, localDevId, idem)
            entries = entries.updated(
              k,
              e.copy(updatedAt = ts, deviceId = localDevId, idem = idem, deleted = true, contentHash = "")
            )
    }

    val secretsBatchRefusal: Option[LocalDelta] =
      if pendingSecretTombstones.nonEmpty then
        val knownActiveSecrets = state.entries.values.count(e => e.family == FamilySecrets && !e.deleted)
        val localSecretCount = localSecrets.size
        val belowHalfSecrets =
          knownActiveSecrets > 0 && localSecretCount.toLong * 2L < knownActiveSecrets.toLong
        if localSecretCount == 0 || belowHalfSecrets then
          logger.warnSync(
            s"[account-sync] 本地 secrets 条目数=$localSecretCount，账户已知活跃=$knownActiveSecrets — " +
              s"禁止推送 secrets 墓碑（丢弃 ${pendingSecretTombstones.size} 条；pendingDelete 保留，待本机密钥恢复后评估）"
          )
          None
        else if pendingSecretTombstones.size > maxSecretsTombstonesPerSync then
          val text =
            s"账号同步已拒绝：本次同步将删除 ${pendingSecretTombstones.size} 个密钥（单次上限 $maxSecretsTombstonesPerSync）"
          logger.warnSync(s"[account-sync] $text")
          emitNotice(NoticeCodeSecretsDeleteBatchRefused, "warn", text)
          Some(LocalDelta(Nil, state, Some(text)))
        else
          pendingSecretTombstones.foreach { case (k, e) =>
            val ts = math.max(now, e.updatedAt + 1L)
            val idem = java.util.UUID.randomUUID().toString.take(12)
            out += CloudSyncPushItem(FamilySecrets, k, None, deleted = true, ts, localDevId, idem)
            entries = entries.updated(
              k,
              e.copy(
                updatedAt = ts,
                deviceId = localDevId,
                idem = idem,
                deleted = true,
                contentHash = "",
                pendingDelete = false
              )
            )
          }
          None
      else None

    secretsBatchRefusal.getOrElse(LocalDelta(out.toList, state.copy(entries = entries)))

  // ── 本地磁盘读写助手 ─────────────────────────────────────────────────────

  private def readLocalLlmProviders(): Map[String, Json] =
    val cfgFile = PathUtil.configJsonReadPath(dataRoot)
    if !os.isFile(cfgFile) then Map.empty
    else
      parser
        .parse(os.read(cfgFile))
        .toOption
        .flatMap(_.hcursor.downField("llm").downField("providers").as[Map[String, Json]].toOption)
        .getOrElse(Map.empty)

  private def upsertLocalLlmProvider(providerId: String, providerJson: Json): Unit =
    val writePath = PathUtil.configJsonWritePath(dataRoot)
    val readPath = PathUtil.configJsonReadPath(dataRoot)
    val rootObj =
      if os.isFile(readPath) then parser.parse(os.read(readPath)).getOrElse(Json.obj())
      else Json.obj()
    val llmObj = rootObj.hcursor.downField("llm").focus.flatMap(_.asObject).getOrElse(JsonObject.empty)
    val providersObj = llmObj("providers").flatMap(_.asObject).getOrElse(JsonObject.empty)
    val nextProviders = providersObj.add(providerId, providerJson)
    val nextLlm = llmObj.add("providers", Json.fromJsonObject(nextProviders))
    val nextRoot = rootObj.asObject.getOrElse(JsonObject.empty).add("llm", Json.fromJsonObject(nextLlm))
    AtomicJson.writeSyncRestricted(writePath, Json.fromJsonObject(nextRoot).spaces2)

  private def removeLocalLlmProvider(providerId: String): Unit =
    val writePath = PathUtil.configJsonWritePath(dataRoot)
    val readPath = PathUtil.configJsonReadPath(dataRoot)
    if os.isFile(readPath) then
      val rootObj = parser.parse(os.read(readPath)).getOrElse(Json.obj())
      val llmObj = rootObj.hcursor.downField("llm").focus.flatMap(_.asObject).getOrElse(JsonObject.empty)
      val providersObj = llmObj("providers").flatMap(_.asObject).getOrElse(JsonObject.empty)
      if providersObj.contains(providerId) then
        val nextProviders = providersObj.remove(providerId)
        val nextLlm = llmObj.add("providers", Json.fromJsonObject(nextProviders))
        val nextRoot = rootObj.asObject.getOrElse(JsonObject.empty).add("llm", Json.fromJsonObject(nextLlm))
        AtomicJson.writeSyncRestricted(writePath, Json.fromJsonObject(nextRoot).spaces2)

  // ── 设置面板配置（`panel` 族）：本机收集 + 拉取物化 ─────────────────────────

  private def collectPanelDelta(
    entries0: Map[String, LocalSyncEntry],
    localDevId: String,
    now: Long,
    out: scala.collection.mutable.ListBuffer[CloudSyncPushItem],
    activeKeys: scala.collection.mutable.Set[String]
  ): Map[String, LocalSyncEntry] =
    var entries = entries0
    def pushPanel(section: String, collected: LocalPanelState): Unit =
      collected match
        // 读取/解析/校验失败不是「本机删了它」：把 key 视为仍活跃并保持旧条目原样
        // （不推、不改 contentHash）⇒ 后续墓碑检测不会命中它。
        case LocalPanelState.Unreadable(reason) =>
          activeKeys += panelItemKey(section)
          logger.warnSync(s"[account-sync] local $section config unreadable — keeping previous sync entry: $reason")
        case LocalPanelState.Absent => ()
        case LocalPanelState.Valid(payloadJson) =>
          val itemKey = panelItemKey(section)
          activeKeys += itemKey
          val hash = sha256Hex(payloadJson.noSpaces)
          val prev = entries.get(itemKey)
          if prev.forall(e => e.deleted || e.contentHash != hash) then
            val ts = math.max(now, prev.map(_.updatedAt + 1L).getOrElse(now))
            val idem = java.util.UUID.randomUUID().toString.take(12)
            out += CloudSyncPushItem(FamilyPanel, itemKey, Some(payloadJson), deleted = false, ts, localDevId, idem)
            entries = entries.updated(
              itemKey,
              LocalSyncEntry(
                FamilyPanel,
                itemKey,
                ts,
                localDevId,
                idem,
                deleted = false,
                hash,
                prev.map(_.history).getOrElse(Vector.empty)
              )
            )
    pushPanel(PanelSectionSpeechStt, readLocalSttConfig())
    pushPanel(PanelSectionSpeechTts, readLocalTtsConfig())
    pushPanel(PanelSectionImagegen, readLocalImagegenPayload())
    pushPanel(PanelSectionWebsearch, readLocalWebsearchConfig())
    entries

  /** 读一个 JSON 对象文件；读取异常或解析失败/根非对象 ⇒ Left(原因)（三态收集共用）。 */
  private def readJsonObject(f: os.Path): Either[String, Json] =
    val raw =
      try Right(os.read(f))
      catch case NonFatal(e) => Left(s"read failed: ${e.getClass.getSimpleName}")
    raw.flatMap { text =>
      parser.parse(text) match
        case Left(_) => Left(s"${f.last} is not valid JSON")
        case Right(j) if !j.isObject => Left(s"${f.last} root is not an object")
        case Right(j) => Right(j)
    }

  /**
   * 本机 stt-config.json → 同步模型。存量明文 apiKey 在此**就地托管**：
   * `ConfigCredentialStore.persist` 铸成 `config-<uuid>` 并把本地文件的 apiKey
   * 改写成引用指针（值只进 secrets/ 隐藏文件，随后由 secrets 族上行走密文载荷）。
   * 三态：文件不存在/无任何字段 ⇒ `Absent`（交给墓碑检测）；读取/解析失败 ⇒
   * `Unreadable`（保持旧条目不动，禁发墓碑）。
   */
  private def readLocalSttConfig(): LocalPanelState =
    val f = SttService.configPathFor(dataRoot)
    if !os.isFile(f) then LocalPanelState.Absent
    else
      readJsonObject(f) match
        case Left(err) => LocalPanelState.Unreadable(err)
        case Right(j) =>
          val hc = j.hcursor
          val endpoint = hc.downField("endpoint").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val model = hc.downField("model").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val enabled = hc.downField("enabled").as[Boolean].toOption.getOrElse(true)
          val apiKeyRaw = hc.downField("apiKey").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val present =
            endpoint.isDefined || model.isDefined || apiKeyRaw.isDefined || hc.downField("enabled").focus.isDefined
          if !present then LocalPanelState.Absent
          else
            val apiKeyRef = apiKeyRaw.flatMap { raw =>
              if raw.startsWith("secret:") then
                if ConfigCredentialStore.isManagedReference(raw) then Some(raw)
                else
                  logger.warnSync("[account-sync] stt-config apiKey has an invalid managed reference shape — dropped")
                  None
              else
                val ref = AccountCloudSyncHooks.withSuppressed {
                  ConfigCredentialStore.persist(dataRoot, raw)
                }
                writeLocalSttConfig(SttPanelConfig(endpoint, model, enabled, Some(ref)))
                Some(ref)
            }
            LocalPanelState.Valid(encodeSttPanelPayload(SttPanelConfig(endpoint, model, enabled, apiKeyRef)))

  private def writeLocalSttConfig(cfg: SttPanelConfig): Unit =
    val fields = List(
      cfg.apiKeyRef.map("apiKey" -> _.asJson),
      cfg.model.map("model" -> _.asJson),
      cfg.endpoint.map("endpoint" -> _.asJson),
      Some("enabled" -> cfg.enabled.asJson)
    ).flatten
    AtomicJson.writeSyncRestricted(
      SttService.configPathFor(dataRoot),
      Json.fromJsonObject(JsonObject.fromIterable(fields)).noSpaces
    )

  /** 本机 tts-config.json → 同步模型（存量明文 apiKey 同 STT 就地托管；三态同 STT）。 */
  private def readLocalTtsConfig(): LocalPanelState =
    val f = TtsService.configPathFor(dataRoot)
    if !os.isFile(f) then LocalPanelState.Absent
    else
      readJsonObject(f) match
        case Left(err) => LocalPanelState.Unreadable(err)
        case Right(j) =>
          val hc = j.hcursor
          val endpoint = hc.downField("endpoint").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val model = hc.downField("model").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val voices = hc
            .downField("voices")
            .as[Map[String, String]]
            .toOption
            .map(_.map((k, v) => k -> v.trim).filter(_._2.nonEmpty))
            .getOrElse(Map.empty)
          val apiKeyRaw = hc.downField("apiKey").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val present =
            endpoint.isDefined || model.isDefined || apiKeyRaw.isDefined || hc.downField("voices").focus.isDefined
          if !present then LocalPanelState.Absent
          else
            val apiKeyRef = apiKeyRaw.flatMap { raw =>
              if raw.startsWith("secret:") then
                if ConfigCredentialStore.isManagedReference(raw) then Some(raw)
                else
                  logger.warnSync("[account-sync] tts-config apiKey has an invalid managed reference shape — dropped")
                  None
              else
                val ref = AccountCloudSyncHooks.withSuppressed {
                  ConfigCredentialStore.persist(dataRoot, raw)
                }
                writeLocalTtsConfig(TtsPanelConfig(endpoint, model, voices, Some(ref)))
                Some(ref)
            }
            LocalPanelState.Valid(encodeTtsPanelPayload(TtsPanelConfig(endpoint, model, voices, apiKeyRef)))

  private def writeLocalTtsConfig(cfg: TtsPanelConfig): Unit =
    val voiceFields =
      if cfg.voices.isEmpty then None
      else
        Some(
          "voices" -> Json.fromJsonObject(
            JsonObject.fromIterable(cfg.voices.toList.sortBy(_._1).map((k, v) => k -> v.asJson))
          )
        )
    val fields = List(
      cfg.apiKeyRef.map("apiKey" -> _.asJson),
      cfg.model.map("model" -> _.asJson),
      cfg.endpoint.map("endpoint" -> _.asJson),
      voiceFields
    ).flatten
    AtomicJson.writeSyncRestricted(
      TtsService.configPathFor(dataRoot),
      Json.fromJsonObject(JsonObject.fromIterable(fields)).noSpaces
    )

  /**
   * 本机 stand.json 顶层 `imagegen` 节 → 规范载荷（白名单字段重编码：provider 上
   * 任何额外字段/内联明文 key 都被剥离；keyRef 只是 secrets 目录里的密钥文件名）。
   * 三态：文件/节不存在或显式空 ⇒ `Absent`；解析失败/解码失败/校验不过 ⇒ `Unreadable`。
   */
  private def readLocalImagegenPayload(): LocalPanelState =
    val cfgFile = PathUtil.configJsonReadPath(dataRoot)
    if !os.isFile(cfgFile) then LocalPanelState.Absent
    else
      readJsonObject(cfgFile) match
        case Left(err) => LocalPanelState.Unreadable(err)
        case Right(root) =>
          root.hcursor.downField(PanelSectionImagegen).focus match
            case None => LocalPanelState.Absent
            case Some(section) if section.isNull => LocalPanelState.Absent
            case Some(section) if !section.isObject =>
              LocalPanelState.Unreadable("imagegen section is not an object")
            case Some(section) =>
              decodeImagegenPanelPayload(section) match
                case None => LocalPanelState.Unreadable("imagegen section failed to decode")
                case Some(cfg) =>
                  val canonical = encodeImagegenPanelPayload(cfg)
                  if !canonical.asObject.exists(_.nonEmpty) then LocalPanelState.Absent
                  else
                    ConfigService.validateImagegenSection(canonical) match
                      case Right(_) => LocalPanelState.Valid(canonical)
                      case Left(err) =>
                        LocalPanelState.Unreadable(s"imagegen section failed validation: $err")

  /**
   * 拉取侧物化：用**规范重编码**后的载荷覆盖本机配置并触发热更；返回该规范载荷
   * （用于记 `contentHash`，与收集侧同一份编码 ⇒ 无回声推送）。None = 载荷非法
   * （含明文 apiKey 字段 / 引用形态非法 / provider 类型无适配器），不落盘不记录。
   */
  private def materializeRemotePanel(section: String, payload: Json): Option[Json] =
    section match
      case PanelSectionSpeechStt =>
        decodeSttPanelPayload(payload).map { cfg =>
          AccountCloudSyncHooks.withSuppressed {
            writeLocalSttConfig(cfg)
            SpeechConfigReload.notifyStt(dataRoot)
          }
          encodeSttPanelPayload(cfg)
        }
      case PanelSectionSpeechTts =>
        decodeTtsPanelPayload(payload).map { cfg =>
          AccountCloudSyncHooks.withSuppressed {
            writeLocalTtsConfig(cfg)
            SpeechConfigReload.notifyTts(dataRoot)
          }
          encodeTtsPanelPayload(cfg)
        }
      case PanelSectionImagegen =>
        decodeImagegenPanelPayload(payload)
          .map(encodeImagegenPanelPayload)
          .filter(_.asObject.exists(_.nonEmpty))
          .filter { canonical =>
            ConfigService.validateImagegenSection(canonical) match
              case Right(_) => true
              case Left(err) =>
                logger.warnSync(s"[account-sync] remote imagegen section rejected: $err")
                false
          }
          .map { canonical =>
            AccountCloudSyncHooks.withSuppressed {
              upsertLocalImagegenSection(canonical)
            }
            canonical
          }
      case PanelSectionWebsearch =>
        decodeWebsearchPanelPayload(payload).flatMap { cfg =>
          val canonical = encodeWebsearchPanelPayload(cfg)
          AccountCloudSyncHooks.withSuppressed {
            if writeLocalWebsearchSection(websearchSectionJson(cfg)) then
              WebSearchConfigReload.notifyWebsearch(dataRoot)
              Some(canonical)
            else None
          }
        }
      case _ => None

  private def deleteLocalPanel(section: String): Unit =
    section match
      case PanelSectionSpeechStt =>
        val f = SttService.configPathFor(dataRoot)
        try if os.exists(f) then os.remove(f)
        catch
          case e: Throwable => logger.warnSync(s"[account-sync] stt-config remove failed: ${e.getClass.getSimpleName}")
        SpeechConfigReload.notifyStt(dataRoot)
      case PanelSectionSpeechTts =>
        val f = TtsService.configPathFor(dataRoot)
        try if os.exists(f) then os.remove(f)
        catch
          case e: Throwable => logger.warnSync(s"[account-sync] tts-config remove failed: ${e.getClass.getSimpleName}")
        SpeechConfigReload.notifyTts(dataRoot)
      case PanelSectionImagegen => removeLocalImagegenSection()
      case PanelSectionWebsearch =>
        removeLocalWebsearchSection()
        WebSearchConfigReload.notifyWebsearch(dataRoot)
      case _ => ()

  private def upsertLocalImagegenSection(canonical: Json): Unit =
    import cats.effect.unsafe.implicits.global
    ConfigService
      .writeLocked {
        IO.blocking {
          val writePath = PathUtil.configJsonWritePath(dataRoot)
          val readPath = PathUtil.configJsonReadPath(dataRoot)
          val rootObj =
            if os.isFile(readPath) then parser.parse(os.read(readPath)).getOrElse(Json.obj()) else Json.obj()
          AtomicJson.writeSyncRestricted(writePath, rootObj.mapObject(_.add(PanelSectionImagegen, canonical)).spaces2)
        }
      }
      .attempt
      .unsafeRunSync() match
      case Left(e) => logger.warnSync(s"[account-sync] imagegen section write failed: ${e.getClass.getSimpleName}")
      case Right(_) => nebflow.core.tools.ToolRegistry.syncImageGenTool()

  private def removeLocalImagegenSection(): Unit =
    import cats.effect.unsafe.implicits.global
    val readPath = PathUtil.configJsonReadPath(dataRoot)
    if os.isFile(readPath) then
      ConfigService
        .writeLocked {
          IO.blocking {
            val rootObj = parser.parse(os.read(readPath)).getOrElse(Json.obj())
            if rootObj.hcursor.downField(PanelSectionImagegen).focus.isDefined then
              AtomicJson.writeSyncRestricted(
                PathUtil.configJsonWritePath(dataRoot),
                rootObj.mapObject(_.remove(PanelSectionImagegen)).spaces2
              )
          }
        }
        .attempt
        .unsafeRunSync() match
        case Left(e) => logger.warnSync(s"[account-sync] imagegen section remove failed: ${e.getClass.getSimpleName}")
        case Right(_) => nebflow.core.tools.ToolRegistry.syncImageGenTool()

  // ── 联网工具配置（`panel:websearch`，stand.json 顶层 `search` 节）────────────

  /**
   * 本机 stand.json 顶层 `search` 节 → 同步模型。存量明文 key（`apiKey` /
   * `fetchApiKey` / `providers.<name>.apiKey`）在此**就地托管**：
   * `ConfigCredentialStore.persist` 铸成 `config-<uuid>` 并把本地节的 key 字段
   * 改写成引用指针（值只进 secrets/ 隐藏文件，随后由 secrets 族上行走密文载荷）。
   * 载荷只带 `apiKeyRef` / `fetchApiKeyRef` / `providers.<name>.apiKeyRef`；
   * `keyRef` / `fetchKeyRef` 本就是 secrets 名字指针，原样随载荷走。
   * 三态：文件/节不存在或显式空 ⇒ `Absent`；解析失败/校验不过/回写失败 ⇒ `Unreadable`。
   */
  private def readLocalWebsearchConfig(): LocalPanelState =
    val cfgFile = PathUtil.configJsonReadPath(dataRoot)
    if !os.isFile(cfgFile) then LocalPanelState.Absent
    else
      readJsonObject(cfgFile) match
        case Left(err) => LocalPanelState.Unreadable(err)
        case Right(root) =>
          root.hcursor.downField(WebsearchConfigSection).focus match
            case None => LocalPanelState.Absent
            case Some(section) if section.isNull => LocalPanelState.Absent
            case Some(section) if !section.isObject =>
              LocalPanelState.Unreadable("search section is not an object")
            case Some(section) => canonicalizeLocalWebsearch(section)

  private def canonicalizeLocalWebsearch(section: Json): LocalPanelState =
    val hc = section.hcursor

    def localKeyRef(label: String, raw: Option[String]): (Option[String], Boolean) =
      raw match
        case None => (None, false)
        case Some(v) if v.startsWith("secret:") =>
          if ConfigCredentialStore.isManagedReference(v) then (Some(v), false)
          else
            logger.warnSync(s"[account-sync] $label has an invalid managed reference shape — dropped")
            (None, false)
        case Some(v) =>
          val ref = AccountCloudSyncHooks.withSuppressed { ConfigCredentialStore.persist(dataRoot, v) }
          (Some(ref), true)

    def keyRaw(j: Json, field: String): Option[String] =
      j.hcursor.downField(field).as[String].toOption.map(_.trim).filter(_.nonEmpty)
    def str(field: String): Option[String] = keyRaw(section, field)
    def pointer(field: String, label: String): Option[String] =
      str(field).flatMap { v =>
        if v.startsWith("secret:") then
          if ConfigCredentialStore.isManagedReference(v) then Some(v)
          else
            logger.warnSync(s"[account-sync] $label has an invalid managed reference shape — dropped")
            None
        else Some(v)
      }

    val (apiKeyRef, m1) = localKeyRef("search.apiKey", keyRaw(section, "apiKey"))
    val (fetchApiKeyRef, m2) = localKeyRef("search.fetchApiKey", keyRaw(section, "fetchApiKey"))
    var mutated = m1 || m2

    val providersMap: Map[String, WebsearchProviderConfig] =
      hc.downField("providers").focus.flatMap(_.asObject) match
        case None => Map.empty
        case Some(provObj) =>
          provObj.toList.flatMap { case (name, pj) =>
            if !pj.isObject then None
            else
              val phc = pj.hcursor
              val tpe = phc.downField("type").as[String].toOption.map(_.trim).filter(_.nonEmpty).getOrElse("")
              val baseUrl = phc.downField("baseUrl").as[String].toOption.map(_.trim).filter(_.nonEmpty)
              val plan = phc.downField("plan").as[String].toOption.map(_.trim).filter(_.nonEmpty)
              val (pRef, pMut) =
                localKeyRef(s"search.providers.$name.apiKey", keyRaw(pj, "apiKey"))
              if pMut then mutated = true
              Some(name -> WebsearchProviderConfig(tpe, baseUrl, plan, pRef))
          }.toMap

    val cfg = WebsearchPanelConfig(
      enabled = hc.downField("enabled").as[Boolean].toOption,
      provider = str("provider"),
      engine = str("engine"),
      model = str("model"),
      baseUrl = str("baseUrl"),
      activeProvider = str("activeProvider"),
      keyRef = pointer("keyRef", "search.keyRef"),
      apiKeyRef = apiKeyRef,
      fetchProvider = str("fetchProvider"),
      fetchBaseUrl = str("fetchBaseUrl"),
      fetchKeyRef = pointer("fetchKeyRef", "search.fetchKeyRef"),
      fetchApiKeyRef = fetchApiKeyRef,
      plan = str("plan"),
      providers = providersMap
    )
    if cfg.isEmpty then LocalPanelState.Absent
    else
      validateWebsearchPanelConfig(cfg) match
        case Left(err) =>
          LocalPanelState.Unreadable(s"search section failed validation: $err")
        case Right(_) =>
          if mutated then
            // 本地节改写成托管引用指针（不回写会让下一轮再铸新 ref → 回声循环）。
            if writeLocalWebsearchSection(websearchSectionJson(cfg)) then
              LocalPanelState.Valid(encodeWebsearchPanelPayload(cfg))
            else LocalPanelState.Unreadable("search section rewrite failed")
          else LocalPanelState.Valid(encodeWebsearchPanelPayload(cfg))

  /** 写 stand.json 顶层 `search` 节（串行锁 + 0600 限权）；返回是否落盘成功。 */
  private def writeLocalWebsearchSection(section: Json): Boolean =
    import cats.effect.unsafe.implicits.global
    ConfigService
      .writeLocked {
        IO.blocking {
          val writePath = PathUtil.configJsonWritePath(dataRoot)
          val readPath = PathUtil.configJsonReadPath(dataRoot)
          val rootOpt =
            if os.isFile(readPath) then parser.parse(os.read(readPath)).toOption else Some(Json.obj())
          rootOpt match
            case None => throw new IllegalStateException("config unparseable")
            case Some(rootObj) =>
              AtomicJson.writeSyncRestricted(
                writePath,
                rootObj.mapObject(_.add(WebsearchConfigSection, section)).spaces2
              )
        }
      }
      .attempt
      .unsafeRunSync() match
      case Left(e) =>
        logger.warnSync(s"[account-sync] websearch section write failed: ${e.getClass.getSimpleName}")
        false
      case Right(_) => true

  /** 删 stand.json 顶层 `search` 节（墓碑）；返回是否落盘成功。 */
  private def removeLocalWebsearchSection(): Boolean =
    import cats.effect.unsafe.implicits.global
    val readPath = PathUtil.configJsonReadPath(dataRoot)
    if !os.isFile(readPath) then true
    else
      ConfigService
        .writeLocked {
          IO.blocking {
            parser.parse(os.read(readPath)) match
              case Left(_) => throw new IllegalStateException("config unparseable")
              case Right(rootObj) =>
                if rootObj.hcursor.downField(WebsearchConfigSection).focus.isDefined then
                  AtomicJson.writeSyncRestricted(
                    PathUtil.configJsonWritePath(dataRoot),
                    rootObj.mapObject(_.remove(WebsearchConfigSection)).spaces2
                  )
          }
        }
        .attempt
        .unsafeRunSync() match
        case Left(e) =>
          logger.warnSync(s"[account-sync] websearch section remove failed: ${e.getClass.getSimpleName}")
          false
        case Right(_) => true

  // ── 收藏：本机档读取 + 设备作用域判据 ─────────────────────────────────────

  private def readLocalFavorites(): Vector[Json] =
    CanvasFavoritesRoutes.readEntries(dataRoot)

  /**
   * 收藏条目作用域判据（纯词法、零 IO）：路径落在**本机专属根**之下 ⇒ `device`，其余 ⇒ `account`。
   *
   * 本机专属根 = 本机数据根（含项目 vault 与账号层）、机器层根、用户主目录、系统临时目录。
   * 依据：这四处路径的内容在另一台设备上不是「同一个文件」（目录布局按机器走，用户主目录
   * 甚至换了用户名/盘符），同步过去只会得到死链与误删风险 ⇒ 按设备作用域隔离、不串设备。
   * 其余绝对路径（仓库工作区、共享盘、UNC）跨设备指同一份内容 ⇒ account 作用域一起走。
   */
  private def favoriteScopeOf(path: String): String =
    if isUnderDeviceLocalRoot(path) then SecretsCatalog.ScopeDevice else SecretsCatalog.ScopeAccount

  private def isUnderDeviceLocalRoot(path: String): Boolean =
    val key = CanvasFavoritesRoutes.canonicalFavKey(path)
    val tempRoot = Option(System.getProperty("java.io.tmpdir")).map(_.trim).filter(_.nonEmpty)
    val roots =
      (Seq(dataRoot, PathUtil.machineRoot, os.home).map(_.toString) ++ tempRoot)
        .map(r => CanvasFavoritesRoutes.canonicalFavKey(r))
        .filter(_.nonEmpty)
        .distinct
    roots.exists { r =>
      val prefix = if r.endsWith("/") then r else r + "/"
      key == r || key.startsWith(prefix)
    }

  private def readLocalSecrets(localDevId: String, localDevName: String): List[SecretSyncPayload] =
    val secretsDir = dataRoot / "secrets"
    if !Files.isDirectory(secretsDir.toNIO) then Nil
    else
      val metaMap = SecretsCatalog.load(dataRoot)
      os.list(secretsDir)
        .filter(p => Files.isRegularFile(p.toNIO))
        .map(_.last)
        .filterNot(n =>
          n.startsWith(".") || SecretsStore.isArchiveBackup(n) || n.startsWith("social-") || n.startsWith("daemon-")
        )
        .sorted
        .toList
        .flatMap { name =>
          val p = (secretsDir / name).toNIO
          try
            val bytes = Files.readAllBytes(p)
            if bytes.length > SecretsStore.MaxValueBytes then None
            else
              val value = new String(bytes, StandardCharsets.UTF_8)
              val m = metaMap.get(name)
              val scope = m.map(x => SecretsCatalog.normalizeScope(x.scope)).getOrElse(SecretsCatalog.ScopeAccount)
              val devId =
                if scope == SecretsCatalog.ScopeDevice then m.flatMap(_.deviceId).orElse(Some(localDevId)) else None
              val devName =
                if scope == SecretsCatalog.ScopeDevice then m.flatMap(_.deviceName).orElse(Some(localDevName)) else None
              if scope == SecretsCatalog.ScopeDevice && devId.exists(_ != localDevId) then None
              else
                Some(
                  SecretSyncPayload(
                    name = name,
                    value = value,
                    isConfigCred = name.startsWith("config-"),
                    variableName = m.flatMap(_.variableName),
                    description = m.map(_.description).getOrElse(""),
                    tags = m.map(_.tags).getOrElse(Nil),
                    scope = scope,
                    deviceId = devId,
                    deviceName = devName
                  )
                )
          catch case _: Throwable => None
        }

  private def writeLocalSecret(sec: SecretSyncPayload): Unit =
    // 台账 #5492 删除/物化审计：本路径是引擎内唯一「一次序列内写全
    // secret 文件 + secrets-meta.json + secrets-catalog.md 三件」的静默写
    // （12-19 PC 13:26:09 三连写的唯一形状）——逐条留痕后，写入者身份当场可查。
    SecretsAudit.append(
      dataRoot,
      "write",
      sec.name,
      "account-sync",
      s"itemKey=${secretItemKey(sec.scope, sec.deviceId.getOrElse(""), sec.name)}"
    )
    val dir = (dataRoot / "secrets").toNIO
    Files.createDirectories(dir)
    CredentialFileAcl.restrictDirectory(dir)
    val tmp = dir.resolve("." + sec.name + ".sync.tmp")
    val target = dir.resolve(sec.name)
    try
      try Files.createFile(tmp, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))
      catch
        case _: UnsupportedOperationException =>
          Files.deleteIfExists(tmp)
          Files.createFile(tmp)
      Files.write(tmp, sec.value.getBytes(StandardCharsets.UTF_8), StandardOpenOption.WRITE)
      Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
      CredentialFileAcl.restrict(target)
    finally Files.deleteIfExists(tmp)

    val currentMeta = SecretsCatalog.load(dataRoot)
    val normalizedScope = SecretsCatalog.normalizeScope(sec.scope)
    val nextMetaEntry = SecretsCatalog.Meta(
      variableName = sec.variableName.filter(_.nonEmpty),
      description = sec.description,
      tags = SecretsCatalog.normalizeTags(sec.tags),
      scope = normalizedScope,
      deviceId = if normalizedScope == SecretsCatalog.ScopeDevice then sec.deviceId else None,
      deviceName = if normalizedScope == SecretsCatalog.ScopeDevice then sec.deviceName else None
    )
    if nextMetaEntry == SecretsCatalog.Meta(None, "") then
      if currentMeta.contains(sec.name) then SecretsCatalog.save(dataRoot, currentMeta - sec.name)
    else SecretsCatalog.save(dataRoot, currentMeta.updated(sec.name, nextMetaEntry))
    SecretsCatalog.refresh(dataRoot / "secrets", dataRoot)

  private def deleteLocalSecret(name: String): Unit =
    // 台账 #5492 删除审计：本路径是引擎内唯一静默删除路径（此前零日志，
    // 两台机密钥库被清空取证的最大障碍）——真实删除逐条留痕。
    SecretsAudit.append(dataRoot, "delete", name, "account-sync", "trigger=sync-tombstone")
    val target = (dataRoot / "secrets" / name).toNIO
    Files.deleteIfExists(target)
    val meta = SecretsCatalog.load(dataRoot)
    if meta.contains(name) then SecretsCatalog.save(dataRoot, meta - name)
    SecretsCatalog.refresh(dataRoot / "secrets", dataRoot)

end AccountCloudSyncService

object AccountCloudSyncService:

  private val logger = NebflowLogger.forName("stand.account-sync")

  val StateFileName: String = "account-cloud-sync.json"
  val FamilyLlmConfig: String = "llm_config"
  val FamilySecrets: String = "secrets"

  /** 收藏族（与 `CloudSyncCodec.AllowedFamilies` 和 `AccountSyncStore.Families` 同名，禁第二套拼写）。 */
  val FamilyFavorites: String = "favorites"

  /**
   * 设置面板配置族：STT / TTS / imagegen / 联网工具（websearch）设置节走
   * `panel:<section>`。
   *
   * 🔴 复用 `panel` 而不新造族名：neblink-server managed 同步白名单
   * （`ACCOUNT_SYNC_MANAGED_FAMILIES`：`llm.providers` / `llm_config` / `secrets`
   * / `favorites` / `panel`）对未知族整批 PUT 返回 400，且本地
   * `CloudSyncCodec.AllowedFamilies`（静默丢弃白名单外族）与
   * `AccountSyncStore.Families` 也收 `panel`；服务端按 `(family,itemKey)` 存
   * 密文、不解析载荷 ⇒ 设置节借 `panel` 族零服务端改动即可上线。
   */
  val FamilyPanel: String = "panel"

  /**
   * 面板配置收集的三态结果（#4979 审查 P1-1）：只有 `Absent` 参与墓碑检测；
   * `Unreadable`（读取/解析/校验失败）视同仍活跃，保持旧条目原样（禁推墓碑）。
   */
  private[gateway] enum LocalPanelState:
    case Absent
    case Valid(payload: Json)
    case Unreadable(reason: String)

  val PanelSectionSpeechStt: String = "speech.stt"
  val PanelSectionSpeechTts: String = "speech.tts"
  val PanelSectionImagegen: String = "imagegen"
  val PanelSectionWebsearch: String = "websearch"

  /** stand.json 里的联网工具配置节名（`search`），区别于 panel 节键 `websearch`。 */
  val WebsearchConfigSection: String = "search"

  private val PanelSections: Set[String] =
    Set(PanelSectionSpeechStt, PanelSectionSpeechTts, PanelSectionImagegen, PanelSectionWebsearch)

  def panelItemKey(section: String): String = s"panel:$section"

  def parsePanelItemKey(itemKey: String): Option[String] =
    if itemKey.startsWith("panel:") then
      val section = itemKey.drop("panel:".length)
      if PanelSections.contains(section) then Some(section) else None
    else None

  val DefaultDebounceMs: Long = 800L

  /** 失败重试梯（毫秒）：60s → 5min → 15min，之后稳在 15min（依据见构造参数注释）。 */
  val DefaultRetryDelaysMs: Vector[Long] = Vector(60_000L, 300_000L, 900_000L)
  val MaxHistory: Int = 8

  /** 单次同步允许产生的 secrets 墓碑上限（超过 ⇒ 整次同步拒绝并告警；事故修复 O2）。 */
  val MaxSecretsTombstonesPerSync: Int = 5

  /** 登录过期时界面横幅文本（事故修复 O6）。 */
  val LoginExpiredNoticeText: String = "账号同步已暂停：登录过期"

  /** 界面横幅码（WS 帧 `accountSyncNotice` 的 `code` 字段）。 */
  val NoticeCodeLoginExpired: String = "login-expired"
  val NoticeCodeRemoteSecretsDeletedBackedUp: String = "remote-secrets-deleted-backed-up"
  val NoticeCodeSecretsDeleteBatchRefused: String = "secrets-delete-batch-refused"

  /**
   * 登录过期判据（事故修复 O6）：服务端鉴权拒绝的报文形态——
   * `HTTP 401...` / `Invalid or expired token` / `Not logged in`。
   * 注意不能误伤业务 403（如 `Account sync not authorized for this device`）。
   */
  def isLoginExpiredError(err: String): Boolean =
    val l = Option(err).getOrElse("").toLowerCase(java.util.Locale.ROOT)
    l.startsWith("http 401") || l.contains("invalid or expired token") || l.contains("not logged in")

  /** [[AccountCloudSyncService.collectLocalDelta]] 的结果：待推条目 + 新状态 + 整次拒绝理由。 */
  final case class LocalDelta(
    items: List[CloudSyncPushItem],
    state: SyncState,
    refusal: Option[String] = None
  )

  final case class SyncHistoryEntry(
    updatedAt: Long,
    deviceId: String,
    idem: String,
    deleted: Boolean,
    winnerDeviceId: String
  )

  final case class LocalSyncEntry(
    family: String,
    itemKey: String,
    updatedAt: Long,
    deviceId: String,
    idem: String,
    deleted: Boolean,
    contentHash: String,
    history: Vector[SyncHistoryEntry] = Vector.empty,
    /** 仅 secrets 族有意义：`true` = 用户显式删除（唯一允许生成 secrets 墓碑的来源）。 */
    pendingDelete: Boolean = false
  ):

    def withHistory(row: SyncHistoryEntry): LocalSyncEntry =
      copy(history = (row +: history).take(MaxHistory))

  final case class SyncState(
    lastSyncAt: Option[Long] = None,
    lastEtag: Option[String] = None,
    lastCursor: Option[String] = None,
    lastError: Option[String] = None,
    entries: Map[String, LocalSyncEntry] = Map.empty,
    /** 账号同步暂停提示（登录过期）；成功同步即清。 */
    pausedNotice: Option[String] = None
  )

  final case class SyncStatus(
    enabled: Boolean,
    mode: String,
    connected: Boolean,
    deviceId: String,
    deviceName: String,
    lastSyncAt: Option[Long],
    lastError: Option[String],
    syncedLlmCount: Int,
    syncedSecretCount: Int,
    syncedFavoriteCount: Int = 0,
    syncedPanelCount: Int = 0,
    pausedNotice: Option[String] = None
  )

  final case class SecretSyncPayload(
    name: String,
    value: String,
    isConfigCred: Boolean,
    variableName: Option[String],
    description: String,
    tags: List[String],
    scope: String,
    deviceId: Option[String],
    deviceName: Option[String]
  )

  def secretItemKey(scope: String, deviceId: String, name: String): String =
    if SecretsCatalog.normalizeScope(scope) == SecretsCatalog.ScopeDevice then s"device:$deviceId:$name"
    else s"account:$name"

  def parseSecretItemKey(itemKey: String): Option[(String, Option[String], String)] =
    if itemKey.startsWith("account:") && itemKey.length > "account:".length then
      Some((SecretsCatalog.ScopeAccount, None, itemKey.drop("account:".length)))
    else if itemKey.startsWith("device:") then
      val rest = itemKey.drop("device:".length)
      val idx = rest.indexOf(':')
      if idx > 0 && idx < rest.length - 1 then
        Some((SecretsCatalog.ScopeDevice, Some(rest.take(idx)), rest.drop(idx + 1)))
      else None
    else None

  def llmItemKey(providerId: String): String = s"llm:provider:$providerId"

  def parseLlmItemKey(itemKey: String): Option[String] =
    if itemKey.startsWith("llm:provider:") && itemKey.length > "llm:provider:".length then
      Some(itemKey.drop("llm:provider:".length))
    else None

  // ── 收藏条目键与载荷（形态与密钥族同构：`account:` / `device:<id>:` 前缀） ─────
  //
  // 自然名 = 收藏的归一键（[[CanvasFavoritesRoutes.canonicalFavKey]]，与单机档的 path 归一同
  // 一份实现 ⇒ 两台设备把同一份文档算成同一个键，墓碑能按同一键寻址）。键里允许 `:`
  // （Windows 盘符路径必然含），所以反解只在 deviceId 后的第一个 `:` 处切分。

  private val FavAccountPrefix = "favorites:account:"
  private val FavDevicePrefix = "favorites:device:"

  def favoriteItemKey(scope: String, deviceId: String, favKey: String): String =
    if SecretsCatalog.normalizeScope(scope) == SecretsCatalog.ScopeDevice then s"$FavDevicePrefix$deviceId:$favKey"
    else s"$FavAccountPrefix$favKey"

  def parseFavoriteItemKey(itemKey: String): Option[(String, Option[String], String)] =
    if itemKey.startsWith(FavAccountPrefix) && itemKey.length > FavAccountPrefix.length then
      Some((SecretsCatalog.ScopeAccount, None, itemKey.drop(FavAccountPrefix.length)))
    else if itemKey.startsWith(FavDevicePrefix) then
      val rest = itemKey.drop(FavDevicePrefix.length)
      val idx = rest.indexOf(':')
      if idx > 0 && idx < rest.length - 1 then
        Some((SecretsCatalog.ScopeDevice, Some(rest.take(idx)), rest.drop(idx + 1)))
      else None
    else None

  /** 收藏 payload（收集与拉取两侧共用一份编码 ⇒ `contentHash` 两侧同值、不产生回声推送）。 */
  private def encodeFavoritePayload(
    scope: String,
    deviceIdOpt: Option[String],
    path: String,
    title: String,
    savedAt: Long
  ): Json =
    Json.obj(
      "path" -> path.asJson,
      "title" -> title.asJson,
      "savedAt" -> savedAt.asJson,
      "scope" -> scope.asJson,
      "deviceId" -> deviceIdOpt.fold(Json.Null)(_.asJson)
    )

  private def decodeFavoritePayload(j: Json): Option[(String, String, Long)] =
    val c = j.hcursor
    c.downField("path").as[String].toOption.map(_.trim).filter(_.nonEmpty).map { path =>
      val title =
        c.downField("title").as[String].toOption.map(_.trim).filter(_.nonEmpty).getOrElse {
          path.split("[\\\\/]").lastOption.filter(_.nonEmpty).getOrElse(path)
        }
      (path, title, c.downField("savedAt").as[Long].toOption.getOrElse(0L))
    }

  // ── 设置面板配置族载荷（STT / TTS / imagegen / websearch）──────────────────
  //
  // 收集与拉取两侧共用同一份编码 ⇒ `contentHash` 两侧同值、不产生回声推送。
  // 🔴 凭据红线：STT/TTS 载荷只带 `apiKeyRef`（托管引用指针，形态
  // `secret:config-<32hex>`），**绝不带 apiKey 明文**；解码侧见明文 `apiKey`
  // 字段或非法引用形态即整条判非法（fail-closed，不落盘也不记 hash）。
  // imagegen 只带 `keyRef`（secrets 目录里的密钥文件名），值走 secrets 族。
  // websearch 同理：`apiKey`/`fetchApiKey`/provider `apiKey` → `apiKeyRef`/
  // `fetchApiKeyRef`/provider `apiKeyRef`；`keyRef`/`fetchKeyRef` 是名字指针原样走。

  final case class SttPanelConfig(
    endpoint: Option[String],
    model: Option[String],
    enabled: Boolean,
    apiKeyRef: Option[String]
  )

  final case class TtsPanelConfig(
    endpoint: Option[String],
    model: Option[String],
    voices: Map[String, String],
    apiKeyRef: Option[String]
  )

  private def optTrimmedString(j: Json, field: String): Option[Option[String]] =
    j.hcursor.downField(field).focus match
      case None => Some(None)
      case Some(v) if v.isNull => Some(None)
      case Some(v) => v.asString.map(s => Some(s.trim).filter(_.nonEmpty))

  private def hasPlaintextApiKeyField(j: Json): Boolean = hasPlaintextKeyField(j, "apiKey")

  /**
   * 凭据槽位明文判定（fail-closed）：字段缺席/null/空串算无值；**任何其它形态**
   * （非空字符串、数字、对象……）都判为明文 key ⇒ 整条载荷拒收。
   */
  private def hasPlaintextKeyField(j: Json, field: String): Boolean =
    j.hcursor.downField(field).focus.exists { v =>
      if v.isNull then false
      else
        v.asString match
          case Some(s) => s.trim.nonEmpty
          case None => true
    }

  private def decodeManagedRef(j: Json, field: String = "apiKeyRef"): Option[Option[String]] =
    optTrimmedString(j, field) match
      case None => None
      case Some(None) => Some(None)
      case Some(Some(ref)) =>
        if ConfigCredentialStore.isManagedReference(ref) then Some(Some(ref)) else None

  /** 指针字段：`secret:<32hex>` 必须是合法托管引用；其余非空串按 secrets 名字指针放行。 */
  private def decodePointerRef(j: Json, field: String): Option[Option[String]] =
    optTrimmedString(j, field) match
      case None => None
      case Some(None) => Some(None)
      case Some(Some(ref)) =>
        if ref.startsWith("secret:") then
          if ConfigCredentialStore.isManagedReference(ref) then Some(Some(ref)) else None
        else Some(Some(ref))

  private def optBoolField(j: Json, field: String): Option[Option[Boolean]] =
    j.hcursor.downField(field).focus match
      case None => Some(None)
      case Some(v) if v.isNull => Some(None)
      case Some(v) => v.asBoolean.map(Some(_))

  def encodeSttPanelPayload(cfg: SttPanelConfig): Json =
    Json.fromJsonObject(
      JsonObject.fromIterable(
        List(
          cfg.endpoint.map("endpoint" -> _.asJson),
          cfg.model.map("model" -> _.asJson),
          Some("enabled" -> cfg.enabled.asJson),
          cfg.apiKeyRef.map("apiKeyRef" -> _.asJson)
        ).flatten
      )
    )

  def decodeSttPanelPayload(j: Json): Option[SttPanelConfig] =
    if !j.isObject || hasPlaintextApiKeyField(j) then None
    else
      for
        endpoint <- optTrimmedString(j, "endpoint")
        model <- optTrimmedString(j, "model")
        enabled <- j.hcursor.downField("enabled").focus match
          case None => Some(true)
          case Some(v) if v.isNull => Some(true)
          case Some(v) => v.asBoolean
        apiKeyRef <- decodeManagedRef(j)
      yield SttPanelConfig(endpoint, model, enabled, apiKeyRef)

  def encodeTtsPanelPayload(cfg: TtsPanelConfig): Json =
    val voiceFields =
      if cfg.voices.isEmpty then None
      else
        Some(
          "voices" -> Json.fromJsonObject(
            JsonObject.fromIterable(cfg.voices.toList.sortBy(_._1).map((k, v) => k -> v.asJson))
          )
        )
    Json.fromJsonObject(
      JsonObject.fromIterable(
        List(
          cfg.endpoint.map("endpoint" -> _.asJson),
          cfg.model.map("model" -> _.asJson),
          voiceFields,
          cfg.apiKeyRef.map("apiKeyRef" -> _.asJson)
        ).flatten
      )
    )

  def decodeTtsPanelPayload(j: Json): Option[TtsPanelConfig] =
    if !j.isObject || hasPlaintextApiKeyField(j) then None
    else
      for
        endpoint <- optTrimmedString(j, "endpoint")
        model <- optTrimmedString(j, "model")
        voices <- j.hcursor.downField("voices").focus match
          case None => Some(Map.empty[String, String])
          case Some(v) if v.isNull => Some(Map.empty[String, String])
          case Some(v) =>
            v.asObject.flatMap { o =>
              val entries = o.toList.map { case (k, vv) => vv.asString.map(s => k -> s.trim).filter(_._2.nonEmpty) }
              if entries.forall(_.isDefined) then Some(entries.flatten.toMap) else None
            }
        apiKeyRef <- decodeManagedRef(j)
      yield TtsPanelConfig(endpoint, model, voices, apiKeyRef)

  // ── 联网工具配置（`panel:websearch`）────────────────────────────────────
  //
  // 载荷字段 = stand.json 顶层 `search` 节的白名单投影（key 槽位改名为引用指针）：
  //   apiKey → apiKeyRef、fetchApiKey → fetchApiKeyRef、provider.apiKey → provider.apiKeyRef
  // 值一律走 secrets 族（托管 `secret:config-<32hex>` 指针）；解码侧见明文 key 槽位
  // （apiKey/fetchApiKey/provider apiKey）或非法引用形态即整条判非法（fail-closed，不落盘
  // 也不记 hash）。`keyRef`/`fetchKeyRef` 是 secrets 名字指针（或同为 `secret:` 指针）。

  final case class WebsearchProviderConfig(
    `type`: String = "",
    baseUrl: Option[String] = None,
    plan: Option[String] = None,
    apiKeyRef: Option[String] = None
  )

  final case class WebsearchPanelConfig(
    enabled: Option[Boolean] = None,
    provider: Option[String] = None,
    engine: Option[String] = None,
    model: Option[String] = None,
    baseUrl: Option[String] = None,
    activeProvider: Option[String] = None,
    keyRef: Option[String] = None,
    apiKeyRef: Option[String] = None,
    fetchProvider: Option[String] = None,
    fetchBaseUrl: Option[String] = None,
    fetchKeyRef: Option[String] = None,
    fetchApiKeyRef: Option[String] = None,
    plan: Option[String] = None,
    providers: Map[String, WebsearchProviderConfig] = Map.empty
  ):

    def isEmpty: Boolean =
      enabled.isEmpty && provider.isEmpty && engine.isEmpty && model.isEmpty && baseUrl.isEmpty &&
        activeProvider.isEmpty && keyRef.isEmpty && apiKeyRef.isEmpty && fetchProvider.isEmpty &&
        fetchBaseUrl.isEmpty && fetchKeyRef.isEmpty && fetchApiKeyRef.isEmpty && plan.isEmpty &&
        providers.isEmpty

  private def websearchProviderObject(
    p: WebsearchProviderConfig,
    keyField: String
  ): Json =
    Json.fromJsonObject(
      JsonObject.fromIterable(
        List(
          if p.`type`.nonEmpty then Some("type" -> p.`type`.asJson) else None,
          p.baseUrl.map("baseUrl" -> _.asJson),
          p.plan.map("plan" -> _.asJson),
          p.apiKeyRef.map(keyField -> _.asJson)
        ).flatten
      )
    )

  private def websearchEncode(cfg: WebsearchPanelConfig, keyField: String): Json =
    val providerFields =
      if cfg.providers.isEmpty then None
      else
        Some(
          "providers" -> Json.fromJsonObject(
            JsonObject.fromIterable(
              cfg.providers.toList.sortBy(_._1).map { case (name, p) =>
                name -> websearchProviderObject(p, keyField)
              }
            )
          )
        )
    Json.fromJsonObject(
      JsonObject.fromIterable(
        List(
          cfg.enabled.map("enabled" -> _.asJson),
          cfg.provider.map("provider" -> _.asJson),
          cfg.engine.map("engine" -> _.asJson),
          cfg.model.map("model" -> _.asJson),
          cfg.baseUrl.map("baseUrl" -> _.asJson),
          cfg.activeProvider.map("activeProvider" -> _.asJson),
          cfg.keyRef.map("keyRef" -> _.asJson),
          cfg.apiKeyRef.map((if keyField == "apiKey" then "apiKey" else "apiKeyRef") -> _.asJson),
          cfg.fetchProvider.map("fetchProvider" -> _.asJson),
          cfg.fetchBaseUrl.map("fetchBaseUrl" -> _.asJson),
          cfg.fetchKeyRef.map("fetchKeyRef" -> _.asJson),
          cfg.fetchApiKeyRef.map((if keyField == "apiKey" then "fetchApiKey" else "fetchApiKeyRef") -> _.asJson),
          cfg.plan.map("plan" -> _.asJson),
          providerFields
        ).flatten
      )
    )

  /** 联网工具配置载荷规范编码（白名单字段；key 槽位只带引用指针）。 */
  def encodeWebsearchPanelPayload(cfg: WebsearchPanelConfig): Json =
    websearchEncode(cfg, "apiKeyRef")

  /** 联网工具配置载荷 → stand.json 顶层 `search` 节（运行时字段名：apiKey/fetchApiKey/provider.apiKey）。 */
  def websearchSectionJson(cfg: WebsearchPanelConfig): Json =
    websearchEncode(cfg, "apiKey")

  def validateWebsearchPanelConfig(cfg: WebsearchPanelConfig): Either[String, Unit] =
    ConfigService.validateSearchSection(websearchSectionJson(cfg))

  private def decodeWebsearchProvider(pj: Json): Option[WebsearchProviderConfig] =
    if !pj.isObject || hasPlaintextKeyField(pj, "apiKey") then None
    else
      val tpe = pj.hcursor.downField("type").as[String].toOption.map(_.trim).filter(_.nonEmpty).getOrElse("")
      for
        baseUrl <- optTrimmedString(pj, "baseUrl")
        plan <- optTrimmedString(pj, "plan")
        apiKeyRef <- decodeManagedRef(pj, "apiKeyRef")
      yield WebsearchProviderConfig(tpe, baseUrl, plan, apiKeyRef)

  private def decodeWebsearchProviders(j: Json): Option[Map[String, WebsearchProviderConfig]] =
    j.hcursor.downField("providers").focus match
      case None => Some(Map.empty)
      case Some(v) if v.isNull => Some(Map.empty)
      case Some(v) =>
        v.asObject.flatMap { obj =>
          var ok = true
          val out = Map.newBuilder[String, WebsearchProviderConfig]
          obj.toList.foreach { case (name, pj) =>
            if ok && !pj.isNull then
              decodeWebsearchProvider(pj) match
                case Some(cfg) => out += name -> cfg
                case None => ok = false
          }
          if ok then Some(out.result()) else None
        }

  def decodeWebsearchPanelPayload(j: Json): Option[WebsearchPanelConfig] =
    if !j.isObject || hasPlaintextKeyField(j, "apiKey") || hasPlaintextKeyField(j, "fetchApiKey") then None
    else
      val decoded =
        for
          enabled <- optBoolField(j, "enabled")
          provider <- optTrimmedString(j, "provider")
          engine <- optTrimmedString(j, "engine")
          model <- optTrimmedString(j, "model")
          baseUrl <- optTrimmedString(j, "baseUrl")
          activeProvider <- optTrimmedString(j, "activeProvider")
          keyRef <- decodePointerRef(j, "keyRef")
          apiKeyRef <- decodeManagedRef(j, "apiKeyRef")
          fetchProvider <- optTrimmedString(j, "fetchProvider")
          fetchBaseUrl <- optTrimmedString(j, "fetchBaseUrl")
          fetchKeyRef <- decodePointerRef(j, "fetchKeyRef")
          fetchApiKeyRef <- decodeManagedRef(j, "fetchApiKeyRef")
          plan <- optTrimmedString(j, "plan")
          providers <- decodeWebsearchProviders(j)
        yield WebsearchPanelConfig(
          enabled = enabled,
          provider = provider,
          engine = engine,
          model = model,
          baseUrl = baseUrl,
          activeProvider = activeProvider,
          keyRef = keyRef,
          apiKeyRef = apiKeyRef,
          fetchProvider = fetchProvider,
          fetchBaseUrl = fetchBaseUrl,
          fetchKeyRef = fetchKeyRef,
          fetchApiKeyRef = fetchApiKeyRef,
          plan = plan,
          providers = providers
        )
      decoded.filterNot(_.isEmpty).flatMap { cfg =>
        validateWebsearchPanelConfig(cfg) match
          case Right(_) => Some(cfg)
          case Left(err) =>
            logger.warnSync(s"[account-sync] remote websearch panel rejected: $err")
            None
      }

  /** imagegen 载荷解码（未知字段由 circe 解码忽略，重编码时按白名单字段重建）。 */
  def decodeImagegenPanelPayload(j: Json): Option[ImageGenConfig] =
    if !j.isObject then None else j.as[ImageGenConfig].toOption

  /** imagegen 载荷规范编码：白名单字段（enabled/defaultProvider/providers 及各 provider 已知字段）。 */
  def encodeImagegenPanelPayload(cfg: ImageGenConfig): Json =
    val providerFields = cfg.providers.filter(_.nonEmpty).map { providers =>
      "providers" -> Json.fromJsonObject(
        JsonObject.fromIterable(
          providers.toList.sortBy(_._1).map { case (name, pc) =>
            name -> Json.fromJsonObject(
              JsonObject.fromIterable(
                List(
                  Some("type" -> pc.`type`.asJson),
                  Some("model" -> pc.model.asJson),
                  pc.baseUrl.map("baseUrl" -> _.asJson),
                  pc.keyRef.map("keyRef" -> _.asJson),
                  pc.timeoutMs.map("timeoutMs" -> _.asJson),
                  pc.responseFormat.map("responseFormat" -> _.asJson)
                ).flatten
              )
            )
          }
        )
      )
    }
    Json.fromJsonObject(
      JsonObject.fromIterable(
        List(
          cfg.enabled.map("enabled" -> _.asJson),
          cfg.defaultProvider.map(_.trim).filter(_.nonEmpty).map("defaultProvider" -> _.asJson),
          providerFields
        ).flatten
      )
    )

  /** 作用域准入（密钥与收藏共用）：account 面一律准入，device 面只准入本机。 */
  def scopeAllowed(scope: String, targetDevIdOpt: Option[String], localDevId: String): Boolean =
    SecretsCatalog.normalizeScope(scope) == SecretsCatalog.ScopeAccount || targetDevIdOpt.contains(localDevId)

  /** 墓碑归属：只有本机作用域内的条目才允许由本机发删除（不许删别人的 device 面条目）。 */
  def ownedByThisDevice(family: String, itemKey: String, localDevId: String): Boolean =
    def localScope(parsed: Option[(String, Option[String], String)]): Boolean =
      parsed.exists { case (scope, devOpt, _) => scopeAllowed(scope, devOpt, localDevId) }
    family match
      case FamilyLlmConfig => true
      case FamilySecrets => localScope(parseSecretItemKey(itemKey))
      case FamilyFavorites => localScope(parseFavoriteItemKey(itemKey))
      case FamilyPanel => parsePanelItemKey(itemKey).isDefined
      case _ => false

  def compareRank(
    aUpdatedAt: Long,
    aDeviceId: String,
    aIdem: String,
    bUpdatedAt: Long,
    bDeviceId: String,
    bIdem: String
  ): Int =
    val c1 = java.lang.Long.compare(aUpdatedAt, bUpdatedAt)
    if c1 != 0 then c1
    else
      val c2 = aDeviceId.compareTo(bDeviceId)
      if c2 != 0 then c2
      else aIdem.compareTo(bIdem)

  private def sha256Hex(s: String): String =
    val digest = MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8))
    digest.map("%02x".format(_)).mkString

  private def encodeSecretPayload(s: SecretSyncPayload): Json =
    Json.obj(
      "name" -> s.name.asJson,
      "value" -> s.value.asJson,
      "isConfigCred" -> s.isConfigCred.asJson,
      "variableName" -> s.variableName.asJson,
      "description" -> s.description.asJson,
      "tags" -> s.tags.asJson,
      "scope" -> s.scope.asJson,
      "deviceId" -> s.deviceId.asJson,
      "deviceName" -> s.deviceName.asJson
    )

  private def decodeSecretPayload(j: Json): Option[SecretSyncPayload] =
    val c = j.hcursor
    for
      name <- c.downField("name").as[String].toOption.filter(_.nonEmpty)
      value <- c.downField("value").as[String].toOption
    yield SecretSyncPayload(
      name = name,
      value = value,
      isConfigCred = c.downField("isConfigCred").as[Boolean].toOption.getOrElse(name.startsWith("config-")),
      variableName = c.downField("variableName").as[String].toOption.filter(_.nonEmpty),
      description = c.downField("description").as[String].toOption.getOrElse(""),
      tags = c.downField("tags").as[List[String]].toOption.getOrElse(Nil),
      scope =
        SecretsCatalog.normalizeScope(c.downField("scope").as[String].toOption.getOrElse(SecretsCatalog.ScopeAccount)),
      deviceId = c.downField("deviceId").as[String].toOption.map(_.trim).filter(_.nonEmpty),
      deviceName = c.downField("deviceName").as[String].toOption.map(_.trim).filter(_.nonEmpty)
    )

  private def encodeState(st: SyncState): String =
    val entriesJson = Json.fromFields(
      st.entries.toList.sortBy(_._1).map { case (k, e) =>
        k -> Json.obj(
          "family" -> e.family.asJson,
          "itemKey" -> e.itemKey.asJson,
          "updatedAt" -> e.updatedAt.asJson,
          "deviceId" -> e.deviceId.asJson,
          "idem" -> e.idem.asJson,
          "deleted" -> e.deleted.asJson,
          "contentHash" -> e.contentHash.asJson,
          "pendingDelete" -> e.pendingDelete.asJson,
          "history" -> Json.arr(
            e.history.map { h =>
              Json.obj(
                "updatedAt" -> h.updatedAt.asJson,
                "deviceId" -> h.deviceId.asJson,
                "idem" -> h.idem.asJson,
                "deleted" -> h.deleted.asJson,
                "winnerDeviceId" -> h.winnerDeviceId.asJson
              )
            }*
          )
        )
      }
    )
    Json
      .obj(
        "lastSyncAt" -> st.lastSyncAt.asJson,
        "lastEtag" -> st.lastEtag.asJson,
        "lastCursor" -> st.lastCursor.asJson,
        "lastError" -> st.lastError.asJson,
        "pausedNotice" -> st.pausedNotice.asJson,
        "entries" -> entriesJson
      )
      .spaces2

  private def decodeState(text: String): Option[SyncState] =
    parser.parse(text).toOption.map { j =>
      val c = j.hcursor
      val entries = c.downField("entries").as[Map[String, Json]].getOrElse(Map.empty).flatMap { case (k, v) =>
        val ec = v.hcursor
        for
          fam <- ec.downField("family").as[String].toOption
          ik <- ec.downField("itemKey").as[String].toOption
        yield
          val hist = ec.downField("history").as[Vector[Json]].getOrElse(Vector.empty).flatMap { hj =>
            val hc = hj.hcursor
            for
              u <- hc.downField("updatedAt").as[Long].toOption
              d <- hc.downField("deviceId").as[String].toOption
            yield SyncHistoryEntry(
              updatedAt = u,
              deviceId = d,
              idem = hc.downField("idem").as[String].toOption.getOrElse(""),
              deleted = hc.downField("deleted").as[Boolean].toOption.getOrElse(false),
              winnerDeviceId = hc.downField("winnerDeviceId").as[String].toOption.getOrElse("")
            )
          }
          k -> LocalSyncEntry(
            family = fam,
            itemKey = ik,
            updatedAt = ec.downField("updatedAt").as[Long].toOption.getOrElse(0L),
            deviceId = ec.downField("deviceId").as[String].toOption.getOrElse(""),
            idem = ec.downField("idem").as[String].toOption.getOrElse(""),
            deleted = ec.downField("deleted").as[Boolean].toOption.getOrElse(false),
            contentHash = ec.downField("contentHash").as[String].toOption.getOrElse(""),
            history = hist,
            pendingDelete = ec.downField("pendingDelete").as[Boolean].toOption.getOrElse(false)
          )
      }
      SyncState(
        lastSyncAt = c.downField("lastSyncAt").as[Long].toOption,
        lastEtag = c.downField("lastEtag").as[String].toOption.filter(_.nonEmpty),
        lastCursor = c.downField("lastCursor").as[String].toOption.filter(_.nonEmpty),
        lastError = c.downField("lastError").as[String].toOption.filter(_.nonEmpty),
        entries = entries,
        pausedNotice = c.downField("pausedNotice").as[String].toOption.filter(_.nonEmpty)
      )
    }

end AccountCloudSyncService

/**
 * 进程级服务注册表：按 `dataRoot` 持有唯一的 `AccountCloudSyncService` 实例，
 * 并连接登录态钩子与本地写钩子（免主密码全自动静默同步）。
 */
private[gateway] object AccountCloudSyncRegistry:

  private val instances = new ConcurrentHashMap[String, AccountCloudSyncService]()
  private val transportRef = new AtomicReference[() => Option[CloudSyncTransport]](() => None)
  private val noticeSinkRef = new AtomicReference[Json => Unit](_ => ())
  @volatile private var hooksRegistered = false

  def configureTransport(provider: () => Option[CloudSyncTransport]): Unit =
    transportRef.set(provider)
    ensureHooksRegistered()

  /** 界面横幅出口（WS 广播；由路由层在装配时注入）。 */
  def configureNoticeSink(sink: Json => Unit): Unit =
    noticeSinkRef.set(sink)

  def ensureHooksRegistered(): Unit =
    if !hooksRegistered then
      hooksRegistered = true
      AccountCloudSyncHooks.register(
        onSecretChange = (root, _) => Option(instances.get(root.toString)).foreach(_.triggerBackgroundPush()),
        onConfigChange = root => Option(instances.get(root.toString)).foreach(_.triggerBackgroundPush()),
        // 收藏（`/api/canvas-favorites` 的 mutate / PUT 写成功后）走同一条防抖推送腿。
        onFavoritesChange = root => Option(instances.get(root.toString)).foreach(_.triggerBackgroundPush()),
        // 用户显式删除密钥（SecretsStore.delete）⇒ 记 pendingDelete（唯一 secrets 墓碑来源）。
        onSecretExplicitDelete =
          (root, name) => Option(instances.get(root.toString)).foreach(_.markExplicitSecretDeleted(name))
      )
      AccountCloudSyncHooks.registerSessionCallbacks(
        onReady = () => instances.values().forEach(_.triggerLoginSync()),
        onCleared = () => instances.values().forEach(_.cancelPendingPush())
      )

  def forRoot(
    root: os.Path,
    transportOverride: Option[() => Option[CloudSyncTransport]] = None
  ): AccountCloudSyncService =
    ensureHooksRegistered()
    transportOverride.foreach(transportRef.set)
    instances.computeIfAbsent(
      root.toString,
      _ =>
        val devIdProvider: () => String =
          () => DeviceIdentity.readDeviceIdOnly.getOrElse(DeviceIdentity.selfDeviceNameOrHost)
        new AccountCloudSyncService(
          dataRoot = root,
          transportProvider = () => transportRef.get()(),
          localDeviceIdProvider = devIdProvider,
          localDeviceNameProvider = () => DeviceIdentity.selfDeviceNameOrHost,
          noticeSink = json => noticeSinkRef.get()(json),
          isolationRefusalProvider = () => AccountSyncIsolationGuard.currentRefusal(devIdProvider())
        )
    )

end AccountCloudSyncRegistry
