package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import com.sun.net.httpserver.{HttpExchange, HttpHandler, HttpServer}
import io.circe.Json
import munit.FunSuite
import nebflow.core.secrets.ConfigCredentialStore
import nebflow.neblink.portal.ConsoleTicketStore
import nebflow.shared.{NebflowLogger, PathUtil}

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

import scala.concurrent.duration.*

/**
 * 录音转写任务层（[[RecordingTasks]]）单测：备用回落、显式 engineId 不误回落、
 * 重启恢复（火山续轮 / OpenAI 标 INTERRUPTED）、取消与失败竞态、413 不回落、
 * truncated ⇒ TRUNCATED、ffmpeg 缺失与转码临时件清理。
 *
 * 全部走本地 stub HTTP 服务，不连真实引擎；PathUtil.setDataRoot 隔离临时数据根。
 */
class RecordingTasksSpec extends FunSuite:

  private val logger = NebflowLogger.forName("stand.recording.spec")

  /** 一次转写成功的引擎返回体（2 段 / 2 个说话人 / 含声纹向量）。 */
  private val doneBody: String =
    """{"text":"第一句话。第二句话。","duration":8.0,
      |"segments":[
      | {"start":0.5,"end":3.0,"speaker":"S01","text":"第一句话。"},
      | {"start":3.5,"end":7.0,"speaker":"S02","text":"第二句话。"}],
      |"speaker_profiles":[
      | {"speaker":"S01","speech_s":744.0,"embedding":[0.1,0.2,0.3],"embedding_model":"campplus-54158b13"}]}""".stripMargin

  private final class StubHandler extends HttpHandler:
    @volatile var status: Int = 200
    @volatile var body: String = doneBody
    @volatile var delayMs: Long = 0L
    @volatile var apiStatus: String = ""
    @volatile var apiMessage: String = ""
    val hits = new AtomicInteger(0)
    val posts = new AtomicInteger(0)
    @volatile var lastRequestId: String = ""
    @volatile var lastPath: String = ""

    def handle(exchange: HttpExchange): Unit =
      hits.incrementAndGet()
      if exchange.getRequestMethod == "POST" then posts.incrementAndGet()
      exchange.getRequestBody.readAllBytes()
      lastPath = exchange.getRequestURI.getPath
      Option(exchange.getRequestHeaders.getFirst("X-Api-Request-Id"))
        .filter(_.nonEmpty)
        .foreach(lastRequestId = _)
      if delayMs > 0L then java.util.concurrent.locks.LockSupport.parkNanos(delayMs * 1000000L)
      val payload = body.getBytes(StandardCharsets.UTF_8)
      if apiStatus.nonEmpty then
        exchange.getResponseHeaders.add("X-Api-Status-Code", apiStatus)
        exchange.getResponseHeaders.add("X-Api-Message", apiMessage)
      exchange.sendResponseHeaders(status, payload.length)
      exchange.getResponseBody.write(payload)
      exchange.close()

  private def withStub[A](handler: StubHandler)(f: (Int, StubHandler) => A): A =
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext("/", handler)
    server.start()
    try f(server.getAddress.getPort, handler)
    finally server.stop(0)

  private def withTmp[A](fn: os.Path => A): A =
    val tmp = os.temp.dir(prefix = "rec-tasks-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try fn(tmp)
    finally
      PathUtil.setDataRoot(original)
      try os.remove.all(tmp)
      catch case _: Exception => ()
      RecordingPanel.reset().unsafeRunSync()

  private def oaiEngine(
    id: String,
    name: String,
    endpoint: String,
    maxDurationS: Option[Long] = None,
    createdMs: Long = 1000L
  ): RecordingEngine =
    RecordingEngine(
      id = id,
      name = name,
      protocol = RecordingEngineProtocol.OpenAICompat,
      endpoint = Some(endpoint),
      model = Some("moss-transcribe-diarize"),
      apiKeyPointer = None,
      appId = None,
      accessTokenPointer = None,
      maxDurationS = maxDurationS,
      timeoutS = 60,
      ssdVersion = 200,
      createdAtMs = createdMs
    )

  private def volcanoEngine(id: String, name: String, base: String, tokenPointer: String): RecordingEngine =
    RecordingEngine(
      id = id,
      name = name,
      protocol = RecordingEngineProtocol.Volcano,
      endpoint = Some(base),
      model = Some("bigmodel"),
      apiKeyPointer = None,
      appId = Some("app-test"),
      accessTokenPointer = Some(tokenPointer),
      maxDurationS = None,
      timeoutS = 60,
      ssdVersion = 200,
      createdAtMs = 2000L
    )

  private def writeConfig(
    engines: List[RecordingEngine],
    defaultId: Option[String],
    backupId: Option[String]
  ): Unit =
    RecordingEngineStore
      .writeConfig(
        RecordingEngineConfig(
          engines = engines,
          defaultEngineId = defaultId,
          backupEngineId = backupId,
          voiceprintThreshold = RecordingEngineConfig.DefaultVoiceprintThreshold,
          voiceprintMinSpeechS = RecordingEngineConfig.DefaultVoiceprintMinSpeechS
        )
      )
      .unsafeRunSync()

  /** 落一个 0.5 秒 WAV 音频并建 queued 记录（audioPath = recordings/<name>）。 */
  private def queuedRecord(tmp: os.Path, fileName: String, audioBytes: Array[Byte]): RecordingRecord =
    val scope = s"recordings/$fileName"
    val target = tmp / "uploads" / "recordings" / fileName
    os.makeDir.all(target / os.up)
    os.write.over(target, audioBytes)
    RecordingRecord.fresh(
      title = "任务测试",
      audioPath = Some(scope),
      sourceUrl = None,
      mimeType = Some("audio/wav"),
      sizeBytes = Some(audioBytes.length.toLong),
      hotwords = Nil,
      projectId = None,
      nowMs = System.currentTimeMillis()
    )

  private def awaitTerminal(id: String, timeoutMs: Long = 15000L): RecordingRecord =
    val deadline = System.currentTimeMillis() + timeoutMs
    var found: Option[RecordingRecord] = None
    while found.isEmpty && System.currentTimeMillis() < deadline do
      RecordingStore.read(id).unsafeRunSync() match
        case Some(r) if r.status.isTerminal => found = Some(r)
        case _ => IO.sleep(40.millis).unsafeRunSync()
    found.getOrElse {
      val last = RecordingStore.read(id).unsafeRunSync()
      fail(s"timeout waiting terminal state for $id; last=$last")
    }

  private def awaitStatus(id: String, status: RecordingStatus, timeoutMs: Long = 8000L): RecordingRecord =
    val deadline = System.currentTimeMillis() + timeoutMs
    var found: Option[RecordingRecord] = None
    while found.isEmpty && System.currentTimeMillis() < deadline do
      RecordingStore.read(id).unsafeRunSync() match
        case Some(r) if r.status == status => found = Some(r)
        case _ => IO.sleep(20.millis).unsafeRunSync()
    found.getOrElse(fail(s"timeout waiting status=$status for $id"))

  private def newTasks(): RecordingTasks = new RecordingTasks(new WsHub, logger)

  private def runEnqueue(tasks: RecordingTasks, rec: RecordingRecord, engineId: Option[String]): String =
    tasks.enqueue(rec, engineId).unsafeRunSync().id

  // ── 测试 ──────────────────────────────────────────────────────────────────

  test("备用回落：默认引擎连不上 ⇒ 自动用备用引擎重跑并标记 usedBackupEngine") {
    withTmp { tmp =>
      val backupStub = new StubHandler
      withStub(backupStub) { (port, _) =>
        val backup = oaiEngine("eng-backup", "备用引擎", s"http://127.0.0.1:$port/v1/audio/transcriptions")
        // 端口 1 拒绝连接 ⇒ ENGINE_UNREACHABLE（fallbackEligible）。
        val primary = oaiEngine("eng-default", "默认引擎", "http://127.0.0.1:1/v1/audio/transcriptions")
        writeConfig(List(primary, backup), Some(primary.id), Some(backup.id))

        val rec = queuedRecord(tmp, "fallback.wav", AudioTranscode.silenceWav(0.5))
        val id = runEnqueue(newTasks(), rec, Some(primary.id))
        val done = awaitTerminal(id)
        assertEquals(done.status, RecordingStatus.Completed)
        assertEquals(done.usedBackupEngine, true)
        assertEquals(done.engineId, Some(backup.id))
        assertEquals(done.engineName, Some("备用引擎"))
        assert(backupStub.posts.get() >= 1, "backup engine should be called")
        assertEquals(done.segments.size, 2)
      }
    }
  }

  test("显式 engineId 且 defaultEngineId=None：失败不误判 defaultRun、不回落备用") {
    withTmp { tmp =>
      val backupStub = new StubHandler
      withStub(backupStub) { (port, _) =>
        val backup = oaiEngine("eng-backup", "备用引擎", s"http://127.0.0.1:$port/v1/audio/transcriptions")
        val chosen = oaiEngine("eng-chosen", "显式选的引擎", "http://127.0.0.1:1/v1/audio/transcriptions")
        // 没有默认引擎，只配了「备用」角色；显式传 engineId=chosen 失败不应触发回落。
        writeConfig(List(chosen, backup), None, Some(backup.id))

        val rec = queuedRecord(tmp, "explicit.wav", AudioTranscode.silenceWav(0.5))
        val id = runEnqueue(newTasks(), rec, Some(chosen.id))
        val done = awaitTerminal(id)
        assertEquals(done.status, RecordingStatus.Failed)
        assertEquals(done.error.map(_.code), Some(TranscribeError.EngineUnreachable))
        assertEquals(done.usedBackupEngine, false)
        assertEquals(done.engineId, Some(chosen.id))
        assertEquals(backupStub.hits.get(), 0, "backup engine must not be called")
      }
    }
  }

  test("重启恢复：火山运行中凭 remoteTaskId 续轮完成；OpenAI 运行中标记 INTERRUPTED") {
    withTmp { tmp =>
      val volcanoStub = new StubHandler
      volcanoStub.apiStatus = VolcanoRecordingTranscriber.CodeDone
      volcanoStub.body = """{"result":{"text":"恢复后的结果。","utterances":[
          |{"start_time":0,"end_time":2000,"text":"恢复后的结果。","additions":{"speaker":"0"}}]},
          |"audio_info":{"duration":2000}}""".stripMargin
      withStub(volcanoStub) { (port, _) =>
        val token = ConfigCredentialStore.persist(tmp, "vol-token-plain")
        val volcano = volcanoEngine("eng-volc", "火山", s"http://127.0.0.1:$port/api/v3/auc/bigmodel", token)
        val oai = oaiEngine("eng-oai", "OpenAI", "http://127.0.0.1:1/v1/audio/transcriptions")
        writeConfig(List(volcano, oai), Some(volcano.id), None)

        val now = System.currentTimeMillis()
        // 火山运行中任务：已有远端任务号 ⇒ 只续轮 query（不再 submit）。
        val volcRec = RecordingRecord
          .fresh("火山续轮", None, Some("https://example.com/a.mp3"), Some("audio/mpeg"), Some(1024L), Nil, None, now)
          .copy(
            status = RecordingStatus.Running,
            engineId = Some(volcano.id),
            engineName = Some(volcano.name),
            remoteTaskId = Some("rid-keep-1")
          )
        RecordingStore.save(volcRec).unsafeRunSync()
        // OpenAI 运行中任务：长 HTTP 调用无法跨重启 ⇒ 标 INTERRUPTED。
        val oaiRec = RecordingRecord
          .fresh(
            "OpenAI中断",
            Some("recordings/oai.wav"),
            None,
            Some("audio/wav"),
            Some(1024L),
            Nil,
            None,
            now + 1
          )
          .copy(status = RecordingStatus.Running, engineId = Some(oai.id), engineName = Some(oai.name))
        RecordingStore.save(oaiRec).unsafeRunSync()

        val tasks = newTasks()
        tasks.resumeOnBoot().unsafeRunSync()

        val doneVolc = awaitTerminal(volcRec.id)
        assertEquals(doneVolc.status, RecordingStatus.Completed)
        assertEquals(doneVolc.remoteTaskId, Some("rid-keep-1"))
        assert(volcanoStub.lastPath.endsWith("/query"), s"path=${volcanoStub.lastPath}")
        assertEquals(volcanoStub.lastRequestId, "rid-keep-1")
        assertEquals(volcanoStub.posts.get(), 1, "resume should only query, never submit again")

        val doneOai = awaitTerminal(oaiRec.id)
        assertEquals(doneOai.status, RecordingStatus.Failed)
        assertEquals(doneOai.error.map(_.code), Some(TranscribeError.Interrupted))
      }
    }
  }

  test("重启恢复：owner 登记表缺行的录音补机器本地哨兵归属；已有行不覆盖（#5766）") {
    withTmp { tmp =>
      val now = System.currentTimeMillis()
      // 终态记录：恢复臂（active 扫描）不动它们，只验 owner 登记补行。
      val orphan = RecordingRecord
        .fresh("孤儿录音", Some("recordings/a.wav"), None, Some("audio/wav"), Some(1024L), Nil, None, now)
        .copy(status = RecordingStatus.Failed)
      val owned = RecordingRecord
        .fresh("有主录音", Some("recordings/b.wav"), None, Some("audio/wav"), Some(1024L), Nil, None, now + 1)
        .copy(status = RecordingStatus.Completed)
      RecordingStore.save(orphan).unsafeRunSync()
      RecordingStore.save(owned).unsafeRunSync()
      // 预置一行已有 owner（账号 A）⇒ adoption 补缺不覆盖。
      Files.writeString(
        tmp.toNIO.resolve("gateway-owners.json"),
        """{"version":1,"owners":{"resource:recording:""" + owned.id + """":"logto|user-A"}}"""
      )

      newTasks().resumeOnBoot().unsafeRunSync()

      val store = OwnerStore.forDataRoot(PathUtil.dataRoot.toNIO)
      assertEquals(
        store.resolveResource("recording", orphan.id).unsafeRunSync(),
        Some(ConsoleTicketStore.LocalAccountSub),
        "缺行录音应补机器本地哨兵归属（列表可见、点开不再 404）"
      )
      assertEquals(
        store.resolveResource("recording", owned.id).unsafeRunSync(),
        Some("logto|user-A"),
        "已有 owner 行必须原样保留（跨账号隔离不变）"
      )
    }
  }

  test("取消：运行中取消 ⇒ cancelled；慢响应回来后不覆盖为完成/失败") {
    withTmp { tmp =>
      val stub = new StubHandler
      stub.delayMs = 1200L
      withStub(stub) { (port, _) =>
        val eng = oaiEngine("eng-slow", "慢引擎", s"http://127.0.0.1:$port/v1/audio/transcriptions")
        writeConfig(List(eng), Some(eng.id), None)

        val rec = queuedRecord(tmp, "cancel.wav", AudioTranscode.silenceWav(0.5))
        val tasks = newTasks()
        val id = runEnqueue(tasks, rec, Some(eng.id))
        awaitStatus(id, RecordingStatus.Running)

        val cancelled = tasks.cancel(id).unsafeRunSync()
        assertEquals(cancelled.map(_.status), Right(RecordingStatus.Cancelled))
        // 等慢 HTTP 响应彻底返回后再读：终态必须仍是 cancelled（取消旗标/终态不被覆盖）。
        IO.sleep(1800.millis).unsafeRunSync()
        val after = RecordingStore.read(id).unsafeRunSync().get
        assertEquals(after.status, RecordingStatus.Cancelled)
      }
    }
  }

  test("413 ⇒ AUDIO_TOO_LONG 失败且不回落备用；truncated=true ⇒ TRUNCATED 失败且不回落") {
    withTmp { tmp =>
      val backupStub = new StubHandler
      withStub(backupStub) { (backupPort, _) =>
        val backup = oaiEngine("eng-backup", "备用引擎", s"http://127.0.0.1:$backupPort/v1/audio/transcriptions")

        // 413：默认引擎报超时长上限 ⇒ 用户需切短音频，换引擎救不了 ⇒ 不回落。
        val stub413 = new StubHandler
        stub413.status = 413
        stub413.body = """{"error":"audio too long"}"""
        withStub(stub413) { (port413, _) =>
          val primary = oaiEngine("eng-413", "413引擎", s"http://127.0.0.1:$port413/v1/audio/transcriptions")
          writeConfig(List(primary, backup), Some(primary.id), Some(backup.id))
          val rec = queuedRecord(tmp, "long.wav", AudioTranscode.silenceWav(0.5))
          val id = runEnqueue(newTasks(), rec, Some(primary.id))
          val done = awaitTerminal(id)
          assertEquals(done.status, RecordingStatus.Failed)
          assertEquals(done.error.map(_.code), Some(TranscribeError.AudioTooLong))
          assertEquals(done.usedBackupEngine, false)
        }

        // truncated=true：引擎撞生成上限 ⇒ TRUNCATED 失败。
        val stubTrunc = new StubHandler
        stubTrunc.body = """{"text":"残缺文稿","duration":8.0,"truncated":true,
            |"segments":[{"start":0,"end":8,"speaker":"S01","text":"残缺文稿"}]}""".stripMargin
        withStub(stubTrunc) { (portTrunc, _) =>
          val primary = oaiEngine("eng-trunc", "截断引擎", s"http://127.0.0.1:$portTrunc/v1/audio/transcriptions")
          writeConfig(List(primary, backup), Some(primary.id), Some(backup.id))
          val rec = queuedRecord(tmp, "trunc.wav", AudioTranscode.silenceWav(0.5))
          val id = runEnqueue(newTasks(), rec, Some(primary.id))
          val done = awaitTerminal(id)
          assertEquals(done.status, RecordingStatus.Failed)
          assertEquals(done.error.map(_.code), Some(TranscribeError.Truncated))
          assertEquals(done.usedBackupEngine, false)
        }
        assertEquals(backupStub.hits.get(), 0, "backup must not be called for 413 / truncated")
      }
    }
  }

  test("M4A 转码前置：ffmpeg 缺失 ⇒ FFMPEG_MISSING；有机可跑时转码成功且临时件清理") {
    withTmp { tmp =>
      val stub = new StubHandler
      withStub(stub) { (port, _) =>
        val eng = oaiEngine("eng-m4a", "引擎", s"http://127.0.0.1:$port/v1/audio/transcriptions")
        writeConfig(List(eng), Some(eng.id), None)
        val available = AudioTranscode.ffmpegAvailable().unsafeRunSync()
        // .m4a 内容给一份合法 WAV（有机装了 ffmpeg 时 ffmpeg 按内容可解，不依赖样本制造）。
        val rec = queuedRecord(tmp, "phone.m4a", AudioTranscode.silenceWav(0.5))
        val id = runEnqueue(newTasks(), rec, Some(eng.id))
        val done = awaitTerminal(id)
        if !available then
          assertEquals(done.status, RecordingStatus.Failed)
          assertEquals(done.error.map(_.code), Some(TranscribeError.FfmpegMissing))
        else
          assertEquals(done.status, RecordingStatus.Completed)
          // 转码临时件在任务收尾后已清理（.tmp 下不应留下本任务的 recordings-transcode-* 文件）。
          val transcodeDir = AudioTranscode.tmpDirPath
          val leftovers =
            if !Files.isDirectory(transcodeDir) then Nil
            else
              val s = Files.list(transcodeDir)
              try
                import scala.jdk.CollectionConverters.*
                s.iterator()
                  .asScala
                  .filter(p => p.getFileName.toString.startsWith("recordings-transcode-"))
                  .map(_.toString)
                  .toList
              finally s.close()
          assertEquals(leftovers, Nil)
        // 未转码路径（ffmpeg 缺失）同样不应产生任何临时件。
        val tmpDir = AudioTranscode.tmpDirPath
        val anyLeft =
          if !Files.isDirectory(tmpDir) then 0 else Files.list(tmpDir).count().toInt
        assertEquals(anyLeft, 0)
      }
    }
  }
end RecordingTasksSpec
