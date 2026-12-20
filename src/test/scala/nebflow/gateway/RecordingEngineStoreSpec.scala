package nebflow.gateway

import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite

/**
 * 转写引擎配置存取（recording-panel 批 1，独立于听写 STT）：create/update 的
 * 三态字段语义（省略=保留、显式空=清除、设值=mint 指针）、明文绝不落配置文件、
 * hasKey 布尔响应、默认/备用角色互斥、删除联动清槽、阈值设置。
 */
class RecordingEngineStoreSpec extends FunSuite:

  private def leftOf[L, R](e: Either[L, R]): L = e match
    case Left(l) => l
    case Right(_) => fail("expected Left, got Right")

  private def rightOf[L, R](e: Either[L, R]): R = e match
    case Right(r) => r
    case Left(l) => fail(s"expected Right, got Left: $l")

  private def withDataRoot[A](f: => A): A =
    val tmp = os.temp.dir(prefix = "reng-store-")
    val original = nebflow.shared.PathUtil.dataRoot
    nebflow.shared.PathUtil.setDataRoot(tmp)
    try f
    finally
      nebflow.shared.PathUtil.setDataRoot(original)
      os.remove.all(tmp)

  private def patch(json: String): RecordingEngineStore.EnginePatch =
    io.circe.parser.parse(json).toOption.flatMap(p => RecordingEngineStore.parsePatch(p).toOption) match
      case Some(p) => p
      case None => fail(s"bad patch fixture: $json")

  private def createOpenAi(
    endpoint: String = s"http://127.0.0.1:${nebflow.testsupport.TestPort.free()}/v1/audio/transcriptions"
  ): (RecordingEngineConfig, RecordingEngine) =
    val cfg = RecordingEngineConfig.empty
    val (next, eng) = rightOf(
      RecordingEngineStore
        .createEngine(
          cfg,
          patch(
            s"""{"name":"自建转写服务","protocol":"openai","endpoint":"$endpoint","apiKey":"sk-plain-secret"}"""
          ),
          1L
        )
        .unsafeRunSync()
    )
    RecordingEngineStore.writeConfig(next).unsafeRunSync()
    (next, eng)

  test("create：apiKey 明文 mint 成 secret 指针落盘；配置文件与响应体均无明文") {
    withDataRoot {
      val (_, eng) = createOpenAi()
      assert(eng.hasKey)
      assert(eng.apiKeyPointer.exists(_.startsWith("secret:config-")))
      // 配置文件逐字不含明文。
      val fileText = os.read(RecordingEngineStore.configPath)
      assert(!fileText.contains("sk-plain-secret"), "plaintext leaked to config file")
      assert(fileText.contains("secret:config-"))
      // 响应体只有 hasKey 布尔。
      val j = eng.asJson
      assertEquals(j.hcursor.downField("hasKey").as[Boolean], Right(true))
      assertEquals(j.hcursor.downField("apiKey").as[Json].isRight, false)
      assertEquals(j.hcursor.downField("protocol").as[String], Right("openai"))
    }
  }

  test("update 三态：省略保留、显式空清除、设值换新指针") {
    withDataRoot {
      val (cfg, eng) = createOpenAi()
      // 省略 apiKey ⇒ 旧指针保留。
      val (cfg2, eng2) = rightOf(
        RecordingEngineStore
          .updateEngine(cfg, eng.id, patch("""{"model":"moss-transcribe-diarize"}"""), 2L)
          .unsafeRunSync()
      )
      assertEquals(eng2.apiKeyPointer, eng.apiKeyPointer)
      assertEquals(eng2.model, Some("moss-transcribe-diarize"))
      // 显式空 ⇒ 清除。
      val (cfg3, eng3) = rightOf(
        RecordingEngineStore
          .updateEngine(cfg2, eng.id, patch("""{"apiKey":""}"""), 3L)
          .unsafeRunSync()
      )
      assertEquals(eng3.hasKey, false)
      // 设值 ⇒ 新指针，又是明文不入盘。
      val (_, eng4) = rightOf(
        RecordingEngineStore
          .updateEngine(cfg3, eng.id, patch("""{"apiKey":"sk-second-plain"}"""), 4L)
          .unsafeRunSync()
      )
      assert(eng4.apiKeyPointer.exists(_.startsWith("secret:config-")))
      assert(!os.read(RecordingEngineStore.configPath).contains("sk-second-plain"))
      // endpoint 非法 ⇒ parsePatch 层就拒（进不了 updateEngine，夹具不再走它）。
      val ftpJson = io.circe.parser.parse("""{"endpoint":"ftp://x"}""").toOption.get
      assert(RecordingEngineStore.parsePatch(ftpJson).isLeft, "ftp:// endpoint must be rejected by parsePatch")
    }
  }

  test("volcano：必须带 accessToken/appId 才算配置完整；ssdVersion 仅收 200/300") {
    withDataRoot {
      val cfg = RecordingEngineConfig.empty
      val e1 = leftOf(
        RecordingEngineStore
          .createEngine(cfg, patch("""{"name":"火山","protocol":"volcano"}"""), 1L)
          .unsafeRunSync()
      )
      assert(e1.contains("accessToken"), e1)
      val (next, eng) = rightOf(
        RecordingEngineStore
          .createEngine(
            cfg,
            patch("""{"name":"火山","protocol":"volcano","appId":"app-1","accessToken":"tok-plain"}"""),
            1L
          )
          .unsafeRunSync()
      )
      assertEquals(eng.protocol, RecordingEngineProtocol.Volcano)
      assert(eng.hasToken)
      RecordingEngineStore.writeConfig(next).unsafeRunSync() // createEngine 不写盘；读盘前先落
      assert(!os.read(RecordingEngineStore.configPath).contains("tok-plain"))
      // ssdVersion 仅收 200/300：parsePatch 层就拒（路由腿进不了 updateEngine）。
      val badSsd = io.circe.parser.parse("""{"ssdVersion":250}""").toOption.get
      assert(RecordingEngineStore.parsePatch(badSsd).isLeft, "ssdVersion=250 must be rejected by parsePatch")
    }
  }

  test("roles：默认≠备用互斥；未知 id 拒绝；删除引擎联动清槽") {
    withDataRoot {
      val (cfg, eng) = createOpenAi()
      val cfg2 = cfg.copy(engines = cfg.engines :+ eng.copy(id = "reng-b", name = "备用"))
      val r1 = rightOf(RecordingEngineStore.setRoles(cfg2, Some(eng.id), Some("reng-b")))
      assertEquals(r1.defaultEngineId, Some(eng.id))
      assertEquals(r1.backupEngineId, Some("reng-b"))
      val conflict = leftOf(RecordingEngineStore.setRoles(cfg2, Some(eng.id), Some(eng.id)))
      assert(conflict.contains("differ"), conflict)
      val unknown = leftOf(RecordingEngineStore.setRoles(cfg2, Some("reng-nope"), None))
      assert(unknown.contains("reng-nope"), unknown)
      val afterDelete = rightOf(RecordingEngineStore.deleteEngine(r1, eng.id))
      assertEquals(afterDelete.defaultEngineId, None)
      assertEquals(afterDelete.backupEngineId, Some("reng-b"))
    }
  }

  test("settings：阈值 0.6 起步可调、登记下限 30 秒可调（盘上回读）") {
    withDataRoot {
      val cfg = RecordingEngineConfig.empty
      RecordingEngineStore.writeConfig(cfg.copy(voiceprintThreshold = 0.55, voiceprintMinSpeechS = 20)).unsafeRunSync()
      val back = RecordingEngineStore.readConfig().unsafeRunSync()
      assertEquals(back.voiceprintThreshold, 0.55, 1e-9)
      assertEquals(back.voiceprintMinSpeechS, 20)
    }
  }
end RecordingEngineStoreSpec
