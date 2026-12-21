package nebflow.gateway

import cats.effect.{Fiber, IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.neblink.portal.ConsoleTicketStore
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.file.{Files, Path}

import scala.concurrent.duration.*
import scala.util.control.NoStackTrace

/**
 * 录音转写后台任务运行器（设计稿 §5「后台任务」）：
 *  - 导入即建持久化任务记录（[[RecordingStore]]），异步跑转写；
 *  - 状态翻转（queued→submitting→running→completed|failed|cancelled）持久化并经
 *    `WsHub.broadcast(recordingUpdated)` 实时推送（REST 轮询兜底）；
 *  - 失败可重试 / 换引擎重跑；默认引擎连不上或报错时**自动用备用引擎重跑并在
 *    记录上注明**（作者裁定 4/5；可自动降级的错误码见 [[TranscribeError]]
 *    —— 413 超时长上限与格式错误不自动换引擎：换引擎救不了要用户动作的问题）；
 *  - 取消：协作式——任务在各阶段检查取消旗标；轮询循环在间隔点退出；
 *    长 HTTP 调用结束后裁决（fiber interrupt 兜底）；
 *  - 进度：引擎不给进度 ⇒ 按引擎实测速度估算（自托管引擎 ≈ 8× 实时）+ 周期广播
 *    （示意 v2「进行中显示细进度条与剩余时间」）；
 *  - 进程重启恢复：火山任务凭远端任务号（request id）续轮（设计稿「引擎重启后
 *    凭远端任务号继续轮询」）；OpenAI 兼容腿的运行中任务标记 `INTERRUPTED`
 *    失败（可重试）。
 */
class RecordingTasks(
  val wsHub: WsHub,
  private val logger: NebflowLogger
):

  private val fibers: Ref[IO, Map[String, Fiber[IO, Throwable, Unit]]] = Ref.unsafe(Map.empty)
  private val cancelFlags: Ref[IO, Map[String, Boolean]] = Ref.unsafe(Map.empty)

  /** 任务临时件（转码 WAV）登记——失败/取消/完成路径统一清理。 */
  private val tmpFiles: Ref[IO, Map[String, Path]] = Ref.unsafe(Map.empty)

  /** 自托管引擎 自托管实测速度（倍实时）；进度估算用，非引擎硬编码依赖。 */
  val EstimatedSpeedFactor: Double = 8.0d

  /** 火山轮询节奏：2s 起 ×1.5 封顶 15s；总 deadline 30 分钟（实测 20 分钟音频 220s 出结果）。 */
  val PollInitial: FiniteDuration = 2.seconds
  val PollMax: FiniteDuration = 15.seconds
  val PollDeadline: FiniteDuration = 30.minutes

  private def engineConfig(): IO[RecordingEngineConfig] = RecordingEngineStore.readConfig()

  // ── 入队 / 重试 / 取消 ────────────────────────────────────────────────────

  /** 记录已建（queued）⇒ 起后台 fiber。 */
  def enqueue(rec: RecordingRecord, engineId: Option[String]): IO[RecordingRecord] =
    for
      saved <- RecordingStore.save(rec)
      _ <- spawnWithEngine(saved.id, engineId)
    yield saved

  /** 重试（可选换引擎）。非终态 ⇒ Left（路由转 ALREADY_RUNNING）。 */
  def retry(id: String, engineId: Option[String]): IO[Either[String, RecordingRecord]] =
    RecordingStore.read(id).flatMap {
      case None => IO.pure(Left("recording not found"))
      case Some(rec) if !rec.status.isTerminal => IO.pure(Left("already running"))
      case Some(rec) =>
        engineConfig().flatMap { cfg =>
          val target = engineId.orElse(rec.engineId).orElse(cfg.defaultEngineId)
          target match
            case None => IO.pure(Left("no engine configured"))
            case Some(eid) =>
              val reset = rec.copy(
                status = RecordingStatus.Queued,
                progress = 0,
                etaS = None,
                error = None,
                engineId = None,
                engineName = None,
                segments = Nil,
                speakerProfiles = Nil,
                autoNamedBy = Map.empty,
                updatedAtMs = System.currentTimeMillis()
              )
              for
                _ <- RecordingStore.save(reset)
                _ <- cancelFlags.update(_ - id)
                _ <- spawnWithEngine(id, Some(eid))
              yield Right(reset)
        }
    }

  /** 取消：置旗标 + interrupt fiber（协作式收尾）；终态 ⇒ Left。 */
  def cancel(id: String): IO[Either[String, RecordingRecord]] =
    RecordingStore.read(id).flatMap {
      case None => IO.pure(Left("recording not found"))
      case Some(rec) if rec.status.isTerminal => IO.pure(Left("already done"))
      case Some(rec) =>
        for
          _ <- cancelFlags.update(m => m + (id -> true))
          fib <- fibers.get.map(_.get(id))
          _ <- fib match
            case Some(f) => f.cancel
            case None => IO.unit
          _ <- fibers.update(_ - id)
          cancelled <- RecordingStore.save(
            rec.copy(status = RecordingStatus.Cancelled, etaS = None, updatedAtMs = System.currentTimeMillis())
          )
          _ <- RecordingStore.saveAndBroadcast(cancelled, wsHub)
          _ <- cancelFlags.update(_ - id)
        yield Right(cancelled)
    }

  // ── 重启恢复 ──────────────────────────────────────────────────────────────

  /**
   * 引擎启动/面板首次触达时扫一遍：火山运行中任务凭 remoteTaskId 续轮；
   * 其它（OpenAI 兼容的长 HTTP 调用无法跨重启）标记 `INTERRUPTED` 失败，
   * 前端据此显示可重试（设计稿 §6）。顺带清理孤儿转码临时件。
   */
  def resumeOnBoot(): IO[Unit] =
    for
      _ <- AudioTranscode.sweepOrphanTmp()
      _ <- RecordingCaptureStore.sweepExpired()
      cfg <- engineConfig()
      recs <- RecordingStore.list()
      // #5766：owner 登记表缺行的既存录音补机器本地哨兵归属（补缺不覆盖）——
      // 否则「列表可见、点开/重试 404 unknown recording」（作者实拍 rec-37119826）。
      adopted <- OwnerStore
        .forDataRoot(PathUtil.dataRoot.toNIO)
        .adoptMissingResources("recording", recs.map(_.id), ConsoleTicketStore.LocalAccountSub)
      _ <-
        if adopted > 0 then
          IO(logger.warnSync(s"recording owner registry: adopted $adopted recording(s) without an owner row"))
        else IO.unit
      active = recs.filterNot(_.status.isTerminal)
      _ <- active.traverse_ { rec =>
        val volcanoResumable =
          rec.engineId.flatMap(cfg.engine).exists(_.protocol == RecordingEngineProtocol.Volcano) &&
            rec.remoteTaskId.isDefined
        if volcanoResumable then spawnWithEngine(rec.id, rec.engineId)
        else
          RecordingStore.read(rec.id).flatMap {
            case None => IO.unit
            case Some(r) =>
              RecordingStore.saveAndBroadcast(
                r.copy(
                  status = RecordingStatus.Failed,
                  error = Some(
                    RecordingErrorInfo(
                      TranscribeError.Interrupted,
                      "transcription was interrupted by an engine restart; retry to continue"
                    )
                  ),
                  etaS = None,
                  updatedAtMs = System.currentTimeMillis()
                ),
                wsHub
              )
          }
      }
    yield ()

  // ── 任务主体 ──────────────────────────────────────────────────────────────

  private def spawnWithEngine(id: String, engineId: Option[String]): IO[Unit] =
    for
      f <- runTask(id, engineId)
        .guarantee(fibers.update(_ - id) *> cleanupTmp(id))
        .start
      _ <- fibers.update(_ + (id -> f))
    yield ()

  private def isCancelled(id: String): IO[Boolean] =
    cancelFlags.get.map(_.get(id).exists(identity))

  private def cleanupTmp(id: String): IO[Unit] =
    tmpFiles.get.flatMap(m => m.get(id).traverse_(p => AudioTranscode.deleteQuietly(p))) *>
      tmpFiles.update(_ - id)

  private def setStatus(
    id: String,
    status: RecordingStatus,
    error: Option[RecordingErrorInfo] = None,
    engine: Option[RecordingEngine] = None,
    usedBackup: Option[Boolean] = None
  ): IO[Option[RecordingRecord]] =
    RecordingStore.read(id).flatMap {
      case None => IO.pure(None)
      case Some(rec) =>
        val next = rec.copy(
          status = status,
          error = error,
          etaS = None,
          engineId = engine.map(_.id).orElse(rec.engineId),
          engineName = engine.map(_.name).orElse(rec.engineName),
          usedBackupEngine = usedBackup.getOrElse(rec.usedBackupEngine),
          updatedAtMs = System.currentTimeMillis()
        )
        RecordingStore.saveAndBroadcast(next, wsHub).map(Some(_))
    }

  private def runTask(id: String, engineId: Option[String]): IO[Unit] =
    engineConfig().flatMap { cfg =>
      val target = engineId.orElse(cfg.defaultEngineId)
      target match
        case None =>
          setStatus(
            id,
            RecordingStatus.Failed,
            error = Some(RecordingErrorInfo("ENGINE_NOT_CONFIGURED", "no transcription engine configured"))
          ).void
        case Some(eid) =>
          cfg.engine(eid) match
            case None =>
              setStatus(
                id,
                RecordingStatus.Failed,
                error = Some(RecordingErrorInfo("ENGINE_NOT_CONFIGURED", s"engine $eid no longer exists"))
              ).void
            case Some(engine) => executeWithEngine(id, engine, cfg)
    }

  /** 准备好的音频：`audio` 为 None 表示火山直链腿（无本地文件）。 */
  private final case class PreparedAudio(audio: Option[Path])

  private def executeWithEngine(
    id: String,
    engine: RecordingEngine,
    cfg: RecordingEngineConfig
  ): IO[Unit] =
    (for
      _ <- setStatus(id, RecordingStatus.Submitting, error = None, engine = Some(engine))
      rec0 <- RecordingStore.read(id)
      _ <- rec0 match
        case None => IO.raiseError(TaskFailed(TranscribeError(TranscribeError.EngineError, "record vanished")))
        case Some(_) => IO.unit
      rec = rec0.get
      cancelled0 <- isCancelled(id)
      _ <- if cancelled0 then IO.raiseError(TaskCancelled()) else IO.unit
      prepared <- prepareAudio(rec, engine)
      _ <- prepared match
        case Left(err) => IO.raiseError(TaskFailed(err))
        case Right(pa) => IO.unit
      key <- RecordingEngineStore.resolveCredential(engine)
      _ <- engine.protocol match
        case RecordingEngineProtocol.Volcano if key.isEmpty =>
          IO.raiseError(
            TaskFailed(
              TranscribeError(TranscribeError.CredentialsMissing, "engine credentials missing or unreadable")
            )
          )
        case _ => IO.unit
      _ <- setStatus(id, RecordingStatus.Running)
      startedMs <- IO(System.currentTimeMillis())
      heartbeat <-
        // 进度估算心跳：OpenAI 兼容腿（一次长调用无进度）；火山腿按轮询计时不需它。
        if engine.protocol == RecordingEngineProtocol.OpenAICompat then progressHeartbeat(id, rec).start
        else IO.unit.start
      outcome <-
        engine.protocol match
          case RecordingEngineProtocol.OpenAICompat =>
            transcribeOpenAi(rec, engine, key, prepared.fold(_ => PreparedAudio(None), identity))
          case RecordingEngineProtocol.Volcano =>
            transcribeVolcano(id, rec.copy(remoteTaskId = rec.remoteTaskId), engine, key)
      _ <- heartbeat.cancel
      elapsed <- IO(((System.currentTimeMillis() - startedMs) / 1000).toInt)
      cancelled1 <- isCancelled(id)
      _ <- if cancelled1 then IO.raiseError(TaskCancelled()) else IO.unit
      _ <- outcome match
        case Left(err) => IO.raiseError(TaskFailed(err))
        case Right(o) => completeWithOutcome(id, o, elapsed)
    yield ()).handleErrorWith {
      case TaskCancelled() =>
        for
          _ <- cleanupTmp(id)
          rec <- RecordingStore.read(id)
          _ <- rec match
            case Some(r) if !r.status.isTerminal =>
              RecordingStore.saveAndBroadcast(
                r.copy(status = RecordingStatus.Cancelled, updatedAtMs = System.currentTimeMillis()),
                wsHub
              )
            case _ => IO.unit
        yield ()
      case tf @ TaskFailed(err) =>
        for
          _ <- cleanupTmp(id)
          cfgNow <- engineConfig()
          recNow <- RecordingStore.read(id)
          alreadyFallback = recNow.exists(_.usedBackupEngine)
          defaultRun = cfgNow.defaultEngineId.contains(engine.id)
          backupOpt = cfgNow.backupEngine
          shouldFallback =
            err.fallbackEligible && !alreadyFallback && defaultRun &&
              backupOpt.exists(b => b.id != engine.id)
          _ <-
            if shouldFallback then
              // 作者裁定 4/5：默认连不上/报错 ⇒ 自动用备用引擎重跑，卡片注明。
              logger.warn(s"recording $id engine ${engine.id} failed (${err.code}); falling back to backup") *>
                setStatus(id, RecordingStatus.Queued, error = None, usedBackup = Some(true)).void *>
                runTask(id, backupOpt.map(_.id))
            else failWith(id, err)
        yield ()
      case other =>
        for
          _ <- cleanupTmp(id)
          _ <- failWith(
            id,
            TranscribeError(
              TranscribeError.EngineError,
              s"task error: ${Option(other.getMessage).getOrElse(other.getClass.getSimpleName)}"
            )
          )
        yield ()
    }

  private def failWith(id: String, err: TranscribeError): IO[Unit] =
    isCancelled(id).flatMap { cancelledNow =>
      // 取消竞态：取消旗标已置 ⇒ 终态必须是 cancelled 而不是 failed。
      val status =
        if cancelledNow || err.code == TranscribeError.Cancelled then RecordingStatus.Cancelled
        else RecordingStatus.Failed
      setStatus(
        id,
        status,
        error = Some(RecordingErrorInfo(err.code, err.message))
      ).void
    }

  // ── 音频准备（格式分类 / 转码 / 时长预检）─────────────────────────────────

  private def prepareAudio(
    rec: RecordingRecord,
    engine: RecordingEngine
  ): IO[Either[TranscribeError, PreparedAudio]] =
    (rec.audioPath, rec.sourceUrl) match
      case (None, Some(_)) => IO.pure(Right(PreparedAudio(None))) // 火山直链腿：无本地音频
      case (None, None) =>
        IO.pure(
          Left(TranscribeError(TranscribeError.EngineError, "recording has neither local audio nor source URL"))
        )
      case (Some(scopePath), _) =>
        val p = RecordingStore.uploadsPathOf(scopePath)
        IO.blocking(Files.exists(p)).flatMap {
          case false =>
            IO.pure(Left(TranscribeError(TranscribeError.EngineError, s"audio file missing: $scopePath")))
          case true =>
            val name = scopePath.substring(scopePath.lastIndexOf('/') + 1)
            AudioTranscode.classify(name) match
              case Left(err) => IO.pure(Left(err))
              case Right(AudioTranscode.Passthrough) =>
                durationPrecheck(p, engine).map(_.map(_ => PreparedAudio(Some(p))))
              case Right(AudioTranscode.ToWav) =>
                AudioTranscode.ffmpegAvailable().flatMap {
                  case false =>
                    IO.pure(
                      Left(
                        TranscribeError(
                          TranscribeError.FfmpegMissing,
                          "ffmpeg is not available on this machine; M4A/AAC cannot be converted to WAV"
                        )
                      )
                    )
                  case true =>
                    AudioTranscode.transcodeToWav(p).flatMap {
                      case Left(err) => IO.pure(Left(err))
                      case Right(wav) =>
                        tmpFiles.update(m => m + (rec.id -> wav)) *>
                          durationPrecheck(wav, engine)
                            .flatTap {
                              case Left(_) => AudioTranscode.deleteQuietly(wav) *> tmpFiles.update(_ - rec.id)
                              case Right(_) => IO.unit
                            }
                            .map(_.map(_ => PreparedAudio(Some(wav))))
                    }
                }
        }

  /**
   * WAV 头可解析时做时长预检（引擎上限缺省 14400s=4h，自托管引擎 /health 同值）；解析不出 ⇒ 放行给引擎 413 裁决。
   *  只流式读头部（[[AudioTranscode.wavDurationOfFile]]）——不把整段音频读进内存。
   */
  private def durationPrecheck(p: Path, engine: RecordingEngine): IO[Either[TranscribeError, Path]] =
    IO.blocking(AudioTranscode.wavDurationOfFile(p))
      .handleError(_ => None)
      .flatMap { durOpt =>
        val limit = engine.maxDurationS.getOrElse(14400L)
        durOpt match
          case Some(d) if d > limit.toDouble =>
            IO.pure(
              Left(
                TranscribeError(
                  TranscribeError.AudioTooLong,
                  s"audio duration ${d.toInt}s exceeds engine limit ${limit}s; cut the recording shorter"
                )
              )
            )
          case _ => IO.pure(Right(p))
      }

  // ── 两协议执行腿 ──────────────────────────────────────────────────────────

  private def transcribeOpenAi(
    rec: RecordingRecord,
    engine: RecordingEngine,
    key: Option[String],
    prepared: PreparedAudio
  ): IO[Either[TranscribeError, TranscriptionOutcome]] =
    prepared.audio match
      case None =>
        IO.pure(Left(TranscribeError(TranscribeError.EngineError, "local audio missing for openai transcription")))
      case Some(p) =>
        val transcriber = new OpenAiRecordingTranscriber(engine.timeoutS)
        transcriber.transcribe(
          TranscribeRequest(
            engine = engine,
            resolvedKey = key,
            audioFile = Some(p),
            uploadName = uploadNameOf(rec),
            mimeType = rec.mimeType.getOrElse("application/octet-stream"),
            hotwords = rec.hotwords,
            language = None,
            sourceUrl = None
          )
        )

  private def transcribeVolcano(
    id: String,
    rec: RecordingRecord,
    engine: RecordingEngine,
    key: Option[String]
  ): IO[Either[TranscribeError, TranscriptionOutcome]] =
    val transcriber = new VolcanoRecordingTranscriber
    val rid = rec.remoteTaskId.getOrElse(VolcanoRecordingTranscriber.newRequestId())
    // 已有远端任务号（重启续轮）⇒ 直接轮询；否则先提交并持久化任务号。
    rec.remoteTaskId match
      case Some(existing) =>
        pollLoop(engine, key, transcriber, existing, id)
      case None =>
        transcriber
          .submit(
            TranscribeRequest(
              engine = engine,
              resolvedKey = key,
              audioFile = None,
              uploadName = uploadNameOf(rec),
              mimeType = rec.mimeType.getOrElse("application/octet-stream"),
              hotwords = rec.hotwords,
              language = None,
              sourceUrl = rec.sourceUrl
            ),
            rid
          )
          .flatMap {
            case Left(err) => IO.pure(Left(err))
            case Right(newRid) =>
              RecordingStore.read(id).flatMap {
                case Some(r) => RecordingStore.save(r.copy(remoteTaskId = Some(newRid))).void
                case None => IO.unit
              } *> pollLoop(engine, key, transcriber, newRid, id)
          }

  private def pollLoop(
    engine: RecordingEngine,
    key: Option[String],
    transcriber: VolcanoRecordingTranscriber,
    rid: String,
    id: String
  ): IO[Either[TranscribeError, TranscriptionOutcome]] =
    def step(interval: FiniteDuration, elapsed: FiniteDuration): IO[Either[TranscribeError, TranscriptionOutcome]] =
      isCancelled(id).flatMap {
        case true => IO.pure(Left(TranscribeError(TranscribeError.Cancelled, "cancelled")))
        case false if elapsed > PollDeadline =>
          IO.pure(
            Left(
              TranscribeError(
                TranscribeError.EngineError,
                s"volcano task did not finish within ${PollDeadline.toMinutes} minutes"
              )
            )
          )
        case false =>
          transcriber.query(engine, key, rid).flatMap {
            case VolcanoRecordingTranscriber.Done(outcome) => IO.pure(Right(outcome))
            case VolcanoRecordingTranscriber.Failed(err) => IO.pure(Left(err))
            case VolcanoRecordingTranscriber.Pending =>
              IO.sleep(interval) *> step((interval * 3L / 2L).min(PollMax), elapsed + interval)
          }
      }
    step(PollInitial, Duration.Zero)

  // ── 完成（落稿 / 自动认人 / 广播）─────────────────────────────────────────

  private def completeWithOutcome(
    id: String,
    outcome: TranscriptionOutcome,
    elapsedS: Int
  ): IO[Unit] =
    for
      cfg <- RecordingEngineStore.readConfig()
      entries <- VoiceprintStore.list()
      autoNames = VoiceprintStore.autoAssign(outcome.speakerProfiles, entries, cfg.voiceprintThreshold)
      rec <- RecordingStore.read(id)
      _ <- rec match
        case None => IO.unit
        case Some(r) =>
          // 改名映射跨重跑保留（与新分段标签取交集）。
          val labels = outcome.segments.flatMap(_.speaker).filter(_.trim.nonEmpty).distinct
          val keptNames = r.speakerNames.view.filterKeys(labels.contains).toMap
          val next = r.copy(
            status = RecordingStatus.Completed,
            progress = 100,
            etaS = None,
            error = None,
            durationS = outcome.durationS,
            segments = outcome.segments,
            speakerProfiles = outcome.speakerProfiles,
            capabilities = outcome.capabilities,
            speakerNames = keptNames,
            autoNamedBy = autoNames,
            lastProbeOkMs = Some(System.currentTimeMillis()),
            truncated = false,
            updatedAtMs = System.currentTimeMillis()
          )
          RecordingStore.saveAndBroadcast(next, wsHub)
    yield ()

  // ── 进度估算心跳（示意 v2：细进度条 + 剩余时间）────────────────────────────

  private def progressHeartbeat(id: String, rec: RecordingRecord): IO[Unit] =
    val durationGuess = rec.durationS
      .orElse(rec.sizeBytes.map(bytes => math.max(5.0, bytes / 32000.0))) // 32KB/s≈16kHz mono 16bit 粗估
      .getOrElse(300.0)
    val expectedMs = (durationGuess / EstimatedSpeedFactor * 1000).toLong.max(2000L)
    def tick(started: Long): IO[Unit] =
      isCancelled(id).flatMap {
        case true => IO.unit
        case false =>
          IO.sleep(10.seconds) *>
            IO(System.currentTimeMillis() - started).flatMap { elapsed =>
              val progress = math.min(95, (elapsed * 95 / expectedMs).toInt)
              RecordingStore.read(id).flatMap {
                case Some(r) if r.status == RecordingStatus.Running && progress > r.progress =>
                  val eta = math.max(0, ((expectedMs - elapsed) / 1000).toInt)
                  RecordingStore
                    .saveAndBroadcast(
                      r.copy(progress = progress, etaS = Some(eta), updatedAtMs = System.currentTimeMillis()),
                      wsHub
                    )
                    .void
                case _ => IO.unit
              } *> tick(started)
            }
      }
    IO(System.currentTimeMillis()).flatMap(tick)

  private def uploadNameOf(rec: RecordingRecord): String =
    rec.audioPath.map(p => p.substring(p.lastIndexOf('/') + 1)).getOrElse("audio.wav")

// ── 任务层私有哨兵 ──────────────────────────────────────────────────────────

private final case class TaskCancelled() extends RuntimeException("recording task cancelled") with NoStackTrace

private final case class TaskFailed(val err: TranscribeError)
    extends RuntimeException(s"${err.code}: ${err.message}")
    with NoStackTrace

/** 面板服务单例（路由与 GatewayMain 共用；测试可 reset 换数据根）。 */
object RecordingPanel:

  private val logger = NebflowLogger.forName("stand.recording")

  private val instanceRef: Ref[IO, Option[RecordingTasks]] = Ref.unsafe(None)

  /** 首次触达创建实例并做重启恢复；GatewayMain 启动腿显式调用 initialize。 */
  def tasks(wsHub: WsHub): IO[RecordingTasks] =
    instanceRef.get.flatMap {
      case Some(t) => IO.pure(t)
      case None => initialize(wsHub)
    }

  /** 显式初始化（GatewayMain 启动腿与测试 fixture 共用）。 */
  def initialize(wsHub: WsHub): IO[RecordingTasks] =
    instanceRef.get.flatMap {
      case Some(t) => IO.pure(t)
      case None =>
        val t = new RecordingTasks(wsHub, logger)
        t.resumeOnBoot()
          .handleError(e => logger.warnSync(s"recording resume-on-boot failed: ${e.getMessage}"))
          .as(t)
          .flatTap(t2 => instanceRef.set(Some(t2)))
    }

  /** 测试隔离：丢弃实例（新数据根重新初始化）。 */
  def reset(): IO[Unit] = instanceRef.set(None)
