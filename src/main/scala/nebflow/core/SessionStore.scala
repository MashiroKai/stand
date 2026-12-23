package nebflow.core

import cats.effect.std.Semaphore
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.parser.decode
import io.circe.syntax.*
import io.circe.{Decoder, Encoder, Json, parser}
import nebflow.actor.{AgentCommand, MainBotIdentity}
import nebflow.core.flow.TurnStateStore
import nebflow.core.history.{HistorySegments, UiSidecar}
import nebflow.core.{AtomicJson, SessionStorePort}
import nebflow.db.format.SessionEnvelope
import nebflow.db.{DbHandle, DbHost, Quarantine, ReadResult}
import nebflow.shared.{*, given}

import java.util.UUID

import scala.concurrent.duration.*
import scala.util.{Failure, Success, Try}

// 严格DAG第④步裁定(2026-09-26):export shim 随迁即删,SessionMeta 统一改指 nebflow.shared

// ===== Per-session bridge binding config =====
// Generic: each platform stores its config as a Json object.
// e.g. bridges = { "telegram": { "chatId": -123 } }

case class Folder(
  id: String,
  name: String,
  parentId: Option[String] = None,
  agentName: String = "",
  projectRoot: Option[String] = None,
  createdAt: Long,
  updatedAt: Long
)

object Folder:

  given Encoder[Folder] = Encoder.instance { f =>
    val base = Json.obj(
      "id" -> f.id.asJson,
      "name" -> f.name.asJson,
      "createdAt" -> f.createdAt.asJson,
      "updatedAt" -> f.updatedAt.asJson
    )
    val withParent = f.parentId.fold(base)(p => base.deepMerge(Json.obj("parentId" -> p.asJson)))
    val withAgent =
      if f.agentName.nonEmpty then withParent.deepMerge(Json.obj("agentName" -> f.agentName.asJson)) else withParent
    f.projectRoot.fold(withAgent)(pr => withAgent.deepMerge(Json.obj("projectRoot" -> pr.asJson)))
  }

  given Decoder[Folder] = Decoder.instance { c =>
    for
      id <- c.downField("id").as[String]
      name <- c.downField("name").as[String]
      parentId <- c.downField("parentId").as[Option[String]]
      agentName <- c.downField("agentName").as[Option[String]]
      projectRoot <- c.downField("projectRoot").as[Option[String]]
      createdAt <- c.downField("createdAt").as[Long]
      updatedAt <- c.downField("updatedAt").as[Long]
    yield Folder(id, name, parentId, agentName.getOrElse(""), projectRoot, createdAt, updatedAt)
  }
end Folder

object SessionStore:

  final case class HistoryReadUnconfirmedException(sessionId: String, reason: String)
      extends RuntimeException(s"History read unconfirmed for $sessionId: $reason")

  /**
   * **时间戳容差**（ms）：LLM 侧历史行与回放面同一条消息的时间戳实测可差
   * 1~5ms（两侧各自取时/序列化），`mid` 里带 ts ⇒ 逐字节相等只覆盖「两侧同源」的
   * 情形。此容差只用于 `mid` 的**降级段**（角色 + 正文指纹相同、ts 最接近者），
   * 不用于指纹本身：指纹仍必须逐字节相等。见 [[SessionStore.locateUiMessageIndexByMid]]。
   */
  val MidTsToleranceMs: Long = 2000L

  /** #5140: soft-deleted conversations are purged after 7 days by default. */
  val DefaultDeletedTtlDays: Int = 7
  val MillisPerDay: Long = 86_400_000L
  val DeleteTtlSystemProperty: String = "nebflow.session.deleteTtlDays"

  /** TTL in days for soft-deleted conversations (override via `nebflow.session.deleteTtlDays`). */
  def deletedTtlDays: Int =
    Option(System.getProperty(DeleteTtlSystemProperty))
      .flatMap(_.trim.toIntOption)
      .filter(_ >= 1)
      .getOrElse(DefaultDeletedTtlDays)

  /** TTL in ms for soft-deleted conversations. */
  def deletedTtlMs: Long = deletedTtlDays.toLong * MillisPerDay

  /**
   * Max chars of a tool's `content` field to persist in `.ui.json` (the frontend
   * rendering history). Aligned with `Defaults.DefaultMaxResultSizeChars`. Tool
   * content with a card marker (`___*_HTML___` / `___*_JSON___`) is NEVER
   * truncated — the frontend needs the full JSON payload to render the card.
   *
   * The LLM-facing copy has its own independent truncation via `ToolResultGuard`,
   * which persists the full output to `~/.nebflow/tool-results/`; this only
   * affects the UI replay history.
   */
  private val MaxStoredToolContentChars: Int = nebflow.shared.Defaults.DefaultMaxResultSizeChars

  /**
   * `fileChanges.diffText` (and sibling heavy diff fields) cap for `.ui.json`
   * storage (2026-12-18 recovered-session-open-perf): user rows were written
   * verbatim and single rows reached 5.8 MB (hundreds of files per diff), which
   * bloated the two active bot sessions to 358 MB / 682 MB. Per-field cap is
   * aligned with the tool-content cap; if the whole `fileChanges` object is
   * still over the total cap after per-field truncation it is projected to the
   * lightweight summary (heavy fields stripped, same shape the WS projection
   * already sends — the on-demand full diff viewer degrades for that one row).
   */
  private val MaxStoredFileChangeDiffChars: Int = nebflow.shared.Defaults.DefaultMaxResultSizeChars
  private val MaxStoredFileChangesChars: Int = 200_000

  /**
   * `.ui.json` files larger than this on startup are shrunk in-place (background
   * migration). Picked well above `MaxStoredToolContentChars` so a single large
   * tool output triggers a shrink but normal sessions don't.
   */
  private val ShrinkThresholdBytes: Long = 512L * 1024L

  /**
   * Boot-protect kill-switch for the [[shrinkOversizedUiFiles]] migration
   * (2026-10-25 night, remote repair at the author's direction; Nebula).
   * On this install the fiber's full-file `loadUiMessages` parse over ~300
   * oversized `.ui.json` (sessions/ ≈ 6.5GB) raced boot and OOM'd EVERY
   * startup 7/7 (17-26s in, ~900MB/s burst).
   *
   * 2026-12-16 OOM 批：shrink 已改为流式有界（[[JsonArrayStream]] 逐元素
   * 解析 + 只保留最新 `MaxStoredUiMessages` 条 + 流式写临时档原子替换，峰值
   * 只与最大单条消息有关），默认 `true` 的 OOM 前提消除；杀开关继续保留，
   * `-Dnebflow.session.shrink.enabled=false` 可随时关停迁移。Same
   * system-prop kill-switch precedent as `Defaults.DelegateRevivalEnabled`.
   */
  private def ShrinkMigrationEnabled: Boolean =
    sys.props.getOrElse("nebflow.session.shrink.enabled", "true").toBoolean

  /**
   * Cap on the number of UiMessages retained per session in `.ui.json`. Once a
   * session exceeds this, the oldest messages are dropped on append (only the
   * newest `MaxStoredUiMessages` are kept). This bounds file size — and therefore
   * the cold-read decode cost on session switch — without affecting the LLM
   * (whose full history lives in `<id>.json`).
   *
   * 🔴 检索全覆盖批 2026-11-07（作者报障「搜索为什么不是搜全部的内容」）：这个
   * 上限是「搜不全」的**第二个**机制——检索面（FTS 索引与旧全扫 history API）
   * 的唯一数据源就是 `.ui.json`，被裁掉的最早那批消息从盘上回放面消失，于是
   * 搜索与跳转都查不到（实测本机 30 个主会话已顶到 800）。默认 800 → 1600，
   * 并且开 sys-prop 逃生门 `-Dnebflow.session.maxStoredUiMessages=N`
   * （禁改代码即可调档；下限 200 防止误配把回放面削到不可用）。
   * 说明：本批之前已经裁掉的老消息不可恢复；压缩前的 LLM 侧老段由
   * [[nebflow.core.search.chat.ChatSearchAdapter]] 从 `compaction/<ts>-before.json`
   * 补检索（压缩前归档段）。
   *
   * Picked so the median session (~90 messages) is never trimmed, while the
   * largest sessions (~1600 messages) shrink ~2x, cutting their ~100ms cold
   * decode roughly in half. Users who scroll past the retained window see the
   * existing "history end" indicator.
   */
  private val MaxStoredUiMessages: Int =
    sys.props
      .get("nebflow.session.maxStoredUiMessages")
      .flatMap(v => scala.util.Try(v.trim.toInt).toOption)
      .map(n => math.max(200, n))
      .getOrElse(1600)

  /**
   * `sessions/_index.json` 滚动备份代数（会话索引耐久批 2026-12-13，作者令 5-4）：
   * 第 1 代 = 最近一次**可解析**落盘前的主档快照，最高代 = 最旧。
   *
   * 为什么需要：2026-12 本机 `_index.json` 被写坏为空字节并隔离，`loadFromIndex`
   * 退回 `Json.obj()` ⇒ `recoverOrphans` 拿不到名字 ⇒ 478 个会话批量变
   * `"Recovered Session"`。孤儿恢复腿只能重建**磁盘上还有转写文件的**会话，且
   * 名字/文件夹/归档全靠猜；备份是「整档族」唯一能原样救回的来源。
   *
   * 落盘顺序（[[SessionStore.saveIndexDurable]]）：先按代轮换（把当前**能解析**的
   * 主档推为第 1 代），再用 durable 写替换主档 —— 任何时刻主档坏掉，前 3 次成功
   * 落盘的内容仍在。
   */
  private val IndexBackupGenerations: Int = 3

  /**
   * 索引合并写窗口（ms）。高频元数据写点（未读标记，见 [[SessionStore.setSessionUnread]]）
   * 只标脏，窗口内合并成一次落盘；durability 点（切会话 / 保存消息 / 关机）调
   * [[SessionStore.flushPendingIndex]] 立即落盘。
   *
   * 为什么不在每次 markUnread 都 fsync：索引实测约 240KB，逐条未读重写 + fsync
   * 在慢盘上把「收到一条后台消息」放大成明显卡顿（作者令 5-4）。
   */
  private val IndexFlushDelayMs: Long = 2000L

  /**
   * 定位比对归一化（聊天检索统一批0，2026-12-11）：去掉一切非字母/非数字字符并
   * 小写。与前端 `chatSearch.js#stripForMatch`（`/[^\p{L}\p{N}]/gu` + `toLowerCase`）
   * **逐字同口径**——两侧必须是同一条规则，否则「前端能定位的行」与「后端能定位的
   * 行」会分成两套判据。
   *
   * 用途单一：[[SessionStore.locateUiMessageIndex]] 的 textPrefix 比对。索引 snippet
   * 是压平空白后的产物（`RecallEngine.trim`），原样 `contains` 在多行正文上恒假。
   */
  private[core] def normalizeForMatch(s: String): String =
    if s == null || s.isEmpty then ""
    else s.replaceAll("[^\\p{L}\\p{N}]", "").toLowerCase(java.util.Locale.ROOT)

  /**
   * OOM 根因修复（2026-12-16，作者 15:37 裁定）：sessions 目录扫描与历史预览都
   * 必须有界并发。2026-12-16 06:36/06:58 两次 4GB 堆溢出同源：会话列表/历史预览
   * 风暴下数百个线程同时 `os.list(sessionsDir)`（每调用物化 45,087 个项目录约
   * 20MB 浅堆），并发自我放大直到 OOM。
   *
   * 目录扫描并发上限（进程内全局，跨全部 `SessionStore` 调用方）：
   * `-Dnebflow.session.dirScanConcurrency=N` 可热调档（默认 4）。
   * 历史预览冷加载并发上限：`-Dnebflow.session.previewConcurrency=N`（默认 4），
   * 与按会话 single-flight 合并共同保证在飞预览 IO 不随请求数线性膨胀。
   */
  private def concurrencyProp(name: String, default: Int): Int =
    sys.props
      .get(name)
      .flatMap(v => scala.util.Try(v.trim.toInt).toOption)
      .filter(_ >= 1)
      .getOrElse(default)

  val SessionsDirScanConcurrency: Int =
    concurrencyProp("nebflow.session.dirScanConcurrency", 4)

  val PreviewLoadConcurrency: Int =
    concurrencyProp("nebflow.session.previewConcurrency", 4)

  /**
   * Bounded last-preview cache entries (id → (revision key, preview)).
   * #5161: each entry is a tiny snippet + key (hundreds of bytes), while real
   * session lists carry ~900 bot/temp sessions. A 512 cap thrashed on every
   * session-list refresh (first entries evicted before the scan wrapped →
   * constant recompute + preview count drift). 4096 fits a full list with
   * headroom and stays under ~2MB heap.
   */
  val PreviewCacheMaxEntries: Int = 4096

  /** UI messages fetched per backward page while locating the session preview. */
  private val PreviewPageSize: Int = 50

  /** Global-ordinal history page with archive metadata (裁定 ⑥ / #5317 B2). */
  final case class HistoryPageResult(
    messages: List[UiMessage],
    total: Int,
    offset: Int,
    hasMore: Boolean,
    archivedCount: Int,
    lostBefore: Option[Int],
    lostBeforeUnknown: Boolean,
    windowBaseOrdinal: Int,
    archiveDegraded: Boolean
  )

  /** Metadata carried by the REST global-range reader. */
  final case class HistoryMeta(
    total: Int,
    archivedCount: Int,
    lostBefore: Option[Int],
    lostBeforeUnknown: Boolean,
    windowBaseOrdinal: Int,
    archiveDegraded: Boolean
  )

end SessionStore

