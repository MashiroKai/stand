package nebflow.gateway

import cats.effect.IO
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.AtomicJson
import nebflow.core.secrets.ConfigCredentialStore
import nebflow.shared.{NebflowLogger, PathUtil}

import java.util.UUID

/**
 * 转写引擎配置的盘上存取（`<dataRoot>/recordings-config.json`）。
 *
 * 与听写 STT（`SttService` / `stt-config.json`）**完全分开**：两套配置各配各的
 * 互不影响（示意 v2 画面 7 说明）。凭据只以 `secret:config-…` 指针落盘
 * （[[ConfigCredentialStore.persist]]），读取时经 `resolveManaged` 解出明文——
 * 明文只进适配器调用的内存参数，绝不写日志、绝不回响应。
 *
 * 配置文件含凭据指针 ⇒ 写入一律走 `AtomicJson.writeRestricted`（0600）。
 * `configPath` 用 def（非 val）——PathUtil.dataRoot 可被测试 setDataRoot 重定向
 * （`SttService.configPath` 同款先例 #295）。
 */
object RecordingEngineStore:

  private val logger = NebflowLogger.forName("nebflow.recording")

  def configPath: os.Path = PathUtil.dataRoot / "recordings-config.json"

  // ── 盘上读写 ─────────────────────────────────────────────────────────────

  def readConfig(): IO[RecordingEngineConfig] =
    IO.blocking {
      if !os.exists(configPath) then RecordingEngineConfig.empty
      else
        parse(os.read(configPath)).toOption
          .flatMap(fromJson)
          .getOrElse(RecordingEngineConfig.empty)
    }.handleError { e =>
      logger.warnSync(s"recordings-config unreadable, treating as empty: ${e.getMessage}")
      RecordingEngineConfig.empty
    }

  def writeConfig(cfg: RecordingEngineConfig): IO[Unit] =
    AtomicJson.writeRestricted(configPath, toJson(cfg).noSpaces)

  /** def 而非 val：同 configPath，防测试换根冻结。 */
  def voiceprintsPath: os.Path = PathUtil.dataRoot / "voiceprints.json"

  // ── JSON 形状 ─────────────────────────────────────────────────────────────

  def toJson(cfg: RecordingEngineConfig): Json =
    Json.obj(
      "engines" -> cfg.engines.map(engineToJson).asJson,
      "defaultEngineId" -> cfg.defaultEngineId.asJson,
      "backupEngineId" -> cfg.backupEngineId.asJson,
      "voiceprintThreshold" -> cfg.voiceprintThreshold.asJson,
      "voiceprintMinSpeechS" -> cfg.voiceprintMinSpeechS.asJson
    )

  def engineToJson(e: RecordingEngine): Json =
    Json.obj(
      "id" -> e.id.asJson,
      "name" -> e.name.asJson,
      "protocol" -> e.protocol.value.asJson,
      "endpoint" -> e.endpoint.asJson,
      "model" -> e.model.asJson,
      "apiKey" -> e.apiKeyPointer.asJson, // 指针或 null；明文永不进此文件
      "appId" -> e.appId.asJson,
      "accessToken" -> e.accessTokenPointer.asJson,
      "maxDurationS" -> e.maxDurationS.asJson,
      "timeoutS" -> e.timeoutS.asJson,
      "ssdVersion" -> e.ssdVersion.asJson,
      "createdAtMs" -> e.createdAtMs.asJson
    )

  def fromJson(j: Json): Option[RecordingEngineConfig] =
    val c = j.hcursor
    val engines = c.downField("engines").as[List[Json]].toOption.getOrElse(Nil).flatMap(parseEngine)
    def optId(name: String): Option[Option[String]] =
      c.downField(name).as[Option[String]].toOption
    val threshold = c.downField("voiceprintThreshold").as[Double].toOption
    val minSpeech = c.downField("voiceprintMinSpeechS").as[Int].toOption
    Some(
      RecordingEngineConfig(
        engines,
        optId("defaultEngineId").flatten,
        optId("backupEngineId").flatten,
        threshold.getOrElse(RecordingEngineConfig.DefaultVoiceprintThreshold),
        minSpeech.getOrElse(RecordingEngineConfig.DefaultVoiceprintMinSpeechS)
      )
    )

  def parseEngine(j: Json): Option[RecordingEngine] =
    val c = j.hcursor
    for
      id <- c.downField("id").as[String].toOption
      name <- c.downField("name").as[String].toOption
      protoRaw <- c.downField("protocol").as[String].toOption
      proto <- RecordingEngineProtocol.parse(protoRaw)
    yield
      def optStr(name: String): Option[String] =
        c.downField(name).as[String].toOption.map(_.trim).filter(_.nonEmpty)
      RecordingEngine(
        id = id,
        name = name,
        protocol = proto,
        endpoint = optStr("endpoint"),
        model = optStr("model"),
        apiKeyPointer = optStr("apiKey"),
        appId = optStr("appId"),
        accessTokenPointer = optStr("accessToken"),
        maxDurationS = c.downField("maxDurationS").as[Long].toOption,
        timeoutS = c.downField("timeoutS").as[Int].toOption.getOrElse(3600),
        ssdVersion = c.downField("ssdVersion").as[Int].toOption.getOrElse(200),
        createdAtMs = c.downField("createdAtMs").as[Long].toOption.getOrElse(0L)
      )

  // ── 校验与 CRUD（纯配置面：读旧 → 合并 → 原子写）───────────────────────────

  final case class EnginePatch(
    name: Option[String] = None,
    protocol: Option[RecordingEngineProtocol] = None,
    endpoint: Option[Option[String]] = None,
    model: Option[Option[String]] = None,
    // Some(None)=清除凭据；Some(明文)=mint 新指针；None=保留旧值
    apiKey: Option[Option[String]] = None,
    appId: Option[Option[String]] = None,
    accessToken: Option[Option[String]] = None,
    maxDurationS: Option[Option[Long]] = None,
    timeoutS: Option[Int] = None,
    ssdVersion: Option[Int] = None
  )

  /** 校验请求体 ⇒ patch；非法字段返回 Left（契约 400 INVALID_ENGINE）。 */
  def parsePatch(j: Json): Either[String, EnginePatch] =
    def optStrField(name: String): Either[String, Option[Option[String]]] =
      j.hcursor.downField(name).as[Option[String]] match
        case Left(_)  => Left(s"field '$name' must be a string if present")
        case Right(v) => Right(v.map(s => Option(s.trim).filter(_.nonEmpty)))
    def plainOpt(name: String): Either[String, Option[String]] =
      j.hcursor.downField(name).as[Option[String]] match
        case Left(_) => Left(s"field '$name' must be a string if present")
        case Right(v) => Right(v)
    for
      name <- plainOpt("name")
      protoRaw <- plainOpt("protocol")
      proto <- protoRaw match
        case None => Right(None)
        case Some(raw) =>
          RecordingEngineProtocol.parse(raw).map(Some(_)).toRight(s"unknown protocol: $raw")
      endpoint <- optStrField("endpoint")
      model <- optStrField("model")
      apiKey <- optStrField("apiKey")
      appId <- optStrField("appId")
      accessToken <- optStrField("accessToken")
      maxDurationS <- {
        val v = j.hcursor.downField("maxDurationS").as[Option[Long]]
        v match
          case Left(_)  => Left("field 'maxDurationS' must be a number if present")
          case Right(o) => Right(o.map(Some(_)))
      }
      timeoutS <-
        j.hcursor.downField("timeoutS").as[Option[Int]] match
          case Left(_) => Left("field 'timeoutS' must be a number if present")
          case Right(v) => Right(v)
      ssdVersion <-
        j.hcursor.downField("ssdVersion").as[Option[Int]] match
          case Left(_) => Left("field 'ssdVersion' must be a number if present")
          case Right(v) => Right(v)
      _ <- endpoint.flatten match
        case Some(ep) if !ep.startsWith("http://") && !ep.startsWith("https://") =>
          Left(s"endpoint must start with http:// or https:// (got: ${ep.take(60)})")
        case _ => Right(())
      _ <- timeoutS match
        case Some(t) if t < 30 || t > 21600 => Left("timeoutS must be within [30, 21600]")
        case _ => Right(())
      _ <- ssdVersion match
        case Some(v) if v != 200 && v != 300 => Left("ssdVersion must be 200 (dialogue) or 300 (meeting)")
        case _ => Right(())
    yield EnginePatch(name, proto, endpoint, model, apiKey, appId, accessToken, maxDurationS, timeoutS, ssdVersion)

  /** 新建引擎（create）：凭据明文 mint 成指针后立即忘掉。 */
  def createEngine(
    cfg: RecordingEngineConfig,
    patch: EnginePatch,
    nowMs: Long
  ): IO[Either[String, (RecordingEngineConfig, RecordingEngine)]] =
    val id = s"reng-${UUID.randomUUID().toString.take(8)}"
    val proto = patch.protocol.getOrElse(RecordingEngineProtocol.OpenAICompat)
    applyPatch(cfg, None, patch, id, proto, nowMs).map {
      case Left(err)   => Left(err)
      case Right(eng)  => Right((cfg.copy(engines = cfg.engines :+ eng), eng))
    }

  /** 更新引擎（update）：省略=保留旧值；显式空=清除；设值=覆写（#295 A2 同款语义）。 */
  def updateEngine(
    cfg: RecordingEngineConfig,
    id: String,
    patch: EnginePatch,
    nowMs: Long
  ): IO[Either[String, (RecordingEngineConfig, RecordingEngine)]] =
    cfg.engine(id) match
      case None => IO.pure(Left("engine not found"))
      case Some(old) =>
        val proto = patch.protocol.getOrElse(old.protocol)
        applyPatch(cfg, Some(old), patch, id, proto, nowMs).map {
          case Left(err)  => Left(err)
          case Right(eng) =>
            val others = cfg.engines.filterNot(_.id == id)
            Right((cfg.copy(engines = others :+ eng), eng))
        }

  /** 把 patch 叠加到旧引擎（或空基座）上；凭据经 persist 转指针。 */
  private def applyPatch(
    cfg: RecordingEngineConfig,
    old: Option[RecordingEngine],
    patch: EnginePatch,
    id: String,
    proto: RecordingEngineProtocol,
    nowMs: Long
  ): IO[Either[String, RecordingEngine]] =
    def strField(field: Option[Option[String]], oldVal: Option[String]): Option[String] =
      field match
        case None            => oldVal
        case Some(None)      => None
        case Some(Some(v))   => Some(v)
    def secretField(field: Option[Option[String]], oldPointer: Option[String]): IO[Option[String]] =
      field match
        case None          => IO.pure(oldPointer)
        case Some(None)    => IO.pure(None)
        case Some(Some(v)) => IO.blocking(ConfigCredentialStore.persist(PathUtil.dataRoot, v)).map(Some(_))

    val baseName =
      patch.name.map(_.trim).filter(_.nonEmpty).orElse(old.map(_.name))
    if baseName.isEmpty then IO.pure(Left("name is required"))
    else
      for
        keyP <- secretField(patch.apiKey, old.map(_.apiKeyPointer).flatten)
        tokenP <- secretField(patch.accessToken, old.map(_.accessTokenPointer).flatten)
      yield
        val eng = RecordingEngine(
          id = id,
          name = baseName.get,
          protocol = proto,
          endpoint = strField(patch.endpoint, old.map(_.endpoint).flatten),
          model = strField(patch.model, old.map(_.model).flatten),
          apiKeyPointer = keyP,
          appId = strField(patch.appId, old.map(_.appId).flatten),
          accessTokenPointer = tokenP,
          maxDurationS = patch.maxDurationS match
            case None    => old.flatMap(_.maxDurationS)
            case Some(v) => v
          ,
          timeoutS = patch.timeoutS.getOrElse(old.map(_.timeoutS).getOrElse(3600)),
          ssdVersion = patch.ssdVersion.getOrElse(old.map(_.ssdVersion).getOrElse(200)),
          createdAtMs = old.map(_.createdAtMs).getOrElse(nowMs)
        )
        validateEngine(eng).map(_ => eng)

  /** 形状校验（协议相关必填项）。 */
  def validateEngine(e: RecordingEngine): Either[String, Unit] = e.protocol match
    case RecordingEngineProtocol.OpenAICompat =>
      e.endpoint match
        case None => Left("openai engine requires endpoint")
        case Some(ep) if !ep.startsWith("http://") && !ep.startsWith("https://") =>
          Left("endpoint must start with http:// or https://")
        case _ => Right(())
    case RecordingEngineProtocol.Volcano =>
      if !e.hasKey && !e.hasToken then Left("volcano engine requires accessToken (or apiKey) credentials")
      else Right(())

  /** 删除引擎；删默认/备用时对应槽位清空。 */
  def deleteEngine(cfg: RecordingEngineConfig, id: String): Either[String, RecordingEngineConfig] =
    if cfg.engine(id).isEmpty then Left("engine not found")
    else
      val rest = cfg.engines.filterNot(_.id == id)
      Right(
        cfg.copy(
          engines = rest,
          defaultEngineId = cfg.defaultEngineId.filter(_ != id),
          backupEngineId = cfg.backupEngineId.filter(_ != id)
        )
      )

  /** 设默认/备用（互斥校验：同一引擎不可既是默认又是备用）。 */
  def setRoles(
    cfg: RecordingEngineConfig,
    defaultId: Option[String],
    backupId: Option[String]
  ): Either[String, RecordingEngineConfig] =
    for
      _ <- defaultId traverse_ { id => cfg.engine(id).toRight(s"unknown default engine: $id") }
      _ <- backupId traverse_ { id => cfg.engine(id).toRight(s"unknown backup engine: $id") }
      _ <-
        if defaultId == backupId && defaultId.isDefined then Left("default and backup must differ")
        else Right(())
    yield cfg.copy(defaultEngineId = defaultId, backupEngineId = backupId)

  extension (o: Option[String])
    private def traverse_[B](f: String => Either[String, B]): Either[String, Unit] =
      o match
        case None    => Right(())
        case Some(v) => f(v).map(_ => ())

  /**
   * 解出引擎明文凭据（内存即用即弃）。openai 用 apiKey；volcano 优先
   * accessToken（老控制台 AppID|Token 形态），退回 apiKey（新控制台 API Key）。
   * 解析失败（指针文件丢失）⇒ None——调用方报 CREDENTIALS_MISSING。
   */
  def resolveCredential(e: RecordingEngine): IO[Option[String]] =
    val pointer = e.protocol match
      case RecordingEngineProtocol.OpenAICompat => e.apiKeyPointer
      case RecordingEngineProtocol.Volcano      => e.accessTokenPointer.orElse(e.apiKeyPointer)
    pointer match
      case None => IO.pure(None)
      case Some(p) =>
        IO.blocking(ConfigCredentialStore.resolveManaged(PathUtil.dataRoot, p, "recording-engine"))
          .map(v => Option(v).map(_.trim).filter(_.nonEmpty))
          .handleErrorWith { e =>
            logger.warnSync(s"credential resolve failed: ${e.getMessage}")
            IO.pure(None)
          }

end RecordingEngineStore
