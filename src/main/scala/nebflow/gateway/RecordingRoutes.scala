package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Decoder, Json}
import nebflow.core.wiki.TermDb
import nebflow.llm.decision.RecordingSummarizeLeg
import nebflow.shared.{NebflowLogger, PathUtil}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

import java.io.{BufferedInputStream, ByteArrayInputStream}
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * 录音面板批 1 的 REST 面（挂 `/api` 前缀，RestApiRoutes 级联；契约文档
 * `.stand/tmp/task-recording-p1/api-contract.md`）：
 *
 *  - `/api/recordings*`：导入 → 异步转写 → 文稿 → 改名/登记声纹 → 导出 → 删除；
 *  - `/api/recording-engines*`：转写引擎配置（独立于听写 STT；凭据只进密钥库）、
 *    默认/备用角色、阈值设置、连通测试；
 *  - `/api/voiceprints*`：本机声纹库（不绑引擎）。
 *
 * 鉴权同 UploadRoutes（`GatewayAuth.Rails.ApiFull`）；错误信封
 * `{ok:false, code, error}`；成功信封 `{ok:true, ...}`。
 */
private[gateway] object RecordingRoutes:

  private val logger = NebflowLogger.forName("stand.recording.routes")

  /** 录音音频固定落在 uploads 的这个 scope（单段安全段，AttachmentScope 校验通过）。 */
  val AudioScope: String = "recordings"

  /** 直录草稿的资源归属 kind（OwnerAccess/ResourceId 粒度 = captureId）。 */
  private val CaptureOwnerKind: String = "recordingCapture"

  /** 交给智能体默认整理要求（示意 v2 画面 18：可改可关）。 */
  val DefaultSummarizePrompt: String =
    "请把这份会议记录整理成纪要：先列议题，再给每条的结论，最后汇总待办与需要我做的事。"

  /** 「整理」在飞去重（同一录音同时只允许一次整理；失败/完成即释放）。 */
  private val summarizing = ConcurrentHashMap.newKeySet[String]()

  private def errJson(status: Status, code: String, msg: String): IO[Response[IO]] =
    IO.pure(
      Response[IO](status = status)
        .withEntity(Json.obj("ok" -> false.asJson, "code" -> code.asJson, "error" -> msg.asJson))
    )

  private def authenticate(ctx: RestApiCtx, req: Request[IO]): IO[Either[Response[IO], OwnerAccess]] =
    OwnerAccess.authenticate(ctx, req, GatewayAuth.Rails.ApiFull).flatMap {
      case None =>
        errJson(Status.Unauthorized, "AUTH_REQUIRED", "A valid account session is required").map(Left(_))
      case Some(access) if access.principal == GatewayOwnership.Unknown =>
        errJson(Status.Forbidden, "AUTH_REQUIRED", "A valid account session is required").map(Left(_))
      case Some(access) => IO.pure(Right(access))
    }

  // ── 请求体 ────────────────────────────────────────────────────────────────

  private final case class ImportReq(
    path: Option[String],
    sourceUrl: Option[String],
    title: Option[String],
    projectId: Option[String],
    hotwords: Option[List[String]],
    engineId: Option[String]
  )

  private given Decoder[ImportReq] = Decoder.forProduct6(
    "path",
    "sourceUrl",
    "title",
    "projectId",
    "hotwords",
    "engineId"
  )(ImportReq.apply)

  /** 草稿创建/finalize 共用的可选元数据字段。 */
  private final case class CaptureOverrides(
    title: Option[String],
    projectId: Option[String],
    hotwords: Option[List[String]],
    engineId: Option[String]
  )

  private object CaptureOverrides:

    def parse(j: Json): CaptureOverrides =
      val c = j.hcursor
      CaptureOverrides(
        title = c.downField("title").as[String].toOption.map(_.trim).filter(_.nonEmpty),
        projectId = c.downField("projectId").as[String].toOption.map(_.trim).filter(_.nonEmpty),
        hotwords = c.downField("hotwords").as[List[String]].toOption,
        engineId = c.downField("engineId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
      )

  private final case class SpeakersPatchReq(renames: Map[String, String])
  private given Decoder[SpeakersPatchReq] = Decoder.forProduct1("renames")(SpeakersPatchReq.apply)

  private final case class RegisterVoiceprintReq(name: String)
  private given Decoder[RegisterVoiceprintReq] = Decoder.forProduct1("name")(RegisterVoiceprintReq.apply)

  private final case class RolesReq(defaultEngineId: Option[String], backupEngineId: Option[String])
  private given Decoder[RolesReq] = Decoder.forProduct2("defaultEngineId", "backupEngineId")(RolesReq.apply)

  private final case class SettingsReq(
    voiceprintThreshold: Option[Double],
    voiceprintMinSpeechS: Option[Int]
  )

  private given Decoder[SettingsReq] = Decoder.forProduct2("voiceprintThreshold", "voiceprintMinSpeechS")(
    SettingsReq.apply
  )

  private final case class RenameReq(name: String)
  private given Decoder[RenameReq] = Decoder.forProduct1("name")(RenameReq.apply)

  private final case class RecordingPatchReq(title: Option[String])
  private given Decoder[RecordingPatchReq] = Decoder.forProduct1("title")(RecordingPatchReq.apply)

  // ── 助手 ──────────────────────────────────────────────────────────────────

  /** uploads scope（`recordings/`）根目录。 */
  private def audioRoot: java.nio.file.Path =
    PathUtil.dataRoot.toNIO.resolve("uploads").resolve(AudioScope)

  /** 术语表（热词）收集：显式 hotwords ∪ 项目术语（TermDb 只读；缺失降级为空）。 */
  private def collectHotwords(explicit: List[String], projectId: Option[String]): IO[List[String]] =
    val fromExplicit = explicit.map(_.trim).filter(_.nonEmpty).distinct
    projectId.map(_.trim).filter(_.nonEmpty) match
      case None => IO.pure(fromExplicit.take(500))
      case Some(proj) =>
        TermDb.current
          .terms(project = Some(proj), limit = 500)
          .map { res =>
            val names = res.terms.map(_.name.trim).filter(_.nonEmpty)
            (fromExplicit ++ names).distinct.take(500)
          }
          .handleError(_ => fromExplicit.take(500))

  // ── 路由 ──────────────────────────────────────────────────────────────────

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    HttpRoutes.of[IO] {

      // ── 直录草稿域（设计稿 §7 第 2 批：分块落盘 + 中断找回）───────────────
      // 必须排在 `/recordings/:id` 之前：`GET /recordings/captures` 字面上也能被
      // `GET /recordings/:id` 命中（id="captures"）。
      case req @ GET -> Root / "recordings" / "captures" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            val status = req.params.get("status").map(_.trim.toLowerCase).filter(_.nonEmpty)
            if status.exists(_ != "unfinished") then
              errJson(Status.BadRequest, "INVALID_STATUS", "status filter must be 'unfinished'")
            else
              RecordingCaptureStore.sweepExpired() *>
                RecordingCaptureStore.listAll().flatMap { all =>
                  all
                    .traverse(summary =>
                      access
                        .ownsResource(CaptureOwnerKind, summary.meta.captureId)
                        .map(ok => if ok then Some(summary) else None)
                    )
                    .flatMap(rows =>
                      Ok(
                        Json.obj(
                          "ok" -> true.asJson,
                          "captures" -> rows.flatten.map(_.asJson).asJson
                        )
                      )
                    )
                }
        }

      case req @ POST -> Root / "recordings" / "captures" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            req.attemptAs[Json].value.map(_.toOption.getOrElse(Json.Null)).flatMap { body =>
              val c = body.hcursor
              val sampleRate =
                c.downField("sampleRate").as[Int].toOption.getOrElse(RecordingCaptureStore.DefaultSampleRate)
              val channels =
                c.downField("channels").as[Int].toOption.getOrElse(RecordingCaptureStore.DefaultChannels)
              val mimeType = c
                .downField("mimeType")
                .as[String]
                .toOption
                .map(_.trim)
                .filter(_.nonEmpty)
                .getOrElse("audio/pcm")
              if sampleRate < RecordingCaptureStore.MinSampleRate ||
                sampleRate > RecordingCaptureStore.MaxSampleRate || channels != 1
              then
                errJson(
                  Status.BadRequest,
                  "INVALID_CAPTURE_FORMAT",
                  s"unsupported capture format: sampleRate=$sampleRate channels=$channels (16-bit mono PCM only)"
                )
              else
                val overrides = CaptureOverrides.parse(body)
                val now = System.currentTimeMillis()
                val id = RecordingCaptureStore.newId()
                val meta = CaptureMeta(
                  captureId = id,
                  createdAtMs = now,
                  lastChunkAtMs = now,
                  sampleRate = sampleRate,
                  channels = channels,
                  mimeType = mimeType,
                  title = overrides.title,
                  projectId = overrides.projectId,
                  hotwords = overrides.hotwords.getOrElse(Nil),
                  engineId = overrides.engineId
                )
                access.createResource(CaptureOwnerKind, id).flatMap {
                  case false =>
                    errJson(Status.Forbidden, "AUTH_REQUIRED", "unknown owner; cannot create capture")
                  case true =>
                    RecordingCaptureStore.create(meta).flatMap {
                      case Left(f) => captureFailureResponse(f)
                      case Right(_) =>
                        Ok(Json.obj("ok" -> true.asJson, "captureId" -> id.asJson, "createdAtMs" -> now.asJson))
                    }
                }
            }
        }

      case req @ PUT -> Root / "recordings" / "captures" / id / "chunks" / seqRaw =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            if !RecordingCaptureStore.isSafeId(id) then
              errJson(Status.BadRequest, "INVALID_CAPTURE_ID", s"invalid capture id: $id")
            else
              parseSeq(seqRaw) match
                case None =>
                  errJson(Status.BadRequest, "INVALID_SEQ", s"chunk seq must be a non-negative integer: $seqRaw")
                case Some(seq) =>
                  access.ownsResource(CaptureOwnerKind, id).flatMap {
                    case false => captureNotFound(id)
                    case true =>
                      val declared = req.contentLength.getOrElse(0L)
                      if declared > RecordingCaptureStore.MaxChunkBytes.toLong then
                        errJson(
                          Status.PayloadTooLarge,
                          "CHUNK_TOO_LARGE",
                          s"chunk exceeds ${RecordingCaptureStore.MaxChunkBytes} bytes"
                        )
                      else
                        req.body
                          .take(RecordingCaptureStore.MaxChunkBytes.toLong + 1)
                          .compile
                          .toVector
                          .map(_.toArray)
                          .flatMap { bytes =>
                            if bytes.length > RecordingCaptureStore.MaxChunkBytes then
                              errJson(
                                Status.PayloadTooLarge,
                                "CHUNK_TOO_LARGE",
                                s"chunk exceeds ${RecordingCaptureStore.MaxChunkBytes} bytes"
                              )
                            else
                              RecordingCaptureStore.putChunk(id, seq, bytes).flatMap {
                                case Left(f) => captureFailureResponse(f)
                                case Right(r) => Ok(r.asJson)
                              }
                          }
                  }
        }

      case req @ POST -> Root / "recordings" / "captures" / id / "finalize" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            if !RecordingCaptureStore.isSafeId(id) then
              errJson(Status.BadRequest, "INVALID_CAPTURE_ID", s"invalid capture id: $id")
            else
              access.ownsResource(CaptureOwnerKind, id).flatMap {
                case false => captureNotFound(id)
                case true =>
                  req.attemptAs[Json].value.map(_.toOption.getOrElse(Json.Null)).flatMap { body =>
                    val overrides = CaptureOverrides.parse(body)
                    RecordingCaptureStore.prepareWav(id).flatMap {
                      case Left(f) => captureFailureResponse(f)
                      case Right(prepared) => publishCapture(ctx, access, id, prepared, overrides)
                    }
                  }
              }
        }

      case req @ DELETE -> Root / "recordings" / "captures" / id =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            if !RecordingCaptureStore.isSafeId(id) then
              errJson(Status.BadRequest, "INVALID_CAPTURE_ID", s"invalid capture id: $id")
            else
              access.ownsResource(CaptureOwnerKind, id).flatMap {
                case false => captureNotFound(id)
                case true =>
                  RecordingCaptureStore.remove(id).flatMap {
                    case true => Ok(Json.obj("ok" -> true.asJson, "captureId" -> id.asJson))
                    case false => captureNotFound(id)
                  }
              }
        }

      // ── 录音域 ────────────────────────────────────────────────────────────
      case req @ GET -> Root / "recordings" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            val q = req.params.get("q").map(_.trim).filter(_.nonEmpty)
            RecordingStore.list().flatMap { recs =>
              val filtered = q match
                case None => recs
                case Some(s) => recs.filter(_.title.toLowerCase.contains(s.toLowerCase))
              Ok(Json.obj("ok" -> true.asJson, "recordings" -> filtered.map(_.asSummary).asJson))
            }
        }

      case req @ POST -> Root / "recordings" / "import" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            req.attemptAs[ImportReq].value.flatMap {
              case Left(err) =>
                errJson(Status.BadRequest, "BAD_REQUEST", s"invalid import payload: ${err.message}")
              case Right(body) =>
                importRecording(ctx, access, body)
            }
        }

      case req @ GET -> Root / "recordings" / id =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                RecordingStore.read(id).flatMap {
                  case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                  case Some(r) => Ok(Json.obj("ok" -> true.asJson, "recording" -> r.asDetail))
                }
            }
        }

      case req @ PATCH -> Root / "recordings" / id =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                req.attemptAs[RecordingPatchReq].value.flatMap {
                  case Left(err) =>
                    errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
                  case Right(patch) =>
                    val title = patch.title.getOrElse("").trim
                    if title.isEmpty then errJson(Status.BadRequest, "BAD_REQUEST", "title is required")
                    else if title.length > RecordingRecord.TitleMaxLength then
                      errJson(
                        Status.BadRequest,
                        "BAD_REQUEST",
                        s"title must be at most ${RecordingRecord.TitleMaxLength} characters"
                      )
                    else
                      RecordingStore.read(id).flatMap {
                        case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                        case Some(rec) =>
                          val next = rec.copy(title = title, updatedAtMs = System.currentTimeMillis())
                          RecordingStore.saveAndBroadcast(next, ctx.wsHub).flatMap { saved =>
                            Ok(Json.obj("ok" -> true.asJson, "recording" -> saved.asDetail))
                          }
                      }
                }
            }
        }

      case req @ DELETE -> Root / "recordings" / id =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            // #5794：幽灵容忍——归属行缺失（孤儿）/行值不可信 ⇒ 本机已认证账号可删；
            // 他人真实账号行仍 404（fail-closed 隔离不变）。记录已缺 ⇒ 清行即删成（幂等），
            // 不再卡「列表可见、删除 404 unknown recording」（作者实拍 rec-37119826）。
            access.canManageResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                RecordingStore.read(id).flatMap {
                  case None =>
                    access.forgetResource("recording", id) *>
                      Ok(Json.obj("ok" -> true.asJson, "id" -> id.asJson))
                  case Some(rec) if !rec.status.isTerminal =>
                    // 硬线（作者 2026-12-19 13:18 裁定）：运行中/排队中一律禁删，不再先 cancel 再硬删。
                    errJson(
                      Status.Conflict,
                      "ALREADY_RUNNING",
                      "recording is still in progress; cancel it first or wait until it finishes"
                    )
                  case Some(rec) =>
                    deleteArtifacts(access, rec) *>
                      RecordingStore.delete(id) *>
                      access.forgetResource("recording", id) *>
                      Ok(Json.obj("ok" -> true.asJson, "id" -> id.asJson))
                }
            }
        }

      case req @ POST -> Root / "recordings" / id / "retry" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            // #5794：幽灵容忍 + 就地补行——重试不再依赖 boot adoption 是否恰好跑过。
            access.ensureManageableResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                req.attemptAs[Json].value.flatMap { bodyOpt =>
                  val engineId = bodyOpt.toOption
                    .flatMap(_.hcursor.downField("engineId").as[String].toOption)
                    .map(_.trim)
                    .filter(_.nonEmpty)
                  RecordingPanel.tasks(ctx.wsHub).flatMap { tasks =>
                    tasks.retry(id, engineId).flatMap {
                      case Left("already running") =>
                        errJson(Status.Conflict, "ALREADY_RUNNING", "transcription is already in progress")
                      case Left("no engine configured") =>
                        errJson(
                          Status.ServiceUnavailable,
                          "ENGINE_NOT_CONFIGURED",
                          "no transcription engine configured"
                        )
                      case Left(other) =>
                        errJson(Status.NotFound, "RECORDING_NOT_FOUND", other)
                      case Right(rec) => Accepted(Json.obj("ok" -> true.asJson, "recording" -> rec.asSummary))
                    }
                  }
                }
            }
        }

      case req @ POST -> Root / "recordings" / id / "cancel" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                RecordingPanel.tasks(ctx.wsHub).flatMap { tasks =>
                  tasks.cancel(id).flatMap {
                    case Left("already done") =>
                      errJson(Status.Conflict, "ALREADY_DONE", "transcription already finished")
                    case Left(other) =>
                      errJson(Status.NotFound, "RECORDING_NOT_FOUND", other)
                    case Right(rec) => Ok(Json.obj("ok" -> true.asJson, "recording" -> rec.asSummary))
                  }
                }
            }
        }

      case req @ PATCH -> Root / "recordings" / id / "speakers" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                req.attemptAs[SpeakersPatchReq].value.flatMap {
                  case Left(err) =>
                    errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
                  case Right(patch) =>
                    RecordingStore.read(id).flatMap {
                      case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                      case Some(rec) =>
                        val cleaned = patch.renames.iterator
                          .map { case (k, v) => (k.trim, v.trim) }
                          .filter { case (k, v) => k.nonEmpty && v.nonEmpty }
                          .toMap
                        val next = rec.copy(
                          speakerNames = rec.speakerNames ++ cleaned,
                          updatedAtMs = System.currentTimeMillis()
                        )
                        RecordingStore.saveAndBroadcast(next, ctx.wsHub).flatMap { saved =>
                          Ok(Json.obj("ok" -> true.asJson, "recording" -> saved.asDetail))
                        }
                    }
                }
            }
        }

      case req @ POST -> Root / "recordings" / id / "speakers" / label / "register-voiceprint" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                req.attemptAs[RegisterVoiceprintReq].value.flatMap {
                  case Left(err) =>
                    errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
                  case Right(body) =>
                    val name = body.name.trim
                    if name.isEmpty then errJson(Status.BadRequest, "BAD_REQUEST", "name is required")
                    else
                      RecordingStore.read(id).flatMap {
                        case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                        case Some(rec) =>
                          rec.speakerProfiles.find(_.speaker == label) match
                            case None =>
                              errJson(
                                Status.Conflict,
                                "VOICEPRINT_UNAVAILABLE",
                                "this engine returned no voiceprint for that speaker; registration unavailable"
                              )
                            case Some(profile) =>
                              RecordingEngineStore.readConfig().flatMap { cfg =>
                                val minS = cfg.voiceprintMinSpeechS
                                val entry = VoiceprintEntry(
                                  id = s"vp-${UUID.randomUUID().toString.take(8)}",
                                  name = name,
                                  embedding = profile.embedding,
                                  embeddingModel = profile.embeddingModel,
                                  speechS = profile.speechS,
                                  sourceRecordingId = Some(rec.id),
                                  sourceRecordingTitle = Some(rec.title),
                                  registeredAtMs = System.currentTimeMillis()
                                )
                                VoiceprintStore.add(entry).flatMap { saved =>
                                  // 改名顺手登记：登记同时把说话人显示名一并更新（示意 v2 画面 4）。
                                  val next = rec.copy(
                                    speakerNames = rec.speakerNames + (label -> name),
                                    autoNamedBy = rec.autoNamedBy + (label -> saved.id),
                                    updatedAtMs = System.currentTimeMillis()
                                  )
                                  RecordingStore.save(next).flatMap { savedRec =>
                                    val warn = profile.speechS match
                                      case Some(s) if s < minS.toDouble =>
                                        Some(
                                          s"这段只有 ${s.toInt} 秒，少于建议的 $minS 秒，认人可能不稳"
                                        )
                                      case _ => None
                                    Ok(
                                      Json.obj(
                                        "ok" -> true.asJson,
                                        "voiceprint" -> saved.asJson,
                                        "recording" -> savedRec.asDetail,
                                        "warning" -> warn.map(Json.fromString).getOrElse(Json.Null)
                                      )
                                    )
                                  }
                                }
                              }
                      }
                }
            }
        }

      case req @ GET -> Root / "recordings" / id / "transcript" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                RecordingStore.read(id).flatMap {
                  case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                  case Some(rec) =>
                    markdownOf(rec).flatMap { md =>
                      req.params.get("format").map(_.toLowerCase) match
                        case Some("json") =>
                          Ok(Json.obj("ok" -> true.asJson, "markdown" -> md.asJson))
                        case _ =>
                          Ok(md)
                    }
                }
            }
        }

      case req @ POST -> Root / "recordings" / id / "export" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                RecordingStore.read(id).flatMap {
                  case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                  case Some(rec) =>
                    exportMarkdown(ctx, access, rec)
                }
            }
        }

      // ── 整理（#5428 小版）：只读已落盘的转写结果，一次文本模型调用；失败不动原记录 ──
      case req @ POST -> Root / "recordings" / id / "summarize" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(access) =>
            access.ownsResource("recording", id).flatMap {
              case false => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
              case true =>
                req.attemptAs[Json].value.map(_.toOption.getOrElse(Json.Null)).flatMap { body =>
                  val prompt = body.hcursor
                    .downField("prompt")
                    .as[String]
                    .toOption
                    .map(_.trim)
                    .filter(_.nonEmpty)
                    .getOrElse(DefaultSummarizePrompt)
                    .take(2000)
                  RecordingStore.read(id).flatMap {
                    case None => errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                    case Some(rec) if rec.status != RecordingStatus.Completed =>
                      errJson(Status.Conflict, "TRANSCRIPT_NOT_READY", "transcription has not completed")
                    case Some(rec) =>
                      markdownOf(rec).flatMap { md =>
                        if md.trim.isEmpty then
                          errJson(Status.Conflict, "TRANSCRIPT_EMPTY", "this recording has no transcript to organize")
                        else if !summarizing.add(id) then
                          errJson(
                            Status.Conflict,
                            "SUMMARIZE_IN_PROGRESS",
                            "a summary is already being generated for this recording"
                          )
                        else
                          RecordingSummarizeLeg
                            .summarize(ctx.sharedResources.providerRegistry, md, prompt)
                            .guarantee(IO(summarizing.remove(id)).void)
                            .flatMap {
                              case Left(reason) =>
                                errJson(Status.BadGateway, "SUMMARIZE_FAILED", reason)
                              case Right(result) =>
                                RecordingStore.read(id).flatMap {
                                  case None =>
                                    errJson(Status.NotFound, "RECORDING_NOT_FOUND", s"unknown recording $id")
                                  case Some(latest) =>
                                    val now = System.currentTimeMillis()
                                    val next = latest.copy(
                                      summaryMarkdown = Some(result.markdown),
                                      summaryStatus = Some("ready"),
                                      summaryAtMs = Some(now),
                                      summaryModel = Some(result.model),
                                      updatedAtMs = now
                                    )
                                    RecordingStore.saveAndBroadcast(next, ctx.wsHub).flatMap { saved =>
                                      Ok(Json.obj("ok" -> true.asJson, "recording" -> saved.asDetail))
                                    }
                                }
                            }
                      }
                  }
                }
            }
        }

      // ── 引擎配置域 ────────────────────────────────────────────────────────
      case req @ GET -> Root / "recording-engines" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            RecordingEngineStore.readConfig().flatMap { cfg =>
              Ok(
                Json.obj(
                  "ok" -> true.asJson,
                  "engines" -> cfg.engines.map(e => e.asJson.deepMerge(roleJson(cfg, e.id))).asJson,
                  "defaultEngineId" -> cfg.defaultEngineId.asJson,
                  "backupEngineId" -> cfg.backupEngineId.asJson,
                  "voiceprintThreshold" -> cfg.voiceprintThreshold.asJson,
                  "voiceprintMinSpeechS" -> cfg.voiceprintMinSpeechS.asJson
                )
              )
            }
        }

      case req @ POST -> Root / "recording-engines" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            req.attemptAs[Json].value.flatMap {
              case Left(err) =>
                errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
              case Right(body) =>
                RecordingEngineStore.parsePatch(body) match
                  case Left(e) => errJson(Status.BadRequest, "INVALID_ENGINE", e)
                  case Right(patch) =>
                    RecordingEngineStore.readConfig().flatMap { cfg =>
                      RecordingEngineStore.createEngine(cfg, patch, System.currentTimeMillis()).flatMap {
                        case Left(e) => errJson(Status.BadRequest, "INVALID_ENGINE", e)
                        case Right((next, eng)) =>
                          RecordingEngineStore.writeConfig(next) *>
                            Ok(Json.obj("ok" -> true.asJson, "engine" -> eng.asJson.deepMerge(roleJson(next, eng.id))))
                      }
                    }
            }
        }

      case req @ PUT -> Root / "recording-engines" / "roles" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            req.attemptAs[RolesReq].value.flatMap {
              case Left(err) => errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
              case Right(roles) =>
                RecordingEngineStore.readConfig().flatMap { cfg =>
                  RecordingEngineStore.setRoles(cfg, roles.defaultEngineId, roles.backupEngineId) match
                    case Left(e) => errJson(Status.Conflict, "ROLE_CONFLICT", e)
                    case Right(next) =>
                      RecordingEngineStore.writeConfig(next) *>
                        Ok(
                          Json.obj(
                            "ok" -> true.asJson,
                            "defaultEngineId" -> next.defaultEngineId.asJson,
                            "backupEngineId" -> next.backupEngineId.asJson
                          )
                        )
                }
            }
        }

      case req @ PUT -> Root / "recording-engines" / id =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            req.attemptAs[Json].value.flatMap {
              case Left(err) => errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
              case Right(body) =>
                RecordingEngineStore.parsePatch(body) match
                  case Left(e) => errJson(Status.BadRequest, "INVALID_ENGINE", e)
                  case Right(patch) =>
                    RecordingEngineStore.readConfig().flatMap { cfg =>
                      RecordingEngineStore.updateEngine(cfg, id, patch, System.currentTimeMillis()).flatMap {
                        case Left("engine not found") =>
                          errJson(Status.NotFound, "ENGINE_NOT_FOUND", s"unknown engine $id")
                        case Left(e) => errJson(Status.BadRequest, "INVALID_ENGINE", e)
                        case Right((next, eng)) =>
                          RecordingEngineStore.writeConfig(next) *>
                            Ok(Json.obj("ok" -> true.asJson, "engine" -> eng.asJson.deepMerge(roleJson(next, eng.id))))
                      }
                    }
            }
        }

      case req @ DELETE -> Root / "recording-engines" / id =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            RecordingEngineStore.readConfig().flatMap { cfg =>
              RecordingEngineStore.deleteEngine(cfg, id) match
                case Left("engine not found") =>
                  errJson(Status.NotFound, "ENGINE_NOT_FOUND", s"unknown engine $id")
                case Left(e) => errJson(Status.BadRequest, "INVALID_ENGINE", e)
                case Right(next) =>
                  RecordingEngineStore.writeConfig(next) *>
                    Ok(Json.obj("ok" -> true.asJson, "id" -> id.asJson))
            }
        }

      case req @ POST -> Root / "recording-engines" / id / "test" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            RecordingEngineStore.readConfig().flatMap { cfg =>
              cfg.engine(id) match
                case None => errJson(Status.NotFound, "ENGINE_NOT_FOUND", s"unknown engine $id")
                case Some(engine) =>
                  RecordingEngineStore.resolveCredential(engine).flatMap { key =>
                    engine.protocol match
                      case RecordingEngineProtocol.Volcano =>
                        // 火山不联网探测（示意 v2 只显示「已配置」）：校验凭据完整性。
                        Ok(
                          Json.obj(
                            "ok" -> true.asJson,
                            "capabilities" -> engine.defaultCapabilities.asJson,
                            "latencyMs" -> 0L.asJson,
                            "detail" -> "已配置（火山引擎不做在线探测，任务失败时按错误码提示）".asJson
                          )
                        )
                      case RecordingEngineProtocol.OpenAICompat =>
                        val probe = new OpenAiRecordingTranscriber(engine.timeoutS)
                        probe
                          .probeHealth(
                            TranscribeRequest(
                              engine = engine,
                              resolvedKey = key,
                              audioFile = None,
                              uploadName = "probe.wav",
                              mimeType = "audio/wav",
                              hotwords = Nil,
                              language = None,
                              sourceUrl = None
                            )
                          )
                          .flatMap {
                            case Left(err) =>
                              val status = err.code match
                                case TranscribeError.AuthFailed => Status.Unauthorized
                                case TranscribeError.EngineUnreachable => Status.BadGateway
                                case _ => Status.BadGateway
                              IO.pure(
                                Response[IO](status = status).withEntity(
                                  Json.obj(
                                    "ok" -> false.asJson,
                                    "code" -> err.code.asJson,
                                    "error" -> err.message.asJson
                                  )
                                )
                              )
                            case Right(result) =>
                              Ok(
                                Json.obj(
                                  "ok" -> true.asJson,
                                  "capabilities" -> result.capabilities.asJson,
                                  "latencyMs" -> result.latencyMs.asJson,
                                  "detail" -> result.detail.asJson,
                                  "maxDurationS" -> result.maxDurationS.asJson,
                                  // 能力读数来源：health = 引擎健康检查给了读数；
                                  // probe = 退化为 0.3 秒短音频实测（界面据此提示）。
                                  "capabilitySource" -> result.capabilitySource.asJson
                                )
                              )
                          }
                  }
            }
        }

      // ── 设置域 ────────────────────────────────────────────────────────────
      case req @ PUT -> Root / "recording-settings" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            req.attemptAs[SettingsReq].value.flatMap {
              case Left(err) => errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
              case Right(s) =>
                val thresholdOk = s.voiceprintThreshold.forall(t => t >= 0.0 && t <= 1.0)
                val minOk = s.voiceprintMinSpeechS.forall(v => v >= 0 && v <= 3600)
                if !thresholdOk then
                  errJson(Status.BadRequest, "BAD_REQUEST", "voiceprintThreshold must be within [0,1]")
                else if !minOk then
                  errJson(Status.BadRequest, "BAD_REQUEST", "voiceprintMinSpeechS must be within [0,3600]")
                else
                  RecordingEngineStore.readConfig().flatMap { cfg =>
                    val next = cfg.copy(
                      voiceprintThreshold = s.voiceprintThreshold.getOrElse(cfg.voiceprintThreshold),
                      voiceprintMinSpeechS = s.voiceprintMinSpeechS.getOrElse(cfg.voiceprintMinSpeechS)
                    )
                    RecordingEngineStore.writeConfig(next) *>
                      Ok(settingsJson(next))
                  }
            }
        }

      // ── 声纹库域 ──────────────────────────────────────────────────────────
      case req @ GET -> Root / "voiceprints" =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            for
              entries <- VoiceprintStore.list()
              cfg <- RecordingEngineStore.readConfig()
              resp <- Ok(
                Json.obj(
                  "ok" -> true.asJson,
                  "voiceprints" -> entries.map(_.asJson).asJson,
                  "threshold" -> cfg.voiceprintThreshold.asJson,
                  "minSpeechS" -> cfg.voiceprintMinSpeechS.asJson
                )
              )
            yield resp
        }

      case req @ PATCH -> Root / "voiceprints" / vid =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            req.attemptAs[RenameReq].value.flatMap {
              case Left(err) => errJson(Status.BadRequest, "BAD_REQUEST", s"invalid payload: ${err.message}")
              case Right(r) =>
                val name = r.name.trim
                if name.isEmpty then errJson(Status.BadRequest, "BAD_REQUEST", "name is required")
                else
                  VoiceprintStore.rename(vid, name).flatMap {
                    case None => errJson(Status.NotFound, "VOICEPRINT_NOT_FOUND", s"unknown voiceprint $vid")
                    case Some(e) => Ok(Json.obj("ok" -> true.asJson, "voiceprint" -> e.asJson))
                  }
            }
        }

      case req @ DELETE -> Root / "voiceprints" / vid =>
        authenticate(ctx, req).flatMap {
          case Left(resp) => IO.pure(resp)
          case Right(_) =>
            VoiceprintStore.remove(vid).flatMap {
              case false => errJson(Status.NotFound, "VOICEPRINT_NOT_FOUND", s"unknown voiceprint $vid")
              case true => Ok(Json.obj("ok" -> true.asJson, "id" -> vid.asJson))
            }
        }
    }

  // ── 域内助手 ──────────────────────────────────────────────────────────────

  private def roleJson(cfg: RecordingEngineConfig, id: String): Json =
    val role = cfg.roleOf(id) match
      case RecordingEngineRole.Default => "default"
      case RecordingEngineRole.Backup => "backup"
      case RecordingEngineRole.None => "none"
    Json.obj("role" -> role.asJson)

  private def settingsJson(cfg: RecordingEngineConfig): Json =
    Json.obj(
      "ok" -> true.asJson,
      "voiceprintThreshold" -> cfg.voiceprintThreshold.asJson,
      "voiceprintMinSpeechS" -> cfg.voiceprintMinSpeechS.asJson
    )

  /** 导入：校验 → 建记录 → 入队（HTTP 202）。 */
  private def importRecording(ctx: RestApiCtx, access: OwnerAccess, body: ImportReq): IO[Response[IO]] =
    val pathOpt = body.path.map(_.trim).filter(_.nonEmpty)
    val urlOpt = body.sourceUrl.map(_.trim).filter(_.nonEmpty)
    RecordingEngineStore.readConfig().flatMap { cfg =>
      val engineOpt = body.engineId.map(_.trim).filter(_.nonEmpty).flatMap(cfg.engine).orElse(cfg.defaultEngine)
      engineOpt match
        case None =>
          errJson(Status.ServiceUnavailable, "ENGINE_NOT_CONFIGURED", "configure a transcription engine first")
        case Some(engine) =>
          engine.protocol match
            case RecordingEngineProtocol.Volcano if urlOpt.isEmpty =>
              errJson(
                Status.BadRequest,
                "PUBLIC_URL_REQUIRED",
                "the volcano engine accepts only a publicly reachable audio URL; host the recording first"
              )
            case RecordingEngineProtocol.OpenAICompat if pathOpt.isEmpty =>
              errJson(
                Status.BadRequest,
                "AUDIO_FILE_REQUIRED",
                "this engine transcribes a local upload; upload the audio first (POST /api/uploads/single?sessionId=recordings)"
              )
            case _ if pathOpt.isEmpty && urlOpt.isEmpty =>
              errJson(Status.BadRequest, "AUDIO_FILE_REQUIRED", "either path (uploaded audio) or sourceUrl is required")
            case _ =>
              // 本地音频：校验存在 + 归属（resourceId = "recordings/<file>"）。
              val audioCheck: IO[Either[Response[IO], (String, Option[Long])]] = pathOpt match
                case None => IO.pure(Right(("", None)))
                case Some(file) =>
                  val safe = file.replaceAll("\\\\", "/").takeWhile(_ != '/')
                  val target = audioRoot.resolve(safe).normalize()
                  val inside = target.startsWith(audioRoot.normalize()) && !safe.contains("..")
                  if !inside then errJson(Status.BadRequest, "UPLOAD_NOT_FOUND", "invalid audio path").map(Left(_))
                  else
                    access.ownsResource("attachment", s"$AudioScope/$safe").flatMap {
                      case false =>
                        errJson(Status.NotFound, "UPLOAD_NOT_FOUND", s"audio not found in uploads: $safe").map(Left(_))
                      case true =>
                        IO.blocking(Files.exists(target)).flatMap {
                          case false =>
                            errJson(Status.NotFound, "UPLOAD_NOT_FOUND", s"audio file missing: $safe").map(Left(_))
                          case true =>
                            val size = IO.blocking(Files.size(target)).handleError(_ => 0L)
                            size.map(s => Right((safe, Some(s))))
                        }
                    }
              audioCheck.flatMap {
                case Left(resp) => IO.pure(resp)
                case Right((file, sizeBytes)) =>
                  // 格式白名单前置校验（火山直链腿跳过——远端文件格式由火山裁决）。
                  val formatCheck: IO[Option[Response[IO]]] =
                    if file.isEmpty then IO.pure(None)
                    else
                      AudioTranscode.classify(file) match
                        case Left(err) =>
                          errJson(Status.BadRequest, err.code, err.message).map(Some(_))
                        case Right(_) => IO.pure(None)
                  formatCheck.flatMap {
                    case Some(resp) => IO.pure(resp)
                    case None =>
                      val stem =
                        val dot = file.lastIndexOf('.')
                        if dot > 0 then file.substring(0, dot) else file
                      def prettify(t: String): String =
                        val underscore = t.indexOf('_')
                        if underscore > 0 && t.take(underscore).forall(_.isDigit) then t.substring(underscore + 1)
                        else t
                      val title = body.title
                        .map(_.trim)
                        .filter(_.nonEmpty)
                        .getOrElse(if stem.isEmpty then "导入录音" else prettify(stem))
                      enqueueRecorded(
                        ctx = ctx,
                        access = access,
                        title = title,
                        audioPath = if file.isEmpty then None else Some(s"$AudioScope/$file"),
                        sourceUrl = urlOpt,
                        mimeType = None,
                        sizeBytes = sizeBytes,
                        durationS = None,
                        hotwords = body.hotwords.getOrElse(Nil),
                        projectId = body.projectId.map(_.trim).filter(_.nonEmpty),
                        engineId = body.engineId.map(_.trim).filter(_.nonEmpty)
                      ).flatMap {
                        case Left(resp) => IO.pure(resp)
                        case Right(saved) =>
                          Accepted(Json.obj("ok" -> true.asJson, "recording" -> saved.asSummary))
                      }
                  }
              }
    }

  // ── 直录草稿助手 ──────────────────────────────────────────────────────────

  private def parseSeq(raw: String): Option[Int] =
    raw.toIntOption.filter(_ >= 0)

  private def captureNotFound(id: String): IO[Response[IO]] =
    errJson(Status.NotFound, "CAPTURE_NOT_FOUND", s"unknown capture $id")

  private def captureFailureResponse(f: CaptureFailure): IO[Response[IO]] =
    val status = f.kind match
      case CaptureFailureKind.BadRequest => Status.BadRequest
      case CaptureFailureKind.NotFound => Status.NotFound
      case CaptureFailureKind.Conflict => Status.Conflict
      case CaptureFailureKind.TooLarge => Status.PayloadTooLarge
      case CaptureFailureKind.Internal => Status.InternalServerError
    errJson(status, f.code, f.message)

  /** 建记录 + 入队（导入腿与直录 finalize 腿共用，避免两套归属/热词/入队复制）。 */
  private def enqueueRecorded(
    ctx: RestApiCtx,
    access: OwnerAccess,
    title: String,
    audioPath: Option[String],
    sourceUrl: Option[String],
    mimeType: Option[String],
    sizeBytes: Option[Long],
    durationS: Option[Double],
    hotwords: List[String],
    projectId: Option[String],
    engineId: Option[String]
  ): IO[Either[Response[IO], RecordingRecord]] =
    collectHotwords(hotwords, projectId).flatMap { merged =>
      val base = RecordingRecord.fresh(
        title = title,
        audioPath = audioPath,
        sourceUrl = sourceUrl,
        mimeType = mimeType,
        sizeBytes = sizeBytes,
        hotwords = merged,
        projectId = projectId,
        nowMs = System.currentTimeMillis()
      )
      val rec = base.copy(durationS = durationS)
      access.createResource("recording", rec.id).flatMap {
        case false =>
          errJson(Status.Forbidden, "AUTH_REQUIRED", "unknown owner; cannot register recording").map(Left(_))
        case true =>
          RecordingPanel.tasks(ctx.wsHub).flatMap(_.enqueue(rec, engineId)).map(saved => Right(saved))
      }
    }

  /**
   * finalize 第二步：把临时 WAV 提交进 uploads/recordings（AttachmentCommitService：
   * 归属 + 原子发布，不覆盖既有目标）→ 建记录入队 → 删草稿目录。
   */
  private def publishCapture(
    ctx: RestApiCtx,
    access: OwnerAccess,
    captureId: String,
    prepared: PreparedCaptureWav,
    overrides: CaptureOverrides
  ): IO[Response[IO]] =
    val meta = prepared.meta
    val title = overrides.title.orElse(meta.title).getOrElse("直录录音")
    val projectId = overrides.projectId.orElse(meta.projectId)
    val hotwords = overrides.hotwords.getOrElse(meta.hotwords)
    val engineId = overrides.engineId.orElse(meta.engineId)
    val cleanupTemp = IO.blocking(Files.deleteIfExists(prepared.tempPath)).void.handleError(_ => ())
    RecordingEngineStore.readConfig().flatMap { cfg =>
      val engineOpt = engineId.map(_.trim).filter(_.nonEmpty).flatMap(cfg.engine).orElse(cfg.defaultEngine)
      engineOpt match
        case None =>
          cleanupTemp *>
            errJson(Status.ServiceUnavailable, "ENGINE_NOT_CONFIGURED", "configure a transcription engine first")
        case Some(engine) if engine.protocol == RecordingEngineProtocol.Volcano =>
          cleanupTemp *>
            errJson(
              Status.BadRequest,
              "PUBLIC_URL_REQUIRED",
              "the volcano engine accepts only a publicly reachable audio URL; direct recordings need a local engine"
            )
        case Some(_) =>
          val resourceId = s"$AudioScope/${prepared.fileName}"
          ResourceKey.from(prepared.fileName) match
            case Left(_) =>
              cleanupTemp *> errJson(Status.BadRequest, "INVALID_CAPTURE_ID", "cannot derive a safe audio file name")
            case Right(key) =>
              Resource
                .use(IO.blocking(new BufferedInputStream(Files.newInputStream(prepared.tempPath)))) { in =>
                  AttachmentCommitService.at(audioRoot).commit(access, key, resourceId, in)
                }
                .attempt
                .flatMap {
                  case Left(err) =>
                    cleanupTemp *>
                      errJson(
                        Status.InternalServerError,
                        "CAPTURE_PUBLISH_FAILED",
                        s"failed to publish recording audio: ${err.getMessage}"
                      )
                  case Right(_) =>
                    enqueueRecorded(
                      ctx = ctx,
                      access = access,
                      title = title,
                      audioPath = Some(resourceId),
                      sourceUrl = None,
                      mimeType = Some("audio/wav"),
                      sizeBytes = Some(prepared.sizeBytes),
                      durationS = Some(prepared.durationS),
                      hotwords = hotwords,
                      projectId = projectId,
                      engineId = engineId
                    ).flatMap {
                      case Left(resp) =>
                        IO.blocking(Files.deleteIfExists(audioRoot.resolve(prepared.fileName)))
                          .void
                          .handleError(_ => ()) *> cleanupTemp *> IO.pure(resp)
                      case Right(saved) =>
                        RecordingCaptureStore.remove(captureId).void.handleError(_ => ()) *>
                          Accepted(
                            Json.obj(
                              "ok" -> true.asJson,
                              "recordingId" -> saved.id.asJson,
                              "recording" -> saved.asSummary
                            )
                          )
                    }
                }
    }

  /** 删除记录的磁盘伴生物：音频与已导出的 md（用户显式删除 ⇒ 删干净；保留策略待裁定）。 */
  private def deleteArtifacts(access: OwnerAccess, rec: RecordingRecord): IO[Unit] =
    val audioDelete = rec.audioPath match
      case None => IO.unit
      case Some(scopePath) =>
        val target = PathUtil.dataRoot.toNIO.resolve("uploads").resolve(scopePath)
        IO.blocking(Files.deleteIfExists(target)).void.handleError(_ => ())
    val mdDelete =
      IO.blocking(Files.deleteIfExists(audioRoot.resolve(s"${rec.id}.md"))).void.handleError(_ => ())
    val summaryDelete =
      IO.blocking(Files.deleteIfExists(audioRoot.resolve(s"${rec.id}.summary.md"))).void.handleError(_ => ())
    audioDelete *> mdDelete *> summaryDelete

  /** 文稿 Markdown（改名 + 自动认人名字已应用）。 */
  private def markdownOf(rec: RecordingRecord): IO[String] =
    VoiceprintStore.list().map { entries =>
      val byId = entries.map(e => e.id -> e.name).toMap
      TranscriptMarkdown.generate(rec, id => byId.get(id), rec.engineName)
    }

  /** 导出：生成 md + 提交为 uploads 文件 + forward 载荷（契约 §6）。 */
  private def exportMarkdown(ctx: RestApiCtx, access: OwnerAccess, rec: RecordingRecord): IO[Response[IO]] =
    markdownOf(rec).flatMap { md =>
      val keyName = s"${rec.id}.md"
      def publish(name: String, fallbackKey: String, content: String): IO[Either[Throwable, java.nio.file.Path]] =
        val fileTarget = audioRoot.resolve(name)
        IO.blocking(Files.createDirectories(audioRoot)) *>
          IO.blocking(Files.deleteIfExists(fileTarget)).attempt *>
          // 已存在的同名导出件删除后重提交（AttachmentCommitService 拒绝覆盖既有目标）。
          Resource
            .use(IO.blocking(new ByteArrayInputStream(content.getBytes("UTF-8")))) { in =>
              AttachmentCommitService
                .at(audioRoot)
                .commit(
                  access,
                  ResourceKey.from(name).fold(_ => ResourceKey.from(fallbackKey).toOption.get, identity),
                  s"$AudioScope/$name",
                  in
                )
            }
            .attempt
      val commit: IO[Either[Throwable, java.nio.file.Path]] = publish(keyName, s"f_${rec.id}", md)
      commit.flatMap {
        case Left(err) =>
          errJson(Status.InternalServerError, "EXPORT_IO_ERROR", s"failed to publish markdown: ${err.getMessage}")
        case Right(_) =>
          val summaryName = s"${rec.id}.summary.md"
          val summaryMd = rec.summaryMarkdown.map(_.trim).filter(_.nonEmpty)
          val summaryCommit: IO[Either[Throwable, Option[String]]] = summaryMd match
            case None => IO.pure(Right(None))
            case Some(content) =>
              publish(summaryName, s"f_${rec.id}_summary", content)
                .map(_.map(_ => Some(s"$AudioScope/$summaryName")))
          summaryCommit.flatMap {
            case Left(err) =>
              errJson(
                Status.InternalServerError,
                "EXPORT_IO_ERROR",
                s"failed to publish summary markdown: ${err.getMessage}"
              )
            case Right(summaryPathOpt) =>
              val terms: IO[List[Json]] = rec.projectId match
                case None => IO.pure(Nil)
                case Some(proj) =>
                  TermDb.current
                    .terms(project = Some(proj), limit = 100)
                    .map(res =>
                      res.terms.map(t => Json.obj("name" -> t.name.asJson, "summary" -> t.definition.take(160).asJson))
                    )
                    .handleError(_ => Nil)
              terms.flatMap { termJson =>
                val durationLabel = rec.durationS.map(d => s"${math.round(d / 60.0)} 分钟").getOrElse("")
                Ok(
                  Json.obj(
                    "ok" -> true.asJson,
                    "markdownPath" -> s"$AudioScope/$keyName".asJson,
                    "markdown" -> md.asJson,
                    "summaryMarkdownPath" -> summaryPathOpt.map(Json.fromString).getOrElse(Json.Null),
                    "summaryMarkdown" -> summaryMd.map(Json.fromString).getOrElse(Json.Null),
                    "suggestedPrompt" -> DefaultSummarizePrompt.asJson,
                    "promptConfigurable" -> true.asJson,
                    "terms" -> termJson.asJson,
                    "fileCard" -> Json.obj(
                      "name" -> s"${rec.title}.md".asJson,
                      "durationLabel" -> durationLabel.asJson,
                      "speakers" -> rec.speakerLabels.size.asJson
                    )
                  )
                )
              }
          }
      }
    }

  /** Resource.use 形状（本文件局部；避免拖全量 cats Resource 语义进来）。 */
  private object Resource:

    def use[A <: AutoCloseable, B](acquire: IO[A])(f: A => IO[B]): IO[B] =
      acquire.flatMap { a =>
        f(a).guarantee(IO.blocking(a.close()).void.handleError(_ => ()))
      }