// Phase 5 解耦:混入 core 窄端口(实现原地不搬;四个成员签名与既有定义逐字一致,
// core 的 ScheduledTaskActor / ToolContext 面向端口编程)。
class SessionStore(
  sessionsDir: os.Path,
  tasksDir: os.Path,
  uiCacheMaxEntries: Int = Defaults.UiCacheMaxEntries,
  uiCacheMaxBytes: Long = Defaults.UiCacheMaxBytes,
  /**
   * db 接线第一阶（C8/D-11）：影子面注入缝（测试/隔离实例显式传句柄；缺省按
   *  生产默认根判别自开——临时根测试构造 ⇒ 永不开生产根）。
   */
  dbOverride: Option[DbHandle] = None
) extends SessionStorePort:

  /**
   * 与 ExecutionCommitStore 挂载根同型 canonical 化（macOS /var → /private/var），
   * 否则 resultRef 与期望路径的字符串对账跨形态落空。
   */
  def executionAuthorityRoot: java.nio.file.Path =
    val p = sessionsDir.toNIO.toAbsolutePath.normalize()
    if java.nio.file.Files.exists(p, java.nio.file.LinkOption.NOFOLLOW_LINKS) then p.toRealPath() else p

  @volatile private var executionAuthority: Option[ExecutionCommitPort] = None
  @volatile private var executionAuthorityRetired = false

  private[nebflow] def installExecutionAuthority(port: ExecutionCommitPort): Unit =
    executionAuthority = Some(port)
    executionAuthorityRetired = false

  private[nebflow] def releaseExecutionAuthority(port: ExecutionCommitPort): Unit =
    if executionAuthority.contains(port) then
      executionAuthority = None
      executionAuthorityRetired = true

  private[nebflow] def installedExecutionAuthority: Option[ExecutionCommitPort] = executionAuthority

  private def withLegacyWrite[A](sessionId: String)(effect: IO[A]): IO[A] =
    executionAuthority match
      case Some(port) => port.withUnprotectedSession(sessionId)(effect)
      case None if executionAuthorityRetired =>
        IO.raiseError(new IllegalStateException("execution-authority-unavailable"))
      case None =>
        IO.blocking {
          require(
            sessionId.nonEmpty && sessionId != "." && sessionId != ".." &&
              !sessionId.contains('/') && !sessionId.contains('\\'),
            "Invalid session id"
          )
          val root = sessionsDir.toNIO
          val session = root.resolve(sessionId)
          val marker = session.resolve("executions")
          def attributes(path: java.nio.file.Path) =
            try
              Some(
                java.nio.file.Files.readAttributes(
                  path,
                  classOf[java.nio.file.attribute.BasicFileAttributes],
                  java.nio.file.LinkOption.NOFOLLOW_LINKS
                )
              )
            catch case _: java.nio.file.NoSuchFileException => None
          val rootAttrs = attributes(root)
          val sessionAttrs = attributes(session)
          if rootAttrs.exists(a => !a.isDirectory || a.isSymbolicLink) ||
            sessionAttrs.exists(a => !a.isDirectory || a.isSymbolicLink) || attributes(marker).nonEmpty
          then throw new IllegalStateException("protected-or-unknown-execution")
        } *> effect

  private val logger = nebflow.shared.NebflowLogger.forName("stand.session")

  // ── db 接线第一阶（C4 九静默面收编 / D-5；C8 UI 面影子双读 / D-11）───────────
  //
  // 三态读（[[nebflow.db.ReadResult]]：Absent / Corrupt / Present）收编「坏==无」
  // 折叠形：Corrupt ⇒ ① Quarantine 就地隔离（.corrupt-<ts> 全字节保留）+ ② WARN
  // （不再静默）+ ③ 按三标签处置：
  //   - 取证面②（消息史/ui 史）：隔离后 UI 面先走 db 影子恢复读，无影子按缺席；
  //   - 派生面③（_index.json 整档族）：隔离后按空索引起步——孤儿恢复腿
  //     （recoverOrphans）从盘重建，索引本就是可重建派生件；
  //   - 旧隔离形 `.corrupted.<ts>`（loadSessionMessages）收编为同一 helper（R31
  //     三先例归一，本仓第 1 处）。
  /** 默认生产 sessions 根（GatewayMain:509 装配值——构造期求值，换根后不复用）。 */
  private val isProductionRoot: Boolean =
    sessionsDir == nebflow.shared.PathUtil.dataRoot / "sessions"

  /** db 句柄（C8 影子面用）：注入 > 默认根自开（best-effort）> None。 */
  private val dbHandle: Option[DbHandle] =
    dbOverride.orElse(
      if isProductionRoot then DbHost.openBestEffort(nebflow.shared.PathUtil.dataRoot.toNIO) else None
    )

  /** 坏档处置单点：隔离（.corrupt-<ts>）+ WARN；返回隔离副本路径（缺=未能动）。 */
  private def quarantineEvidence(f: os.Path, face: String, why: String): Option[os.Path] =
    try
      Quarantine
        .quarantine(f.toNIO, System.currentTimeMillis())
        .map { p =>
          logger.warnSync(
            s"db-wiring(D-5): $face corrupted ($why) — quarantined to ${p.getFileName}, bytes preserved (坏≠无，处置见各面标签)"
          )
          if f.last.endsWith(".ui.json") then rememberQuarantinedUiId(f.last.stripSuffix(".ui.json"))
          os.Path(p)
        }
    catch
      case e: Throwable =>
        logger.warnSync(
          s"db-wiring(D-5): $face corrupted ($why) AND quarantine FAILED (${e.getMessage}) — file left in place, treated as absent"
        )
        None

  /** 整档 JSON 三态读：坏 ⇒ 隔离+WARN ⇒ 调用方缺省值（派生面③起步形）。 */
  private def readJsonDocThreeState(f: os.Path, face: String, default: => Json = Json.obj()): Json =
    if !os.exists(f) then default
    else
      Try(parser.parse(os.read(f))) match
        case Success(Right(j)) => j
        case Success(Left(err)) =>
          quarantineEvidence(f, face, s"parse: ${err.getMessage}")
          default
        case Failure(e) =>
          quarantineEvidence(f, face, s"read: ${e.getMessage}")
          default

  /** JSONL 消息列表三态读：坏 ⇒ 隔离+WARN ⇒ Nil（取证面②起步形——字节已保全）。 */
  private def readMessagesDocThreeState[A](f: os.Path, face: String)(using Decoder[A]): List[A] =
    if !os.exists(f) then Nil
    else
      Try(os.read(f)) match
        case Success(raw) =>
          decode[List[A]](raw) match
            case Right(xs) => xs
            case Left(err) =>
              quarantineEvidence(f, face, s"decode: ${err.getMessage}")
              Nil
        case Failure(e) =>
          // 不可读（权限/IO）同样坏≠无：隔离动作可能也失败——helper 内已 WARN。
          quarantineEvidence(f, face, s"read: ${e.getMessage}")
          Nil

  /** 旧档 ui.json 的 db 影子恢复读（C8）：区分已恢复 / 影子坏或读失败 / 无影子。 */
  private def uiShadowStrict(sessionId: String): IO[Either[Throwable, Option[List[UiMessage]]]] =
    dbHandle match
      case Some(h) =>
        h.readSession(sessionId, SessionEnvelope.StreamUi)
          .map {
            case ReadResult.Present(sr) =>
              val frames = sr.records.flatMap(_.payload.as[UiMessage].toOption)
              val collapsed = frames.foldLeft(List.empty[UiMessage]) { (acc, m) =>
                if acc.lastOption.contains(m) then acc else acc :+ m
              }
              val windowed = trimUiMessages(collapsed)
              if frames.nonEmpty then
                logger.warnSync(
                  s"db-wiring(D-11): ui history for $sessionId recovered from db shadow " +
                    s"(${windowed.size} frame(s) retained of ${collapsed.size}, ${frames.size - collapsed.size} re-append artifact(s) folded)"
                )
              Right(Some(windowed))
            case ReadResult.Corrupt(kind, ev) =>
              logger.warnSync(
                s"db-wiring(D-5): db ui shadow itself corrupt ($kind @ ${ev.getFileName}) — proceeding without shadow"
              )
              Left(
                SessionStore
                  .HistoryReadUnconfirmedException(sessionId, s"corrupt ui.json and corrupt db shadow ($kind)")
              )
            case ReadResult.Absent() => Right(None)
          }
          .handleErrorWith(e =>
            logger.warn(s"db-wiring: ui shadow read failed for $sessionId: ${e.getMessage}").as(Left(e))
          )
      case None => IO.pure(Right(None))

  /** UI 帧写穿（C8）：把裁剪前入队的增量帧追加进影子流（真正 append-only）；best-effort。 */
  private def shadowUiAppend(sessionId: String): IO[Unit] =
    dbHandle match
      case Some(h) =>
        pendingUiShadow
          .modify(m => (m - sessionId, m.getOrElse(sessionId, Nil)))
          .flatMap { fresh =>
            if fresh.isEmpty then IO.unit
            else
              fresh
                .traverse_(m => h.appendMessage(sessionId, SessionEnvelope.StreamUi, m.asJson))
                .void
                .handleErrorWith(e =>
                  logger.warn(s"db-wiring(C8): ui shadow append failed for $sessionId: ${e.getMessage}")
                )
          }
      case None => IO.unit

  /** 待写穿影子的增量帧队列（sessionId → 裁剪前新追加的 UiMessage 列表）。 */
  private val pendingUiShadow: Ref[IO, Map[String, List[UiMessage]]] = Ref.unsafe(Map.empty)

  // (activeId, metas sorted by updatedAt desc, folders)
  private val indexRef: Ref[IO, (String, List[SessionMeta], List[Folder])] =
    Ref.unsafe[IO, (String, List[SessionMeta], List[Folder])]("", Nil, Nil)

  // Only active session's messages in memory
  private val activeMessagesRef: Ref[IO, List[Message]] =
    Ref.unsafe[IO, List[Message]](Nil)

  // UI message cache: sessionId -> messages. Avoids re-reading .ui.json on every getHistory.
  // Invalidated on save/append/delete and populated on first load.
  //
  // BOUNDED (chain-uicache-lru, 2026-09-25): this used to be an unbounded Map
  // with zero runtime eviction — every session ever viewed stayed resident
  // (~10-15MB each) and long uptimes OOM'd. Now it is a bounded LRU cache with
  // a dual gate (`uiCacheMaxEntries` count / `uiCacheMaxBytes` estimated
  // bytes); eviction runs inside the SAME atomic modify as each insert — there
  // is no separate sweep pass competing with the migration/write paths.
  //
  // The dirty set lives in the SAME Ref as the entries so the eviction pin is
  // atomic: an insert stores the entry and marks it dirty in one modify, and
  // eviction candidates are filtered by that flag inside the same pure step —
  // a session whose cache diverged from disk (the flush writes FROM the cache)
  // can never slip through the gap between two separate ref updates and get
  // silently evicted before its debounced flush lands. The flag clears in the
  // same modify that captures the value for the disk write.
  private val uiCacheState: Ref[IO, UiCacheState] =
    Ref.unsafe[IO, UiCacheState](UiCacheState(0L, Map.empty, Set.empty, Map.empty))

  /** Sessions whose last archive attempt failed (window kept untrimmed; response flag). */
  private val archiveDegradedRef: Ref[IO, Set[String]] = Ref.unsafe[IO, Set[String]](Set.empty)
  private def markArchiveDegraded(id: String): IO[Unit] = archiveDegradedRef.update(_ + id)
  private def clearArchiveDegraded(id: String): IO[Unit] = archiveDegradedRef.update(_ - id)
  private def isArchiveDegraded(id: String): IO[Boolean] = archiveDegradedRef.get.map(_.contains(id))

  // Per-session singleflight for cold .ui.json reads so concurrent getHistory
  // requests for the same uncached session share one disk read + JSON decode.
  private val inFlightUiLoads: Ref[IO, Map[String, cats.effect.Deferred[IO, Either[Throwable, List[UiMessage]]]]] =
    Ref.unsafe[IO, Map[String, cats.effect.Deferred[IO, Either[Throwable, List[UiMessage]]]]](Map.empty)

  // Per-session single-flight for asynchronous `.ui.idx` healing (invalid/missing sidecar
  // recovered through the tail-scan path). Values are completion signals for tests.
  private val sidecarHeals: Ref[IO, Map[String, cats.effect.Deferred[IO, Unit]]] =
    Ref.unsafe[IO, Map[String, cats.effect.Deferred[IO, Unit]]](Map.empty)

  // ── OOM 根因修复（2026-12-16）：目录扫描/预览有界并发 + 隔离索引 + 预览缓存 ──

  /** 观测/测试：sessions 目录流式扫描实际执行次数。 */
  private val sessionsDirScanCount = new java.util.concurrent.atomic.AtomicLong(0L)
  private[core] def sessionsDirScanCountForTest: Long = sessionsDirScanCount.get()

  /** 观测/测试：lastUiPreview 实际冷加载（getHistoryPage）次数。 */
  private val uiPreviewComputeCount = new java.util.concurrent.atomic.AtomicLong(0L)
  private[core] def uiPreviewComputeCountForTest: Long = uiPreviewComputeCount.get()

  /** 测试缝：预览冷加载前调用（行为对齐 `beforeDirtyMessageWrite` 先例）。 */
  private[core] var beforePreviewCompute: String => IO[Unit] = _ => IO.unit

  private val dirScanGateRef: Ref[IO, Option[Semaphore[IO]]] = Ref.unsafe(None)
  private val previewLoadGateRef: Ref[IO, Option[Semaphore[IO]]] = Ref.unsafe(None)

  private def gateOf(
    ref: Ref[IO, Option[Semaphore[IO]]],
    permits: Int
  ): IO[Semaphore[IO]] =
    ref.get.flatMap {
      case Some(gate) => IO.pure(gate)
      case None =>
        Semaphore[IO](permits).flatMap(fresh =>
          ref.modify {
            case Some(existing) => (Some(existing), existing)
            case None => (Some(fresh), fresh)
          }
        )
    }

  private def dirScanGate: IO[Semaphore[IO]] = gateOf(dirScanGateRef, SessionStore.SessionsDirScanConcurrency)
  private def previewLoadGate: IO[Semaphore[IO]] = gateOf(previewLoadGateRef, SessionStore.PreviewLoadConcurrency)

  // Quarantined `.ui.json` evidence index: built lazily ONCE by streaming the
  // sessions directory, then updated O(1) on each successful quarantine.
  // `hasQuarantinedUiFile` previously ran `os.list(sessionsDir)` per call
  // (full 45k-entry directory materialization); 50+ missing-ui bot/temp
  // sessions per session-list refresh turned that into the OOM storm.
  private val quarantineLock = new AnyRef
  @volatile private var quarantinedUiIdsCache: Set[String] = null

  /** `.ui.json` disk identity (mtimeMs, size) + in-memory cache revision. */
  private type UiPreviewKey = (Long, Long, Long)

  private case class UiPreviewCache(
    tick: Long,
    entries: Map[String, (UiPreviewKey, Option[(String, Long)], Long)]
  ):

    def get(id: String, key: UiPreviewKey): Option[Option[(String, Long)]] =
      entries.get(id).collect { case (k, value, _) if k == key => value }

    def put(id: String, key: UiPreviewKey, value: Option[(String, Long)], maxEntries: Int): UiPreviewCache =
      val nextTick = tick + 1
      val updated = entries.updated(id, (key, value, nextTick))
      val trimmed =
        if updated.size <= maxEntries then updated
        else updated - updated.minBy(_._2._3)._1
      UiPreviewCache(nextTick, trimmed)

  private val uiPreviewCache: Ref[IO, UiPreviewCache] =
    Ref.unsafe[IO, UiPreviewCache](UiPreviewCache(0L, Map.empty))

  private val inFlightUiPreviews: Ref[
    IO,
    Map[String, (UiPreviewKey, cats.effect.Deferred[IO, Either[Throwable, Option[(String, Long)]]], AnyRef)]
  ] =
    Ref.unsafe[IO, Map[
      String,
      (UiPreviewKey, cats.effect.Deferred[IO, Either[Throwable, Option[(String, Long)]]], AnyRef)
    ]](
      Map.empty
    )

  /**
   * One cached session's UI messages.
   *
   * @param bytes bounded in-memory residency estimate (see
   *   `estimateUiCacheBytes` — deterministic, no serialization at put time)
   * @param tick logical-clock reading; higher = more recently used
   */
  private case class UiCacheEntry(msgs: List[UiMessage], vec: Vector[UiMessage], bytes: Long, tick: Long)

  /** Observability payload of one cache put — feeds the eviction log line. */
  private case class UiCacheEviction(
    evictedIds: List[String],
    entryGate: Boolean,
    byteGate: Boolean,
    remainingEntries: Int,
    remainingBytes: Long
  ):

    def gateLabel: String = (entryGate, byteGate) match
      case (true, true) => "entries+bytes"
      case (true, false) => "entries"
      case (false, true) => "bytes"
      case (false, false) => "none"

  private case class UiCacheState(
    tick: Long, // logical clock, bumped on every touch/put
    entries: Map[String, UiCacheEntry],
    dirty: Set[String], // sessions whose cache diverged from disk (pinned against eviction)
    revisions: Map[String, Long] = Map.empty, // monotonic per-session revision for downstream WS page cache
    trimVersions: Map[String, Long] =
      Map.empty, // bumped on structural mutation (recall / replacement); head-trim stays cursor-compatible
    unconfirmedCorruptUi: Set[String] = Set.empty // sessions whose .ui.json was quarantined without shadow recovery
  ):
    def size: Int = entries.size
    def totalBytes: Long = entries.values.foldLeft(0L)(_ + _.bytes)
    def get(id: String): Option[List[UiMessage]] = entries.get(id).map(_.msgs)
    def getVec(id: String): Option[Vector[UiMessage]] = entries.get(id).map(_.vec)
    def revisionOf(id: String): Long = revisions.getOrElse(id, 0L)
    def trimVersionOf(id: String): Long = trimVersions.getOrElse(id, 0L)

    def bumpTrimVersion(id: String): UiCacheState =
      copy(trimVersions = trimVersions.updated(id, trimVersions.getOrElse(id, 0L) + 1L))
    def markUnconfirmedCorrupt(id: String): UiCacheState = copy(unconfirmedCorruptUi = unconfirmedCorruptUi + id)
    def clearUnconfirmedCorrupt(id: String): UiCacheState = copy(unconfirmedCorruptUi = unconfirmedCorruptUi - id)
    def isUnconfirmedCorrupt(id: String): Boolean = unconfirmedCorruptUi.contains(id)

    private def bumpRev(revs: Map[String, Long], id: String): Map[String, Long] =
      revs.updated(id, revs.getOrElse(id, 0L) + 1L)

    /** Read-hit touch: bump the id's tick (LRU reorder). Missing id = no-op. */
    def touch(id: String): UiCacheState =
      entries.get(id).fold(this)(e => copy(tick = tick + 1, entries = entries.updated(id, e.copy(tick = tick + 1))))

    def markDirty(id: String): UiCacheState = copy(dirty = dirty + id)
    def clearDirty(id: String): UiCacheState = copy(dirty = dirty - id)

    def ensureRevision(id: String): UiCacheState =
      if revisions.getOrElse(id, 0L) > 0L then this
      else copy(revisions = revisions.updated(id, 1L))

    /**
     * Remove the entry only. Boot-migration parity: the dirty flag survives,
     * exactly as the old two-ref form left `dirtyUiSessions` untouched. A
     * missing id is a no-op, and the LRU order simply heals around the gap.
     */
    def removeEntry(id: String): UiCacheState =
      copy(entries = entries - id, revisions = bumpRev(revisions, id))

    /**
     * Remove entry AND dirty flag (deleteUiMessages — now one atomic step
     * instead of two separate ref updates). Missing id = no-op.
     */
    def removeAll(id: String): UiCacheState =
      copy(entries = entries - id, dirty = dirty - id, revisions = bumpRev(revisions, id))

    /**
     * Insert + evict to within both gates, in ONE pure step (the caller runs
     * it inside a single Ref.modify, so eviction is atomic with the insert).
     *
     * Pinned, never evictable here: the just-put id and every dirty session
     * (its cache is the flush's write source — evicting it would silently
     * drop the pending append). Candidates = clean, non-just-put entries,
     * oldest tick first; eviction stops when both gates are satisfied or no
     * candidate remains, so a single entry larger than the whole byte budget
     * (possible: card tool content is never truncated) stays resident — total
     * is then bounded by `maxBytes + one entry`.
     */
    def put(
      id: String,
      msgs: List[UiMessage],
      isDirty: Boolean,
      maxEntries: Int,
      maxBytes: Long
    ): (UiCacheState, UiCacheEviction) =
      val nextTick = tick + 1
      val entry = UiCacheEntry(msgs, msgs.toVector, estimateUiCacheBytes(msgs), nextTick)
      val afterPut = copy(
        tick = nextTick,
        entries = entries.updated(id, entry),
        dirty = if isDirty then dirty + id else dirty,
        revisions = bumpRev(revisions, id)
      )
      val entryGate = afterPut.size > maxEntries
      val byteGate = afterPut.totalBytes > maxBytes
      if !entryGate && !byteGate then (afterPut, UiCacheEviction(Nil, false, false, afterPut.size, afterPut.totalBytes))
      else
        val candidates = afterPut.entries.iterator
          .collect { case (eid, e) if eid != id && !afterPut.dirty(eid) => eid -> e }
          .toList
          .sortBy(_._2.tick)
        var st = afterPut
        var bytes = afterPut.totalBytes
        var count = afterPut.size
        val evicted = List.newBuilder[String]
        val it = candidates.iterator
        while (count > maxEntries || bytes > maxBytes) && it.hasNext do
          val (eid, e) = it.next()
          evicted += eid
          st = st.copy(entries = st.entries - eid, revisions = bumpRev(st.revisions, eid))
          count -= 1
          bytes -= e.bytes
        val res = st
        (res, UiCacheEviction(evicted.result(), entryGate, byteGate, res.size, res.totalBytes))
      end if
    end put
  end UiCacheState

  /**
   * Bounded estimate of one cached entry's in-memory residency, charged
   * against `uiCacheMaxBytes`. Deliberately NOT the serialized JSON length:
   * the gate protects JVM heap, and this estimate is an UPPER bound on the
   * char data actually resident (UTF-16 = 2 bytes per char, surrogate pairs
   * included) while staying cheap — no string materialization at put time,
   * which runs on every streaming append. Systematic slack is bounded and
   * small: fixed 96B per message + 64B header ≈ 5MB at full occupancy
   * (32 entries × 800 messages, the per-entry `MaxStoredUiMessages` cap),
   * ~2% of the 256MB budget. Json-typed fields (attachments / items) are
   * charged a flat 512B per element — cheap and comfortably above the median
   * card payload.
   */
  private def estimateUiCacheBytes(msgs: List[UiMessage]): Long =
    64L + msgs.foldLeft(0L) { (acc, m) =>
      acc + 96L + (m match
        case u: UiMessage.User => 2L * u.text.length + 512L * u.attachments.size
        case a: UiMessage.Ai => 2L * (a.text.length + a.thinking.fold(0)(_.length))
        case t: UiMessage.Tool => 2L * (t.label.length + t.summary.length + t.content.length + t.input.length)
        case g: UiMessage.Agent => 2L * (g.agentId.length + g.text.length)
        case k: UiMessage.AskUser => 512L * k.items.size
        case q: UiMessage.Ask => 2L * (q.question.length + q.answer.length)
        case p: UiMessage.AskPermission => 2L * (p.toolName.length + p.summary.length + p.input.length)
        case s: UiMessage.System => 2L * s.content.length
        case c: UiMessage.McpCard => 2L * (c.card.noSpaces.length + c.resultSummary.fold(0)(_.length)))
    }
  private val flushDelayMs: Long = 500L

  // Debounced LLM message write tracking. Same pattern as the UI flush's dirty
  // set, but for saveMessagesForSession — coalesces rapid tool-complete persists into a
  // single disk write per session per 2-second window.
  private val dirtyMsgSessions: Ref[IO, Set[String]] =
    Ref.unsafe[IO, Set[String]](Set.empty)

  private val pendingMsgs: Ref[IO, Map[String, List[Message]]] =
    Ref.unsafe[IO, Map[String, List[Message]]](Map.empty)
  private val msgFlushDelayMs: Long = 2000L
  private val messageWriteGateRef: Ref[IO, Option[Semaphore[IO]]] = Ref.unsafe(None)

  private def messageWriteGate: IO[Semaphore[IO]] =
    messageWriteGateRef.get.flatMap {
      case Some(gate) => IO.pure(gate)
      case None =>
        Semaphore[IO](1).flatMap(fresh =>
          messageWriteGateRef.modify {
            case Some(existing) => (Some(existing), existing)
            case None => (Some(fresh), fresh)
          }
        )
    }

  // Test-only scheduling seam, invoked while the message-write gate is held.
  private[core] var beforeDirtyMessageWrite: String => IO[Unit] = _ => IO.unit

  private val msgFlushFiber: Ref[IO, Option[cats.effect.kernel.Fiber[IO, Throwable, Unit]]] =
    Ref.unsafe[IO, Option[cats.effect.kernel.Fiber[IO, Throwable, Unit]]](None)

  /** Optional hook — called with sessionId after any session data change. */
  private var sessionChangedHook: Option[String => IO[Unit]] = None

  /** Register a callback invoked after session data changes (messages saved, session created/deleted). */
  def setSessionChangedHook(hook: String => IO[Unit]): Unit =
    sessionChangedHook = Some(hook)

  private def notifySessionChanged(sessionId: String): IO[Unit] =
    sessionChangedHook match
      case Some(hook) => hook(sessionId).handleErrorWith(_ => IO.unit)
      case None => IO.unit

  private val indexFile = sessionsDir / "_index.json"

  /** 第 `gen` 代索引备份（1 = 最近一次可解析落盘前的主档；见 [[SessionStore.IndexBackupGenerations]]）。 */
  private def indexBackupFile(gen: Int): os.Path = sessionsDir / s"_index.json.bak.$gen"

  /** 备份档，按新→旧排列（恢复腿的尝试顺序）。 */
  private def indexBackupFilesNewestFirst: List[os.Path] =
    (1 to SessionStore.IndexBackupGenerations).map(indexBackupFile).toList

  /**
   * 把主档推为第 1 代备份并整体下移。**只有当前主档确实能解析时才轮换** ——
   * 崩坏的主档绝不能顶掉还好的备份（作者令 5-4「绝不把刚解析失败的那份当作备份
   * 来源」）。轮换失败（权限/占用）不阻断主档写入：备份是加固面，不是写前置。
   */
  private def rotateIndexBackups(): Unit =
    try
      val currentOk =
        os.exists(indexFile) && (scala.util.Try(os.read(indexFile)) match
          case scala.util.Success(raw) => parser.parse(raw).isRight
          case scala.util.Failure(_) => false)
      if currentOk then
        for gen <- (SessionStore.IndexBackupGenerations - 1) to 1 by -1 do
          val from = indexBackupFile(gen)
          if os.exists(from) then os.copy.over(from, indexBackupFile(gen + 1), replaceExisting = true)
        os.copy.over(indexFile, indexBackupFile(1), replaceExisting = true)
    catch case e: Throwable => logger.warnSync(s"index backup rotation failed (non-fatal): ${e.getMessage}")

  /** 备份档是否「可用」：能解析且带 `sessions` 数组（截断但可解析的档不算数）。 */
  private def usableIndexBackup(f: os.Path): Option[Json] =
    scala.util.Try(os.read(f)) match
      case scala.util.Success(raw) =>
        parser.parse(raw) match
          case Right(j) if j.hcursor.downField("sessions").as[List[SessionMeta]].isRight => Some(j)
          case _ => None
      case scala.util.Failure(_) => None

  /**
   * 主档不可用时从滚动备份恢复（新→旧），并把救回的档写回主档位（durable，**不再
   * 轮换**——轮换会把这份救回档推成第 1 代、把更旧的代挤掉，无必要）。
   * 全军覆没 ⇒ `None`，调用方退回空索引 + `recoverOrphans` 重建腿。
   */
  private def restoreIndexFromBackups: Option[Json] =
    indexBackupFilesNewestFirst.iterator
      .flatMap(f => if os.exists(f) then usableIndexBackup(f).map(f -> _) else None)
      .nextOption() match
      case Some((from, json)) =>
        logger.warnSync(
          s"sessions/_index.json unusable — restored from rolling backup ${from.last} " +
            s"(${json.hcursor.downField("sessions").as[List[SessionMeta]].toOption.map(_.size).getOrElse(0)} session(s))"
        )
        try AtomicJson.writeSyncDurable(indexFile, json.spaces2)
        catch
          case e: Throwable =>
            logger.warnSync(s"index backup restore could not rewrite the primary (non-fatal): ${e.getMessage}")
        Some(json)
      case None => None

  def load: IO[Unit] =
    IO.blocking {
      if !os.exists(sessionsDir) then os.makeDir.all(sessionsDir)
      // 主档整个丢了（隔离/误删）但滚动备份还在 ⇒ 先救回，再走正常加载腿；
      // 没有备份可救才落到 legacy 迁移（旧单档 `last.json` 时代）。
      if !os.exists(indexFile) then restoreIndexFromBackups.foreach(_ => ())
      ()
    } *> (
      if os.exists(indexFile) then loadFromIndex
      else migrateFromLegacy
    ) <* (
      // Fire-and-forget: don't block startup on the migration. The fiber runs
      // once, shrinks bloated .ui.json files in-place, then exits. Subsequent
      // startups no-op once files are under the threshold. Errors are logged
      // inside the fiber so they never surface to the load caller.
      //
      // Gated by ShrinkMigrationEnabled (boot-protect kill-switch, 2026-10-25):
      // see the companion doc. Re-enable during the day after the migration is
      // streaming/bounded — run it one file at a time with heap headroom.
      IO.whenA(SessionStore.ShrinkMigrationEnabled) {
        shrinkOversizedUiFiles
          .handleErrorWith(e => logger.warn(s"UI file shrink failed: ${e.getMessage}"))
          .start
          .void
      }
    )

  /**
   * One-time startup migration: walk every `.ui.json` larger than
   * `ShrinkThresholdBytes` and rewrite it with oversized tool content capped
   * by `sanitizeForStorage` AND trimmed to `MaxStoredUiMessages`. Card content
   * is preserved. Safe to run anytime — idempotent (a sanitized+trimmed file
   * stays small; an in-window already-clean file is not rewritten).
   *
   * Runs in the background after load. Logs a single summary line at INFO
   * (total files shrunk + bytes saved); per-file detail only at DEBUG.
   *
   * 2026-12-16 OOM 批：单份 298MB `.ui.json` 在 listening 后仍经 `loadUiMessages`
   * 整份读入（298MB 字符串 + 整棵 circe AST + 解码列表 ≈ 3.4GB GC 峰值），是
   * P0-1 启动前流式化之后残留的同族放大器。现在按文件逐份流式处理：
   *   - 冷缓存走盘：`JsonArrayStream.foreach` 逐元素解码 → 逐条
   *     `sanitizeForStorage` → 仅保留最新 `MaxStoredUiMessages` 条（内存有界）；
   *   - 写回：`AtomicJson.writeStreamingDurable` 逐条写入临时档 + fsync + 原子
   *     替换（不拼整份输出字符串）；
   *   - 幂等：已在窗口内且无需 sanitize 的文件零写入（不改 mtime）；
   *   - 坏档沿用三态：`quarantineEvidence` 隔离（字节保全）后跳过，绝不写空覆盖。
   * 命中内存缓存时仍走原有落盘 + 驱逐（`saveUiMessagesUnlocked` + removeEntry，缓存值已在堆内）。
   */
  /** 测试缝：同步跑一遍启动收缩迁移（不依赖后台 fiber 调度）。 */
  private[nebflow] def shrinkOversizedUiFilesForTest: IO[Unit] = shrinkOversizedUiFiles

  private def shrinkOversizedUiFiles: IO[Unit] =
    dirScanGate
      .flatMap(_.permit.use { _ =>
        IO.blocking {
          val oversized = List.newBuilder[os.Path]
          streamSessionsDir { p =>
            val name = p.getFileName.toString
            if name.endsWith(".ui.json") then
              try if java.nio.file.Files.size(p) > SessionStore.ShrinkThresholdBytes then oversized += os.Path(p)
              catch case _: java.io.IOException => ()
            true
          }
          oversized.result()
        }
      })
      .flatMap { files =>
        files
          .flatTraverse { f =>
            IO.blocking(os.size(f)).flatMap { size =>
              if size > SessionStore.ShrinkThresholdBytes then
                val id = f.last.stripSuffix(".ui.json")
                shrinkOneUiFile(id, f, size)
                  .handleErrorWith(e => logger.warn(s"Failed to shrink ${f.last}: ${e.getMessage}").as(Nil))
              else IO.pure(Nil)
            }
          }
          .flatMap { results =>
            val saved = results.filter { case (_, oldSz, newSz, _, _) => newSz < oldSz }
            val bytesSaved = results.foldLeft(0L)((acc, r) => acc + math.max(0, r._2 - r._3))
            if saved.nonEmpty then
              logger.info(
                s"Shrunk ${saved.size} oversized UI file(s), saved ${bytesSaved / 1024}KB total"
              )
            else IO.unit
          }
      }

  /**
   * Shrink one oversized `.ui.json` under its append semaphore. Returns the
   * same result tuple shape as before: (fileName, oldBytes, newBytes,
   * originalCount, reducedCount). Nil = quarantined corrupt input (left as
   * quarantined evidence, no rewrite).
   */
  private def shrinkOneUiFile(
    id: String,
    f: os.Path,
    oldSize: Long
  ): IO[List[(String, Long, Long, Int, Int)]] =
    getAppendSemaphore(id).flatMap(_.permit.use { _ =>
      uiCacheState.get.flatMap { st =>
        st.get(id) match
          case Some(cached) =>
            // Warm cache: the value is already resident. No-op when nothing was
            // trimmed, sanitized or externalized (台账 #5496 requirement: shrink
            // must not rewrite a file when it changes nothing).
            val (sanitizedCached, sanitizedChanged) = sanitizeForStorageWithFlag(cached)
            val reduced = trimUiMessages(sanitizedCached)
            val changed = sanitizedChanged ||
              cached.length > SessionStore.MaxStoredUiMessages ||
              cached.exists(FileChangesOffload.needsOffload)
            if !changed then IO.pure(List((f.last, oldSize, oldSize, cached.length, reduced.length)))
            else
              // 裁定 ⑥：缩容前先把将裁出的头部写入分段归档 + manifest，成功后才重写文件。
              // （#5496 批合并注：writeUiMessagesStreamingToDisk 已收编为
              // writeUiMessagesToDisk —— 批2 后两者逐字节同型，见写路径注释。）
              archiveWindowIfNeeded(id, sanitizedCached).flatMap {
                case Right(kept) =>
                  (writeUiMessagesToDisk(id, kept) *>
                    clearArchiveDegraded(id) *>
                    uiCacheState.modify(s => (s.clearDirty(id).removeEntry(id), ())) *>
                    IO.blocking(os.size(f)))
                    .map(newSize => List((f.last, oldSize, newSize, cached.length, reduced.length)))
                case Left(err) =>
                  logger.warn(
                    s"history archive failed for $id during warm shrink (file left untrimmed): ${err.getMessage}"
                  ) *>
                    markArchiveDegraded(id) *>
                    IO.pure(List((f.last, oldSize, oldSize, cached.length, reduced.length)))
              }
          case None =>
            IO.blocking(planShrinkUiFile(f)).flatMap {
              case Left(err) =>
                IO.blocking(quarantineEvidence(f, s"ui-messages $id", err)).as(Nil)
              case Right((total, changed)) if !changed =>
                // Idempotent no-op: already within the retention window and no
                // message needed sanitizing/offloading — do not rewrite the file.
                IO.pure(List((f.last, oldSize, oldSize, total, total)))
              case Right((total, _)) =>
                val reducedCount = math.min(total, SessionStore.MaxStoredUiMessages)
                // 裁定 ⑥（冷路径）：先流式把将裁出的头部（及崩溃恢复时已归档但仍在
                // .ui.json 里的重叠前缀）写入分段归档 + manifest，成功后才重写保留窗口；
                // 归档失败则不缩容（标 archiveDegraded），避免丢消息。
                IO.blocking(shrinkColdWithArchive(id, f, total)).flatMap {
                  case Left(err) =>
                    logger.warn(s"history archive failed for $id during cold shrink (file left untrimmed): $err") *>
                      markArchiveDegraded(id) *>
                      IO.pure(List((f.last, oldSize, oldSize, total, total)))
                  case Right((keepFrom, _)) =>
                    for
                      // Streaming migration (台账 #5496): rows are sanitized + offloaded
                      // one at a time straight into the durable temp file; only the
                      // current row is held in heap (largest Top1 file 586 MB stays
                      // bounded instead of retaining every parsed heavy message).
                      // 台账 #5566 合入：重写收尾在 rewriteShrunkUiFileStreaming 内按新
                      // 字节区间原子重建 `.ui.idx`（侧车写失败才移除旧索引，读侧回退
                      // 扫描重建，与常规写路径同一套不变量）。
                      _ <- IO.blocking(rewriteShrunkUiFileStreaming(id, f, keepFrom))
                      _ <- shadowUiAppend(id)
                      // Boot-migration hygiene: sessions touched only by this pass are
                      // (by definition) not being viewed — evict so the migration leaves
                      // no long-lived copies behind (cache repopulates on real access).
                      // Missing id = no-op; LRU order heals around the gap.
                      _ <- uiCacheState.modify(s => (s.clearDirty(id).removeEntry(id), ()))
                      _ <- clearArchiveDegraded(id)
                      newSize <- IO.blocking(os.size(f))
                    yield List((f.last, oldSize, newSize, total, reducedCount))
                }
            }
      }
    })

  /**
   * Streaming shrink plan (台账 #5496): element-by-element scan that does not
   * retain parsed messages — reports `(totalRows, changed)` where `changed` is
   * true when a row needs sanitizing/offloading or the count exceeds
   * `MaxStoredUiMessages`, or `Left(reason)` when the file is not a complete
   * valid UI message array (caller quarantines — bytes preserved).
   */
  private def planShrinkUiFile(f: os.Path): Either[String, (Int, Boolean)] =
    val cap = SessionStore.MaxStoredUiMessages
    var total = 0
    var changed = false
    var decodeErr: String = null
    val ok =
      try
        JsonArrayStream.foreach(f) { j =>
          j.as[UiMessage] match
            case Right(msg) =>
              total += 1
              val (_, sanitized) = sanitizeOneForStorage(msg)
              if sanitized || FileChangesOffload.needsOffload(msg) then changed = true
            case Left(err) =>
              throw new UiElementDecodeFailure(err.getMessage)
        }
      catch
        case e: UiElementDecodeFailure =>
          decodeErr = e.getMessage
          false
    if ok then Right((total, changed || total > cap))
    else Left(if decodeErr != null then s"decode: $decodeErr" else "decode: malformed JSON array or unreadable file")

  /**
   * Cold shrink step 1 (裁定 ⑥): archive rows `[prefixSkip, keepFrom)` of `f`
   * into sealed segments + manifest before `.ui.json` is rewritten, where
   * `prefixSkip` is the already-archived leading overlap left behind by a crash
   * between a previous manifest update and `.ui.json` rewrite (matched by
   * `windowHeadKey`) and `keepFrom = prefixSkip + drop` leaves the newest
   * `MaxStoredUiMessages` rows. Returns `(keepFrom, droppedCount)` or a reason
   * string when the file/manifest state is unsafe to shrink.
   */
  private def shrinkColdWithArchive(id: String, f: os.Path, total: Int): Either[String, (Int, Int)] =
    val cap = SessionStore.MaxStoredUiMessages
    val manifestPath = HistorySegments.manifestFile(sessionsDir, id)
    val hadManifest = os.exists(manifestPath)
    val (loaded, _) = HistorySegments.loadManifest(sessionsDir, id)
    val manifestExistsNow = os.exists(manifestPath)
    val base =
      if !hadManifest && !manifestExistsNow then loaded.copy(lostUnknown = loaded.lostUnknown || total >= cap)
      else loaded
    val prefixSkipEither: Either[String, Int] =
      if base.archivedCount <= 0 then Right(0)
      else
        base.windowHeadKey match
          case None =>
            Left("manifest has archived rows but no windowHeadKey; refusing to shrink without reconciliation")
          case Some(k) =>
            findUiElementIndexByKey(id, f, k) match
              case Some(j) => Right(j)
              case None => Left(s"manifest windowHeadKey not present in .ui.json; refusing to shrink (rows=$total)")
    prefixSkipEither.flatMap { prefixSkip =>
      val effective = math.max(0, total - prefixSkip)
      val drop = math.max(0, effective - cap)
      val keepFrom = prefixSkip + drop
      if drop > 0 then
        val w = new HistorySegments.BatchWriter(sessionsDir, id, base)
        var headMsg: Option[UiMessage] = None
        var idx = 0
        var decodeErr: String = null
        val ok =
          try
            JsonArrayStream.foreach(f) { j =>
              if idx >= prefixSkip && idx < keepFrom then
                j.as[UiMessage] match
                  case Right(m) => w.add(m)
                  case Left(e) => throw new UiElementDecodeFailure(e.getMessage)
              else if idx == keepFrom then
                j.as[UiMessage] match
                  case Right(m) => headMsg = Some(m)
                  case Left(e) => throw new UiElementDecodeFailure(e.getMessage)
              idx += 1
            }
          catch
            case e: UiElementDecodeFailure =>
              decodeErr = e.getMessage
              false
        if !ok then Left(if decodeErr != null then s"decode: $decodeErr" else "decode: malformed JSON array")
        else
          try
            w.finish(headMsg)
            Right((keepFrom, drop))
          catch case e: Throwable => Left(Option(e.getMessage).getOrElse("archive write failed"))
      else
        // No new rows to archive. A leftover already-archived prefix still means
        // `.ui.json` must be healed (keepFrom > 0). New/legacy sessions without a
        // manifest get their initial one recorded on this rewrite so future loss
        // classification stays exact.
        if keepFrom == 0 && !manifestExistsNow then
          val headKeyOpt =
            try firstUiMessageOfFile(id, f).map(HistorySegments.messageKey)
            catch case _: Throwable => None
          try
            HistorySegments.writeManifest(
              sessionsDir,
              id,
              base.copy(
                schemaVersion = HistorySegments.SchemaVersion,
                windowBaseOrdinal = base.archivedCount,
                windowHeadKey = headKeyOpt
              )
            )
            Right((keepFrom, 0))
          catch case e: Throwable => Left(Option(e.getMessage).getOrElse("manifest write failed"))
        else Right((keepFrom, 0))
    }

  /** First decoded message of a `.ui.json` (sidecar range decode, bounded memory). */
  private def firstUiMessageOfFile(id: String, f: os.Path): Option[UiMessage] =
    val nio = f.toNIO
    UiSidecar
      .rangesFor(nio, uiIdxFile(id).toNIO)
      .flatMap { case (starts, ends, count) =>
        if count <= 0 then None else decodeUiElementAt(nio, starts, ends, 0)
      }

  /** 0-based index of the first row in `f` whose [[HistorySegments.messageKey]] equals `key`. */
  private def findUiElementIndexByKey(id: String, f: os.Path, key: String): Option[Int] =
    val nio = f.toNIO
    UiSidecar.rangesFor(nio, uiIdxFile(id).toNIO).flatMap { case (starts, ends, count) =>
      scala.util
        .Try {
          val ch = java.nio.channels.FileChannel.open(nio, java.nio.file.StandardOpenOption.READ)
          try
            var i = 0
            var found = -1
            while i < count && found < 0 do
              val len = (ends(i) - starts(i)).toInt
              if len > 0 then
                val raw = new Array[Byte](len)
                val bb = java.nio.ByteBuffer.wrap(raw)
                var pos = starts(i)
                while bb.hasRemaining do
                  val n = ch.read(bb, pos)
                  if n < 0 then throw new java.io.EOFException("unexpected EOF reading ui.json slice")
                  pos += n
                decode[UiMessage](new String(raw, java.nio.charset.StandardCharsets.UTF_8)).toOption.foreach { m =>
                  if HistorySegments.messageKey(m) == key then found = i
                }
              i += 1
            if found >= 0 then Some(found) else None
          finally ch.close()
        }
        .toOption
        .flatten
    }

  /**
   * Stream rows from index `keepFrom` onward into the durable temp file,
   * sanitizing and offloading one row at a time (sidecars are written durably
   * BEFORE the temp file is atomically moved over the main file — the same
   * crash-safe order as the normal write path). Only the current row's
   * AST/payload is held in heap, independent of the total file size.
   */
  private def rewriteShrunkUiFileStreaming(id: String, f: os.Path, keepFrom: Int): Unit =
    var idx = 0
    var decodeErr: String = null
    // 台账 #5566 合入：保留行的新 UTF-8 字节区间在同一趟流式写里记下，主文件
    // durable 原子替换成功后随即原子重建 `.ui.idx`（v2：size+mtime+首尾采样 hash）
    // ——收缩迁移不再把侧车打回全量扫描；侧车写失败时移除旧索引，读侧回退扫描
    // 重建，与常规写路径（writeUiMessagesToDiskSync）同一套不变量。
    // keepFrom 语义（#5529 合入）：保留行 = 序号 >= keepFrom；保留行数扫描前未知，
    // 区间先收进可增长缓冲（≤ MaxStoredUiMessages 行，量级极小），收尾物化定长数组。
    val utf8 = java.nio.charset.StandardCharsets.UTF_8
    val ranges = scala.collection.mutable.ArrayBuffer.empty[(Long, Long)]
    var pos = 0L
    AtomicJson.writeSyncStreamingBytesDurable(f) { out =>
      out.write('[')
      pos = 1L
      var first = true
      val ok =
        try
          JsonArrayStream.foreach(f) { j =>
            val i = idx
            idx += 1
            if i >= keepFrom then
              j.as[UiMessage] match
                case Right(msg) =>
                  val (clean, _) = sanitizeOneForStorage(msg)
                  val stored = FileChangesOffload.prepareOneSync(sessionsDir, id, clean)._1
                  if !first then
                    out.write(',')
                    pos += 1L
                  first = false
                  val bytes = stored.asJson.noSpaces.getBytes(utf8)
                  val start = pos
                  out.write(bytes)
                  pos += bytes.length.toLong
                  ranges += ((start, pos))
                case Left(err) =>
                  throw new UiElementDecodeFailure(err.getMessage)
          }
        catch
          case e: UiElementDecodeFailure =>
            decodeErr = e.getMessage
            false
      if !ok then
        throw new UiElementDecodeFailure(
          if decodeErr != null then s"decode: $decodeErr" else "decode: malformed JSON array"
        )
      out.write(']')
    }
    val nio = uiFile(id).toNIO
    try
      val attrs = java.nio.file.Files.readAttributes(
        nio,
        classOf[java.nio.file.attribute.BasicFileAttributes]
      )
      val size = attrs.size()
      val mtime = attrs.lastModifiedTime().toMillis
      val ch = java.nio.channels.FileChannel.open(nio, java.nio.file.StandardOpenOption.READ)
      val hash =
        try uiSampleHash(ch, size)
        finally ch.close()
      val count = ranges.length
      val starts = new Array[Long](count)
      val ends = new Array[Long](count)
      var k = 0
      ranges.foreach { case (s, e) => starts(k) = s; ends(k) = e; k += 1 }
      writeUiSidecarAtomic(
        uiIdxFile(id).toNIO,
        UiSidecarData(size, mtime, hash, starts, ends, count)
      )
    catch
      case _: Throwable =>
        // 侧车是派生缓存：写失败时移除旧索引（避免旧索引残留），下次冷读回退扫描重建。
        try
          val idxPath = uiIdxFile(id)
          if os.exists(idxPath) then os.remove(idxPath)
        catch case _: Exception => ()

  /** Whole-array streaming read (no raw text / full AST), used by the cache-miss load path. */
  private def streamUiMessages(f: os.Path): Either[String, List[UiMessage]] =
    val openErr =
      try
        val in = java.nio.file.Files.newInputStream(f.toNIO)
        in.close()
        None
      catch case scala.util.control.NonFatal(e) => Some(s"read: ${e.getMessage}")
    openErr match
      case Some(err) => Left(err)
      case None =>
        val buf = List.newBuilder[UiMessage]
        var decodeErr: String = null
        val ok =
          try
            JsonArrayStream.foreach(f) { j =>
              j.as[UiMessage] match
                case Right(msg) => buf += msg
                case Left(err) => throw new UiElementDecodeFailure(err.getMessage)
            }
          catch
            case e: UiElementDecodeFailure =>
              decodeErr = e.getMessage
              false
        if ok then Right(buf.result())
        else Left(if decodeErr != null then s"decode: $decodeErr" else "decode: malformed JSON array")

  /** Marker exception to abort a streaming element decode without being folded into malformed. */
  private final class UiElementDecodeFailure(msg: String) extends RuntimeException(msg)

  private def loadFromIndex: IO[Unit] =
    IO.blocking {
      // db 接线收编（D-5 三连面，实测行号 395/397/398）：旧形 `decode[Json](raw)
      // .getOrElse(Json.obj())` + 字段级 getOrElse(Nil) 把「坏档」折叠成「空索引」
      // ——整档族坏==无 ⇒ 列表静默缩水。三态化后：坏档整档隔离（派生面③——索引
      // 可由孤儿恢复腿从盘重建），字段级缺省只在 Present 档内生效（部分字段缺失
      // 属形状容错，非坏==无折叠）。
      val json: Json =
        if !os.exists(indexFile) then Json.obj()
        else
          parser.parse(os.read(indexFile)) match
            case Right(j) => j
            case Left(err) =>
              // 顺序不可颠倒（作者令 5-4）：先隔离坏主档（rename 走，字节保全），
              // 再从新到旧试滚动备份，最后才退回空索引 + 孤儿恢复腿。
              quarantineEvidence(indexFile, "sessions/_index.json", s"parse: ${err.getMessage}")
              restoreIndexFromBackups.getOrElse(Json.obj())
      val activeId = json.hcursor.downField("activeId").as[String].getOrElse("")
      val sessions = json.hcursor.downField("sessions").as[List[SessionMeta]].getOrElse(Nil)
      val folders = json.hcursor.downField("folders").as[List[Folder]].getOrElse(Nil)
      (activeId, sessions, folders)
    }.flatMap { case (activeId, sessions, folders) =>
      // Recover folders from disk if index lost them
      val recoveredFolders = recoverFoldersFromDisk(folders)
      recoverOrphans(sessions).flatMap { recovered =>
        val allSessions = sessions ++ recovered
        if recovered.nonEmpty then
          logger.info(
            s"Recovered ${recovered.size} orphan session(s): ${recovered.map(s => s"${s.name}(${s.id.take(8)})").mkString(", ")}"
          )
        // #5140: soft-deleted sessions are never chosen as the active session.
        val visible = allSessions.filter(_.deletedAt.isEmpty)
        if activeId.nonEmpty && visible.exists(_.id == activeId) then
          loadSessionMessages(activeId).flatMap { msgs =>
            indexRef.set((activeId, allSessions, recoveredFolders)) *> activeMessagesRef.set(msgs)
          }
        else
          visible.maxByOption(_.updatedAt) match
            case Some(first) =>
              loadSessionMessages(first.id).flatMap { msgs =>
                indexRef.set((first.id, allSessions, recoveredFolders)) *> activeMessagesRef.set(msgs)
              }
            case None if allSessions.nonEmpty =>
              // Every indexed session is in the trash: keep them and add a fresh default.
              val id = UUID.randomUUID().toString
              val now = System.currentTimeMillis()
              val meta =
                SessionMeta(
                  id,
                  MainBotIdentity.Name,
                  now,
                  now,
                  hasUnread = false,
                  agentName = Some(MainBotIdentity.Name)
                )
              indexRef.set((id, meta :: allSessions, recoveredFolders)) *> activeMessagesRef.set(Nil) *>
                AtomicJson.write(sessionFile(id), "[]") *> saveIndex
            case None => createDefaultSession
      }
    }

  /**
   * If index has 0 folders but ~/.nebflow/folders/ has memory/rules files,
   * reconstruct folder entries from disk. Prevents permanent folder loss
   * when the index is accidentally cleared.
   */
  private def recoverFoldersFromDisk(indexedFolders: List[Folder]): List[Folder] =
    if indexedFolders.nonEmpty then indexedFolders
    else
      val foldersDir = os.Path(sessionsDir.wrapped.getParent.toString) / "folders"
      if !os.exists(foldersDir) then indexedFolders
      else
        val diskIds = os
          .list(foldersDir)
          .filter(p => p.last.endsWith(".memory.md") || p.last.endsWith(".rules.md"))
          .map(_.last.split("\\.").head)
          .distinct
          .toList
        if diskIds.isEmpty then indexedFolders
        else
          val now = System.currentTimeMillis()
          val recovered = diskIds.map { id =>
            val name = recoverFolderName(foldersDir, id)
            Folder(id, name, createdAt = now, updatedAt = now)
          }
          logger.info(s"Recovered ${recovered.size} folder(s) from disk (index had 0)")
          recovered

      end if

  /**
   * Extract a human-readable folder name from the memory file.
   *  Priority: "文件夹名称：xxx" → first `## Heading` → "Folder XXXXXXXX".
   */
  private def recoverFolderName(foldersDir: os.Path, id: String): String =
    val memFile = foldersDir / s"$id.memory.md"
    if !os.exists(memFile) then s"Folder ${id.take(8)}"
    else
      val content = os.read(memFile)
      // 1. Explicit folder name marker
      content.linesIterator
        .find(_.contains("文件夹名称"))
        .flatMap(_.split("：").lastOption.map(_.trim).filter(_.nonEmpty))
        .orElse {
          // 2. First ## heading (skip the "# Memory" title)
          content.linesIterator
            .map(_.trim)
            .filter(l => l.startsWith("## ") && l != "## Memory")
            .map(_.stripPrefix("## ").trim)
            .find(_.nonEmpty)
        }
        .getOrElse(s"Folder ${id.take(8)}")
    end if

  end recoverFolderName

  /**
   * 孤儿会话取名来源 ②：主转录首条 user 消息前 50 字。
   *
   * db 接线收编（D-5 实测 :513 形）：坏档不再静默取 Nil——三态读（取证面②：隔离后
   * 按缺席 ⇒ 交给下一档来源，字节已保全）。
   */
  private def orphanNameFromTranscript(f: os.Path): Option[String] =
    readMessagesDocThreeState[Message](f, s"orphan-recovery ${f.last}")
      .find(_.role == MessageRole.User)
      .map(_.textContent.take(50).trim)
      .filter(_.nonEmpty)

  /**
   * 孤儿会话取名来源 ③：`.ui.json` 首条用户帧前 50 字（最弱来源——回放面受
   * `MaxStoredUiMessages` 裁剪，且主转录压缩后它与转录不再同形）。
   */
  private def orphanNameFromUi(id: String): Option[String] =
    readMessagesDocThreeState[UiMessage](uiFile(id), s"orphan-recovery-ui $id")
      .collectFirst { case u: UiMessage.User => u.text.take(50).trim }
      .filter(_.nonEmpty)

  /**
   * Scan disk for session files not in the index and recover them.
   *
   * ⚠ T-2/R1 = C（2026-09-12 作者裁定）：恢复出的会话档位**显式**取全局权威源
   * （`GlobalSafety.defaultMode`），不再落到 `SessionMeta` 的构造缺省（字面量
   * "auto-all"）。回归钉 = `SessionStoreRecoverAuthoritySpec`（把全局设为
   * confirm-edits ⇒ 恢复出的 meta 必须是 confirm-edits，硬编码缺省会变红）。
   */
  private def recoverOrphans(indexed: List[SessionMeta]): IO[List[SessionMeta]] =
    nebflow.core.GlobalSafety.defaultMode.flatMap { authorityMode =>
      recoverOrphansWith(indexed, authorityMode)
    }

  private def recoverOrphansWith(
    indexed: List[SessionMeta],
    authorityMode: nebflow.core.SafetyMode
  ): IO[List[SessionMeta]] =
    dirScanGate
      .flatMap(_.permit.use { _ =>
        IO.blocking {
          val indexedIds = indexed.map(_.id).toSet
          val candidates = List.newBuilder[os.Path]
          streamSessionsDir { p =>
            val name = p.getFileName.toString
            if name.endsWith(".json") && !name.startsWith("_") && !name.endsWith(".ui.json") &&
              !indexedIds.contains(name.stripSuffix(".json"))
            then candidates += os.Path(p)
            true
          }
          candidates.result()
        }
      })
      .flatMap { files =>
        files
          .flatTraverse { f =>
            val id = f.last.stripSuffix(".json")
            // Skip non-UUID names (legacy files like "web.json", "last.json", etc.)
            if id.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}") then
              IO.blocking {
                val mtime = os.mtime(f)
                // 取名顺序（名字防丢批 2026-12-13，作者令 5-5）：sidecar `<id>.meta.json`
                // （按会话分片，索引整档坏不到它）→ 主转录首条 user 消息（主会话完整
                // 压缩后首条可能已不在）→ `<id>.ui.json` 首条用户帧（受 MaxStoredUiMessages
                // 裁剪影响，最弱）→ 才是 "Recovered Session"。
                val name = readMetaSidecarName(id)
                  .orElse(orphanNameFromTranscript(f))
                  .orElse(orphanNameFromUi(id))
                  .getOrElse("Recovered Session")
                // Restore folderId from sidecar (if it exists)
                val folderId = readMetaSidecar(id)
                // T-2/R1 = C（2026-09-12 作者裁定 + 设计 §10 #13 / A-10）：恢复路径
                // **不得静默 fail-open** —— 此前这里靠 `SessionMeta` 的构造缺省
                // （字面量 "auto-all"）落盘，"恢复出的会话 = 顶档"由此而生（读盘口径
                // 与全局值无关）。现在**显式取全局权威源**（`GlobalSafety.defaultMode`，
                // 由外层线程下来）写入 meta：盘上值即权威源当时的值，不再是硬编码缺省。
                //
                // 注意：meta 本轮已降级为非权威字段（有效档位 = 覆盖 ?? 全局），因此
                // 本改动**不改变**任何会话的有效档位；它消除的是"恢复路径写顶档"这一
                // **可观测的 fail-open 痕迹**与"硬编码缺省冒充权威"的耦合。
                List(
                  SessionMeta(
                    id,
                    name,
                    mtime,
                    mtime,
                    hasUnread = false,
                    folderId = folderId,
                    safetyMode = nebflow.core.SafetyMode.toString(authorityMode)
                  )
                )
              }
            else IO.pure(Nil)
            end if
          }
          .map { candidates =>
            val indexedIds = indexed.map(_.id).toSet
            candidates.filterNot(m => indexedIds.contains(m.id))
          }
      }

  private def migrateFromLegacy: IO[Unit] =
    val legacyPath = sessionsDir / "web.json"
    IO.blocking {
      if os.exists(legacyPath) then Some(os.read(legacyPath))
      else None
    }.flatMap {
      case Some(raw) =>
        // db 接线收编（D-5 实测 :556 形）：坏==无 ⇒ legacy 整档坏则迁移出空会话
        // （旧历史实质销毁）。三态读：坏档隔离+WARN，旁档可查后再迁。
        val msgs = readMessagesDocThreeState[Message](legacyPath, "legacy web.json")
        val id = UUID.randomUUID().toString
        val now = System.currentTimeMillis()
        val meta = SessionMeta(id, "Default Session", now, now, hasUnread = false)
        AtomicJson.write(sessionFile(id), msgs.asJson.spaces2) *>
          indexRef.set((id, List(meta), Nil)) *> activeMessagesRef.set(msgs) *> saveIndex
      case None =>
        createDefaultSession
    }

  end migrateFromLegacy

  private def createDefaultSession: IO[Unit] =
    // The single-session architecture reserves the default/active session for the
    // primary agent Nebula. Tagging it here ensures the Main window always shows a
    // Nebula-owned session on first run (and as a fallback during recovery).
    val id = UUID.randomUUID().toString
    val now = System.currentTimeMillis()
    val meta =
      SessionMeta(id, MainBotIdentity.Name, now, now, hasUnread = false, agentName = Some(MainBotIdentity.Name))
    indexRef.set((id, List(meta), Nil)) *> activeMessagesRef.set(Nil) *>
      AtomicJson.write(sessionFile(id), "[]") *> saveIndex

  private def sessionFile(id: String): os.Path = sessionsDir / s"$id.json"

  /**
   * Sidecar file that stores folderId independently from _index.json,
   *  so orphan recovery can restore the session→folder mapping.
   */
  private def metaSidecarFile(id: String): os.Path = sessionsDir / s"$id.meta.json"

  /**
   * Sidecar 保留 folderId，同时承载可选的运行 pin 与**会话名**
   * （`name`：名字防丢批 2026-12-13，作者令 5-5）。
   *
   * 为什么名字要落在 sidecar：`_index.json` 整档坏掉时，`recoverOrphans` 只能从
   * 转写文件猜名字——主转录压缩后首条 user 消息可能已不在，`.ui.json` 又受裁剪，
   * 于是批量变 `"Recovered Session"`。sidecar 是**按会话**分片的小档，整档坏不到它。
   * `name = None` ⇒ 保留盘上已有的名字（folder 移动 / pin 写不会抹掉它）。
   */
  private def writeMetaSidecar(
    id: String,
    folderId: Option[String],
    pin: Option[SlotModelPin] = None,
    name: Option[String] = None
  ): IO[Unit] =
    IO.blocking {
      val f = metaSidecarFile(id)
      val old = readMetaSidecarJson(id)
      val fields = old.asObject.toList.flatMap(_.toList).filterNot { case (key, _) =>
        key == "folderId" || key == "slotModelPin" || key == "name"
      } ++
        folderId.map(v => "folderId" -> v.asJson).toList ++
        pin.map(v => "slotModelPin" -> v.asJson).toList ++
        name.map(v => "name" -> v.asJson).toList
      if fields.nonEmpty then AtomicJson.writeSync(f, Json.obj(fields*).noSpaces)
      else if os.exists(f) then os.remove(f)
    }

  /** Read folderId from sidecar file (if it exists). Used by orphan recovery. */
  private def readMetaSidecar(id: String): Option[String] =
    readMetaSidecarJson(id).hcursor.downField("folderId").as[String].toOption

  /** Read the durable session name from the sidecar (orphan-recovery naming source #1). */
  private def readMetaSidecarName(id: String): Option[String] =
    readMetaSidecarJson(id).hcursor
      .downField("name")
      .as[String]
      .toOption
      .map(_.trim)
      .filter(_.nonEmpty)

  private def readMetaSidecarJson(id: String): Json =
    readJsonDocThreeState(metaSidecarFile(id), s"meta-sidecar $id")

  def readSlotModelPin(id: String): IO[Option[SlotModelPin]] = IO.blocking {
    readMetaSidecarJson(id).hcursor.downField("slotModelPin").as[SlotModelPin].toOption
  }

  def writeSlotModelPin(id: String, pin: Option[SlotModelPin]): IO[Unit] =
    IO.blocking(readMetaSidecarJson(id).hcursor.downField("folderId").as[String].toOption).flatMap { folder =>
      writeMetaSidecar(id, folder, pin.map(_.copy(running = true)))
    }

  def endSlotModelRun(id: String, runId: String): IO[Unit] =
    readSlotModelPin(id).flatMap {
      case Some(pin) if pin.runId == runId =>
        IO.blocking(readMetaSidecarJson(id).hcursor.downField("folderId").as[String].toOption)
          .flatMap(folder => writeMetaSidecar(id, folder, Some(pin.copy(running = false))))
      case _ => IO.unit
    }

  private def loadSessionMessages(id: String): IO[List[Message]] =
    // Check pending (debounced, most recent) writes first — mirrors the UI
    // message cache pattern. Falls back to disk read if nothing is pending.
    pendingMsgs.get.flatMap { pending =>
      pending.get(id) match
        case Some(msgs) => IO.pure(msgs)
        case None =>
          IO.blocking {
            val f = sessionFile(id)
            if !os.exists(f) then Nil
            else
              decode[List[Message]](os.read(f)) match
                case Right(msgs) => msgs
                case Left(err) =>
                  // Corruption detected (e.g. power loss mid-write). Back up the
                  // corrupt file rather than silently returning Nil, so history is
                  // recoverable and the problem is visible.
                  // db 接线收编（R31 三先例归一，本仓第 1 处）：旧形 `.corrupted.<ts>`
                  // 手搬 + `os.move.over`（可覆盖既有隔离档 = 二次销毁风险）改为共用
                  // [[Quarantine]] helper（`.corrupt-<ts>`、绝不覆盖绝不删除）。
                  // 取证面②：隔离后按缺席续跑（原字节全保全于旁档）。
                  quarantineEvidence(f, s"session-messages $id", s"decode: ${err.getMessage}")
                  Nil
          }
    }

  /**
   * Load messages for a specific session directly from disk (bypasses activeMessagesRef).
   * Used to load history when creating a root agent for a non-active session.
   */
  override def loadMessagesForSession(id: String): IO[List[Message]] = loadSessionMessages(id)

  /** Check if a session has any saved messages on disk (without reading them). */
  def hasMessages(id: String): IO[Boolean] =
    IO.blocking {
      val f = sessionFile(id)
      os.exists(f) && os.read(f).trim != "[]"
    }

  private def saveSessionMessages(id: String, msgs: List[Message]): IO[Unit] =
    messageWriteGate.flatMap(_.permit.use(_ => withLegacyWrite(id)(saveSessionMessagesLocked(id, msgs))))

  private def saveSessionMessagesLocked(id: String, msgs: List[Message]): IO[Unit] =
    // Invalidate pending debounce entry so loadSessionMessages reads the fresh disk state.
    IO.delay(msgs.asJson.noSpaces).flatMap(jsonStr => AtomicJson.write(sessionFile(id), jsonStr)) *>
      dirtyMsgSessions.update(_ - id) *> pendingMsgs.update(_ - id)

  /**
   * (feishu-guard 批, #4023) 「桥接绑定被谁写掉了」的**观测点**：每次 `saveIndex`
   * 落盘前，把「会话 → 已绑定平台键集合」与上一次落盘的快照对比，少了哪个平台就
   * WARN 一次（只报会话 id 前 8 位与平台键名，不带任何凭据/chat id 值）。
   *
   * 为什么需要它：2026-12-04 18:04–18:06，`d7c3cb54` 的 `bridges.feishu` 从
   * `_index.json` 消失、而日志里没有任何一条写绑定的记录 —— 索引是整档写的，
   * 事后无法分辨是哪一次写把它丢了（孤儿恢复腿已排除：无 `Recovered N orphan
   * session(s)` 行）。落一条 WARN 就把「下一次再发生」变成可定位的事件：时间点、
   * 会话、丢掉的平台都在一行里。会话被删除不算丢失（该 id 已不在本次快照中）。
   */
  private val lastSavedBridgeKeys =
    new java.util.concurrent.atomic.AtomicReference[Map[String, Set[String]]](Map.empty)

  private def droppedBridgeWarnings(sessions: List[SessionMeta]): Option[String] =
    val current = sessions.map(s => s.id -> s.bridges.keySet.toSet).toMap
    val previous = lastSavedBridgeKeys.getAndSet(current)
    val dropped = previous.toList.flatMap { case (sid, keys) =>
      current.get(sid) match
        case Some(still) =>
          val gone = keys -- still
          if gone.nonEmpty then Some(s"${sid.take(8)}:${gone.toList.sorted.mkString(",")}") else None
        case None => None // session deleted / not in this snapshot — not a loss
    }
    if dropped.isEmpty then None
    else Some(dropped.sorted.mkString(" "))

  /**
   * 索引落盘 = durable（fsync + 原子替换）+ 代际备份。**结构性写点**走这里：
   * 建/删/改名/归档/切会话/文件夹变更。高频元数据写点走
   * [[saveIndexCoalesced]]（作者令 5-4）。
   */
  private def saveIndex: IO[Unit] =
    dirtyIndex.set(false) *> indexRef.get.flatMap { case (activeId, sessions, folders) =>
      val dropped = droppedBridgeWarnings(sessions)
      val warnDropped =
        dropped.fold(IO.unit)(d =>
          logger.warn(
            s"session index: bridge binding(s) dropped — $d (a write lost a binding; this line exists so the next occurrence is locatable)"
          )
        )
      warnDropped *> IO
        .blocking {
          val json = Json.obj(
            "activeId" -> activeId.asJson,
            "sessions" -> sessions.asJson,
            "folders" -> folders.asJson
          )
          // 索引耐久（会话索引耐久批 2026-12-13）：先轮换备份（只推可解析的主档），
          // 再 durable 写替换主档。AtomicJson 的 per-call 唯一临时文件同时保住
          // 「多 flow agent 并发 createSession → saveIndex」不共享 tmp 的既有性质。
          rotateIndexBackups()
          AtomicJson.writeSyncDurable(indexFile, json.spaces2)
        }
        .handleErrorWith(e =>
          // If even the durable write fails (extremely unlikely), log and
          // continue — the in-memory Ref is the source of truth.
          logger.warn(s"saveIndex failed (non-fatal): ${e.getMessage}")
        )
    }

  // ── 索引合并写（作者令 5-4：不在高频写点逐次 fsync）─────────────────────
  //
  // 为什么：`_index.json` 实测约 240KB，而 `markUnread` 在每条后台消息到达时都会
  // 触发一次整档重写。逐次 fsync 在慢盘上把「收到一条后台消息」放大成可感知卡顿。
  // 形态：高频写点只标脏 + 起 2s 窗口定时器（与 UI/消息 flush 同一套 fiber 模式），
  // 窗口内多次写合并成一次 durable 落盘；durability 点（切会话 / 保存消息 / 关机）
  // 调 [[flushPendingIndex]] 立即落盘。窗口内崩溃最多丢「未读标记」这一格——会话
  // 结构本身仍走 [[saveIndex]] 即时 durable，不受影响。
  private val dirtyIndex: Ref[IO, Boolean] = Ref.unsafe[IO, Boolean](false)

  private val indexFlushFiber: Ref[IO, Option[cats.effect.kernel.Fiber[IO, Throwable, Unit]]] =
    Ref.unsafe[IO, Option[cats.effect.kernel.Fiber[IO, Throwable, Unit]]](None)

  private def saveIndexCoalesced: IO[Unit] = dirtyIndex.set(true) *> scheduleIndexFlush

  private def scheduleIndexFlush: IO[Unit] =
    indexFlushFiber.get.flatMap {
      case Some(prev) => prev.cancel *> startIndexTimer
      case None => startIndexTimer
    }

  private def startIndexTimer: IO[Unit] =
    (IO.sleep(SessionStore.IndexFlushDelayMs.millis) *> runIndexFlush()).start
      .flatMap(fiber => indexFlushFiber.set(Some(fiber)))

  private def runIndexFlush(): IO[Unit] =
    indexFlushFiber.set(None) *> flushPendingIndex

  /** durability 点入口：把窗口内的索引变更立即落盘（切会话/保存消息/关机）。 */
  def flushPendingIndex: IO[Unit] =
    dirtyIndex.get.flatMap { dirty =>
      if dirty then saveIndex else IO.unit
    }

  def getActiveMessages: IO[List[Message]] = activeMessagesRef.get

  def setActiveMessages(msgs: List[Message]): IO[Unit] =
    indexRef.get.flatMap { case (activeId, sessions, folders) =>
      val now = System.currentTimeMillis()
      val updated = sessions.map(s => if s.id == activeId then s.copy(updatedAt = now) else s)
      messageWriteGate.flatMap(_.permit.use { _ =>
        withLegacyWrite(activeId)(
          saveSessionMessagesLocked(activeId, msgs) *>
            activeMessagesRef.set(msgs) *> indexRef.set((activeId, updated, folders))
        )
      }) *> notifySessionChanged(activeId)
    // Don't save index on every message to reduce disk writes — save periodically or on switch
    }

  /**
   * Save messages to a specific session (not necessarily the active one).
   *  Updates the active ref only if the target is still the active session.
   *
   * Disk write is debounced (2s window): rapid calls within the window coalesce
   * into a single write. The in-memory index and activeMessagesRef are updated
   * immediately so reads stay coherent. Call `flushPendingMessages` at durability
   * points (session switch, shutdown) to force any buffered writes.
   */
  def saveMessagesForSession(targetId: String, msgs: List[Message]): IO[Unit] =
    val now = System.currentTimeMillis()
    messageWriteGate.flatMap(_.permit.use { _ =>
      withLegacyWrite(targetId)(
        indexRef
          .modify { case (activeId, sessions, folders) =>
            val updated = sessions.map(s => if s.id == targetId then s.copy(updatedAt = now) else s)
            ((activeId, updated, folders), activeId)
          }
          .flatMap { activeId =>
            val updateRef = if targetId == activeId then activeMessagesRef.set(msgs) else IO.unit
            updateRef *>
              pendingMsgs.update(_.updated(targetId, msgs)) *>
              dirtyMsgSessions.update(_ + targetId)
          }
      )
    }) *> notifySessionChanged(targetId) *> scheduleMsgFlush
  end saveMessagesForSession

  /**
   * 乒乓换入专用持久化（主会话无感上下文压缩一期，2026-10-09 spec §D3 ②）。
   *
   * 与 [[saveMessagesForSession]] 的三点差异：
   *   1. **durable 直写**：`AtomicJson.writeSyncDurable`（tmp fsync + ATOMIC_MOVE，
   *      AtomicJson.scala durable 变体）——主会话上下文属「丢失即重压」的高价值
   *      状态，不走 2s debounce；
   *   2. **撤销本会话在队的 debounce 项**：换入写若与在队旧列表并存，迟到的
   *      flush 会用换入前的列表覆盖换入结果——换入写取代在队写（读者经
   *      activeMessagesRef / 磁盘两路都只见换入后的列表，绝无半态）；
   *   3. 写点仍走本 store 单点（sessionFile / indexRef / activeMessagesRef /
   *      notifySessionChanged 同一套），乒乓不引入第二写者（spec §R8）。
   *
   * 唯一调用方 = AgentPingpong.executeSwap 的三步原子序第 ② 步；其余全部会话
   * 零调用（行为零漂移）。崩溃语义见 spec §D3 崩溃窗口分析：读者见旧或见新。
   */
  def durableSwapMessages(targetId: String, msgs: List[Message]): IO[Unit] =
    messageWriteGate.flatMap(_.permit.use(_ => withLegacyWrite(targetId)(durableSwapMessagesLocked(targetId, msgs)))) *>
      notifySessionChanged(targetId)

  private def durableSwapMessagesLocked(targetId: String, msgs: List[Message]): IO[Unit] =
    val now = System.currentTimeMillis()
    indexRef.get.flatMap { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == targetId then s.copy(updatedAt = now) else s)
      val updateRef = if targetId == activeId then activeMessagesRef.set(msgs) else IO.unit
      IO.delay(msgs.asJson.noSpaces).flatMap { jsonStr =>
        // Do not discard the last queued snapshot until the durable replacement
        // succeeds; a failed write must not erase the recovery source in memory.
        IO.blocking {
          AtomicJson.writeSyncDurable(sessionFile(targetId), jsonStr)
          AtomicJson.forceParentDir(sessionFile(targetId))
        } *>
          updateRef *>
          dirtyMsgSessions.update(_ - targetId) *>
          pendingMsgs.update(_ - targetId) *>
          indexRef.set((activeId, updated, folders))
      }
    }
  end durableSwapMessagesLocked

  /**
   * Durably append a message, deduplicating only a supplied messageId within its
   * optional runId and target session. Returns false when that identity exists.
   * Read/write failures propagate without publishing an unpersisted snapshot.
   */
  def appendDurableMessage(targetId: String, message: Message): IO[Boolean] =
    messageWriteGate
      .flatMap(_.permit.use { _ =>
        withLegacyWrite(targetId)(IO.uncancelable { _ =>
          pendingMsgs.get.flatMap { pending =>
            val current = pending.get(targetId) match
              case Some(msgs) => IO.pure(msgs)
              case None =>
                IO.blocking {
                  val file = sessionFile(targetId)
                  if !os.exists(file) then Nil
                  else decode[List[Message]](os.read(file)).fold(throw _, identity)
                }
            current.flatMap { msgs =>
              val duplicate = message.messageId.exists { id =>
                msgs.exists(m => m.messageId.contains(id) && m.runId == message.runId)
              }
              if duplicate then
                // A pending duplicate must reach disk before acknowledging it.
                if pending.contains(targetId) then durableSwapMessagesLocked(targetId, msgs).as((false, true))
                else IO.pure((false, false))
              else durableSwapMessagesLocked(targetId, msgs :+ message).as((true, true))
            }
          }
        })
      })
      .flatMap { case (added, changed) =>
        (if changed then notifySessionChanged(targetId) else IO.unit).as(added)
      }
  end appendDurableMessage

  private def terminalEnvelopeFile(sessionId: String, runId: String): os.Path =
    require(
      sessionId.nonEmpty && sessionId != "." && sessionId != ".." &&
        !sessionId.contains('/') && !sessionId.contains('\\'),
      "Invalid terminal envelope session id"
    )
    require(runId.nonEmpty, "Terminal envelope run id must not be empty")
    val safeRun = java.util.Base64.getUrlEncoder
      .withoutPadding()
      .encodeToString(runId.getBytes(java.nio.charset.StandardCharsets.UTF_8))
    sessionsDir / sessionId / s"terminal-$safeRun.json"

  /** Persist the exact terminal event separately from model-visible message history. */
  def saveTerminalEnvelope(sessionId: String, runId: String, event: AgentCommand.ExternalEvent): IO[String] =
    messageWriteGate.flatMap(_.permit.use { _ =>
      withLegacyWrite(sessionId)(IO.blocking {
        val file = terminalEnvelopeFile(sessionId, runId)
        val json = Json.obj(
          "source" -> event.source.asJson,
          "eventType" -> event.eventType.asJson,
          "payload" -> event.payload.asJson,
          "metadata" -> Json.fromJsonObject(event.metadata),
          "correlationId" -> event.correlationId.asJson,
          "blocks" -> event.blocks.asJson
        )
        if os.exists(file) then
          val existing = parser.parse(os.read(file)).fold(throw _, identity)
          if existing != json then
            throw new IllegalStateException(s"Conflicting terminal envelope for session $sessionId, run $runId")
        else
          AtomicJson.writeSyncDurable(file, json.noSpaces)
          AtomicJson.forceParentDir(file)
        file.toString
      })
    })

  /** Missing envelopes return None; unreadable or malformed envelopes fail explicitly. */
  def loadTerminalEnvelope(sessionId: String, runId: String): IO[Option[AgentCommand.ExternalEvent]] =
    IO.blocking {
      val file = terminalEnvelopeFile(sessionId, runId)
      if !os.exists(file) then None
      else
        val decoded = for
          json <- parser.parse(os.read(file))
          cursor = json.hcursor
          source <- cursor.get[String]("source")
          eventType <- cursor.get[String]("eventType")
          payload <- cursor.get[String]("payload")
          metadata <- cursor.get[io.circe.JsonObject]("metadata")
          correlationId <- cursor.get[Option[String]]("correlationId")
          blocks <- cursor.get[Option[List[ContentBlock]]]("blocks")
        yield AgentCommand.ExternalEvent(source, eventType, payload, metadata, correlationId, blocks)
        Some(decoded.fold(throw _, identity))
    }

  def flushIndex: IO[Unit] = saveIndex

  def listSessions: IO[List[SessionMeta]] =
    indexRef.get.map { case (_, sessions, _) =>
      sessions.filter(_.deletedAt.isEmpty).sortBy(-_.updatedAt)
    }

  /** #5140: sessions in the trash (soft-deleted), newest deletion first. */
  def listDeletedSessions: IO[List[SessionMeta]] =
    indexRef.get.map { case (_, sessions, _) =>
      sessions.filter(_.deletedAt.nonEmpty).sortBy(s => -s.deletedAt.getOrElse(0L))
    }

  /**
   * **会话记录是否还在**（存活判据的**数据面单点**；OWNER-GONE 误判修复批
   * 2026-11-06）。
   *
   * 与 [[listSessions]] 的关键差异：`listSessions` 只读**索引**（`_index.json`），
   * 而后台 agent 会话（`delegate-*` / `subtask-*` / `subagent-*` / `workflow-*` /
   * `node-*` / `dispatcher-*` / `external-*` / `dag-*`）**从不登记进索引**——它们
   * 只把 `<id>.json` / `<id>.ui.json` 直接写到盘上（见
   * [[listSessionsIncludeUnindexed]] 的「盘上独有」分支与 `shared.SessionScope`
   * 头注）。所以拿 `listSessions.exists(_.id == x)` 当「会话还在吗」判据，对任一
   * delegate 会话**恒假**——这正是今早「活着的 delegate 被判父会话已消失、
   * 合并槽被关掉」的机理（`agent.SessionLiveness` 是本判据的消费单点）。
   *
   * 判据 = **索引行 ∪ 盘上会话记录**（转录 `<id>.json` / UI `<id>.ui.json` /
   * 侧车 `<id>.meta.json` / 会话目录 `<id>/`）。删除会话（[[deleteSession]]）会
   * 把这四处一并清掉 ⇒ 真删仍然判死（真 OWNER-GONE 不被这条放宽掩盖）。
   *
   * 只读、无副作用；读盘故障 = false（调用方按 fail-open 处置，见 SessionLiveness）。
   */
  def sessionRecordExists(id: String): IO[Boolean] =
    val target = Option(id).map(_.trim).getOrElse("")
    // 会话 id 恒为单段文件名；带路径分隔符的 id 不是合法会话（也绝不落盘探测）。
    if target.isEmpty || target.contains('/') || target.contains('\\') then IO.pure(false)
    else
      indexRef.get.map { case (_, sessions, _) => sessions.exists(_.id == target) }.flatMap {
        case true => IO.pure(true)
        case false =>
          IO.blocking {
            os.exists(sessionFile(target)) ||
            os.exists(uiFile(target)) ||
            os.exists(metaSidecarFile(target)) ||
            os.exists(sessionsDir / target)
          }.handleErrorWith(_ => IO.pure(false))
      }
  end sessionRecordExists

  // Patterns mirror the generators: DelegateTool.scala `delegate-<agent>-<uuid8>`,
  // SubTaskTool.scala `subtask-<uuid8>`, FlowDagExecutor.scala
  // `dag-<flow[:10]>-<nodeId>-<ts6>`. Greedy middles + anchored suffixes keep
  // the parse deterministic when agent/flow/node names contain hyphens.
  private val DelegateId = "^delegate-(.+)-[0-9a-f]{8}$".r
  private val DagId = "^dag-(.+)-([0-9]{6})$".r
  private val SubtaskId = "^subtask-[0-9a-f]{8}$".r

  /** Derive (name, agentName) for an on-disk-only session from its file id. */
  private def unindexedNameAndAgent(id: String): (String, String) =
    id match
      case DelegateId(agent) => (s"$agent (delegate)", agent)
      case SubtaskId() => (s"Subtask ${id.drop("subtask-".length)}", "")
      case DagId(middle, _) =>
        // The flow/node boundary is ambiguous once both contain hyphens; taking
        // the last segment matches the common single-segment nodeId case.
        (s"$middle (flow)", middle.split('-').last)
      case _ => (id, "")

  /**
   * Search-scope session list: indexed sessions ∪ on-disk `.ui.json` files
   * whose id is NOT in the index.
   *
   * Delegate / SubTask / DAG-flow sub-agent sessions write their `.ui.json`
   * directly but never enter the index (recoverOrphans only recovers
   * UUID-named `<id>.json` files, and their ids never match that regex), so
   * `listSessions` — and therefore GET /api/sessions and scope=all search —
   * could not see them even though getUiMessages reads their history fine.
   * This per-request disk scan fills that gap for the search endpoint only:
   * synthesized entries are never added to the index, and `listSessions`
   * (the sidebar path) stays untouched. ~550 files make the scan cheap.
   */
  def listSessionsIncludeUnindexed: IO[List[SessionMeta]] =
    listSessions.flatMap { indexed =>
      // #5140: soft-deleted sessions still own `.ui.json` on disk — exclude them
      // by their index id so the disk scan does not resurrect them as unindexed.
      indexRef.get.flatMap { case (_, allIndexed, _) =>
        val excludedIds = allIndexed.map(_.id).toSet
        dirScanGate
          .flatMap(_.permit.use { _ =>
            IO.blocking {
              val indexedIds = excludedIds
              val out = List.newBuilder[SessionMeta]
              streamSessionsDir { p =>
                val name = p.getFileName.toString
                if name.endsWith(".ui.json") then
                  val id = name.stripSuffix(".ui.json")
                  if id.nonEmpty && !indexedIds.contains(id) && java.nio.file.Files.isRegularFile(p) then
                    val mtime = java.nio.file.Files.getLastModifiedTime(p).toMillis
                    val (sessionName, agent) = unindexedNameAndAgent(id)
                    out += SessionMeta(id, sessionName, mtime, mtime, hasUnread = false, agentName = Some(agent))
                true
              }
              out.result()
            }
          })
          .map(unindexed => (indexed ++ unindexed).sortBy(-_.updatedAt))
      }
    }

  /**
   * **搜索范围会话清单**（会话搜索范围收窄批 2026-11-01，作者 17:29 令「主 agent
   * 的聊天记录搜索只搜主会话，后台 agent 产生的消息一条不出」）。
   *
   * = [[listSessionsIncludeUnindexed]] 再按 [[nebflow.shared.SessionScope]] 收窄到
   * 主会话。收益双向：
   *   - **正确性**：旧全扫引擎（前端 `GET /api/sessions?includeUnindexed=1` + 逐会话
   *     history 扫描）拿到的清单里没有 delegate-/subtask-/subagent-/workflow-/
   *     node-/dispatcher-/external-/dag- 任何一族 ⇒ 后台 agent 消息一个不出（与
   *     索引引擎 / 查询层同一判据，见 SessionScope 头注三个收口点）；
   *   - **成本**：清单从「盘上全部 .ui.json」（开发机实测 6896 个会话，其中 95% 是
   *     后台族）收窄到主会话（实测 347 个 uuid 主会话 + 索引登记项）⇒ 旧全扫不再
   *     逐会话拉 6800 次 history。
   *
   * 兄弟入口不受影响：侧边栏仍读 [[listSessions]]（索引全量，含 index 登记的
   * external-* 会话）；bg-agent / flow 弹窗读 [[listSessionsIncludeUnindexed]]
   * （`includeBgAgents=1` 显式取全量）。
   */
  def listSearchScopeSessions: IO[List[SessionMeta]] =
    listSessionsIncludeUnindexed.map(_.filter(m => nebflow.shared.SessionScope.isMainSession(m.id)))

  /** List folders for a given agent. Old folders (agentName == "") are visible to Nebula only. */
  def listFolders(agentName: String): IO[List[Folder]] =
    indexRef.get.map { case (_, _, folders) =>
      folders.filter { f =>
        f.agentName == agentName || (f.agentName.isEmpty && agentName == MainBotIdentity.Name)
      }
    }

  /** Get folder name by ID. Synchronous lookup from in-memory index. */
  def getFolderName(folderId: String): Option[String] =
    import cats.effect.unsafe.implicits.global
    indexRef.get.map { case (_, _, folders) => folders.find(_.id == folderId).map(_.name) }.unsafeRunSync()

  /** Get parentId for a folder — returns None if folder not found, Some(None) if top-level. */
  def getFolderParentId(folderId: String): Option[Option[String]] =
    import cats.effect.unsafe.implicits.global
    indexRef.get.map { case (_, _, folders) => folders.find(_.id == folderId).map(_.parentId) }.unsafeRunSync()

  /** Get a folder's agent name by ID. Returns None if folder not found. */
  def getFolderAgentName(folderId: String): IO[Option[String]] =
    indexRef.get.map { case (_, _, folders) =>
      folders.find(_.id == folderId).map(_.agentName).filter(_.nonEmpty)
    }

  /** List sessions filtered by agentName. Sessions without agentName match "Nebula". */
  def listSessionsByAgent(agentName: String): IO[List[SessionMeta]] =
    indexRef.get.map { case (_, sessions, _) =>
      sessions
        .filter { s =>
          s.deletedAt.isEmpty && {
            val effective = s.agentName.getOrElse(MainBotIdentity.Name)
            effective == agentName
          }
        }
        .sortBy(-_.updatedAt)
    }

  def getActiveId: IO[String] = indexRef.get.map(_._1)

  def getActiveMeta: IO[Option[SessionMeta]] =
    indexRef.get.map { case (activeId, sessions, _) =>
      sessions.find(s => s.id == activeId && s.deletedAt.isEmpty)
    }

  def getSessionMeta(id: String): IO[Option[SessionMeta]] =
    indexRef.get.map { case (_, sessions, _) =>
      sessions.find(s => s.id == id && s.deletedAt.isEmpty)
    }

  /** Check if a session has non-empty messages on disk. */
  private def hasMessagesOnDisk(id: String): IO[Boolean] =
    IO.blocking {
      val f = sessionFile(id).toIO.toPath
      java.nio.file.Files.exists(f) && java.nio.file.Files.size(f) > 5
    }.handleErrorWith(_ => IO.pure(false))

  def switchSession(id: String): IO[List[Message]] =
    // Flush before taking the message gate: flushPendingMessages takes it itself.
    flushPendingUiWrites *> flushPendingMessages *> messageWriteGate.flatMap(_.permit.use { _ =>
      indexRef.get.flatMap { case (currentId, sessions, _) =>
        if id == currentId then activeMessagesRef.get
        else if !sessions.exists(s => s.id == id && s.deletedAt.isEmpty) then
          IO.raiseError(new RuntimeException(s"Session $id not found"))
        else
          for
            currentMsgs <- activeMessagesRef.get
            _ <-
              if currentId.isEmpty then IO.unit
              else withLegacyWrite(currentId)(saveSessionMessagesLocked(currentId, currentMsgs))
            newMsgs <- loadSessionMessages(id)
            result <- IO.uncancelable { _ =>
              indexRef
                .modify { case (active, currentSessions, folders) =>
                  if active != currentId || !currentSessions.exists(s => s.id == id && s.deletedAt.isEmpty) then
                    ((active, currentSessions, folders), false)
                  else
                    val updated = currentSessions.map(s => if s.id == id then s.copy(hasUnread = false) else s)
                    ((id, updated, folders), true)
                }
                .flatMap {
                  case false => IO.raiseError(new IllegalStateException("Session changed during switch"))
                  case true => activeMessagesRef.set(newMsgs) *> saveIndex.as(newMsgs)
                }
            }
          yield result
      }
    })

  def createSession(
    name: String,
    initialMsgs: List[Message] = Nil,
    agentName: Option[String] = None,
    folderId: Option[String] = None,
    flowName: Option[String] = None,
    safetyMode: String = "confirm-edits",
    sessionKind: Option[String] = None,
    boundTarget: Option[nebflow.shared.BoundTarget] = None
  ): IO[SessionMeta] =
    val id = UUID.randomUUID().toString
    val now = System.currentTimeMillis()
    val meta = SessionMeta(
      id,
      name,
      now,
      now,
      hasUnread = false,
      agentName = agentName,
      folderId = folderId,
      safetyMode = safetyMode,
      flowName = flowName,
      sessionKind = sessionKind,
      boundTarget = boundTarget
    )
    val writeInitialMsgs =
      if initialMsgs.isEmpty then IO.unit
      else saveSessionMessages(id, initialMsgs)
    val writeSidecar =
      // 名字防丢（2026-12-13，作者令 5-5）：建会话即写 sidecar 名字（+ 可选 folderId），
      // 索引整档损坏时名字仍有分片来源；空名不写键（folder 移动等写点不会抹掉它）。
      writeMetaSidecar(id, folderId, name = Some(name).filter(_.trim.nonEmpty))
    writeInitialMsgs *>
      writeSidecar *>
      indexRef.update { case (activeId, sessions, folders) =>
        (activeId, meta :: sessions, folders)
      } *>
      saveIndex *>
      meta.pure[IO]

  end createSession

  /**
   * Get an existing session by ID, or create one with that exact ID.
   * Used to maintain persistent sessions across restarts.
   * Returns (meta, wasCreated).
   */
  def getOrCreateSession(
    id: String,
    name: String,
    agentName: Option[String] = None,
    sessionKind: Option[String] = None
  ): IO[(SessionMeta, Boolean)] =
    indexRef.get.flatMap { case (_, sessions, _) =>
      sessions.find(_.id == id) match
        case Some(meta) => IO.pure((meta, false))
        case None =>
          val now = System.currentTimeMillis()
          val meta =
            SessionMeta(id, name, now, now, hasUnread = false, agentName = agentName, sessionKind = sessionKind)
          indexRef.get.flatMap { case (activeId, sessions, folders) =>
            saveSessionMessages(id, Nil) *>
              indexRef.set((activeId, meta :: sessions, folders)) *> saveIndex *> IO.pure((meta, true))
          }
    }

  /**
   * Fork (branch) a session: create a new session that inherits the full
   * conversation history (LLM messages + UI messages) from the source.
   * Like a git branch — the fork can diverge independently from here.
   */
  def forkSession(sourceId: String, newName: String): IO[SessionMeta] =
    for
      sourceMetaOpt <- getSessionMeta(sourceId)
      sourceMeta <- sourceMetaOpt match
        case Some(m) => IO.pure(m)
        case None => IO.raiseError(new RuntimeException(s"Session not found: $sourceId"))
      sourceMsgs <- loadMessagesForSession(sourceId)
      sourceUi <- loadUiMessages(sourceId)
      newMeta <- createSession(
        newName,
        initialMsgs = sourceMsgs,
        agentName = sourceMeta.agentName,
        folderId = sourceMeta.folderId
      )
      // 台账 #5496：旁路 sidecar 随 fork 复制（sourceUi 已外置的行只带 fcRef，
      // 新会话目录没有对应 sidecar 就会出现「主文件在、旁路丢」的缺口）。
      _ <- FileChangesOffload.copyReferencedSidecars(sessionsDir, sourceId, newMeta.id, sourceUi)
      _ <- saveUiMessages(newMeta.id, sourceUi, shadowDelta = sourceUi)
      // Copy modelRef and bridges so the fork inherits the same configuration
      _ <- indexRef.update { case (activeId, sessions, folders) =>
        val updated = sessions.map(s =>
          if s.id == newMeta.id then s.copy(modelRef = sourceMeta.modelRef, bridges = sourceMeta.bridges)
          else s
        )
        (activeId, updated, folders)
      } *> saveIndex
    yield newMeta.copy(modelRef = sourceMeta.modelRef, bridges = sourceMeta.bridges)

  /**
   * Atomically ensure a singleton session exists for the given agentName.
   *
   * Unlike createSession (which always appends), this guarantees at most one session
   * per agentName even under concurrent calls — the existence check and the index
   * mutation happen in a single `indexRef.modify`, so two concurrent invocations can
   * never both observe "missing" and both create.
   *
   * Used to guarantee a singleton agent has exactly one persistent session. Returns (meta, wasCreated).
   */
  def ensureAgentSession(agentName: String): IO[(SessionMeta, Boolean)] =
    // modify is an atomic read-modify-write: the decide-to-create and the state
    // update happen in one step, closing the TOCTOU window that listSessions + createSession had.
    // Multiple sessions per agent are the NORMAL shape of the main-window conversation
    // list (every frontend "New Session" is tagged with the root agent — modal.js
    // getTargetAgent), so the multiple-match leg SELECTS the newest as this agent's
    // representative and NEVER prunes siblings from the index. The old prune
    // (boot-coldstart batch 2026-10-30, author report "history disappeared after
    // chatting one round") erased every conversation but the newest from the
    // sidebar on EVERY boot while the message files survived on disk.
    // Returns (meta, action) where action is "created" | "claimed" | "exists".
    indexRef
      .modify { case (activeId, sessions, folders) =>
        val matching = sessions.filter(s => s.agentName.contains(agentName) && s.deletedAt.isEmpty)
        matching match
          case Nil =>
            // No session for this agent yet. Before creating a brand-new one, try
            // to adopt a legacy session that has no agentName (e.g. an old "Default
            // Session" from the multi-session era) so the user keeps their history.
            // The persisted ACTIVE session is tried first: claiming a different
            // agentless session and then re-homing activeId (ensureActiveAgentSession)
            // used to silently strand the user on another conversation at boot.
            sessions
              .find(s => s.id == activeId && s.agentName.isEmpty && s.deletedAt.isEmpty)
              .orElse(sessions.find(s => s.agentName.isEmpty && s.deletedAt.isEmpty)) match
              case Some(legacy) =>
                val claimed = legacy.copy(agentName = Some(agentName), name = agentName)
                val claimedSessions = sessions.map(s => if s.id == legacy.id then claimed else s)
                ((activeId, claimedSessions, folders), (claimed, "claimed"))
              case None =>
                val id = UUID.randomUUID().toString
                val now = System.currentTimeMillis()
                val meta = SessionMeta(id, agentName, now, now, hasUnread = false, agentName = Some(agentName))
                ((activeId, meta :: sessions, folders), (meta, "created"))
          case one :: Nil =>
            ((activeId, sessions, folders), (one, "exists"))
          case multiple =>
            // SELECT-only dedup (boot-coldstart batch 2026-10-30): multiples are
            // normal (each main-window conversation is tagged with the root agent),
            // so pruning them from the index hid every conversation but the newest
            // from the sidebar on every boot. Return the newest as this agent's
            // representative; the index stays untouched (action "exists" ⇒ no flush).
            val keeper = multiple.maxBy(_.updatedAt)
            ((activeId, sessions, folders), (keeper, "exists"))
        end match
      }
      .flatMap { case (meta, action) =>
        // Persist: always save the index when we created/claimed sessions.
        val persist =
          if action == "exists" then IO.unit
          else
            // Only initialize an empty message file for truly new sessions. The
            // "claimed" action adopts a legacy session — its .json already exists
            // and must NOT be overwritten (that would erase the user's history).
            val init = if action == "created" then saveSessionMessages(meta.id, Nil) else IO.unit
            init *>
              saveIndex *>
              logger.info(s"ensureAgentSession($agentName): $action, session=${meta.id}, flushed index") *>
              notifySessionChanged(meta.id)
        persist.as((meta, action != "exists"))
      }

  /**
   * Ensure a session exists for `agentName` AND that it is the active session.
   *
   * Boot no longer HIJACKS a valid active session (boot-coldstart batch
   * 2026-10-30, author report "history disappeared after chatting one round —
   * like an accidental new session"): the previous unconditional
   * `switchSession(keeper)` re-homed the active conversation to the agent's
   * newest session on EVERY restart, so the frontend (which applies the pushed
   * activeId silently with a full chat wipe) showed a different/empty
   * conversation. Now the switch happens only when the persisted activeId is
   * empty or no longer names an indexed session (orphaned/invalid); a live
   * user session — agentless, root-agent, or sub-agent — keeps its place.
   * Sub-agent sessions are created separately by the flow runtime and never
   * made active here.
   *
   * Reuses `ensureAgentSession` (existence + selection + legacy adoption) and
   * `switchSession` (flush outgoing writes, load incoming messages, persist
   * index) rather than reimplementing those steps.
   */
  def ensureActiveAgentSession(agentName: String): IO[SessionMeta] =
    for
      (meta, _) <- ensureAgentSession(agentName)
      activeId <- getActiveId
      sessions <- listSessions
      // Only switch when the persisted active session is gone (invalid/orphaned).
      // switchSession no-ops on the same id, but we short-circuit to avoid the
      // disk flush round-trip in the common case (already active at startup).
      activeValid = activeId.nonEmpty && sessions.exists(_.id == activeId)
      _ <- if activeValid then IO.unit else switchSession(meta.id).void
    yield meta

  def deleteSession(id: String): IO[Unit] =
    withLegacyWrite(id)(deleteSessionData(id))

  private def deleteSessionData(id: String): IO[Unit] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        // Get the agent name of the session being deleted
        val deletedAgent = sessions.find(_.id == id).flatMap(_.agentName)
        val updated = sessions.filterNot(_.id == id)
        val newActiveId =
          if id == activeId then
            // Pick the most recently updated session from the SAME agent only,
            // to prevent cross-agent activeId contamination
            updated
              .filter { s =>
                val effectiveAgent = s.agentName
                s.deletedAt.isEmpty && effectiveAgent == deletedAgent
              }
              .maxByOption(_.updatedAt)
              .map(_.id)
              .getOrElse("")
          else activeId
        ((newActiveId, updated, folders), (id == activeId, newActiveId))
      }
      .flatMap { case (wasActive, newActiveId) =>
        // Cancel any pending debounced writes for this session (no point writing then deleting)
        dirtyMsgSessions.update(_ - id) *> pendingMsgs.update(_ - id) *>
          IO.blocking {
            // Remove session data files
            val f = sessionFile(id)
            if os.exists(f) then os.remove(f)
            // Remove meta sidecar
            val mf = metaSidecarFile(id)
            if os.exists(mf) then os.remove(mf)
            // Remove task directory
            val td = tasksDir / id
            if os.exists(td) then os.remove.all(td)
            // Remove uploaded attachments directory
            val ud = PathUtil.dataRoot / "uploads" / id
            if os.exists(ud) then os.remove.all(ud)
            // 媒体查看器统一索引（P7）：同步清理该会话的媒体出现行 / 位置 / 水位。
            // #6354 门禁回归（train2 整合尖端）：删除侧媒体清理绝不物化 memory.db——
            // 半成品库会把 /api/search/chat 翻到 RecallEngine 半边 ⇒ 503（详见
            // MediaIndexStore.deleteSessionMediaIfPresent 注释）。
            try nebflow.core.media.MediaIndexStore.deleteSessionMediaIfPresent(PathUtil.dataRoot, id)
            catch case _: Throwable => ()
              // #38 Layer C (2026-09-01): tool-results 目录（M3 落盘的超大结果
              // 全文）随会话删除——此前残留，重启后 recoverOrphans 无从知道，
              // 但磁盘上永久占着空间；一并删除保证「删干净」。
            val trd = PathUtil.dataRoot / "tool-results" / id
            if os.exists(trd) then os.remove.all(trd)
            // 消息身份牌映射（msgtokens 批 2026-10-31）：<sid>/msg-tokens.jsonl 随会话
            // 删除——映射以会话为权威载体，会话没了映射即孤儿（boot 对账兜底清，
            // 此处删除面一次收净）。
            val mt = sessionsDir / id / "msg-tokens.jsonl"
            if os.exists(mt) then os.remove(mt)
          } *> deleteUiMessages(id) *> (if wasActive && newActiveId.nonEmpty then
                                          loadSessionMessages(newActiveId).flatMap(msgs => activeMessagesRef.set(msgs))
                                        else IO.unit) *> TurnStateStore.clear(id) *> saveIndex
      }

  /**
   * #5140: soft-delete a conversation — set `deletedAt`, hide it from the normal
   * list, and keep its files on disk until the 7-day TTL purge. If it was the
   * active session, re-home `activeId` to the newest non-deleted session of the
   * same agent. Returns `None` when the id is unknown or already deleted.
   */
  def softDeleteSession(id: String, nowMs: Long = System.currentTimeMillis()): IO[Option[SessionMeta]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        sessions.find(s => s.id == id && s.deletedAt.isEmpty) match
          case None => ((activeId, sessions, folders), None)
          case Some(meta) =>
            val deleted = meta.copy(
              deletedAt = Some(nowMs),
              archived = None,
              archivedAt = None,
              hasUnread = false
            )
            val updated = sessions.map(s => if s.id == id then deleted else s)
            val newActiveId =
              if id == activeId then
                updated
                  .filter(s => s.deletedAt.isEmpty && s.agentName == meta.agentName)
                  .maxByOption(_.updatedAt)
                  .map(_.id)
                  .getOrElse("")
              else activeId
            ((newActiveId, updated, folders), Some((deleted, id == activeId, newActiveId)))
      }
      .flatMap {
        case None => IO.pure(None)
        case Some((deleted, wasActive, newActiveId)) =>
          dirtyMsgSessions.update(_ - id) *> pendingMsgs.update(_ - id) *>
            TurnStateStore.clear(id) *>
            (if wasActive then
               if newActiveId.nonEmpty then
                 loadSessionMessages(newActiveId).flatMap(msgs => activeMessagesRef.set(msgs))
               else activeMessagesRef.set(Nil)
             else IO.unit) *>
            saveIndex.as(Some(deleted))
      }

  /** #5140: restore a soft-deleted conversation back to the normal session list. */
  def restoreSession(id: String): IO[Option[SessionMeta]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        sessions.find(s => s.id == id && s.deletedAt.nonEmpty) match
          case None => ((activeId, sessions, folders), None)
          case Some(meta) =>
            val restored = meta.copy(deletedAt = None)
            val updated = sessions.map(s => if s.id == id then restored else s)
            ((activeId, updated, folders), Some(restored))
      }
      .flatTap {
        case Some(_) => saveIndex
        case None => IO.unit
      }

  /**
   * #5140: purge soft-deleted conversations whose TTL has elapsed
   * (`nowMs - deletedAt >= ttlMs`). Standard/temp sessions are physically
   * removed via [[deleteSessionData]]; resident bot sessions keep their
   * `SessionMeta` (botId binding) and only lose their history. Returns the ids
   * that were purged.
   */
  def purgeExpiredDeleted(
    nowMs: Long = System.currentTimeMillis(),
    ttlMs: Long = SessionStore.deletedTtlMs
  ): IO[List[String]] =
    listDeletedSessions.flatMap { deleted =>
      val expired = deleted.filter(m => m.deletedAt.exists(ts => nowMs - ts >= ttlMs))
      expired
        .foldLeft(IO.pure(List.empty[String])) { (accIO, meta) =>
          accIO.flatMap(acc => purgeDeletedOne(meta).as(meta.id :: acc))
        }
        .map(_.reverse)
    }

  private def purgeDeletedOne(meta: SessionMeta): IO[Unit] =
    if meta.sessionKind.contains("bot") then
      clearSessionHistoryData(meta.id) *>
        indexRef.update { case (activeId, sessions, folders) =>
          val updated = sessions.map(s => if s.id == meta.id then s.copy(deletedAt = None) else s)
          (activeId, updated, folders)
        } *> saveIndex
    else deleteSessionData(meta.id)

  /**
   * Clear a session's messages, UI history, turn state, and conversation context
   * while preserving the SessionMeta entry (used by resident Bot clear-history).
   */
  def clearSessionHistory(id: String): IO[Unit] =
    withLegacyWrite(id)(clearSessionHistoryData(id))

  private def clearSessionHistoryData(id: String): IO[Unit] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        val updated = sessions.map(s => if s.id == id then s.copy(hasUnread = false) else s)
        ((activeId, updated, folders), id == activeId)
      }
      .flatMap { isActive =>
        dirtyMsgSessions.update(_ - id) *> pendingMsgs.update(_ - id) *>
          IO.blocking {
            val f = sessionFile(id)
            if os.exists(f) then os.remove(f)
            val td = tasksDir / id
            if os.exists(td) then os.remove.all(td)
            val ud = PathUtil.dataRoot / "uploads" / id
            if os.exists(ud) then os.remove.all(ud)
            // 媒体查看器统一索引（P7）：清空历史同步清媒体行。
            // #6354 门禁回归（train2 整合尖端）：删除侧媒体清理绝不物化 memory.db——
            // 半成品库会把 /api/search/chat 翻到 RecallEngine 半边 ⇒ 503（详见
            // MediaIndexStore.deleteSessionMediaIfPresent 注释）。
            try nebflow.core.media.MediaIndexStore.deleteSessionMediaIfPresent(PathUtil.dataRoot, id)
            catch case _: Throwable => ()
            val trd = PathUtil.dataRoot / "tool-results" / id
            if os.exists(trd) then os.remove.all(trd)
            val mt = sessionsDir / id / "msg-tokens.jsonl"
            if os.exists(mt) then os.remove(mt)
          } *> deleteUiMessages(id) *>
          (if isActive then activeMessagesRef.set(Nil) else IO.unit) *>
          TurnStateStore.clear(id) *>
          saveIndex
      }

  /**
   * 已读/未读标记（高频写点）。落盘走 [[saveIndexCoalesced]]：2s 窗口合并 + 在
   * durability 点（[[flushPendingIndex]]）落盘，不逐条 fsync 整档索引（作者令 5-4）。
   */
  def setSessionUnread(id: String, unread: Boolean): IO[Option[SessionMeta]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        var matched: Option[SessionMeta] = None
        val updated = sessions.map { s =>
          if s.id == id then
            val next = s.copy(hasUnread = unread)
            matched = Some(next)
            next
          else s
        }
        ((activeId, updated, folders), matched)
      }
      .flatTap {
        case Some(_) => saveIndexCoalesced
        case None => IO.unit
      }

  def markUnread(id: String): IO[Unit] =
    setSessionUnread(id, unread = true).void

  /**
   * 改名（人工改名与自动起名同走此口）。除索引外**同步写 sidecar 名字**
   * （名字防丢批 2026-12-13，作者令 5-5）：索引整档坏掉时，孤儿恢复腿从
   * `<id>.meta.json` 取回真名而不是造 `"Recovered Session"`。
   */
  def renameSession(id: String, newName: String): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == id then s.copy(name = newName) else s)
      (activeId, updated, folders)
    } *> saveIndex *> writeMetaSidecarName(id, newName)

  /** 只更新 sidecar 里的名字，保留 folderId / slotModelPin。 */
  private def writeMetaSidecarName(id: String, name: String): IO[Unit] =
    writeMetaSidecar(id, readMetaSidecar(id), name = Some(name).filter(_.trim.nonEmpty))

  /**
   * Persist session archive state (`archived` / `archivedAt`) to `sessions/_index.json`.
   * Preserves existing `archivedAt` when re-archiving an already-archived session,
   * and clears both fields when unarchiving.
   */
  def setSessionArchived(
    id: String,
    archived: Boolean,
    nowMs: Long = System.currentTimeMillis()
  ): IO[Option[SessionMeta]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        var matched: Option[SessionMeta] = None
        val updated = sessions.map { s =>
          if s.id == id && s.deletedAt.isEmpty then
            val next =
              if archived then
                s.copy(
                  archived = Some(true),
                  archivedAt = s.archivedAt.filter(_ => s.archived.contains(true)).orElse(Some(nowMs))
                )
              else s.copy(archived = None, archivedAt = None)
            matched = Some(next)
            next
          else s
        }
        ((activeId, updated, folders), matched)
      }
      .flatTap {
        case Some(_) => saveIndex
        case None => IO.unit
      }

  def updateSessionModel(id: String, modelRef: Option[String]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == id then s.copy(modelRef = modelRef) else s)
      (activeId, updated, folders)
    } *> saveIndex

  def updateSessionThinking(id: String, thinking: Option[nebflow.shared.ThinkingConfig]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == id then s.copy(thinking = thinking) else s)
      (activeId, updated, folders)
    } *> saveIndex

  def updateSessionSafetyMode(id: String, mode: Option[SafetyMode]): IO[Unit] =
    val modeStr = mode.map(SafetyMode.toString)
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == id then s.copy(safetyModeOverride = modeStr) else s)
      (activeId, updated, folders)
    } *> saveIndex

  /**
   * ctxthresh 批（2026-09-15 方案 A）：会话级压缩阈值比例覆盖的**持久态**写入——
   * `SessionMeta.compactThresholdRatio` → `<dataRoot>/sessions/_index.json`，与
   * [[updateSessionModel]] 同形同列（同一「会话级覆盖」形态）。
   *
   * 🔴 **不参与启动清零**：与 `modelRef` 不同，本键**没有**镜像
   * [[clearAllSessionModels]] 的路径（作者卡答采纳设计 §9-O4(a)：比例是纯标量，
   * 无「旧配置快照」陈旧风险）⇒ 跨重启保留、用户显式设定不失效。
   *
   * `None` = 清除覆盖（恢复默认 = 回现值函数）。
   */
  def updateSessionCompactThreshold(id: String, ratio: Option[Double]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == id then s.copy(compactThresholdRatio = ratio) else s)
      (activeId, updated, folders)
    } *> saveIndex

  /**
   * Clear all per-session model overrides. Called at startup so every session
   * follows the global fallback order after a restart.
   */
  def clearAllSessionModels(): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(_.copy(modelRef = None))
      (activeId, updated, folders)
    } *> saveIndex

  /**
   * Bound-temp-session standard §2: persist the session's bound object
   * (anchor updates, context injection params, ...). Returns the updated meta
   * when the session exists.
   */
  def updateSessionBoundTarget(
    id: String,
    boundTarget: Option[nebflow.shared.BoundTarget]
  ): IO[Option[SessionMeta]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        var matched: Option[SessionMeta] = None
        val updated = sessions.map { s =>
          if s.id == id then
            val next = s.copy(boundTarget = boundTarget)
            matched = Some(next)
            next
          else s
        }
        ((activeId, updated, folders), matched)
      }
      .flatTap(res => if res.isDefined then saveIndex else IO.unit)

  def updateSessionBridge(id: String, platform: String, config: Option[Json]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map { s =>
        if s.id == id then
          val newBridges = config match
            case Some(c) => s.bridges.updated(platform, c)
            case None => s.bridges - platform
          s.copy(bridges = newBridges)
        else s
      }
      (activeId, updated, folders)
    } *> saveIndex

  // ── 2026-09-13（permshield S1）已删除：`setSafetyMode` / `getSafetyMode` ─────────
  //
  // 这两个方法写/读 `sessions/_index.json` 的逐会话 `safetyMode` 键。2026-09-12 起
  // 它们已被标 `@deprecated（非权威）`+「新代码不得调用」（调用点 = 0）；作者
  // 2026-09-13 重裁「候选 B」后档位只有 **应用级持久** 一个来源
  // （`nebflow.json` → `safety.defaultMode`，见 `core/permissions.scala`），
  // 故一并删除，使"会话持有权威档位"在类型上不可能（零悬空引用）。
  //
  // 🔴 数据面无副作用：删除的只是**写入/读取方法**，`SessionMeta.safetyMode` 字段与
  // 其 Encoder/Decoder 原样保留 ⇒ `_index.json` 的存量字节仍逐字不动（读时忽略）。

  /** Persist git branch change so it survives restarts. */
  def updateGitBranch(id: String, branch: Option[String]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == id then s.copy(gitBranch = branch) else s)
      (activeId, updated, folders)
    } *> saveIndex

  /**
   * Bot unify Phase 1: promote an existing (or newly created) session to a Bot session
   * in-place without touching message history files.
   *
   * `sessionKind`（动态头像 B1）：默认 `Some("bot")` = 原有语义；调用方带
   * `sessionKind = Some("temp")` 时只写归属（`botId`）而**不动** kind —— 宠物/
   * Bot 制作会话是 temp 会话，不占 Bot 本体会话那口。
   */
  def promoteToBotSession(
    id: String,
    botId: String,
    name: Option[String] = None,
    sessionKind: Option[String] = Some("bot")
  ): IO[Option[SessionMeta]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        var matched: Option[SessionMeta] = None
        val updated = sessions.map { s =>
          if s.id == id then
            val next = s.copy(
              sessionKind = sessionKind,
              botId = Some(botId),
              name = name.map(_.trim).filter(_.nonEmpty).getOrElse(s.name),
              updatedAt = System.currentTimeMillis()
            )
            matched = Some(next)
            next
          else s
        }
        ((activeId, updated, folders), matched)
      }
      .flatTap(res => if res.isDefined then saveIndex else IO.unit)

  /**
   * Find the legacy Nebula main session (non-background, `sessionKind` unset, agentName empty or Nebula),
   * preferring `preferredId` / active session when it matches.
   */
  def findLegacyRootSession(preferredId: Option[String] = None): IO[Option[SessionMeta]] =
    indexRef.get.map { case (activeId, sessions, _) =>
      def isLegacyMain(s: SessionMeta): Boolean =
        s.sessionKind.isEmpty &&
          nebflow.shared.SessionScope.isMainSession(s.id) &&
          s.agentName.forall(_ == nebflow.actor.MainBotIdentity.Name)

      val byPreferred = preferredId.flatMap(pid => sessions.find(s => s.id == pid && isLegacyMain(s)))
      val byActive = Option(activeId)
        .map(_.trim)
        .filter(_.nonEmpty)
        .flatMap(aid => sessions.find(s => s.id == aid && isLegacyMain(s)))
      byPreferred.orElse(byActive).orElse(sessions.find(isLegacyMain))
    }

  // ===== Folder Management =====

  def createFolder(name: String, parentId: Option[String] = None, agentName: String = ""): IO[Folder] =
    val id = UUID.randomUUID().toString
    val now = System.currentTimeMillis()
    val folder = Folder(id, name, parentId, agentName, projectRoot = None, now, now)
    indexRef.update { case (activeId, sessions, folders) =>
      (activeId, sessions, folder :: folders)
    } *> saveIndex *> IO.pure(folder)

  /** Set projectRoot on any folder. Nearest ancestor's projectRoot takes precedence. */
  def setFolderProjectRoot(folderId: String, projectRoot: Option[String]): IO[Either[String, Unit]] =
    indexRef
      .modify { case (activeId, sessions, folders) =>
        folders.find(_.id == folderId) match
          case None => ((activeId, sessions, folders), Left(s"Folder $folderId not found"))
          case Some(_) =>
            val updated = folders.map(f =>
              if f.id == folderId then f.copy(projectRoot = projectRoot, updatedAt = System.currentTimeMillis()) else f
            )
            ((activeId, sessions, updated), Right(()))
      }
      .flatMap {
        case Right(_) => saveIndex.as(Right(()))
        case err => IO.pure(err)
      }

  /**
   * Resolve effective projectRoot: walk from the session's folder up to the root,
   * returning the first (nearest) non-empty projectRoot.
   */
  def resolveProjectRoot(folderId: Option[String]): IO[Option[String]] =
    folderId match
      case None => IO.pure(None)
      case Some(fid) =>
        indexRef.get.map { case (_, _, folders) =>
          // Walk up: nearest folder with a projectRoot wins
          def findNearest(id: String): Option[String] =
            folders.find(_.id == id) match
              case None => None
              case Some(f) =>
                f.projectRoot.filter(_.nonEmpty) match
                  case Some(pr) => Some(pr)
                  case None =>
                    f.parentId match
                      case Some(pid) => findNearest(pid)
                      case None => None
          findNearest(fid)
        }

  def renameFolder(id: String, newName: String): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated =
        folders.map(f => if f.id == id then f.copy(name = newName, updatedAt = System.currentTimeMillis()) else f)
      (activeId, sessions, updated)
    } *> saveIndex

  def deleteFolder(id: String): IO[Unit] =
    indexRef.modify { case (activeId, sessions, folders) =>
      // Collect all descendant folder IDs (children, grandchildren, etc.)
      def descendantIds(folderId: String, all: List[Folder]): Set[String] =
        val children = all.filter(_.parentId == Some(folderId)).map(_.id).toSet
        children ++ children.flatMap(c => descendantIds(c, all))

      val idsToRemove = Set(id) ++ descendantIds(id, folders)

      // Remove folders
      val updatedFolders = folders.filterNot(f => idsToRemove.contains(f.id))
      // Move sessions in deleted folders to root
      val updatedSessions = sessions.map { s =>
        if s.folderId.exists(idsToRemove.contains) then s.copy(folderId = None, updatedAt = System.currentTimeMillis())
        else s
      }
      ((activeId, updatedSessions, updatedFolders), ())
    } *> saveIndex

  // NOTE: moving to a folder is reorganization — must not touch updatedAt (interaction timestamp)
  def moveSessionToFolder(sessionId: String, folderId: Option[String]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      val updated = sessions.map(s => if s.id == sessionId then s.copy(folderId = folderId) else s)
      (activeId, updated, folders)
    } *> saveIndex *> writeMetaSidecar(sessionId, folderId)

  def moveFolder(folderId: String, parentId: Option[String]): IO[Unit] =
    indexRef.update { case (activeId, sessions, folders) =>
      // Prevent circular: cannot move a folder into itself or one of its descendants
      def descendantIds(id: String, all: List[Folder]): Set[String] =
        val children = all.filter(_.parentId == Some(id)).map(_.id).toSet
        children ++ children.flatMap(c => descendantIds(c, all))
      val invalidParents = Set(folderId) ++ descendantIds(folderId, folders)
      if parentId.exists(invalidParents.contains) then (activeId, sessions, folders) // no-op on circular
      else
        val updated = folders.map(f =>
          if f.id == folderId then f.copy(parentId = parentId, updatedAt = System.currentTimeMillis()) else f
        )
        (activeId, sessions, updated)
    } *> saveIndex

  // ============================================================
  // Cloud Sync Integration
  // ============================================================

  /** List all folders (for cloud sync — includes all agents' folders). */
  def listAllFolders: IO[List[Folder]] =
    indexRef.get.map { case (_, _, folders) => folders }

  /**
   * Merge cloud session index into local. Sessions and folders are deduplicated by ID;
   * the copy with the newer `updatedAt` wins. New sessions from cloud are added locally.
   */
  def mergeCloudIndex(cloudSessions: List[SessionMeta], cloudFolders: List[Folder]): IO[Unit] =
    indexRef
      .modify { case (activeId, localSessions, localFolders) =>
        val sessionMap = scala.collection.mutable.LinkedHashMap.empty[String, SessionMeta]
        for s <- localSessions do sessionMap(s.id) = s
        for cs <- cloudSessions do
          sessionMap.get(cs.id) match
            case Some(existing) if existing.updatedAt >= cs.updatedAt => // keep local
            case _ => sessionMap(cs.id) = cs
        val mergedSessions = sessionMap.values.toList

        val folderMap = scala.collection.mutable.LinkedHashMap.empty[String, Folder]
        for f <- localFolders do folderMap(f.id) = f
        for cf <- cloudFolders do
          folderMap.get(cf.id) match
            case Some(existing) if existing.updatedAt >= cf.updatedAt => // keep local
            case _ => folderMap(cf.id) = cf
        val mergedFolders = folderMap.values.toList

        val changed = mergedSessions.length != localSessions.length ||
          mergedFolders.length != localFolders.length ||
          mergedSessions.exists(ms => localSessions.find(_.id == ms.id).exists(_.updatedAt != ms.updatedAt))

        ((activeId, mergedSessions, mergedFolders), changed)
      }
      .flatMap { changed =>
        if changed then saveIndex else IO.unit
      }

  /**
   * Overwrite local session data with data pulled from cloud.
   * Updates messages, UI messages, and bumps updatedAt in the index.
   * Does NOT trigger the sessionChanged hook (this is a pull, not a local edit).
   */
  def setSessionFromCloud(sessionId: String, messages: List[Message], uiMessages: List[UiMessage]): IO[Unit] =
    for
      _ <- saveSessionMessages(sessionId, messages)
      _ <- saveUiMessages(sessionId, uiMessages, shadowDelta = uiMessages)
      _ <- indexRef.update { case (activeId, sessions, folders) =>
        val now = System.currentTimeMillis()
        val updated = sessions.map(s => if s.id == sessionId then s.copy(updatedAt = now) else s)
        (activeId, updated, folders)
      }
      activeId <- getActiveId
      _ <- if activeId == sessionId then activeMessagesRef.set(messages) else IO.unit
    yield ()

  // ============================================================
  // Session Merge — WeChat-like sync with conflict resolution
  // ============================================================

  /** Compute a content fingerprint for a Message (role + serialized content). */
  private def messageFingerprint(m: Message): String =
    val contentJson = m.content match
      case Left(text) => text
      case Right(blocks) => blocks.asJson.noSpaces
    s"${m.role.name}:$contentJson"

  /**
   * Merge local and cloud messages into a single deduplicated list.
   * Strategy: union by content fingerprint (role + content), sort by timestamp.
   * When two messages have the same fingerprint, keep the one with the earlier timestamp
   * (they contain the same content; earlier timestamp is the original creation time).
   */
  private[core] def mergeMessages(local: List[Message], cloud: List[Message]): List[Message] =
    if cloud.isEmpty then local
    else if local.isEmpty then cloud
    else
      val seen = scala.collection.mutable.LinkedHashMap.empty[String, Message]
      for m <- local ++ cloud do
        val fp = messageFingerprint(m)
        seen.get(fp) match
          case Some(existing) =>
            // Keep the one with earlier timestamp (original creation)
            if m.timestamp < existing.timestamp then seen(fp) = m
          case None => seen(fp) = m
      seen.values.toList.sortBy(_.timestamp)

  /**
   * Merge local and cloud UiMessages.
   * Strategy: take whichever side has more entries (the more complete rendering history).
   * If equal length, prefer local (avoids unnecessary UI changes).
   */
  private[core] def mergeUiMessages(local: List[UiMessage], cloud: List[UiMessage]): List[UiMessage] =
    if cloud.length > local.length then cloud else local

  /**
   * Result of a session merge: the merged data plus a flag indicating whether
   * anything actually changed (i.e. cloud contributed new content).
   */
  case class MergeResult(messages: List[Message], uiMessages: List[UiMessage], changed: Boolean)

  /**
   * Merge cloud session data into local. Unlike setSessionFromCloud (which replaces),
   * this unions messages from both sides, deduplicating by content fingerprint.
   * Handles the "first connection" scenario where both devices accumulated
   * different records independently.
   *
   * Returns MergeResult so the caller can decide whether to push back.
   * Does NOT trigger the sessionChanged hook.
   */
  def mergeSessionFromCloud(
    sessionId: String,
    cloudMessages: List[Message],
    cloudUiMessages: List[UiMessage]
  ): IO[MergeResult] =
    for
      localMsgs <- loadSessionMessages(sessionId)
      mergedMsgs = mergeMessages(localMsgs, cloudMessages)
      uiResult <- getAppendSemaphore(sessionId).flatMap(_.permit.use { _ =>
        loadUiMessages(sessionId).flatMap { localUi =>
          val mergedUi = mergeUiMessages(localUi, cloudUiMessages)
          val uiChanged = mergedUi.length != localUi.length
          (if uiChanged then saveUiMessagesUnlocked(sessionId, mergedUi, shadowDelta = mergedUi.drop(localUi.length))
           else IO.unit).as((mergedUi, uiChanged))
        }
      })
      (mergedUi, uiChanged) = uiResult
      changed = mergedMsgs.length != localMsgs.length || uiChanged
      _ <-
        if changed then
          for
            _ <- saveSessionMessages(sessionId, mergedMsgs)
            _ <- indexRef.update { case (activeId, sessions, folders) =>
              val now = System.currentTimeMillis()
              val updated = sessions.map(s => if s.id == sessionId then s.copy(updatedAt = now) else s)
              (activeId, updated, folders)
            }
            aid <- getActiveId
            _ <- if aid == sessionId then activeMessagesRef.set(mergedMsgs) else IO.unit
          yield ()
        else IO.unit
    yield MergeResult(mergedMsgs, mergedUi, changed)

  // ============================================================
  // UI Messages (frontend rendering history)
  // ============================================================

  private def uiFile(id: String): os.Path = sessionsDir / s"$id.ui.json"
  private def uiIdxFile(id: String): os.Path = sessionsDir / s"$id.ui.idx"

  /** Current monotonic cache revision for `sessionId` (0 if never cached/mutated). */
  def uiCacheRevision(sessionId: String): IO[Long] =
    uiCacheState.get.map(_.revisionOf(sessionId))

  /** Current (windowVersion, trimVersion) for `sessionId`. */
  def uiHistoryVersions(sessionId: String): IO[(Long, Long)] =
    uiCacheState.get.map(st => (st.revisionOf(sessionId), st.trimVersionOf(sessionId)))

  // ── OOM 根因修复（2026-12-16）：流式目录扫描 + 隔离索引 + 预览缓存/单飞 ─────

  /**
   * Stream `sessionsDir` one entry at a time via `Files.newDirectoryStream`.
   * NEVER call `os.list(sessionsDir)` on this directory again: the 2026-12-16
   * OOMs came from materializing all ~45k entries into `IndexedSeq[os.Path]`
   * (~20MB shallow heap per call) on every missing-ui history load.
   * The visitor returns `true` to continue, `false` to stop early (stream is
   * closed immediately).
   */
  private def streamSessionsDir(visit: java.nio.file.Path => Boolean): Unit =
    if os.exists(sessionsDir) then
      sessionsDirScanCount.incrementAndGet()
      val stream = java.nio.file.Files.newDirectoryStream(sessionsDir.toNIO)
      try
        val it = stream.iterator()
        var keep = true
        while keep && it.hasNext do keep = visit(it.next())
      finally stream.close()

  private def rememberQuarantinedUiId(id: String): Unit =
    quarantineLock.synchronized {
      if quarantinedUiIdsCache != null then quarantinedUiIdsCache += id
    }

  /** Quarantined `.ui.json` session ids, built once by streaming the directory. */
  private def quarantinedUiIds: Set[String] =
    val cached = quarantinedUiIdsCache
    if cached != null then cached
    else
      quarantineLock.synchronized {
        if quarantinedUiIdsCache == null then quarantinedUiIdsCache = scanQuarantinedUiIds()
        quarantinedUiIdsCache
      }

  private def scanQuarantinedUiIds(): Set[String] =
    val out = scala.collection.mutable.HashSet.empty[String]
    val marker = ".ui.json.corrupt-"
    try
      streamSessionsDir { p =>
        val name = p.getFileName.toString
        val idx = name.lastIndexOf(marker)
        if idx > 0 && idx + marker.length < name.length then out += name.substring(0, idx)
        true
      }
    catch case e: Throwable => logger.warnSync(s"quarantine index scan failed: ${e.getMessage}")
    out.toSet

  private def hasQuarantinedUiFile(id: String): Boolean =
    os.exists(sessionsDir) && quarantinedUiIds.contains(id)

  private[core] def hasQuarantinedUiFileForTest(id: String): Boolean = hasQuarantinedUiFile(id)

  /**
   * Session-list preview (`lastPreview`) for bot/temp sessions:
   *  - missing `.ui.json` ⇒ `None` immediately (no history load, no scan);
   *  - cached by (mtimeMs, size, in-memory cache revision);
   *  - concurrent calls for the same session + key share ONE in-flight load;
   *  - cold loads run under the global `PreviewLoadConcurrency` gate.
   */
  def lastUiPreview(sessionId: String, fallbackTimestamp: Long): IO[Option[(String, Long)]] =
    uiPreviewKey(sessionId).flatMap {
      case None => IO.pure(None)
      case Some(key) =>
        uiPreviewCache.get.flatMap { cache =>
          cache.get(sessionId, key) match
            case Some(cached) => IO.pure(cached)
            case None =>
              cats.effect.Deferred[IO, Either[Throwable, Option[(String, Long)]]].flatMap { fresh =>
                val ticket = new Object
                inFlightUiPreviews
                  .modify { m =>
                    m.get(sessionId) match
                      case Some((existingKey, existing, _)) if existingKey == key => (m, Left(existing))
                      case _ => (m.updated(sessionId, (key, fresh, ticket)), Right(fresh))
                  }
                  .flatMap {
                    case Left(existing) => existing.get.rethrow
                    case Right(leader) =>
                      val run = previewLoadGate
                        .flatMap(_.permit.use { _ =>
                          beforePreviewCompute(sessionId) *>
                            IO { uiPreviewComputeCount.incrementAndGet(); () } *>
                            computeLastUiPreview(sessionId, fallbackTimestamp)
                        })
                        .attempt
                      run
                        .flatTap {
                          case Right(value) =>
                            // Re-key after the load: getHistoryPage may bump the
                            // in-memory revision (ensureRevision) on first read.
                            uiPreviewKey(sessionId).flatMap {
                              case Some(postKey) =>
                                uiPreviewCache.update(
                                  _.put(sessionId, postKey, value, SessionStore.PreviewCacheMaxEntries)
                                )
                              case None => IO.unit
                            }
                          case Left(_) => IO.unit
                        }
                        .flatTap(res => leader.complete(res).void)
                        .guarantee(inFlightUiPreviews.update { m =>
                          m.get(sessionId) match
                            case Some((_, _, t)) if t eq ticket => m - sessionId
                            case _ => m
                        })
                        .rethrow
                  }
              }
        }
    }

  private def uiPreviewKey(sessionId: String): IO[Option[UiPreviewKey]] =
    IO.blocking {
      try
        val attrs = java.nio.file.Files.readAttributes(
          uiFile(sessionId).toNIO,
          classOf[java.nio.file.attribute.BasicFileAttributes],
          java.nio.file.LinkOption.NOFOLLOW_LINKS
        )
        if attrs.isRegularFile then Some((attrs.lastModifiedTime().toMillis, attrs.size()))
        else None
      catch case _: java.io.IOException => None
    }.flatMap {
      case None => IO.pure(None)
      case Some((mtime, size)) =>
        uiCacheState.get.map(st => Some((mtime, size, st.revisionOf(sessionId))))
    }

  /**
   * One preview candidate from a single UI message (newest-first scan helper).
   * System/tool/ask frames are skipped; sanitized-empty snippets are skipped too
   * so an earlier message with real text still wins.
   */
  private def previewOfUiMessage(m: UiMessage, fallbackTimestamp: Long): Option[(String, Long)] =
    val rawAndTs: Option[(String, Long)] = m match
      case ai: UiMessage.Ai if ai.text.trim.nonEmpty =>
        Some((ai.text, if ai.timestamp > 0L then ai.timestamp else fallbackTimestamp))
      case u: UiMessage.User if u.text.trim.nonEmpty =>
        Some((u.text, if u.timestamp > 0L then u.timestamp else fallbackTimestamp))
      case u: UiMessage.User if u.attachments.nonEmpty =>
        Some(("[附件]", if u.timestamp > 0L then u.timestamp else fallbackTimestamp))
      case _ => None
    rawAndTs.flatMap { case (raw, ts) =>
      val snippet = nebflow.shared.PreviewPlainText.toSnippet(raw, 80)
      if snippet.nonEmpty then Some((snippet, ts)) else None
    }

  private def previewFromUiMessages(msgs: List[UiMessage], fallbackTimestamp: Long): Option[(String, Long)] =
    msgs.reverseIterator.map(previewOfUiMessage(_, fallbackTimestamp)).collectFirst { case Some(hit) => hit }

  private val SystemReminderBlock = "(?is)<system-reminder\\b[^>]*>[\\s\\S]*?</system-reminder>".r

  /**
   * Last-resort preview source when the rendering history (`<id>.ui.json`) has
   * frames but no user/assistant text frame (e.g. compaction-status-only tails):
   * the session transcript (`<id>.json`) still holds the real conversation.
   * Streams element-by-element via [[JsonArrayStream]] so memory stays bounded.
   */
  private def lastTranscriptPreview(sessionId: String, fallbackTimestamp: Long): IO[Option[(String, Long)]] =
    IO.blocking {
      val f = sessionFile(sessionId)
      if !os.exists(f) then None
      else
        var found: Option[(String, Long)] = None
        JsonArrayStream.foreach(f) { j =>
          j.as[Message] match
            case Right(msg) if msg.role == MessageRole.User || msg.role == MessageRole.Assistant =>
              val raw = SystemReminderBlock.replaceAllIn(msg.textContent, " ")
              if raw.trim.nonEmpty then
                val snippet = nebflow.shared.PreviewPlainText.toSnippet(raw, 80)
                if snippet.nonEmpty then
                  found = Some((snippet, if msg.timestamp > 0L then msg.timestamp else fallbackTimestamp))
            case _ => ()
        }
        found
    }.handleErrorWith(_ => IO.pure(None))

  /**
   * Preview computation for one session (#5161): walk the rendering history
   * BACKWARD page by page until a user/ai text frame is found — never just the
   * last 10 frames (compaction adds long runs of system frames at the tail, so
   * a fixed window returned None for healthy sessions whose history is
   * readable). Pages only until the first hit (usually the first page); when
   * the whole UI history has no chat text, fall back to the transcript.
   */
  private def computeLastUiPreview(sessionId: String, fallbackTimestamp: Long): IO[Option[(String, Long)]] =
    def searchPage(before: Option[Int]): IO[Option[(String, Long)]] =
      getHistoryPage(sessionId, SessionStore.PreviewPageSize, before).flatMap { case (msgs, _, offset, hasMore) =>
        previewFromUiMessages(msgs, fallbackTimestamp) match
          case hit @ Some(_) => IO.pure(hit)
          case None if hasMore && offset > 0 => searchPage(Some(offset))
          case None => IO.pure(None)
      }
    searchPage(None).flatMap {
      case hit @ Some(_) => IO.pure(hit)
      case None => lastTranscriptPreview(sessionId, fallbackTimestamp)
    }

  private def loadUiMessages(id: String): IO[List[UiMessage]] =
    loadUiMessagesInternal(id, strict = false)

  private def loadUiMessagesStrict(id: String): IO[List[UiMessage]] =
    loadUiMessagesInternal(id, strict = true)

  private def loadUiMessagesInternal(id: String, strict: Boolean): IO[List[UiMessage]] =
    // Read-hit touch runs inside the same atomic modify (LRU reorder); a miss
    // leaves the order untouched.
    uiCacheState
      .modify { st =>
        val touched = st.touch(id)
        (touched, (touched.get(id), touched.isUnconfirmedCorrupt(id)))
      }
      .flatMap {
        case (Some(cached), _) => IO.pure(cached)
        case (None, true) if strict =>
          IO.raiseError(
            SessionStore.HistoryReadUnconfirmedException(id, "corrupt ui.json quarantined without shadow recovery")
          )
        case (None, _) =>
          cats.effect.Deferred[IO, Either[Throwable, List[UiMessage]]].flatMap { fresh =>
            inFlightUiLoads
              .modify { m =>
                m.get(id) match
                  case Some(existing) => (m, Left(existing))
                  case None => (m.updated(id, fresh), Right(fresh))
              }
              .flatMap {
                case Left(existing) =>
                  existing.get.rethrow.flatMap { msgs =>
                    if strict && msgs.isEmpty then
                      uiCacheState.get.flatMap { st =>
                        if st.isUnconfirmedCorrupt(id) then
                          IO.raiseError(
                            SessionStore.HistoryReadUnconfirmedException(
                              id,
                              "corrupt ui.json quarantined without shadow recovery"
                            )
                          )
                        else IO.pure(msgs)
                      }
                    else IO.pure(msgs)
                  }
                case Right(leader) =>
                  loadUiMessagesFromDisk(id, strict).attempt
                    .flatTap(res => leader.complete(res).void)
                    .guarantee(inFlightUiLoads.update(_ - id))
                    .rethrow
              }
          }
      }

  private def loadUiMessagesFromDisk(id: String, strict: Boolean): IO[List[UiMessage]] =
    // db 接线收编（D-5 R1 病灶本体，实测 :1480 形）：旧形
    // `decode.getOrElse(Nil)` ⇒ 坏档折空 → 回填缓存 → debounce 整档覆盖
    // = 渲染史永久销毁。三态化：坏档先隔离（字节保全，坏≠无）；隔离后
    // 若有 db 影子面（C8）⇒ 从影子恢复（销毁改判为可恢复）；无影子/读失败 ⇒
    // 对历史分页严禁伪装成真空，必须显式报错。
    //
    // 2026-12-16 OOM 批：冷读改由 [[JsonArrayStream]] 逐元素解析（streamUiMessages），
    // 不再 `os.read` 整份字符串 + 整棵 Json AST；三态语义（隔离/影子/严格报错）不变。
    IO.blocking {
      val f = uiFile(id)
      if !os.exists(f) then
        if strict && hasQuarantinedUiFile(id) then
          Left(
            Some(SessionStore.HistoryReadUnconfirmedException(id, "ui.json missing with quarantined corrupt evidence"))
          )
        else Right((Nil, true))
      else
        streamUiMessages(f) match
          case Left(err) if err.startsWith("read: ") =>
            if strict then
              Left(
                Some(
                  SessionStore.HistoryReadUnconfirmedException(id, s"read failed: ${err.stripPrefix("read: ")}")
                )
              )
            else
              quarantineEvidence(f, s"ui-messages $id", err)
              Left(None)
          case Left(err) =>
            quarantineEvidence(f, s"ui-messages $id", err)
            Left(None) // Corrupt（已隔离）：走影子恢复腿
          case Right(msgs) => Right((msgs, true))
    }.flatMap {
      case Right((msgs, cacheable)) =>
        val prepared = if cacheable then normalizeLoadedUiMessages(id, msgs) else IO.pure(msgs)
        prepared.flatMap { stored =>
          (if cacheable then reconcileLoadedUiWindow(id, stored) else IO.pure(stored)).flatMap { reconciled =>
            (if cacheable then
               uiCacheState.update(_.clearUnconfirmedCorrupt(id)) *> updateUiCache(id, reconciled, dirty = false)
             else IO.unit).as(reconciled)
          }
        }
      case Left(Some(readErr)) =>
        uiCacheState.update(_.markUnconfirmedCorrupt(id)) *> IO.raiseError(readErr)
      case Left(None) =>
        uiShadowStrict(id).flatMap {
          case Right(Some(recovered)) =>
            normalizeLoadedUiMessages(id, recovered)
              .flatMap(reconcileLoadedUiWindow(id, _))
              .flatMap { stored =>
                uiCacheState.update(_.clearUnconfirmedCorrupt(id)) *>
                  updateUiCache(id, stored, dirty = false).as(stored)
              }
          case Right(None) =>
            uiCacheState.update(_.markUnconfirmedCorrupt(id)) *>
              (if strict then
                 IO.raiseError(
                   SessionStore
                     .HistoryReadUnconfirmedException(id, "corrupt ui.json quarantined and no db shadow available")
                 )
               else IO.pure(Nil))
          case Left(shadowErr) =>
            uiCacheState.update(_.markUnconfirmedCorrupt(id)) *>
              (if strict then
                 IO.raiseError(
                   SessionStore.HistoryReadUnconfirmedException(
                     id,
                     s"corrupt ui.json and shadow recovery failed: ${shadowErr.getMessage}"
                   )
                 )
               else IO.pure(Nil))
        }
    }

  /**
   * Update the in-memory cache only (no disk write). Insert + LRU eviction run
   * in ONE atomic modify. `dirty = true` (append-flavored callers) pins the
   * entry against eviction until the debounced flush captures its value;
   * `dirty = false` (disk-fresh values: load backfill, saveUiMessages) leaves
   * the entry evictable immediately.
   */
  private def updateUiCache(id: String, msgs: List[UiMessage], dirty: Boolean): IO[Unit] =
    uiCacheState
      .modify(_.put(id, msgs, dirty, uiCacheMaxEntries, uiCacheMaxBytes))
      .flatMap { ev =>
        if ev.evictedIds.isEmpty then IO.unit
        else
          logger.info(
            s"UI cache eviction: dropped ${ev.evictedIds.size} " +
              s"${if ev.evictedIds.size == 1 then "entry" else "entries"} " +
              s"(gate: ${ev.gateLabel}; evicted: ${ev.evictedIds.take(8).mkString(", ")}" +
              s"${if ev.evictedIds.size > 8 then ", ..." else ""}; " +
              s"remaining: ${ev.remainingEntries} entries, ~${ev.remainingBytes / (1024L * 1024L)}MB estimated)"
          )
      }

  /**
   * Write messages to disk only (no cache change). Reads current cache via the
   * provided list so callers control what gets persisted.
   *
   * 批2（会话历史冷读）：每一条消息的 UTF-8 字节区间在写盘的同一次流式序列化里
   * 顺手记下，原子替换 `.ui.json` 之后随即原子写 `.ui.idx` 侧车（v2：带 size+mtime+
   * 首尾采样 hash）。旧实现的 `removeUiIdxQuietly` 让每次追加/刷盘都删掉侧车，下一次
   * 冷读只能全文件扫描重建；现在侧车随写同步维护（首次追加即惰性补建）。写盘顺序
   * 仍是「ui.json 先 durable 原子替换，再侧车原子替换」——中途崩溃只会留下与文件
   * size/mtime 对不上的旧侧车，读侧判无效回退扫描重建，绝不返回错页。
   */
  /**
   * Load-path offload (台账 #5496): legacy rows carrying inline heavy
   * `fileChanges` are externalized once (durable sidecar first) so the cache
   * holds the lightweight storage form. Best-effort: a sidecar write failure
   * degrades to keeping the original row (history read must not fail); the
   * next write/shrink pass retries, and the strict write path aborts the main
   * rewrite on sidecar failure.
   */
  private def normalizeLoadedUiMessages(id: String, msgs: List[UiMessage]): IO[List[UiMessage]] =
    FileChangesOffload
      .normalize(sessionsDir, id, msgs)
      .map(_._1)
      .handleErrorWith(e => logger.warn(s"fileChanges offload on load failed for $id: ${e.getMessage}").as(msgs))

  /**
   * Crash-recovery reconciliation on cold load: adopt orphan segments (if any)
   * and drop leading window messages that the manifest already archived. Updates
   * the manifest's `windowHeadKey` when recovery changed it; the `.ui.json` file
   * itself heals on the next flush (reads stay duplicate-free immediately).
   */
  private def reconcileLoadedUiWindow(id: String, loaded: List[UiMessage]): IO[List[UiMessage]] =
    IO.blocking {
      val (manifest, _) = HistorySegments.loadManifest(sessionsDir, id)
      val (kept, updated, dropped) = HistorySegments.reconcileWindow(sessionsDir, id, manifest, loaded)
      if updated != manifest then
        try HistorySegments.writeManifest(sessionsDir, id, updated)
        catch case e: Throwable => logger.warnSync(s"history archive manifest update failed for $id: ${e.getMessage}")
      if dropped > 0 then
        logger.warnSync(s"history archive recovery: dropped $dropped already-archived prefix row(s) for $id")
      kept
    }

  private def writeUiMessagesToDisk(id: String, msgs: List[UiMessage]): IO[Unit] =
    // 台账 #5496：重 fileChanges 先 durable 落旁路 sidecar，再重写主文件；
    // sidecar 写失败会向上抛 ⇒ 主文件不动（崩溃安全：先旁路、后主档）。
    // db 接线第一阶（C8）：单点写穿影子（saveUiMessages 直写路与 scheduleFlush
    // debounce 路都过这里）。消费裁剪前入队的增量帧 ⇒ 真正 append-only；db 故障 WARN 不拦主写。
    // 台账 #5566：主档流式落盘（元素逐条序列化、字节区间随写记录），`.ui.idx`
    // 侧车随写原子重建（writeUiMessagesToDiskSync 内；侧车写失败移除旧索引，
    // 读侧回退扫描重建）。#5496 的 writeUiMessagesStreamingToDisk 与本写路径在
    // 批2 之后逐字节同型，收编为单一写路径（调用点见 shrinkOneUiFile 暖分支）。
    FileChangesOffload.normalize(sessionsDir, id, msgs).flatMap { case (stored, _) =>
      IO.blocking(writeUiMessagesToDiskSync(id, stored)) *> shadowUiAppend(id)
    }

  private def writeUiMessagesToDiskSync(id: String, msgs: List[UiMessage]): Unit =
    val count = msgs.size
    val starts = new Array[Long](count)
    val ends = new Array[Long](count)
    var pos = 0L
    AtomicJson.writeSyncStreamingBytesDurable(uiFile(id)) { out =>
      val utf8 = java.nio.charset.StandardCharsets.UTF_8
      out.write('[')
      pos = 1L
      var idx = 0
      val it = msgs.iterator
      while it.hasNext do
        val m = it.next()
        if idx > 0 then
          out.write(',')
          pos += 1L
        val bytes = m.asJson.noSpaces.getBytes(utf8)
        starts(idx) = pos
        out.write(bytes)
        pos += bytes.length.toLong
        ends(idx) = pos
        idx += 1
      out.write(']')
    }
    val nio = uiFile(id).toNIO
    try
      val attrs = java.nio.file.Files.readAttributes(
        nio,
        classOf[java.nio.file.attribute.BasicFileAttributes]
      )
      val size = attrs.size()
      val mtime = attrs.lastModifiedTime().toMillis
      val ch = java.nio.channels.FileChannel.open(nio, java.nio.file.StandardOpenOption.READ)
      val hash =
        try uiSampleHash(ch, size)
        finally ch.close()
      writeUiSidecarAtomic(
        uiIdxFile(id).toNIO,
        UiSidecarData(size, mtime, hash, starts, ends, count)
      )
    catch
      case _: Throwable =>
        // 侧车是派生缓存：写失败时移除旧索引（避免旧索引残留），下次冷读回退扫描重建。
        try
          val idx = uiIdxFile(id)
          if os.exists(idx) then os.remove(idx)
        catch case _: Exception => ()

  /**
   * Eager cache update + immediate disk write. Used by paths that need the
   * write durable right away (fork, cloud sync, startup migration). The
   * debounced append path uses `updateUiCache` + `scheduleFlush` instead.
   */
  private def saveUiMessagesUnlocked(
    id: String,
    msgs: List[UiMessage],
    shadowDelta: List[UiMessage] = Nil
  ): IO[Unit] =
    FileChangesOffload.normalize(sessionsDir, id, msgs).flatMap { case (stored, _) =>
      FileChangesOffload.normalize(sessionsDir, id, shadowDelta).flatMap { case (storedDelta, _) =>
        val enqueueShadow =
          if dbHandle.isDefined && storedDelta.nonEmpty then
            pendingUiShadow.update(m => m.updated(id, m.getOrElse(id, Nil) ++ storedDelta))
          else IO.unit
        (enqueueShadow *> writeUiMessagesToDisk(id, stored) *> updateUiCache(id, stored, dirty = false) *>
          uiCacheState.update(_.clearDirty(id))).uncancelable
      }
    }

  private def saveUiMessages(id: String, msgs: List[UiMessage], shadowDelta: List[UiMessage] = Nil): IO[Unit] =
    getAppendSemaphore(id).flatMap(_.permit.use(_ => saveUiMessagesUnlocked(id, msgs, shadowDelta)))

  // Per-session semaphore to serialize appendUiMessages (prevents TOCTOU race)
  private val appendSemaphores: Ref[IO, Map[String, Semaphore[IO]]] =
    Ref.unsafe[IO, Map[String, Semaphore[IO]]](Map.empty)

  private[core] var beforeUiLockInstall: String => IO[Unit] = _ => IO.unit
  private[core] var beforeUiFlushWrite: String => IO[Unit] = _ => IO.unit

  private def getAppendSemaphore(sessionId: String): IO[Semaphore[IO]] =
    appendSemaphores.get.flatMap(_.get(sessionId) match
      case Some(sem) => IO.pure(sem)
      case None =>
        Semaphore[IO](1).flatMap { fresh =>
          beforeUiLockInstall(sessionId) *> appendSemaphores.modify { all =>
            all.get(sessionId) match
              case Some(existing) => (all, existing)
              case None => (all.updated(sessionId, fresh), fresh)
          }
        })

  /**
   * Cap oversized tool `content` before persisting to `.ui.json`.
   *
   * Card tool output (prefixed with `___*_HTML___` / `___*_JSON___`) is returned
   * untouched — the frontend parses the trailing JSON as a whole and would render
   * raw marker text if it were cut. All other tool content above
   * `MaxStoredToolContentChars` is truncated to a preview with a tail marker so
   * the user can see the output was shortened. Non-Tool messages pass through.
   *
   * The full output remains available to the LLM via `ToolResultGuard`'s own
   * persistence (`~/.nebflow/tool-results/`); this only bounds the UI replay file.
   */
  private def sanitizeForStorage(msgs: List[UiMessage]): List[UiMessage] =
    msgs.map(m => sanitizeOneForStorage(m)._1)

  /** List form of [[sanitizeOneForStorage]] reporting whether anything changed. */
  private def sanitizeForStorageWithFlag(msgs: List[UiMessage]): (List[UiMessage], Boolean) =
    val results = msgs.map(sanitizeOneForStorage)
    (results.map(_._1), results.exists(_._2))

  /** Single-message sanitize; the boolean reports whether this message was modified. */
  private def sanitizeOneForStorage(msg: UiMessage): (UiMessage, Boolean) =
    msg match
      case t: UiMessage.Tool =>
        if isCardContent(t.content) || t.content.length <= SessionStore.MaxStoredToolContentChars ||
          isAlreadyTruncatedToolContent(t.content)
        then (t, false)
        else
          (
            t.copy(content =
              t.content.take(SessionStore.MaxStoredToolContentChars) +
                s"\n\n[...truncated, original output ${t.content.length} chars]"
            ),
            true
          )
      case u: UiMessage.User if u.fileChanges.isDefined =>
        sanitizeFileChangesForStorage(u.fileChanges.get) match
          case (fc, true) => (u.copy(fileChanges = Some(fc)), true)
          case (_, false) => (u, false)
      case other => (other, false)

  private val FileChangeDiffMarkerPrefix = "\n\n[...truncated, original diff "

  private def isAlreadyTruncatedDiff(s: String): Boolean =
    val cap = SessionStore.MaxStoredFileChangeDiffChars
    if s.length <= cap then false
    else
      val suffix = s.substring(cap)
      suffix.startsWith(FileChangeDiffMarkerPrefix) && suffix.endsWith(" chars]") && {
        val digits = suffix.substring(FileChangeDiffMarkerPrefix.length, suffix.length - " chars]".length)
        digits.nonEmpty && digits.forall(_.isDigit)
      }

  private def sanitizeFileChangesForStorage(fc: io.circe.Json): (io.circe.Json, Boolean) =
    // Already projected to the lightweight summary on an earlier pass — idempotent
    // (keeps the startup shrink pass from rewriting the same file every boot).
    if fc.hcursor.get[Boolean]("diffOmitted").toOption.contains(true) then (fc, false)
    else
      fc.asObject.flatMap(_("files")).flatMap(_.asArray) match
        case None => (fc, false)
        case Some(arr) =>
          var changed = false
          val updated = arr.map { item =>
            item.asObject match
              case None => item
              case Some(fObj) =>
                var fileChanged = false
                val entries = fObj.toIterable.foldLeft(io.circe.JsonObject.empty) { case (acc, (k, v)) =>
                  if nebflow.shared.FileChangesProjection.HeavyDiffFields.contains(k) then
                    v.asString match
                      case Some(s)
                          if s.length > SessionStore.MaxStoredFileChangeDiffChars && !isAlreadyTruncatedDiff(s) =>
                        fileChanged = true
                        acc.add(
                          k,
                          io.circe.Json.fromString(
                            s.take(SessionStore.MaxStoredFileChangeDiffChars) +
                              s"$FileChangeDiffMarkerPrefix${s.length} chars]"
                          )
                        )
                      case _ => acc.add(k, v)
                  else acc.add(k, v)
                }
                if fileChanged then
                  changed = true
                  io.circe.Json.fromJsonObject(entries)
                else item
          }
          val withFiles =
            if changed then fc.mapObject(_.add("files", io.circe.Json.fromValues(updated))) else fc
          if withFiles.asJson.noSpaces.length > SessionStore.MaxStoredFileChangesChars then
            (nebflow.shared.FileChangesProjection.toLightweightSummary(withFiles), true)
          else (withFiles, changed)

  /**
   * True when `content` is already the exact output shape produced above
   * (`take(MaxStoredToolContentChars) + marker`). Without this, re-sanitizing an
   * already-shrunk file would truncate the marker and grow/replace it on every
   * pass (breaking shrink idempotency — the 2026-12-16 streaming pass re-reads
   * the file on every boot).
   */
  private def isAlreadyTruncatedToolContent(content: String): Boolean =
    val cap = SessionStore.MaxStoredToolContentChars
    if content.length <= cap then false
    else
      val suffix = content.substring(cap)
      val prefix = "\n\n[...truncated, original output "
      val postfix = " chars]"
      suffix.startsWith(prefix) && suffix.endsWith(postfix) && {
        val digits = suffix.substring(prefix.length, suffix.length - postfix.length)
        digits.nonEmpty && digits.forall(_.isDigit)
      }

  /**
   * A tool content string is "card content" if it begins with a card marker.
   * Matches both the current `___CARD_HTML___` and the legacy `___*_JSON___`
   * forms, mirroring the frontend detection in `cardRegistry.js`.
   */
  private def isCardContent(content: String): Boolean =
    content.startsWith("___") && (content.contains("_HTML___") || content.contains("_JSON___"))

  /**
   * Append UI messages to a session. Creates the file if it doesn't exist.
   *
   * The cache is updated eagerly so `getHistoryPage` sees the new messages
   * immediately (frontend reads go through the cache). The disk write is
   * debounced via `scheduleFlush` so a burst of streaming events (toolEnd,
   * done, system, ...) coalesces into a single full-file rewrite instead of
   * one rewrite per event. Call `flushPendingUiWrites` at durability points
   * (session switch, delete, shutdown) to force any buffered writes.
   */
  def appendUiMessages(sessionId: String, msgs: List[UiMessage]): IO[Unit] =
    if msgs.isEmpty then IO.unit
    else
      val sanitized = sanitizeForStorage(msgs)
      getAppendSemaphore(sessionId).flatMap { sem =>
        sem.permit.use { _ =>
          // 台账 #5496：新追加行的重 fileChanges 先在 append 内落 durable 旁路
          // （失败则不更新缓存、append 报错，不丢载荷）；缓存只持有轻量行。
          FileChangesOffload.normalize(sessionsDir, sessionId, sanitized).flatMap { case (storedNew, _) =>
            // Eager cache update (keeps getHistoryPage coherent), then mark dirty
            // for a debounced disk flush. Trim to the retention cap so the file
            // (and thus the cold-read decode cost) stays bounded as a session
            // grows long.
            loadUiMessages(sessionId).flatMap { existing =>
              FileChangesOffload.normalize(sessionsDir, sessionId, existing).flatMap { case (storedExisting, _) =>
                // 裁定 ⑥（#5317 B2）：裁剪不再在 append 里直接丢头——拼接完整列表，
                // 由防抖落盘 `flushOneDirty` 执行「归档事务」：先把本轮将裁出的头部写入
                // `history/seg-*.json` + manifest，成功后才把保留窗口写回 `.ui.json`。
                // 两次落盘之间窗口可临时超过 `MaxStoredUiMessages`；归档失败时保持
                // 未裁窗口并标 `archiveDegraded`，下次落盘重试（不丢消息）。
                val combined = storedExisting ++ storedNew
                val enqueueShadow =
                  if dbHandle.isDefined then
                    pendingUiShadow.update(m => m.updated(sessionId, m.getOrElse(sessionId, Nil) ++ storedNew))
                  else IO.unit
                // Eager cache update (keeps getHistoryPage coherent) marks the entry
                // dirty in the SAME atomic modify — that flag is also the eviction
                // pin, so the unflushed value can't be dropped before it lands on
                // disk. Then arm the debounced flush.
                //
                // 🔴 2026-12-15 P0（手机端上滑加载不出历史）：append 触发的**头部裁移**
                // 不得 bumpTrimVersion。顶格长会话（MaxStoredUiMessages=1600）每次追加都前裁
                // 一行；版本号随每条新消息 +1 ⇒ 读者上滑发出的 beforeIndex 请求带着上一页
                // 的 trimVersion 恒被判 cursor_stale ⇒ 前端只能安静地 reconcile 回尾页，永远
                // 翻不到更早页。头部裁移是纯单调左移：页游标可能与前页有 k 行重叠，前端
                // mountedKeys 账本（historyRowKey）按内容去重后自然接续，不存在错位风险。
                // 结构性变更（deleteLastUserMessage 召回等）仍由 bumpTrimVersion 触发对账。
                enqueueShadow *>
                  uiCacheState.update(_.clearUnconfirmedCorrupt(sessionId)) *>
                  updateUiCache(sessionId, combined, dirty = true)
              }
            }
          }
        }
      } *> scheduleFlush

  override def updateMcpCardUiMessage(
    sessionId: String,
    requestId: String,
    updater: UiMessage.McpCard => UiMessage.McpCard
  ): IO[Boolean] =
    getAppendSemaphore(sessionId)
      .flatMap { sem =>
        sem.permit.use { _ =>
          loadUiMessages(sessionId).flatMap { existing =>
            val idx = existing.lastIndexWhere {
              case c: UiMessage.McpCard => c.requestId == requestId
              case _ => false
            }
            if idx < 0 then IO.pure(false)
            else
              existing(idx) match
                case cardMsg: UiMessage.McpCard =>
                  val updated = existing.updated(idx, updater(cardMsg))
                  updateUiCache(sessionId, updated, dirty = true).as(true)
                case _ => IO.pure(false)
          }
        }
      }
      .flatTap(changed => if changed then flushPendingUiWrites else IO.unit)

  override def updateToolUiMessage(
    sessionId: String,
    matcher: UiMessage.Tool => Boolean,
    updater: UiMessage.Tool => UiMessage.Tool
  ): IO[Boolean] =
    getAppendSemaphore(sessionId)
      .flatMap { sem =>
        sem.permit.use { _ =>
          loadUiMessages(sessionId).flatMap { existing =>
            val idx = existing.lastIndexWhere {
              case t: UiMessage.Tool => matcher(t)
              case _ => false
            }
            if idx < 0 then IO.pure(false)
            else
              existing(idx) match
                case toolMsg: UiMessage.Tool =>
                  val updated = existing.updated(idx, updater(toolMsg))
                  updateUiCache(sessionId, updated, dirty = true).as(true)
                case _ => IO.pure(false)
          }
        }
      }
      .flatTap(changed => if changed then flushPendingUiWrites else IO.unit)

  /**
   * Backfill `durationMs`, `model`, and `timestamp` onto the last saved Ai message.
   *
   * In multi-round tool conversations, intermediate text segments are flushed
   * by `flushText()` (which saves Ai without meta). When `done` fires with an
   * empty text buffer, the computed duration has nowhere to go. This method
   * finds the last Ai message in the cache and updates its meta fields.
   *
   * replay-terminal 批（2026-10-28，案一「A 根治」）：`markTerminal=true` 时同一
   * 回填批把 `terminal=Some(true)` 盖到该行（绝不**清除**既有标记——二次回填只
   * 加不减）。调用面纪律：唯一传 true 的是 `WebSocketRoutes` 的 `done`/`agentDone`
   * 轮终态落盘点；其余（无）调用保持缺省 false ⇒ 形态不变。
   */
  def updateLastAiMeta(
    sessionId: String,
    durationMs: Option[Long],
    model: Option[String],
    timestamp: Long,
    markTerminal: Boolean = false
  ): IO[Unit] =
    getAppendSemaphore(sessionId).flatMap { sem =>
      sem.permit.use { _ =>
        loadUiMessages(sessionId).flatMap { existing =>
          existing.lastIndexWhere {
            case _: UiMessage.Ai => true
            case _ => false
          } match
            case -1 => IO.unit
            case idx =>
              val (before, rest) = existing.splitAt(idx)
              rest.headOption match
                case Some(ai: UiMessage.Ai) =>
                  val updatedAi = ai.copy(
                    durationMs = durationMs,
                    model = model,
                    timestamp = timestamp,
                    terminal = if markTerminal then Some(true) else ai.terminal
                  )
                  val updated = before ++ (updatedAi :: rest.tail)
                  updateUiCache(sessionId, updated, dirty = true)
                case _ => IO.unit
        }
      }
    } *> scheduleFlush

  /**
   * 轮终态落点·段感知版（卫生批 2026-10-28，回放批 §5 残余①根治）：在「done/agentDone
   * 时 text/thinking 缓冲皆空」的回填分支取代全局 `updateLastAiMeta` ——
   *
   *  ① **段内有 ai 行**（中间 text 已被 roundComplete/toolStart flush）→ 回填
   *     durationMs/model/timestamp + terminal=true（与旧全局版同语义，但只认
   *     「最后一条 user 行之后」的行——不再碰上一轮的行）；
   *  ② **段内零 ai 行**（退化全工具轮，如 Mail 单卡委托轮）→ 把 terminal=true 盖到
   *     段内最后一行 **Tool** 行（等价终态面——回放折叠判据读同一
   *     data-nf-turn-terminal；durationMs/model 无载体，徽章段缺省照样成立）；
   *  ③ 段内既无 ai 行也无 tool 行（空轮）→ 不动任何行。旧全局版此处会把新时值
   *     盖到**上一轮**末条 Ai 行（越段改写——正是要消灭的行为）。
   *
   * 段边界 = 最后一条 `UiMessage.User` 行之后（与前端 turnGroup 的分段口径一致）；
   * 无任何 user 行时整份历史视为一段（首个会话轮）。terminal 只加不减（二次回填
   * 不清除既有标记，`updateLastAiMeta` 同纪律）。调用面 = `WebSocketRoutes` 的
   * `done`/`agentDone` 空缓冲分支（唯二）。
   */
  def markRoundTerminal(sessionId: String, durationMs: Option[Long], model: Option[String], timestamp: Long): IO[Unit] =
    getAppendSemaphore(sessionId).flatMap { sem =>
      sem.permit.use { _ =>
        loadUiMessages(sessionId).flatMap { existing =>
          val segStart = existing.lastIndexWhere {
            case _: UiMessage.User => true
            case _ => false
          } + 1
          val seg = existing.drop(segStart)
          val aiIdx = seg.lastIndexWhere {
            case _: UiMessage.Ai => true
            case _ => false
          }
          val toolIdx = seg.lastIndexWhere {
            case _: UiMessage.Tool => true
            case _ => false
          }
          val targetIdx = if aiIdx >= 0 then aiIdx else toolIdx
          if targetIdx < 0 then IO.unit
          else
            val absIdx = segStart + targetIdx
            val updated = existing.updated(
              absIdx,
              existing(absIdx) match
                case ai: UiMessage.Ai =>
                  ai.copy(durationMs = durationMs, model = model, timestamp = timestamp, terminal = Some(true))
                case t: UiMessage.Tool => t.copy(terminal = Some(true))
                case other => other
            )
            updateUiCache(sessionId, updated, dirty = true)
        }
      }
    } *> scheduleFlush

  /**
   * Keep only the newest `MaxStoredUiMessages`. The LLM's full history is
   * unaffected (it lives in `<id>.json`); this only bounds the UI replay file.
   * Returning the same list when under the cap avoids an allocation.
   */
  private def trimUiMessages(msgs: List[UiMessage]): List[UiMessage] =
    if msgs.length <= SessionStore.MaxStoredUiMessages then msgs
    else msgs.takeRight(SessionStore.MaxStoredUiMessages)

  /**
   * Scheduled flush fiber ref. Holds the single pending debounce timer so a
   * burst of appends resets the timer instead of stacking many writes.
   */
  private val flushFiber: Ref[IO, Option[cats.effect.kernel.Fiber[IO, Throwable, Unit]]] =
    Ref.unsafe[IO, Option[cats.effect.kernel.Fiber[IO, Throwable, Unit]]](None)

  /**
   * Schedule a debounced flush `flushDelayMs` from now. Each call cancels any
   * pending timer and starts a fresh one, so a steady stream of appends keeps
   * deferring the write until activity settles. The flush re-checks the dirty
   * set when it fires and reschedules if more landed during the window — this
   * closes the race between an append marking a session dirty and the timer
   * draining it.
   */
  private def scheduleFlush: IO[Unit] =
    flushFiber.get.flatMap {
      case Some(prev) => prev.cancel *> startTimer
      case None => startTimer
    }

  private def startTimer: IO[Unit] =
    (IO.sleep(flushDelayMs.millis) *> runFlush()).start.flatMap(fiber => flushFiber.set(Some(fiber)))

  /**
   * Flush one dirty session to disk, then clear its dirty flag (which is also
   * the LRU eviction pin). The pop and the cache read happen in ONE atomic
   * modify, so the flushed value is captured at pop time — an eviction racing
   * between "unpinned" and "read" can never strand the write. Returns the
   * sessionId flushed (or empty if none).
   */
  /** Count rows in a `.ui.json` file via streaming decode (bounded memory). -1 on failure. */
  private def countUiFileRows(f: os.Path): Int =
    if !os.exists(f) then -1
    else
      var n = 0
      val ok =
        try JsonArrayStream.foreach(f) { _ => n += 1 }
        catch case _: Throwable => false
      if ok then n else -1

  /**
   * Pre-B2 loss classification for a session that has no manifest yet: a legacy
   * window on disk that already holds `>= MaxStoredUiMessages` rows may have been
   * trimmed before this archive existed (count unknown); anything smaller was
   * never trimmed. A brand-new session (no `.ui.json` on disk yet) is exact: 0.
   */
  private def legacyLostUnknown(id: String): Boolean =
    val f = uiFile(id)
    if !os.exists(f) then false
    else
      val rows = countUiFileRows(f)
      if rows < 0 then true else rows >= SessionStore.MaxStoredUiMessages

  /**
   * Archive transaction (裁定 ⑥): archive the head rows that this flush/trim will
   * drop (segments → manifest, durable), returning the retained window to write
   * into `.ui.json`. Ordering guarantees `.ui.json` is only trimmed after the
   * archive + manifest are durable; on failure nothing was trimmed and the
   * caller keeps the untrimmed window (marked `archiveDegraded`).
   *
   * A session with no manifest yet gets an initial manifest written here as well
   * so new sessions are recorded as `lostUnknown=false` (exact accounting) before
   * they ever reach the retention cap.
   */
  private def archiveWindowIfNeeded(id: String, msgs: List[UiMessage]): IO[Either[Throwable, List[UiMessage]]] =
    val cap = SessionStore.MaxStoredUiMessages
    val overflow = math.max(0, msgs.length - cap)
    val dropped = if overflow > 0 then msgs.take(overflow) else Nil
    val kept = if overflow > 0 then msgs.drop(overflow) else msgs
    IO.blocking {
      val manifestPath = HistorySegments.manifestFile(sessionsDir, id)
      val hadManifest = os.exists(manifestPath)
      val (loaded, _) = HistorySegments.loadManifest(sessionsDir, id)
      val manifestExistsNow = os.exists(manifestPath)
      val base =
        if !hadManifest && !manifestExistsNow then
          loaded.copy(lostUnknown = loaded.lostUnknown || legacyLostUnknown(id))
        else loaded
      if dropped.nonEmpty then
        HistorySegments.commitDropped(sessionsDir, id, base, dropped, kept.headOption)
        kept
      else
        if !manifestExistsNow then
          HistorySegments.writeManifest(
            sessionsDir,
            id,
            base.copy(
              schemaVersion = HistorySegments.SchemaVersion,
              windowBaseOrdinal = base.archivedCount,
              windowHeadKey = kept.headOption.map(HistorySegments.messageKey)
            )
          )
        kept
    }.attempt

  private def flushOneDirty: IO[Option[String]] =
    uiCacheState.get.flatMap(_.dirty.headOption match
      case None => IO.pure(None)
      case Some(sid) =>
        getAppendSemaphore(sid)
          .flatMap(_.permit.use { _ =>
            uiCacheState
              .modify { st =>
                if st.dirty.contains(sid) then (st, st.get(sid)) else (st, None)
              }
              .flatMap {
                case Some(msgs) =>
                  archiveWindowIfNeeded(sid, msgs).flatMap {
                    case Right(kept) =>
                      val trimmed = kept.length != msgs.length
                      (beforeUiFlushWrite(sid) *> writeUiMessagesToDisk(sid, kept)).uncancelable *>
                        (if trimmed then updateUiCache(sid, kept, dirty = false) else IO.unit) *>
                        clearArchiveDegraded(sid) *>
                        uiCacheState.update(_.clearDirty(sid))
                    case Left(err) =>
                      // 归档事务失败：本轮不裁剪（窗口临时超上限，下次落盘重试），
                      // 仍把未裁窗口与新消息落盘，标 archiveDegraded 告知前端。
                      logger.warn(s"history archive failed for $sid (keeping untrimmed window): ${err.getMessage}") *>
                        markArchiveDegraded(sid) *>
                        (beforeUiFlushWrite(sid) *> writeUiMessagesToDisk(sid, msgs)).uncancelable *>
                        uiCacheState.update(_.clearDirty(sid))
                  }
                case None => IO.unit
              }
          })
          .as(Some(sid)))

  /**
   * Recursively drain every dirty session to disk. Errors are logged and the
   * drain continues so one bad session can't strand the others.
   */
  private def drainDirty: IO[Unit] =
    flushOneDirty
      .flatMap {
        case Some(_) => drainDirty // keep draining until empty
        case None => IO.unit
      }
      .handleErrorWith(e => logger.warn(s"UI flush failed: ${e.getMessage}"))

  /**
   * Drain, clear the pending-fiber slot, then re-check: if new appends marked
   * sessions dirty during the drain, schedule another flush rather than
   * leaving them stranded.
   */
  private def runFlush(): IO[Unit] =
    flushFiber.set(None) *> drainDirty *> uiCacheState.get.flatMap { st =>
      if st.dirty.nonEmpty then scheduleFlush else IO.unit
    }

  /**
   * Drain all dirty sessions to disk. Call at durability points (session
   * switch, delete, shutdown). Synchronous: returns after disk write.
   */
  def flushPendingUiWrites: IO[Unit] = drainDirty

  // ============================================================
  // Debounced LLM message flush (mirrors the UI flush pattern)
  // ============================================================

  private def scheduleMsgFlush: IO[Unit] =
    msgFlushFiber.get.flatMap {
      case Some(prev) => prev.cancel *> startMsgTimer
      case None => startMsgTimer
    }

  private def startMsgTimer: IO[Unit] =
    (IO.sleep(msgFlushDelayMs.millis) *> runMsgFlush()).start.flatMap(fiber => msgFlushFiber.set(Some(fiber)))

  private def flushOneDirtyMsg: IO[Option[String]] =
    messageWriteGate.flatMap(_.permit.use { _ =>
      dirtyMsgSessions
        .modify { set =>
          set.headOption match
            case Some(sid) => (set - sid, Some(sid))
            case None => (set, None)
        }
        .flatMap {
          case Some(sid) =>
            pendingMsgs.get.flatMap { msgs =>
              (beforeDirtyMessageWrite(sid) *>
                withLegacyWrite(sid)(saveSessionMessagesLocked(sid, msgs.getOrElse(sid, Nil))).as(Some(sid)))
                .handleErrorWith(e => dirtyMsgSessions.update(_ + sid) *> IO.raiseError(e))
            }
          case None => IO.pure(None)
        }
    })

  private def drainDirtyMsgs: IO[Unit] =
    flushOneDirtyMsg
      .flatMap {
        case Some(_) => drainDirtyMsgs
        case None => IO.unit
      }

  private def runMsgFlush(): IO[Unit] =
    msgFlushFiber.set(None) *>
      drainDirtyMsgs.handleErrorWith(e => logger.warn(s"Message flush failed: ${e.getMessage}")) *>
      dirtyMsgSessions.get.flatMap { remaining =>
        if remaining.nonEmpty then scheduleMsgFlush else IO.unit
      }

  /**
   * Flush all pending message writes to disk. Call at durability points (session switch, shutdown).
   *
   * 索引合并写同点 flush（会话索引耐久批 2026-12-13）：切会话与 HotRestart 的关机序
   * 都经这里，未读标记等窗口内变更在此落盘，绝不跨重启丢。
   */
  def flushPendingMessages: IO[Unit] = drainDirtyMsgs *> flushPendingIndex

  /** External UI history is a read-only projection of the authoritative transcript. */
  private def loadHistoryMessages(sessionId: String): IO[List[UiMessage]] =
    loadHistoryMessagesInternal(sessionId, strict = false)

  private def loadHistoryMessagesStrict(sessionId: String): IO[List[UiMessage]] =
    loadHistoryMessagesInternal(sessionId, strict = true)

  private def loadHistoryMessagesInternal(sessionId: String, strict: Boolean): IO[List[UiMessage]] =
    if sessionId.startsWith(nebflow.core.executor.ExternalSessionRunner.SessionPrefix) then
      loadMessagesForSession(sessionId).map(_.map { message =>
        message.role match
          case MessageRole.User =>
            UiMessage.User(
              message.textContent,
              injected = message.source.isDefined,
              timestamp = message.timestamp,
              source = message.source
            )
          case MessageRole.Assistant => UiMessage.Ai(message.textContent, timestamp = message.timestamp)
          case MessageRole.System => UiMessage.System(message.textContent)
      })
    else if strict then loadUiMessagesStrict(sessionId)
    else loadUiMessages(sessionId)

  /**
   * Get a page of UI messages for a session.
   * Returns (messages_in_order, totalCount).
   * Use offset/limit for forward pagination from oldest.
   * For "load latest", pass offset = max(0, total - limit).
   */
  def getUiMessages(sessionId: String, offset: Int, limit: Int): IO[(List[UiMessage], Int)] =
    loadHistoryMessages(sessionId).map { all =>
      val total = all.size
      val start = if offset < 0 then math.max(0, total - limit) else Math.min(offset, total)
      // limit <= 0 means "no limit" — return everything from the offset.
      val end = if limit <= 0 then total else Math.min(start + limit, total)
      (all.slice(start, end), total)
    }

  /**
   * Fast byte-level JSON array scanner: counts total top-level elements and
   * extracts the byte ranges of the last `limit` elements without building a
   * full Circe AST or decoding older messages. Returns `None` on malformed JSON
   * so callers fall back to full `loadUiMessages` (with quarantine + shadow).
   */
  private[nebflow] def scanJsonArrayTailRanges(bytes: Array[Byte], limit: Int): Option[(Array[(Int, Int)], Int)] =
    val len = bytes.length
    var i = 0
    inline def isWs(b: Byte): Boolean = b == ' ' || b == '\n' || b == '\r' || b == '\t'
    while i < len && isWs(bytes(i)) do i += 1
    if i >= len || bytes(i) != '[' then None
    else
      i += 1
      while i < len && isWs(bytes(i)) do i += 1
      if i >= len then None
      else if bytes(i) == ']' then
        i += 1
        while i < len && isWs(bytes(i)) do i += 1
        if i == len then Some((Array.empty[(Int, Int)], 0)) else None
      else
        val cap = math.max(0, limit)
        val ringStart = if cap > 0 then new Array[Int](cap) else Array.emptyIntArray
        val ringEnd = if cap > 0 then new Array[Int](cap) else Array.emptyIntArray
        var total = 0
        var invalid = false
        var done = false
        while !done && !invalid do
          while i < len && isWs(bytes(i)) do i += 1
          if i >= len then invalid = true
          else
            val elemStart = i
            var depth = 0
            var inString = false
            var escaped = false
            var elemDone = false
            while i < len && !elemDone && !invalid do
              val b = bytes(i)
              if inString then
                if escaped then escaped = false
                else if b == '\\' then escaped = true
                else if b == '"' then inString = false
                i += 1
              else if b == '"' then
                inString = true
                i += 1
              else if b == '{' || b == '[' then
                depth += 1
                i += 1
              else if b == '}' || b == ']' then
                if depth == 0 then
                  if b == ']' then elemDone = true
                  else invalid = true
                else
                  depth -= 1
                  i += 1
              else if b == ',' && depth == 0 then elemDone = true
              else i += 1
            if !elemDone then invalid = true
            else
              var elemEnd = i
              while elemEnd > elemStart && isWs(bytes(elemEnd - 1)) do elemEnd -= 1
              if elemEnd <= elemStart then invalid = true
              else
                if cap > 0 then
                  val slot = total % cap
                  ringStart(slot) = elemStart
                  ringEnd(slot) = elemEnd
                total += 1
                if i >= len then invalid = true
                else if bytes(i) == ',' then i += 1
                else if bytes(i) == ']' then
                  i += 1
                  while i < len && isWs(bytes(i)) do i += 1
                  if i == len then done = true
                  else invalid = true
                else invalid = true
        if invalid then None
        else if cap == 0 then Some((Array.empty[(Int, Int)], total))
        else
          val count = math.min(total, cap)
          val out = new Array[(Int, Int)](count)
          val startSlot = if total > cap then total % cap else 0
          var k = 0
          while k < count do
            val idx = (startSlot + k) % cap
            out(k) = (ringStart(idx), ringEnd(idx))
            k += 1
          Some((out, total))

  private val UiSidecarMagic: Int = 0x4e464958
  private val UiSidecarVersionV1: Int = 1
  private val UiSidecarVersionV2: Int = 2

  private final case class UiSidecarData(
    fileSize: Long,
    fileMtime: Long,
    hash: Long,
    starts: Array[Long],
    ends: Array[Long],
    count: Int
  )

  private final case class UiPageReadOutcome(
    page: Option[(List[UiMessage], Int, Int, Boolean)] = None,
    syncSidecar: Option[UiSidecarData] = None,
    healRequested: Boolean = false,
    healData: Option[UiSidecarData] = None
  )

  private def readFullyAt(
    ch: java.nio.channels.FileChannel,
    buf: java.nio.ByteBuffer,
    pos: Long
  ): Boolean =
    var p = pos
    var ok = true
    while ok && buf.hasRemaining do
      val n = ch.read(buf, p)
      if n < 0 then ok = false else p += n.toLong
    ok && !buf.hasRemaining

  /**
   * Cheap content tie for a sidecar: CRC32 over the first/last 256 bytes plus file size.
   * A replaced file of coincidentally identical size+mtime is still rejected; validating
   * costs two tiny positional reads instead of re-reading the whole `.ui.json`.
   */
  private def uiSampleHash(ch: java.nio.channels.FileChannel, fileSize: Long): Long =
    // 采样 hash 单源收编到 history.UiSidecar（#5529 合入）：归档窗口读路径与写路径
    // 共用同一实现，避免两份 CRC32 采样逻辑漂移。
    history.UiSidecar.sampleHashOfChannel(ch, fileSize)

  /**
   * Tail-anchored JSON array scanner: walks the file from its last byte backwards in
   * bounded chunks (1 MiB window), counts every top-level array element and records
   * each element's exact `[start, end)` byte range without loading the file into the
   * heap or decoding any message. Runs against the already-open snapshot channel so a
   * concurrent atomic replace/append cannot tear the snapshot being scanned.
   */
  private[nebflow] def scanJsonArrayAllRangesReverse(
    ch: java.nio.channels.FileChannel,
    fileSize: Long
  ): Option[(Array[Long], Array[Long], Int)] =
    if fileSize <= 0L then None
    else
      val Chunk = 1 << 20
      val buf = new Array[Byte](Chunk)
      val one = java.nio.ByteBuffer.allocate(1)
      var chunkStart = 0L
      var chunkEnd = 0L
      inline def isWs(b: Int): Boolean = b == ' ' || b == '\n' || b == '\r' || b == '\t'

      def byteAtAbs(pos: Long): Int =
        if pos < 0L || pos >= fileSize then -1
        else if pos >= chunkStart && pos < chunkEnd then buf((pos - chunkStart).toInt) & 0xff
        else
          one.clear()
          val n = ch.read(one, pos)
          if n == 1 then one.array()(0) & 0xff else -1

      def skipWsRight(from: Long, limit: Long): Long =
        var q = from
        var b = 0
        while q < limit && { b = byteAtAbs(q); isWs(b) } do q += 1L
        if q < limit then q else -1L

      def isEscapedAt(pos: Long): Boolean =
        var q = pos - 1L
        var backslashes = 0
        var go = true
        while go && q >= 0L do
          if byteAtAbs(q) == '\\' then
            backslashes += 1
            q -= 1L
          else go = false
        (backslashes & 1) == 1

      var revStarts = new Array[Long](64)
      var revEnds = new Array[Long](64)
      var count = 0
      def push(s: Long, e: Long): Unit =
        if count == revStarts.length then
          val nextCap = math.max(64, revStarts.length * 2)
          revStarts = java.util.Arrays.copyOf(revStarts, nextCap)
          revEnds = java.util.Arrays.copyOf(revEnds, nextCap)
        revStarts(count) = s
        revEnds(count) = e
        count += 1

      // phase 0: skip trailing ws, consume ']'; 1: skip ws, '[' (empty) or last elem end;
      // 2: scan one element backwards; 3: skip ws left after comma to next elem end;
      // 4: validate remaining leading ws after '['.
      var phase = 0
      var inString = false
      var depth = 0
      var elemEnd = -1L
      var invalid = false
      var chunkEndPos = fileSize
      while !invalid && chunkEndPos > 0L do
        val cStart = math.max(0L, chunkEndPos - Chunk.toLong)
        val cLen = (chunkEndPos - cStart).toInt
        val bb = java.nio.ByteBuffer.wrap(buf, 0, cLen)
        var rpos = cStart
        var readOk = true
        while readOk && bb.hasRemaining do
          val n = ch.read(bb, rpos)
          if n < 0 then readOk = false else rpos += n.toLong
        if !readOk then invalid = true
        else
          chunkStart = cStart
          chunkEnd = chunkEndPos
          var p = cLen - 1
          while p >= 0 && !invalid do
            if phase == 2 && inString then
              // Tight backward scan for the next quote inside a string; large message
              // bodies spend almost all their bytes here.
              var q = p
              while q >= 0 && buf(q) != '"' do q -= 1
              if q < 0 then p = -1
              else
                if !isEscapedAt(cStart + q.toLong) then inString = false
                p = q - 1
            else
              val c = buf(p) & 0xff
              val abs = cStart + p.toLong
              phase match
                case 0 =>
                  if isWs(c) then p -= 1
                  else if c == ']' then
                    phase = 1
                    p -= 1
                  else invalid = true
                case 1 =>
                  if isWs(c) then p -= 1
                  else if c == '[' then
                    phase = 4
                    p -= 1
                  else
                    elemEnd = abs + 1L
                    phase = 2
                    // reprocess this byte as the element's last byte
                case 2 =>
                  if c == '"' then
                    inString = true
                    p -= 1
                  else if c == '}' || c == ']' then
                    depth += 1
                    p -= 1
                  else if c == '{' then
                    if depth > 0 then
                      depth -= 1
                      p -= 1
                    else invalid = true
                  else if c == '[' then
                    if depth > 0 then
                      depth -= 1
                      p -= 1
                    else
                      val start = skipWsRight(abs + 1L, elemEnd)
                      if start < 0L || start >= elemEnd then invalid = true
                      else
                        push(start, elemEnd)
                        phase = 4
                        p -= 1
                  else if c == ',' && depth == 0 then
                    val start = skipWsRight(abs + 1L, elemEnd)
                    if start < 0L || start >= elemEnd then invalid = true
                    else
                      push(start, elemEnd)
                      phase = 3
                      p -= 1
                  else p -= 1
                case 3 =>
                  if isWs(c) then p -= 1
                  else if c == ',' || c == '[' then invalid = true
                  else
                    elemEnd = abs + 1L
                    depth = 0
                    inString = false
                    phase = 2
                    // reprocess this byte as the previous element's last byte
                case _ =>
                  if isWs(c) then p -= 1 else invalid = true
          chunkEndPos = cStart
      if invalid || phase != 4 then None
      else
        val starts = new Array[Long](count)
        val ends = new Array[Long](count)
        var k = 0
        while k < count do
          starts(k) = revStarts(count - 1 - k)
          ends(k) = revEnds(count - 1 - k)
          k += 1
        Some((starts, ends, count))

  private def readUiSidecar(
    idxPath: java.nio.file.Path,
    expectedSize: Long,
    expectedMtime: Long,
    snapshotHash: Long
  ): Option[UiSidecarData] =
    if !java.nio.file.Files.isRegularFile(idxPath) then None
    else
      scala.util
        .Try {
          val raw = java.nio.file.Files.readAllBytes(idxPath)
          if raw.length < 28 then None
          else
            val bb = java.nio.ByteBuffer.wrap(raw)
            val magic = bb.getInt()
            val ver = bb.getInt()
            val fSize = bb.getLong()
            val fMtime = bb.getLong()
            val count = bb.getInt()
            if magic != UiSidecarMagic ||
              (ver != UiSidecarVersionV1 && ver != UiSidecarVersionV2) ||
              fSize != expectedSize || fMtime != expectedMtime || count < 0
            then None
            else
              val hasHash = ver == UiSidecarVersionV2
              val storedHash = if hasHash then bb.getLong() else -1L
              val headerLen = if hasHash then 36 else 28
              if hasHash && storedHash != snapshotHash then None
              else if raw.length.toLong != headerLen.toLong + count.toLong * 16L then None
              else
                val starts = new Array[Long](count)
                val ends = new Array[Long](count)
                var i = 0
                var ok = true
                var prevEnd = -1L
                while i < count && ok do
                  val s = bb.getLong()
                  val e = bb.getLong()
                  if s < 0L || e <= s || e > expectedSize || (i > 0 && s <= prevEnd) then ok = false
                  else
                    starts(i) = s
                    ends(i) = e
                    prevEnd = e
                    i += 1
                if !ok then None
                else if count > 0 && (starts(0) < 1L || ends(count - 1) >= expectedSize) then None
                else Some(UiSidecarData(fSize, fMtime, storedHash, starts, ends, count))
        }
        .toOption
        .flatten

  private def writeUiSidecarAtomic(idxPath: java.nio.file.Path, data: UiSidecarData): Unit =
    scala.util
      .Try {
        val bb = java.nio.ByteBuffer.allocate(36 + data.count * 16)
        bb.putInt(UiSidecarMagic)
        bb.putInt(UiSidecarVersionV2)
        bb.putLong(data.fileSize)
        bb.putLong(data.fileMtime)
        bb.putInt(data.count)
        bb.putLong(data.hash)
        var i = 0
        while i < data.count do
          bb.putLong(data.starts(i))
          bb.putLong(data.ends(i))
          i += 1
        val tmp =
          idxPath.resolveSibling(idxPath.getFileName.toString + s".tmp-${java.util.UUID.randomUUID().toString.take(8)}")
        java.nio.file.Files.write(tmp, bb.array())
        java.nio.file.Files.move(
          tmp,
          idxPath,
          java.nio.file.StandardCopyOption.REPLACE_EXISTING,
          java.nio.file.StandardCopyOption.ATOMIC_MOVE
        )
      }
      .recover { case _ => () }

  private def readUiPageFromSnapshot(
    ch: java.nio.channels.FileChannel,
    idxPath: java.nio.file.Path,
    fSize: Long,
    fMtime: Long,
    limit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int]
  ): UiPageReadOutcome =
    val snapshotHash = uiSampleHash(ch, fSize)
    val idxExists = java.nio.file.Files.isRegularFile(idxPath)
    readUiSidecar(idxPath, fSize, fMtime, snapshotHash) match
      case Some(sc) =>
        decodePageFromRanges(ch, fSize, sc.starts, sc.ends, sc.count, limit, beforeIndex, maxBytes) match
          case Some(page) => UiPageReadOutcome(Some(page))
          case None =>
            scanUiPageFallback(ch, fSize, fMtime, snapshotHash, limit, beforeIndex, maxBytes, asyncHeal = true)
      case None if idxExists =>
        // Existing sidecar is half-written / stale / corrupt: never trust it; serve this
        // request from the scan path and heal the sidecar in the background.
        scanUiPageFallback(ch, fSize, fMtime, snapshotHash, limit, beforeIndex, maxBytes, asyncHeal = true)
      case None =>
        // Missing sidecar on a legacy session: lazy-build it from this very scan (written
        // synchronously after the snapshot check so the first cold read heals the file).
        scanUiPageFallback(ch, fSize, fMtime, snapshotHash, limit, beforeIndex, maxBytes, asyncHeal = false)

  private def scanUiPageFallback(
    ch: java.nio.channels.FileChannel,
    fSize: Long,
    fMtime: Long,
    snapshotHash: Long,
    limit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int],
    asyncHeal: Boolean
  ): UiPageReadOutcome =
    scanJsonArrayAllRangesReverse(ch, fSize) match
      case None => UiPageReadOutcome(None)
      case Some((starts, ends, total)) =>
        decodePageFromRanges(ch, fSize, starts, ends, total, limit, beforeIndex, maxBytes) match
          case None => UiPageReadOutcome(None)
          case Some(page) =>
            val data = UiSidecarData(fSize, fMtime, snapshotHash, starts, ends, total)
            if asyncHeal then UiPageReadOutcome(Some(page), healRequested = true, healData = Some(data))
            else UiPageReadOutcome(Some(page), syncSidecar = Some(data))

  private def decodePageFromRanges(
    ch: java.nio.channels.FileChannel,
    fSize: Long,
    starts: Array[Long],
    ends: Array[Long],
    total: Int,
    limit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int]
  ): Option[(List[UiMessage], Int, Int, Boolean)] =
    val safeLimit = Math.max(0, limit)
    val (rawOffset, rawEnd) = beforeIndex match
      case None => (Math.max(0, total - safeLimit), total)
      case Some(before) =>
        val clamped = Math.max(0, Math.min(before, total))
        (Math.max(0, clamped - safeLimit), clamped)
    if rawEnd <= rawOffset then Some((Nil, total, rawOffset, rawOffset > 0))
    else if rawOffset < 0 || rawEnd > starts.length || rawEnd > ends.length then None
    else
      val cap = maxBytes.filter(_ > 0)
      var bytes = 0
      var i = rawEnd - 1
      var keepFrom = rawEnd
      var stop = false
      var ok = true
      var acc = List.empty[UiMessage]
      while i >= rawOffset && !stop && ok do
        val s = starts(i)
        val e = ends(i)
        val lenLong = e - s
        if lenLong <= 0L || lenLong > Int.MaxValue.toLong || e > fSize then ok = false
        else
          val rawBuf = new Array[Byte](lenLong.toInt)
          val bb = java.nio.ByteBuffer.wrap(rawBuf)
          if !readFullyAt(ch, bb, s) then ok = false
          else
            val sliceStr = new String(rawBuf, java.nio.charset.StandardCharsets.UTF_8)
            decode[UiMessage](sliceStr) match
              case Right(msg) =>
                cap match
                  case Some(c) if (rawEnd - rawOffset) > 1 =>
                    val projected = msg match
                      case u: UiMessage.User if u.fileChanges.isDefined =>
                        u.copy(fileChanges =
                          u.fileChanges.map(nebflow.shared.FileChangesProjection.toLightweightSummary)
                        )
                      case other => other
                    val sz = projected.asJson.noSpaces.getBytes(java.nio.charset.StandardCharsets.UTF_8).length
                    if i == rawEnd - 1 || bytes + sz <= c then
                      bytes += sz
                      acc = msg :: acc
                      keepFrom = i
                      i -= 1
                    else stop = true
                  case _ =>
                    acc = msg :: acc
                    keepFrom = i
                    i -= 1
              case Left(_) => ok = false
      if ok then Some((acc, total, keepFrom, keepFrom > 0)) else None

  private def writeUiSidecarIfUnchanged(id: String, data: UiSidecarData): IO[Unit] =
    getAppendSemaphore(id)
      .flatMap(_.permit.use { _ =>
        IO.blocking {
          val f = uiFile(id)
          if os.exists(f) then
            val nio = f.toNIO
            val attrs =
              java.nio.file.Files.readAttributes(nio, classOf[java.nio.file.attribute.BasicFileAttributes])
            if attrs.isRegularFile &&
              attrs.size() == data.fileSize &&
              attrs.lastModifiedTime().toMillis == data.fileMtime
            then
              val ch = java.nio.channels.FileChannel.open(nio, java.nio.file.StandardOpenOption.READ)
              try
                if uiSampleHash(ch, attrs.size()) == data.hash then writeUiSidecarAtomic(uiIdxFile(id).toNIO, data)
              finally ch.close()
        }
      })
      .handleErrorWith(e => logger.warn(s"UI sidecar write failed for $id: ${e.getMessage}"))

  private def scheduleUiSidecarHeal(id: String, prebuilt: Option[UiSidecarData]): IO[Unit] =
    cats.effect.Deferred[IO, Unit].flatMap { done =>
      sidecarHeals
        .modify { m =>
          if m.contains(id) then (m, false) else (m.updated(id, done), true)
        }
        .flatMap { launch =>
          if !launch then IO.unit
          else
            healUiSidecarSync(id, prebuilt)
              .handleErrorWith(e => logger.warn(s"UI sidecar heal failed for $id: ${e.getMessage}"))
              .guarantee(sidecarHeals.update(_ - id) *> done.complete(()).void)
              .start
              .void
        }
    }

  private[nebflow] def awaitUiSidecarHealForTest(id: String): IO[Unit] =
    sidecarHeals.get.flatMap(_.get(id) match
      case Some(done) => done.get
      case None => IO.unit)

  private def healUiSidecarSync(id: String, prebuilt: Option[UiSidecarData]): IO[Unit] =
    getAppendSemaphore(id).flatMap(_.permit.use { _ =>
      IO.blocking {
        val f = uiFile(id)
        if os.exists(f) then
          val nio = f.toNIO
          val idxPath = uiIdxFile(id).toNIO
          val attrsBefore =
            java.nio.file.Files.readAttributes(nio, classOf[java.nio.file.attribute.BasicFileAttributes])
          val ch = java.nio.channels.FileChannel.open(nio, java.nio.file.StandardOpenOption.READ)
          try
            val snapSize = ch.size()
            val attrsAfter =
              java.nio.file.Files.readAttributes(nio, classOf[java.nio.file.attribute.BasicFileAttributes])
            if attrsBefore.isRegularFile && attrsAfter.isRegularFile &&
              attrsBefore.size() == snapSize && attrsAfter.size() == snapSize &&
              attrsBefore.lastModifiedTime().toMillis == attrsAfter.lastModifiedTime().toMillis
            then
              val fMtime = attrsAfter.lastModifiedTime().toMillis
              val hash = uiSampleHash(ch, snapSize)
              val data = prebuilt match
                case Some(p) if p.fileSize == snapSize && p.fileMtime == fMtime && p.hash == hash => Some(p)
                case _ =>
                  scanJsonArrayAllRangesReverse(ch, snapSize).map { case (starts, ends, count) =>
                    UiSidecarData(snapSize, fMtime, hash, starts, ends, count)
                  }
              data.foreach(d => writeUiSidecarAtomic(idxPath, d))
          finally ch.close()
      }
    })

  private def loadUiPageFromSidecar(
    id: String,
    limit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int]
  ): IO[(List[UiMessage], Int, Int, Boolean)] =
    uiCacheState.get.flatMap { st =>
      if st.isUnconfirmedCorrupt(id) then
        IO.raiseError(
          SessionStore.HistoryReadUnconfirmedException(id, "corrupt ui.json quarantined without shadow recovery")
        )
      else
        IO.blocking {
          val f = uiFile(id)
          if !os.exists(f) then
            if hasQuarantinedUiFile(id) then
              Left(
                SessionStore.HistoryReadUnconfirmedException(id, "ui.json missing with quarantined corrupt evidence")
              )
            else Right(UiPageReadOutcome(Some((Nil, 0, 0, false))))
          else
            scala.util.Try {
              val nioPath = f.toNIO
              val idxPath = uiIdxFile(id).toNIO
              var outcome: UiPageReadOutcome = null
              var attempt = 0
              var lastErr: Throwable = null
              while outcome == null && attempt < 4 do
                attempt += 1
                var ch: java.nio.channels.FileChannel = null
                try
                  val attrsBefore =
                    java.nio.file.Files.readAttributes(nioPath, classOf[java.nio.file.attribute.BasicFileAttributes])
                  if !attrsBefore.isRegularFile then outcome = UiPageReadOutcome(None)
                  else
                    ch = java.nio.channels.FileChannel.open(nioPath, java.nio.file.StandardOpenOption.READ)
                    val snapSize = ch.size()
                    val attrsAfter =
                      java.nio.file.Files.readAttributes(nioPath, classOf[java.nio.file.attribute.BasicFileAttributes])
                    if attrsBefore.size() == snapSize && attrsAfter.size() == snapSize &&
                      attrsBefore.lastModifiedTime().toMillis == attrsAfter.lastModifiedTime().toMillis
                    then
                      outcome = readUiPageFromSnapshot(
                        ch,
                        idxPath,
                        snapSize,
                        attrsAfter.lastModifiedTime().toMillis,
                        limit,
                        beforeIndex,
                        maxBytes
                      )
                catch
                  case _: java.nio.file.NoSuchFileException => outcome = UiPageReadOutcome(None)
                  case scala.util.control.NonFatal(e) => lastErr = e
                finally
                  if ch != null then
                    try ch.close()
                    catch case _: Exception => ()
              if outcome == null then
                if lastErr != null then throw lastErr
                else UiPageReadOutcome(None)
              else outcome
            } match
              case scala.util.Failure(readErr) =>
                Left(SessionStore.HistoryReadUnconfirmedException(id, s"read failed: ${readErr.getMessage}"))
              case scala.util.Success(res) => Right(res)
        }.flatMap {
          case Left(err) => IO.raiseError(err)
          case Right(outcome) =>
            val sidecarIO = outcome.syncSidecar match
              case Some(data) => writeUiSidecarIfUnchanged(id, data)
              case None => IO.unit
            val healIO =
              if outcome.healRequested then scheduleUiSidecarHeal(id, outcome.healData) else IO.unit
            (sidecarIO *> healIO) *> (outcome.page match
              case Some(page) =>
                (if beforeIndex.isEmpty && page._2 > 0 then uiCacheState.update(_.ensureRevision(id)) else IO.unit)
                  .as(page)
              case None =>
                loadUiMessagesStrict(id).map { all =>
                  val total = all.size
                  val safeLimit = Math.max(0, limit)
                  val (rawOffset, rawSlice, rawHasMore) = beforeIndex match
                    case None =>
                      val offset = Math.max(0, total - safeLimit)
                      (offset, all.slice(offset, total), offset > 0)
                    case Some(before) =>
                      val clampedBefore = Math.max(0, Math.min(before, total))
                      val offset = Math.max(0, clampedBefore - safeLimit)
                      val actualLimit = Math.min(safeLimit, clampedBefore)
                      (offset, all.slice(offset, offset + actualLimit), offset > 0)
                  trimHistoryPageByBytes(rawSlice, rawOffset, total, rawHasMore, maxBytes)
                })
        }
    }

  private def trimHistoryPageByBytes(
    rawSlice: List[UiMessage],
    rawOffset: Int,
    total: Int,
    rawHasMore: Boolean,
    maxBytes: Option[Int]
  ): (List[UiMessage], Int, Int, Boolean) =
    maxBytes match
      case Some(cap) if cap > 0 && rawSlice.size > 1 =>
        import io.circe.syntax.*
        var bytes = 0
        var keepFrom = rawSlice.size - 1
        var i = rawSlice.size - 1
        var stop = false
        while i >= 0 && !stop do
          val projected = rawSlice(i) match
            case u: UiMessage.User if u.fileChanges.isDefined =>
              u.copy(fileChanges = u.fileChanges.map(nebflow.shared.FileChangesProjection.toLightweightSummary))
            case other => other
          val sz = projected.asJson.noSpaces.getBytes(java.nio.charset.StandardCharsets.UTF_8).length
          if i == rawSlice.size - 1 || bytes + sz <= cap then
            bytes += sz
            keepFrom = i
            i -= 1
          else stop = true
        val finalOffset = rawOffset + keepFrom
        (rawSlice.drop(keepFrom), total, finalOffset, finalOffset > 0)
      case _ =>
        (rawSlice, total, rawOffset, rawHasMore)

  // ── Global-ordinal history pagination across archive + active window ──────

  private final case class WindowAccess(
    len: Int,
    slice: (Int, Int) => Either[Throwable, List[UiMessage]]
  )

  private final case class HistoryReadContext(
    manifest: HistorySegments.Manifest,
    access: WindowAccess,
    hasManifestFile: Boolean
  )

  private def reconcileCacheWindow(
    id: String,
    manifest: HistorySegments.Manifest,
    vec: Vector[UiMessage]
  ): IO[(HistorySegments.Manifest, WindowAccess)] =
    if manifest.archivedCount == 0 && manifest.windowHeadKey.isEmpty then
      IO.pure((manifest, WindowAccess(vec.size, (a, b) => Right(vec.slice(a, b).toList))))
    else
      IO.blocking(HistorySegments.reconcileWindow(sessionsDir, id, manifest, vec.toList)).flatMap {
        case (kept, updated, dropped) =>
          val persist =
            if updated != manifest then
              IO.blocking {
                try HistorySegments.writeManifest(sessionsDir, id, updated)
                catch
                  case e: Throwable =>
                    logger.warnSync(s"history archive manifest update failed for $id: ${e.getMessage}")
              }
            else IO.unit
          val refreshCache =
            if dropped > 0 then
              uiCacheState.get.flatMap { st =>
                if st.get(id).isDefined then updateUiCache(id, kept, dirty = st.dirty.contains(id)) else IO.unit
              }
            else IO.unit
          (persist *> refreshCache).as {
            val keptVec = kept.toVector
            (updated, WindowAccess(keptVec.size, (a, b) => Right(keptVec.slice(a, b).toList)))
          }
      }

  private def decodeUiElementAt(
    nioPath: java.nio.file.Path,
    starts: Array[Long],
    ends: Array[Long],
    index: Int
  ): Option[UiMessage] =
    if index < 0 || index >= starts.length then None
    else
      scala.util
        .Try {
          val len = (ends(index) - starts(index)).toInt
          if len <= 0 then None
          else
            val raw = new Array[Byte](len)
            val ch = java.nio.channels.FileChannel.open(nioPath, java.nio.file.StandardOpenOption.READ)
            try
              val bb = java.nio.ByteBuffer.wrap(raw)
              var pos = starts(index)
              while bb.hasRemaining do
                val n = ch.read(bb, pos)
                if n < 0 then throw new java.io.EOFException("unexpected EOF reading ui.json slice")
                pos += n
            finally ch.close()
            decode[UiMessage](new String(raw, java.nio.charset.StandardCharsets.UTF_8)).toOption
        }
        .toOption
        .flatten

  private def readUiSliceFromRanges(
    nioPath: java.nio.file.Path,
    starts: Array[Long],
    ends: Array[Long],
    from: Int,
    to: Int
  ): Either[Throwable, List[UiMessage]] =
    val total = starts.length
    val a = math.max(0, math.min(from, total))
    val b = math.max(a, math.min(to, total))
    if b <= a then Right(Nil)
    else
      scala.util.Try {
        val ch = java.nio.channels.FileChannel.open(nioPath, java.nio.file.StandardOpenOption.READ)
        try
          val buf = List.newBuilder[UiMessage]
          var i = a
          while i < b do
            val len = (ends(i) - starts(i)).toInt
            if len <= 0 then throw new RuntimeException("empty element range")
            val raw = new Array[Byte](len)
            val bb = java.nio.ByteBuffer.wrap(raw)
            var pos = starts(i)
            while bb.hasRemaining do
              val n = ch.read(bb, pos)
              if n < 0 then throw new java.io.EOFException("unexpected EOF reading ui.json slice")
              pos += n
            decode[UiMessage](new String(raw, java.nio.charset.StandardCharsets.UTF_8)) match
              case Right(msg) => buf += msg
              case Left(err) => throw new RuntimeException(s"ui.json slice decode: ${err.getMessage}")
            i += 1
          buf.result()
        finally ch.close()
      }.toEither

  private def sidecarWindowAccess(
    sessionId: String,
    manifest: HistorySegments.Manifest
  ): IO[Option[WindowAccess]] =
    IO.blocking[Either[Throwable, Option[WindowAccess]]] {
      val f = uiFile(sessionId)
      if !os.exists(f) then
        if hasQuarantinedUiFile(sessionId) then
          Left(
            SessionStore.HistoryReadUnconfirmedException(
              sessionId,
              "ui.json missing with quarantined corrupt evidence"
            )
          )
        else Right(Some(WindowAccess(0, (_, _) => Right(Nil))))
      else
        val nioPath = f.toNIO
        val idxPath = uiIdxFile(sessionId).toNIO
        UiSidecar.rangesFor(nioPath, idxPath) match
          case None => Right(None)
          case Some((starts, ends, count)) =>
            val clean =
              if count <= 0 then true
              else
                decodeUiElementAt(nioPath, starts, ends, 0) match
                  case None => false
                  case Some(first) =>
                    manifest.windowHeadKey match
                      case Some(k) => HistorySegments.messageKey(first) == k
                      case None => manifest.archivedCount == 0
            if !clean then Right(None)
            else Right(Some(WindowAccess(count, (a, b) => readUiSliceFromRanges(nioPath, starts, ends, a, b))))
    }.flatMap {
      case Left(err) => IO.raiseError(err)
      case Right(opt) => IO.pure(opt)
    }

  private def loadHistoryReadContext(sessionId: String): IO[HistoryReadContext] =
    IO.blocking {
      val (m, _) = HistorySegments.loadManifest(sessionsDir, sessionId)
      val present = os.exists(HistorySegments.manifestFile(sessionsDir, sessionId)) || m.segments.nonEmpty
      (m, present)
    }.flatMap { case (manifest, present) =>
      uiCacheState.get.flatMap { st =>
        st.getVec(sessionId) match
          case Some(vec) =>
            reconcileCacheWindow(sessionId, manifest, vec).map { case (m2, access) =>
              HistoryReadContext(m2, access, present)
            }
          case None =>
            if st.isUnconfirmedCorrupt(sessionId) then
              IO.raiseError(
                SessionStore.HistoryReadUnconfirmedException(
                  sessionId,
                  "corrupt ui.json quarantined without shadow recovery"
                )
              )
            else
              sidecarWindowAccess(sessionId, manifest).flatMap {
                case Some(access) => IO.pure(HistoryReadContext(manifest, access, present))
                case None =>
                  loadHistoryMessagesStrict(sessionId).flatMap { wins =>
                    IO.blocking {
                      val (m2, _) = HistorySegments.loadManifest(sessionsDir, sessionId)
                      val present2 =
                        os.exists(HistorySegments.manifestFile(sessionsDir, sessionId)) || m2.segments.nonEmpty
                      (m2, present2)
                    }.map { case (m2, present2) =>
                      val winVec = wins.toVector
                      HistoryReadContext(
                        m2,
                        WindowAccess(winVec.size, (a, b) => Right(winVec.slice(a, b).toList)),
                        present2
                      )
                    }
                  }
              }
      }
    }

  private def archiveRead(
    sessionId: String,
    manifest: HistorySegments.Manifest,
    from: Int,
    to: Int
  ): IO[List[UiMessage]] =
    if to <= from then IO.pure(Nil)
    else
      IO.blocking(HistorySegments.readArchiveRange(sessionsDir, sessionId, manifest, from, to)).flatMap {
        case Right(msgs) => IO.pure(msgs)
        case Left(err) => IO.raiseError(new RuntimeException(s"history archive read failed: $err"))
      }

  private def windowSlice(access: WindowAccess, from: Int, to: Int): IO[List[UiMessage]] =
    if to <= from then IO.pure(Nil)
    else access.slice(from, to).fold(IO.raiseError, IO.pure)

  private def historyMetaOf(ctx: HistoryReadContext, degraded: Boolean): SessionStore.HistoryMeta =
    val windowLen = ctx.access.len
    val archived = ctx.manifest.archivedCount
    val total = archived + windowLen
    val lostUnknown =
      if !ctx.hasManifestFile then windowLen >= SessionStore.MaxStoredUiMessages else ctx.manifest.lostUnknown
    val lostBefore = if lostUnknown then None else Some(math.max(0L, ctx.manifest.lostCount).toInt)
    SessionStore.HistoryMeta(total, archived, lostBefore, lostUnknown, ctx.manifest.windowBaseOrdinal, degraded)

  /**
   * 一行 UI 消息是否有可见渲染载体（恢复会话空历史批 2026-12-21）：system 帧的
   * 渲染面在「compaction 生命周期 → zero-trace 批（2026-10-28）」后对
   * compacting/compacted/compactFailed 一律 null（数据留账、界面零渲染），通用
   * 通告行也只是灰字通知 —— 不能当「历史读得到」的证据。其余帧（user/ai/
   * tool/agent/ask 族、askPermission、mcpCard）都有可见载体。
   */
  private def isRenderableUi(m: UiMessage): Boolean = m match
    case _: UiMessage.System => false
    case u: UiMessage.User => u.text.trim.nonEmpty || u.attachments.nonEmpty
    case a: UiMessage.Ai => a.text.trim.nonEmpty || a.thinking.exists(_.trim.nonEmpty)
    case _ => true

  /**
   * 整史（归档段 ∪ 活动窗）是否零渲染帧。只在分页窗已经零渲染帧时才被调用
   * （[[getHistoryPageWithMeta]]），健康会话从不进入此路径。
   */
  private def fullHistoryStarving(sessionId: String, ctx: HistoryReadContext): IO[Boolean] =
    for
      archived <- archiveRead(sessionId, ctx.manifest, 0, ctx.manifest.archivedCount)
      window <- windowSlice(ctx.access, 0, ctx.access.len)
    yield !(archived ++ window).exists(isRenderableUi)

  /**
   * 主转录 → 回放行（恢复会话空历史批 2026-12-21）。与 external 腿的转换
   * （[[loadHistoryMessagesInternal]]）同形，另有两处增补：
   *   - `<system-reminder>` 注入块剥除（[[SystemReminderBlock]]，lastTranscriptPreview
   *     同口径）——转录是 LLM 侧真源，用户气泡里不该出现时钟/通道注入行；
   *   - 空文本行丢弃——tool_use/tool_result 段不成 Text 块 ⇒ textContent 为空 ⇒
   *     跳过（工具卡不从转录重建，回放面呈现对话正文）。
   * 上限 takeRight([[SessionStore.MaxStoredUiMessages]])——与回放档裁剪语义一致。
   */
  private def transcriptRenderRows(msgs: List[Message]): List[UiMessage] =
    msgs
      .flatMap { message =>
        message.role match
          case MessageRole.User =>
            val text = SystemReminderBlock.replaceAllIn(message.textContent, " ").trim
            if text.nonEmpty then
              Some(
                UiMessage.User(
                  text,
                  injected = message.source.isDefined,
                  timestamp = message.timestamp,
                  source = message.source
                )
              )
            else None
          case MessageRole.Assistant =>
            val text = SystemReminderBlock.replaceAllIn(message.textContent, " ").trim
            if text.nonEmpty then Some(UiMessage.Ai(text, timestamp = message.timestamp))
            else None
          case MessageRole.System => None
      }
      .takeRight(SessionStore.MaxStoredUiMessages)

  /**
   * 回放面整史零渲染帧时，正文分页回落主转录（恢复会话空历史批 2026-12-21，
   * 作者报障「这种恢复了的对话点进去还是看不到对话历史」）。
   *
   * 病灶链（本机 ba3dbc96 实测）：compaction 循环往 `<id>.ui.json` 刷了 1600 条
   * 生命周期 system 行（恰好顶满 [[MaxStoredUiMessages]]）→
   * trim-on-append 把真实 user/ai 行整批挤出回放面 → 换包恢复把这批 `.ui.json`
   * 原样带回 → `getHistoryPageWithMeta` 只剩零渲染帧 → 前端 compaction 零渲染批
   * 整页挂不出行 ⇒ 消息区空白。列表预览在 #5161 已有转录回落
   * （[[lastTranscriptPreview]]），本腿补齐正文分页（WS historyPage + REST
   * history 同源）的同一兜底。
   *
   * 转录也不可读（缺档/空/全 system）⇒ 原页照发（与改前逐字一致）。只读合成、
   * 不写盘不回填 `.ui.json`——落盘重建留给作者裁定。
   */
  private def transcriptFallbackResult(
    sessionId: String,
    safeLimit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int],
    base: SessionStore.HistoryPageResult
  ): IO[SessionStore.HistoryPageResult] =
    loadMessagesForSession(sessionId).map { msgs =>
      val synthesized = transcriptRenderRows(msgs)
      if synthesized.isEmpty then base
      else
        val total = synthesized.size
        val (rawFrom, rawTo) = beforeIndex match
          case None => (math.max(0, total - safeLimit), total)
          case Some(before) =>
            val clamped = math.max(0, math.min(before, total))
            (math.max(0, clamped - safeLimit), clamped)
        val (trimmed, _, finalOffset, finalHasMore) =
          trimHistoryPageByBytes(synthesized.slice(rawFrom, rawTo), rawFrom, total, rawFrom > 0, maxBytes)
        SessionStore.HistoryPageResult(
          trimmed,
          total,
          finalOffset,
          finalHasMore,
          archivedCount = 0,
          lostBefore = Some(0),
          lostBeforeUnknown = false,
          windowBaseOrdinal = 0,
          archiveDegraded = false
        )
    }

  def getHistoryPageWithMeta(
    sessionId: String,
    limit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int] = None
  ): IO[SessionStore.HistoryPageResult] =
    val safeLimit = Math.max(0, limit)
    if sessionId.startsWith(nebflow.core.executor.ExternalSessionRunner.SessionPrefix) then
      loadHistoryMessagesStrict(sessionId).map { all =>
        val total = all.size
        val (rawFrom, rawTo) = beforeIndex match
          case None => (math.max(0, total - safeLimit), total)
          case Some(before) =>
            val clamped = math.max(0, math.min(before, total))
            (math.max(0, clamped - safeLimit), clamped)
        val (trimmed, _, finalOffset, finalHasMore) =
          trimHistoryPageByBytes(all.slice(rawFrom, rawTo), rawFrom, total, rawFrom > 0, maxBytes)
        SessionStore.HistoryPageResult(
          trimmed,
          total,
          finalOffset,
          finalHasMore,
          archivedCount = 0,
          lostBefore = Some(0),
          lostBeforeUnknown = false,
          windowBaseOrdinal = 0,
          archiveDegraded = false
        )
      }
    else
      isArchiveDegraded(sessionId).flatMap { degraded =>
        loadHistoryReadContext(sessionId).flatMap { ctx =>
          val meta = historyMetaOf(ctx, degraded)
          val total = meta.total
          val archivedCount = ctx.manifest.archivedCount
          val (rawFrom, rawTo) = beforeIndex match
            case None => (math.max(0, total - safeLimit), total)
            case Some(before) =>
              val clamped = math.max(0, Math.min(before, total))
              (math.max(0, clamped - safeLimit), clamped)
          val rawHasMore = rawFrom > 0
          val archiveTo = Math.min(rawTo, archivedCount)
          val winGlobalFrom = math.max(rawFrom, archivedCount)
          val winLocalFrom = winGlobalFrom - archivedCount
          val winLocalTo = Math.max(winLocalFrom, rawTo - archivedCount)
          (for
            archivePart <- archiveRead(sessionId, ctx.manifest, rawFrom, archiveTo)
            windowPart <- windowSlice(ctx.access, winLocalFrom, winLocalTo)
            combined = archivePart ++ windowPart
            (trimmed, _, finalOffset, finalHasMore) =
              trimHistoryPageByBytes(combined, rawFrom, total, rawHasMore, maxBytes)
            base = SessionStore.HistoryPageResult(
              trimmed,
              total,
              finalOffset,
              finalHasMore,
              archivedCount,
              meta.lostBefore,
              meta.lostBeforeUnknown,
              meta.windowBaseOrdinal,
              degraded
            )
            page <-
              if combined.exists(isRenderableUi) then IO.pure(base)
              else
                // 分页窗零渲染帧 ≠ 整史病了（健康的压缩状态尾 + 有内容的归档段
                // 都长这样）：整史（归档段 ∪ 活动窗）确认一次；任一段有渲染帧
                // ⇒ 原页照发；整史零渲染帧 ⇒ 转录回落（转录也不可读时仍发原页，
                // 行为与改前逐字一致）。
                fullHistoryStarving(sessionId, ctx).flatMap {
                  case true => transcriptFallbackResult(sessionId, safeLimit, beforeIndex, maxBytes, base)
                  case false => IO.pure(base)
                }
          yield page).flatTap { r =>
            if beforeIndex.isEmpty && r.total > 0 then uiCacheState.update(_.ensureRevision(sessionId))
            else IO.unit
          }
        }
      }

  /**
   * Single-read history page in **global ordinals** (archive + active window):
   * - beforeIndex = None: latest `limit` messages (initial load / session switch);
   * - beforeIndex = Some(n): up to `limit` messages before global ordinal n;
   *   a page crossing `archivedCount` stitches the archive tail + window head.
   * Returns (messages, total, offset, hasMore) where total = archivedCount + windowLen.
   */
  def getHistoryPage(
    sessionId: String,
    limit: Int,
    beforeIndex: Option[Int],
    maxBytes: Option[Int] = None
  ): IO[(List[UiMessage], Int, Int, Boolean)] =
    getHistoryPageWithMeta(sessionId, limit, beforeIndex, maxBytes)
      .map(r => (r.messages, r.total, r.offset, r.hasMore))

  /** Forward global-ordinal range reader (REST `/sessions/<id>/history`). */
  def getHistoryRangeWithMeta(
    sessionId: String,
    offset: Int,
    limit: Int
  ): IO[(List[UiMessage], SessionStore.HistoryMeta)] =
    val start0 = math.max(0, offset)
    if sessionId.startsWith(nebflow.core.executor.ExternalSessionRunner.SessionPrefix) then
      loadHistoryMessagesStrict(sessionId).map { all =>
        val total = all.size
        val start = math.min(start0, total)
        val end = if limit <= 0 then total else math.min(total, start + limit)
        (
          all.slice(start, end),
          SessionStore.HistoryMeta(total, 0, Some(0), false, 0, false)
        )
      }
    else
      isArchiveDegraded(sessionId).flatMap { degraded =>
        loadHistoryReadContext(sessionId).flatMap { ctx =>
          val meta = historyMetaOf(ctx, degraded)
          val total = meta.total
          val start = math.min(start0, total)
          val end = if limit <= 0 then total else math.min(total, start + limit)
          val archived = ctx.manifest.archivedCount
          val archiveTo = math.min(end, archived)
          val winGlobalFrom = math.max(start, archived)
          val winLocalFrom = winGlobalFrom - archived
          val winLocalTo = Math.max(winLocalFrom, end - archived)
          for
            archivePart <- archiveRead(sessionId, ctx.manifest, start, archiveTo)
            windowPart <- windowSlice(ctx.access, winLocalFrom, winLocalTo)
          yield (archivePart ++ windowPart, meta)
        }
      }

  /**
   * Locate the 0-based UI message index matching an anchor (ts / role / textPrefix)
   * so search-hit jumps can fetch a single context page instead of serial 40-page walks.
   *
   * 文本匹配口径（聊天检索统一批0 止血，2026-12-11）：`textPrefix` 与正文**双侧
   * 归一化**后比对（[[normalizeForMatch]]），绝不原样 `contains`。
   *
   * 为什么必须归一化：`textPrefix` 的唯一生产源是索引命中的 snippet，而 snippet 由
   * [[nebflow.core.RecallEngine]] 的 `trim` 压平空白后截断产出（`\s+` → 单空格）。
   * 正文只要在前 80 字里有换行/缩进，压平串就**不**是正文的子串 ⇒ 原样
   * `contains` 恒假 ⇒ 定位返回 None ⇒ 前端弹「未能在会话中定位该消息」。这正是
   * 作者报障「搜到了点进去说没找到」的根因（首屏 50 条内的命中走 DOM 归一化比对
   * 能过，更早的多行消息必挂——所以症状看起来像「有的能跳有的不能」）。
   *
   * 归一化规则见 [[normalizeForMatch]]（与前端 `chatSearch.js#stripForMatch`
   * 同口径）：空白、标点、大小写全部不计入比对。
   */
  /**
   * Active window + manifest with crash-recovery reconciliation applied (drops a
   * window prefix that is already archived). Used by locate* so global ordinals
   * never double-count a pending crash overlap.
   */
  private def loadReconciledWindowAndManifest(
    sessionId: String
  ): IO[(List[UiMessage], HistorySegments.Manifest)] =
    loadHistoryMessagesStrict(sessionId).flatMap { all =>
      IO.blocking {
        val (loaded, _) = HistorySegments.loadManifest(sessionsDir, sessionId)
        val (kept, updated, dropped) = HistorySegments.reconcileWindow(sessionsDir, sessionId, loaded, all)
        if updated != loaded then
          try HistorySegments.writeManifest(sessionsDir, sessionId, updated)
          catch
            case e: Throwable =>
              logger.warnSync(s"history archive manifest update failed for $sessionId: ${e.getMessage}")
        if dropped > 0 then
          logger.warnSync(s"history archive recovery: dropped $dropped already-archived prefix row(s) for $sessionId")
        (kept, updated, dropped)
      }.flatMap { case (kept, updated, dropped) =>
        (if dropped > 0 then
           uiCacheState.get.flatMap { st =>
             if st.getVec(sessionId).isDefined then updateUiCache(sessionId, kept, dirty = st.dirty.contains(sessionId))
             else IO.unit
           }
         else IO.unit).as((kept, updated))
      }
    }

  def locateUiMessageIndex(
    sessionId: String,
    ts: Option[Long],
    role: Option[String],
    textPrefix: Option[String]
  ): IO[Option[(Int, Int)]] =
    val normPrefix = textPrefix.map(SessionStore.normalizeForMatch).filter(_.nonEmpty).map(_.take(80))
    def msgMatches(m: UiMessage, requireTs: Boolean): Boolean =
      val (mRole, mText, mTs) = m match
        case u: UiMessage.User =>
          // 索引片把注入行的附件名并进正文（ChatSearchAdapter 同源）——定位面同口径。
          val attNames = u.attachments.flatMap(a => a.hcursor.get[String]("name").toOption).mkString(" ")
          ("user", s"${u.text} $attNames", u.timestamp)
        case a: UiMessage.Ai => ("ai", s"${a.text} ${a.thinking.getOrElse("")}", a.timestamp)
        case s: UiMessage.System => ("system", s.content, 0L)
        case t: UiMessage.Tool => ("tool", s"${t.label} ${t.summary} ${t.content}", 0L)
        case ag: UiMessage.Agent => ("agent", ag.text, ag.timestamp)
        case ask: UiMessage.Ask => ("ask", s"${ask.question} ${ask.answer}", ask.timestamp)
        case ask: UiMessage.AskUser => ("askUser", ask.items.map(_.noSpaces).mkString(" "), 0L)
        case perm: UiMessage.AskPermission => ("askPermission", perm.toolName, 0L)
        case card: UiMessage.McpCard =>
          ("mcpCard", s"${card.toolName} ${card.resultSummary.getOrElse("")}", card.createdAtMs)
      val roleOk = role.forall(r => r == mRole || (r == "assistant" && mRole == "ai"))
      val tsOk = !requireTs || ts.exists(t => t > 0L && mTs == t)
      val textOk = normPrefix.forall(p => SessionStore.normalizeForMatch(mText).contains(p))
      roleOk && tsOk && textOk

    (for
      (all, manifest) <- loadReconciledWindowAndManifest(sessionId)
      result <- IO.blocking {
        val archivedCount = manifest.archivedCount
        val total = archivedCount + all.size
        var idxByTs: Option[Int] = None
        var idxByPrefix: Option[Int] = None
        def consider(globalIdx: Int, msg: UiMessage): Unit =
          if ts.exists(_ > 0L) && msgMatches(msg, requireTs = true) then idxByTs = Some(globalIdx)
          if normPrefix.isDefined && msgMatches(msg, requireTs = false) then idxByPrefix = Some(globalIdx)
        if manifest.segments.nonEmpty then
          HistorySegments.foreachArchivedMessage(sessionsDir, sessionId, manifest)(consider)
        var i = 0
        all.foreach { m =>
          consider(archivedCount + i, m)
          i += 1
        }
        idxByTs.orElse(idxByPrefix).map(idx => (idx, total))
      }
    yield result).handleErrorWith(_ => IO.pure(None))

  /**
   * 以消息身份 `mid` 定位（聊天检索统一批1，2026-12-12）。
   *
   * 与 [[locateUiMessageIndex]] 的分工：那条腿以「压平文本前缀」为锚（批0 的兼容面，
   * 索引 snippet 的产物）；本腿以 [[nebflow.shared.ChatMessageIdentity]] 为锚——
   * `mid` 是**可从同一真源两侧独立算出**的身份，不再需要「截 80 字 + 归一化包含」。
   *
   * 三段匹配（从严到宽，命中即返回）：
   *   1. `mid` 完全相等（两侧 ts 同源）；
   *   2. 角色 + 正文指纹相等、且 |Δts| ≤ [[MidTsToleranceMs]] 里Δts 最小者
   *      （LLM 侧与 UI 侧取时差 1~5ms 的实测场景）；
   *   3. 无。
   *
   * 返回 `(index, total, canonicalMid)`：`canonicalMid` 是**回放面这一行自己**的
   * `mid`（可能因降级段而与入参不同），前端据此在 `data-mid` 上直查高亮——这正是
   * 「入参 mid 与 DOM 逐字节不同（ts 差几毫秒）仍要定位并高亮」的实现方式。
   */
  def locateUiMessageIndexByMid(sessionId: String, mid: String): IO[Option[(Int, Int, String)]] =
    ChatMessageIdentity.split(mid) match
      case None => IO.pure(None)
      case Some((targetTs, targetRole, targetFp)) =>
        (for
          (all, manifest) <- loadReconciledWindowAndManifest(sessionId)
          result <- IO.blocking {
            val archivedCount = manifest.archivedCount
            val total = archivedCount + all.size
            var exact = -1
            var exactMsg: Option[UiMessage] = None
            var best = -1
            var bestMsg: Option[UiMessage] = None
            var bestDelta = Long.MaxValue
            def consider(globalIdx: Int, m: UiMessage): Unit =
              ChatMessageIdentity.partsOf(m).foreach { case (mTs, mRole, mText) =>
                if mRole == targetRole && ChatMessageIdentity.fingerprint(mText) == targetFp then
                  if mTs == targetTs then
                    if exact < 0 then
                      exact = globalIdx
                      exactMsg = Some(m)
                  else
                    val delta = math.abs(mTs - targetTs)
                    if delta <= SessionStore.MidTsToleranceMs && delta < bestDelta then
                      best = globalIdx
                      bestMsg = Some(m)
                      bestDelta = delta
              }
            if manifest.segments.nonEmpty then
              HistorySegments.foreachArchivedMessage(sessionsDir, sessionId, manifest)(consider)
            var i = 0
            all.foreach { m =>
              consider(archivedCount + i, m)
              i += 1
            }
            val picked =
              if exact >= 0 then exactMsg
              else if best >= 0 then bestMsg
              else None
            picked.flatMap(msg =>
              ChatMessageIdentity.midOf(msg).map(canonical => (if exact >= 0 then exact else best, total, canonical))
            )
          }
        yield result).handleErrorWith(_ => IO.pure(None))

  /**
   * Look up a full `fileChanges` payload from disk/cache `.ui.json` for on-demand
   * diff loading (WS frames strip `diffText` by default).
   *
   * 台账 #5496: rows stored after offload carry only the lightweight summary and
   * `fcRef`; the full payload is read back from `sessions/<sid>.fc/<key>.json`.
   * Legacy rows with inline heavy fields return that inline payload directly —
   * both shapes resolve to the same full `fileChanges` JSON.
   */
  def findFileChanges(
    sessionId: String,
    nodeId: Option[String] = None,
    generatedAt: Option[Long] = None,
    timestamp: Option[Long] = None
  ): IO[Option[io.circe.Json]] =
    loadHistoryMessages(sessionId).flatMap { all =>
      val candidates = all.reverseIterator.collect {
        case u: UiMessage.User if u.fileChanges.isDefined || u.fcRef.isDefined => u
      }.toList
      def matches(u: UiMessage.User): Boolean =
        val tsOk = timestamp.forall(_ == u.timestamp)
        val nodeOk =
          nodeId.forall(nid => u.fileChanges.exists(fc => fc.hcursor.get[String]("nodeId").toOption.contains(nid)))
        val genOk = generatedAt.forall(ga =>
          u.fileChanges.exists(fc => fc.hcursor.get[Long]("generatedAt").toOption.contains(ga))
        )
        tsOk && nodeOk && genOk
      candidates.find(matches) match
        case None => IO.pure(None)
        case Some(u) =>
          u.fcRef match
            case None => IO.pure(u.fileChanges)
            case Some(ref) =>
              FileChangesOffload.refKey(ref) match
                case None =>
                  logger.warn(s"fileChanges sidecar ref malformed: session=$sessionId").as(None)
                case Some(key) =>
                  FileChangesOffload.readSidecar(sessionsDir, sessionId, key).flatMap {
                    case some @ Some(_) => IO.pure(some)
                    case None =>
                      logger
                        .warn(s"fileChanges sidecar unavailable: session=$sessionId key=$key")
                        .as(None)
                  }
    }

  /** Delete UI messages file when session is deleted. Already called from deleteSession. */
  def deleteUiMessages(sessionId: String): IO[Unit] =
    getAppendSemaphore(sessionId).flatMap(_.permit.use { _ =>
      (IO.blocking {
        val f = uiFile(sessionId)
        if os.exists(f) then os.remove(f)
        val idx = uiIdxFile(sessionId)
        if os.exists(idx) then os.remove(idx)
        // 裁定 ⑥：分段历史归档目录随会话一并删除（含清空历史/硬删/软删 TTL 清理）。
        val hist = HistorySegments.historyDir(sessionsDir, sessionId)
        if os.exists(hist) then os.remove.all(hist)
        // 台账 #5496：旁路 sidecar 目录随会话一并删除（含清空历史/硬删/软删 TTL 清理）。
        FileChangesOffload.deleteSidecars(sessionsDir, sessionId)
      } *> clearArchiveDegraded(sessionId) *> uiCacheState.modify(st =>
        (st.removeAll(sessionId), ())
      ) *> pendingUiShadow.update(
        _ - sessionId
      )).uncancelable
    })

  /**
   * Remove the last user message from UI history.
   *
   * Called when the user recalls a message: the message is removed from .ui.json
   * so it doesn't reappear on refresh. If the last message is NOT a user message
   * (e.g. AI already replied), does nothing and returns false.
   *
   * Returns true if a message was deleted, false otherwise.
   */
  def deleteLastUserMessage(sessionId: String): IO[Boolean] =
    getAppendSemaphore(sessionId)
      .flatMap { sem =>
        sem.permit.use { _ =>
          loadUiMessages(sessionId).flatMap { msgs =>
            if msgs.isEmpty then IO.pure(false)
            else
              // Find the last User message (skip trailing system/tool messages)
              val lastUserIdx = msgs.lastIndexWhere {
                case _: UiMessage.User => true
                case _ => false
              }
              if lastUserIdx < 0 then IO.pure(false)
              else
                // Only allow recall if there's no AI message AFTER the user message
                // (i.e. the AI hasn't responded yet)
                val hasAiAfter = msgs.indexWhere(
                  {
                    case _: UiMessage.Ai => true
                    case _ => false
                  },
                  lastUserIdx + 1
                ) >= 0
                if hasAiAfter then IO.pure(false)
                else
                  val trimmed = msgs.take(lastUserIdx) ++ msgs.drop(lastUserIdx + 1)
                  uiCacheState.update(_.bumpTrimVersion(sessionId)) *>
                    updateUiCache(sessionId, trimmed, dirty = true).as(true)
              end if
          }
        }
      }
      .flatTap(changed => if changed then scheduleFlush else IO.unit)

end SessionStore
