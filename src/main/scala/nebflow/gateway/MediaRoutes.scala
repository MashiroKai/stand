package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Json, parser}
import nebflow.core.media.{MediaArchiveScanner, MediaByteCache, MediaIndexEngine, MediaIndexStore, MediaIngest}
import nebflow.shared.PathUtil
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*
import org.typelevel.ci.CIString

import java.nio.file.{Files, Path, Paths, StandardCopyOption}

/**
 * 媒体查看器统一索引 REST 面（#5276 / 方案 v3 §2.3）：
 *   - `GET /api/media?scope=…&id=…&before=…&limit=100`
 *       → `{items:[{itemId, ts, media_kind, origin, name, available, msg_key, ord,
 *       role[, path]}], hasMore, nextCursor, status}`；`path` 仅在媒体本地确有独立
 *       文件时出现（本地绝对路径，收藏真腿；收藏真腿接线 2026-12-20）。
 *   - `GET /api/media/{itemId}?w=<px>` → 字节流（ETag=sha256、Cache-Control: private、
 *       视频支持 Range；归档字节按区间 seek + base64 解码 + 内存 LRU 64MiB；
 *       好友/群聊未镜像未过期附件按需上游取回后落 social-media 并登记 media_locations）。
 *
 * 只认 itemId / scope+id，永不接受客户端路径参数；未知 itemId 404、已知但字节不可得 410。
 */
private[gateway] object MediaRoutes:

  private val logger = nebflow.shared.NebflowLogger.forName("stand.media")

  private final case class ByteOutcome(
    bytes: Option[Array[Byte]],
    mime: String,
    terminal: Boolean = false,
    upstreamStatus: Int = 0,
    error: String = ""
  )

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {
      // 列表分页（只读 memory.db 媒体表；打开时对未建会话懒索引一次）
      case req @ GET -> Root / "media" =>
        withAuth(req) {
          val params = req.params
          val scope = params.getOrElse("scope", "").trim
          val id = params.getOrElse("id", "").trim
          val limitRaw = params.get("limit").flatMap(_.toIntOption).getOrElse(100)
          val limit = math.max(1, math.min(limitRaw, 500))
          val beforeRaw = params.get("before").map(_.trim).filter(_.nonEmpty)
          val before = beforeRaw.flatMap(MediaIndexStore.decodeCursor)
          if !MediaIndexStore.Scopes.contains(scope) then
            BadRequest(
              Json.obj(
                "error" -> "invalid_scope".asJson,
                "reason" -> "scope must be bot|temp|ask|friend|group|device".asJson
              )
            )
          else if id.isEmpty then BadRequest(Json.obj("error" -> "missing_id".asJson))
          else if beforeRaw.isDefined && before.isEmpty then BadRequest(Json.obj("error" -> "invalid_cursor".asJson))
          else
            val dataRoot = PathUtil.dataRoot
            val sessionKey =
              if scope == "friend" || scope == "group" || scope == "device" then "social:" + id else id
            val lazyIndex: IO[Unit] = IO
              .blocking {
                scope match
                  case "bot" | "temp" => MediaIndexEngine.indexSession(dataRoot, id).sessions
                  case "friend" | "group" | "device" => MediaIndexEngine.indexSocialConversation(dataRoot, id)
                  case _ => 0
              }
              .attempt
              .void
            lazyIndex *> IO
              .blocking {
                MediaIndexStore.withRead(dataRoot) { conn =>
                  val page = MediaIndexStore.listPage(conn, sessionKey, scope, before, limit)
                  // 收藏真腿接线（2026-12-20）：同一读连接内按行解析本地文件腿，
                  // 行内媒体在本地确有文件时补 path（本地绝对路径；无则不给字段）。
                  val legs =
                    page.items.map(it => localMediaPath(dataRoot, MediaIndexStore.locationsFor(conn, it.sha256)))
                  (page, legs)
                }
              }
              .flatMap {
                case None =>
                  Ok(
                    Json.obj(
                      "items" -> Json.arr(),
                      "hasMore" -> false.asJson,
                      "nextCursor" -> "".asJson,
                      "status" -> "ready".asJson
                    )
                  )
                case Some((page, legs)) =>
                  val items = page.items.zip(legs).map { (it, leg) =>
                    val base = Seq[(String, Json)](
                      "itemId" -> it.itemId.asJson,
                      "ts" -> it.ts.asJson,
                      "media_kind" -> it.mediaKind.asJson,
                      "origin" -> it.origin.asJson,
                      "name" -> it.name.asJson,
                      "available" -> (it.state == "ready").asJson,
                      "msg_key" -> it.msgKey.asJson,
                      "msgKey" -> it.msgKey.asJson,
                      "ord" -> it.ord.asJson,
                      "role" -> it.role.asJson,
                      // 上滑循环修复批 2026-12-20：字节身份键（同图跨来源换键行
                      // —— 如社交 psha→真实 sha —— 客户端分页层据前去重跳过）。
                      "sha256" -> it.sha256.asJson
                    )
                    Json.obj((leg.fold(base)(rel => base :+ "path" -> rel.asJson))*)
                  }
                  Ok(
                    Json.obj(
                      "items" -> Json.arr(items*),
                      "hasMore" -> page.hasMore.asJson,
                      "nextCursor" -> page.nextCursor.asJson,
                      "status" -> "ready".asJson
                    )
                  )
              }
        }

      // 字节流（只认 itemId）
      case req @ GET -> Root / "media" / itemId =>
        withAuth(req) {
          val dataRoot = PathUtil.dataRoot
          if itemId == null || itemId.trim.isEmpty then NotFound(Json.obj("error" -> "unknown_item".asJson))
          else
            IO.blocking {
              MediaIndexStore.withRead(dataRoot) { conn => MediaIndexStore.getItem(conn, itemId) }.flatten
            }.flatMap {
              case None => NotFound(Json.obj("error" -> "unknown_item".asJson))
              case Some(item) if item.state != "ready" =>
                Gone(Json.obj("error" -> "media_missing".asJson, "reason" -> item.missingReason.asJson))
              case Some(item) if item.sha256.isEmpty =>
                Gone(Json.obj("error" -> "media_missing".asJson, "reason" -> "no_content".asJson))
              case Some(item) =>
                serveItem(ctx, req, dataRoot, item)
            }
        }
    }

  private def resolveFile(dataRoot: os.Path, ref: String): Option[Path] =
    val r = Option(ref).getOrElse("").trim
    if r.isEmpty then None
    else
      val cleaned = r.replace('\\', '/')
      val candidates =
        if cleaned.startsWith("file:///") then List(Paths.get(cleaned.stripPrefix("file:///")))
        else
          val direct =
            try Some(Paths.get(r))
            catch case _: Throwable => None
          val fromRoot = dataRoot.toNIO.resolve(cleaned.stripPrefix("/"))
          List(fromRoot) ++ direct.toList
      candidates.find(p => Files.isRegularFile(p))

  private def parseJsonObj(raw: String): Option[io.circe.Json] = parser.parse(raw).toOption

  /**
   * 列表行本地文件腿（收藏真腿接线 2026-12-20）：媒体在本地确有独立文件时给出
   * 该文件的本地绝对路径（= 全客户端收藏身份既有口径：popFavoriteStar / canvas
   * 收藏都存绝对路径，favKeyOf 只认 absPath 形），文件不存在/非独立文件存储 ⇒ None
   * （响应不给该字段，前端保持置灰 + 原因）。只认 upload 与已镜像落盘的
   * social_mirror；archive（字节在归档内）与 external 不构成独立本地文件，永不给
   * path。path 只指向媒体文件本身，不含凭据或任何媒体文件之外的机器信息。
   */
  private[gateway] def localMediaPath(
    dataRoot: os.Path,
    locations: List[MediaIndexStore.LocationRow]
  ): Option[String] =
    locations.view
      .map {
        case loc if loc.storage == "upload" => localFileLeg(dataRoot, Option(loc.ref).getOrElse(""))
        case loc if loc.storage == "social_mirror" =>
          parseJsonObj(loc.ref)
            .flatMap(_.hcursor.downField("path").as[String].toOption)
            .flatMap(localFileLeg(dataRoot, _))
        case _ => None
      }
      .find(_.isDefined)
      .flatten

  private def localFileLeg(dataRoot: os.Path, raw: String): Option[String] =
    val rel = Option(raw).getOrElse("").trim.replace('\\', '/').stripPrefix("/")
    if rel.isEmpty then None
    else
      val p = dataRoot.toNIO.resolve(rel)
      if Files.isRegularFile(p) then Some(p.toAbsolutePath.normalize().toString) else None

  private def socialMirrorTarget(dataRoot: os.Path, convId: String, attId: String, name: String): os.Path =
    val mediaRoot = dataRoot / "social-media"
    mediaRoot / MediaIngest.sanitizeSid(convId) /
      s"${MediaIngest.sanitizeSid(attId)}-${name.split("[/\\\\]").lastOption.getOrElse(name)}"

  private def loadFromLocation(
    ctx: RestApiCtx,
    dataRoot: os.Path,
    item: MediaIndexStore.ItemRow,
    loc: MediaIndexStore.LocationRow
  ): IO[ByteOutcome] =
    loc.storage match
      case "upload" =>
        IO.blocking {
          resolveFile(dataRoot, loc.ref) match
            case Some(p) =>
              val mime = MediaIngest.mimeOfExt(MediaIngest.extOf(p.getFileName.toString))
              ByteOutcome(Some(Files.readAllBytes(p)), mime)
            case None => ByteOutcome(None, "", terminal = true, error = "upload_file_missing")
        }
      case "archive" =>
        IO.blocking {
          parseJsonObj(loc.ref) match
            case Some(j) =>
              val c = j.hcursor
              val fileRel = c.downField("file").as[String].getOrElse("")
              val off = c.downField("byteOffset").as[Long].getOrElse(0L)
              val len = c.downField("byteLength").as[Long].getOrElse(0L)
              val mediaType = c.downField("mediaType").as[String].getOrElse("image/png")
              resolveFile(dataRoot, fileRel) match
                case Some(p) =>
                  MediaArchiveScanner.decodeRangeToBytes(p, off, len) match
                    case Some(bytes) => ByteOutcome(Some(bytes), mediaType)
                    case None => ByteOutcome(None, mediaType, terminal = true, error = "archive_decode_failed")
                case None => ByteOutcome(None, mediaType, terminal = true, error = "archive_file_missing")
            case None => ByteOutcome(None, "", terminal = true, error = "bad_archive_ref")
        }
      case "social_mirror" =>
        parseJsonObj(loc.ref) match
          case Some(j) =>
            val c = j.hcursor
            val convId = c.downField("conversationId").as[String].getOrElse("")
            val attId = c.downField("attachmentId").as[String].getOrElse("")
            val name = c.downField("name").as[String].getOrElse("attachment")
            val storedPath = c.downField("path").as[String].getOrElse("")
            val target = socialMirrorTarget(dataRoot, convId, attId, name)
            val existing: Option[Path] =
              resolveFile(dataRoot, storedPath).orElse(if os.isFile(target) then Some(target.toNIO) else None)
            existing match
              case Some(p) =>
                IO.blocking {
                  val mime = MediaIngest.mimeOfExt(MediaIngest.extOf(p.getFileName.toString))
                  ByteOutcome(Some(Files.readAllBytes(p)), mime)
                }
              case None if attId.isEmpty || convId.isEmpty =>
                IO.pure(ByteOutcome(None, "", terminal = true, error = "mirror_ref_incomplete"))
              case None =>
                fetchSocialAttachment(ctx, dataRoot, item, convId, attId, name, target)
          case None => IO.pure(ByteOutcome(None, "", terminal = true, error = "bad_social_ref"))
      case _ =>
        IO.pure(ByteOutcome(None, "", terminal = true, error = "external_not_servable"))

  private def fetchSocialAttachment(
    ctx: RestApiCtx,
    dataRoot: os.Path,
    item: MediaIndexStore.ItemRow,
    convId: String,
    attId: String,
    name: String,
    target: os.Path
  ): IO[ByteOutcome] =
    ctx.sharedResources.friendService match
      case None =>
        IO.pure(ByteOutcome(None, "", terminal = false, upstreamStatus = 503, error = "neblink_not_enabled"))
      case Some(fs) =>
        fs.downloadAttachment(attId)
          .flatMap {
            case Left(err) =>
              val status = parseHttpStatus(err)
              if status == 410 || status == 404 then
                IO.blocking {
                  MediaIndexStore.withWriteTx(dataRoot) { conn =>
                    MediaIndexStore.markItemMissing(conn, item.itemId, if status == 410 then "expired" else "not_found")
                  }
                }.as(ByteOutcome(None, "", terminal = true, error = "attachment_expired"))
              else
                IO.pure(
                  ByteOutcome(
                    None,
                    "",
                    terminal = false,
                    upstreamStatus = 502,
                    error = s"upstream_error: ${err.take(200)}"
                  )
                )
            case Right(fetch) =>
              fetch.status match
                case 200 =>
                  val actualSha = MediaIndexStore.sha256Hex(fetch.bytes)
                  val expectedOk =
                    if item.sha256.startsWith("psha:") || item.sha256.startsWith("exp:") then true
                    else item.sha256.isEmpty || item.sha256.equalsIgnoreCase(actualSha)
                  if !expectedOk then
                    IO.pure(ByteOutcome(None, "", terminal = false, upstreamStatus = 502, error = "sha256_mismatch"))
                  else
                    IO.blocking {
                      os.makeDir.all(target / os.up)
                      val tmp = target / os.up / s".${target.last}.tmp"
                      Files.write(tmp.toNIO, fetch.bytes)
                      try Files.move(tmp.toNIO, target.toNIO, StandardCopyOption.REPLACE_EXISTING)
                      catch
                        case _: Throwable =>
                          os.write.over(target, fetch.bytes)
                          try os.remove(tmp)
                          catch case _: Throwable => ()
                      val rel =
                        val root = dataRoot.toNIO.toAbsolutePath.normalize()
                        val abs = target.toNIO.toAbsolutePath.normalize()
                        if abs.startsWith(root) then root.relativize(abs).toString.replace('\\', '/')
                        else abs.toString.replace('\\', '/')
                      val refJson = Json
                        .obj(
                          "conversationId" -> convId.asJson,
                          "attachmentId" -> attId.asJson,
                          "name" -> name.asJson,
                          "path" -> rel.asJson
                        )
                        .noSpaces
                      MediaIndexStore.withWriteTx(dataRoot) { conn =>
                        // 登记 social_mirror 位置（补记裁定 ②：取回后落 social-media 并登记 media_locations）
                        MediaIndexStore.upsertLocation(conn, item.sha256, "social_mirror", refJson, item.sessionKey)
                        MediaIndexStore.upsertAsset(
                          conn,
                          item.sha256,
                          item.mediaKind,
                          MediaIngest.mimeOfExt(MediaIngest.extOf(name)),
                          fetch.bytes.length.toLong,
                          "ready",
                          ""
                        )
                        MediaIndexStore.execUpdate(
                          conn,
                          "UPDATE media_items SET state='ready', missing_reason=NULL WHERE item_id=?",
                          Seq(item.itemId)
                        )
                      }
                      val mime = MediaIngest.mimeOfExt(MediaIngest.extOf(name))
                      ByteOutcome(Some(fetch.bytes), mime)
                    }
                case 410 =>
                  IO.blocking {
                    MediaIndexStore.withWriteTx(dataRoot) { conn =>
                      MediaIndexStore.markItemMissing(conn, item.itemId, "expired")
                    }
                  }.as(ByteOutcome(None, "", terminal = true, error = "attachment_expired"))
                case 404 =>
                  IO.blocking {
                    MediaIndexStore.withWriteTx(dataRoot) { conn =>
                      MediaIndexStore.markItemMissing(conn, item.itemId, "not_found")
                    }
                  }.as(ByteOutcome(None, "", terminal = true, error = "attachment_not_found"))
                case 403 =>
                  IO.pure(ByteOutcome(None, "", terminal = false, upstreamStatus = 502, error = "not_friends"))
                case other =>
                  IO.pure(
                    ByteOutcome(
                      None,
                      "",
                      terminal = false,
                      upstreamStatus = 502,
                      error = s"attachment_download_http_$other"
                    )
                  )
          }
          .handleErrorWith { e =>
            IO.pure(
              ByteOutcome(
                None,
                "",
                terminal = false,
                upstreamStatus = 503,
                error = Option(e.getMessage).getOrElse("upstream_unavailable")
              )
            )
          }

  private def parseHttpStatus(err: String): Int =
    val s = Option(err).getOrElse("")
    if s.startsWith("HTTP ") then s.drop(5).takeWhile(_.isDigit).toIntOption.getOrElse(0)
    else if s.contains("410") then 410
    else if s.contains("404") then 404
    else 0

  private def scaleImage(bytes: Array[Byte], w: Int, mime: String): Option[Array[Byte]] =
    if w <= 0 || mime.contains("svg") || !mime.startsWith("image/") then None
    else
      try
        val img = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(bytes))
        if img == null || img.getWidth <= 0 then None
        else
          val targetW = w
          val targetH = math.max(1, (img.getHeight.toDouble * targetW / img.getWidth).round.toInt)
          val out = new java.awt.image.BufferedImage(targetW, targetH, java.awt.image.BufferedImage.TYPE_INT_RGB)
          val g = out.createGraphics()
          try g.drawImage(img, 0, 0, targetW, targetH, null)
          finally g.dispose()
          val baos = new java.io.ByteArrayOutputStream()
          javax.imageio.ImageIO.write(out, "png", baos)
          Some(baos.toByteArray)
      catch case _: Throwable => None

  private def respondBytes(req: Request[IO], bytes: Array[Byte], etag: String, mime: String): IO[Response[IO]] =
    val headers = Headers(
      Header.Raw(CIString("Content-Type"), mime),
      Header.Raw(CIString("Cache-Control"), "private, max-age=300"),
      Header.Raw(CIString("ETag"), s""""$etag""""),
      Header.Raw(CIString("Accept-Ranges"), "bytes")
    )
    if NfFileRoutes.etagMatches(req, s""""$etag"""") then IO.pure(Response[IO](Status.NotModified).withHeaders(headers))
    else
      NfFileRoutes.requestedRange(req) match
        case None =>
          IO.pure(Response[IO](Status.Ok).withHeaders(headers).withEntity(bytes)(EntityEncoder.byteArrayEncoder[IO]))
        case Some(_) =>
          NfFileRoutes.parseByteRange(NfFileRoutes.requestedRange(req).getOrElse(""), bytes.length.toLong) match
            case Some((start, end)) =>
              val slice = java.util.Arrays.copyOfRange(bytes, start.toInt, (end + 1).toInt)
              IO.pure(
                Response[IO](Status.PartialContent)
                  .withHeaders(headers)
                  .putHeaders(
                    org.http4s.headers.`Content-Range`(
                      org.http4s.RangeUnit.Bytes,
                      org.http4s.headers.Range.SubRange(start, end),
                      Some(bytes.length.toLong)
                    )
                  )
                  .withEntity(slice)(EntityEncoder.byteArrayEncoder[IO])
              )
            case None =>
              IO.pure(
                Response[IO](Status.RangeNotSatisfiable)
                  .withHeaders(headers)
                  .putHeaders(Header.Raw(CIString("Content-Range"), s"bytes */${bytes.length}"))
              )

  private def serveItem(
    ctx: RestApiCtx,
    req: Request[IO],
    dataRoot: os.Path,
    item: MediaIndexStore.ItemRow
  ): IO[Response[IO]] =
    val w = req.params.get("w").flatMap(_.toIntOption).filter(x => x > 0 && x <= 4096)
    val cacheKey = item.sha256 + w.map(x => s"@w$x").getOrElse("")
    MediaByteCache.get(cacheKey) match
      case Some(cached) =>
        respondBytes(req, cached, MediaIndexStore.sha256Hex(cached), assetMime(dataRoot, item))
      case None =>
        val locations =
          MediaIndexStore.withRead(dataRoot) { conn => MediaIndexStore.locationsFor(conn, item.sha256) }.getOrElse(Nil)
        def attempt(rest: List[MediaIndexStore.LocationRow]): IO[ByteOutcome] =
          rest match
            case Nil => IO.pure(ByteOutcome(None, "", terminal = true, error = "no_location"))
            case loc :: tail =>
              loadFromLocation(ctx, dataRoot, item, loc).flatMap { out =>
                if out.bytes.isDefined || out.upstreamStatus != 0 || !out.terminal then IO.pure(out)
                else attempt(tail)
              }
        attempt(locations).flatMap { out =>
          out.bytes match
            case Some(raw) =>
              val mime = if out.mime.nonEmpty then out.mime else assetMime(dataRoot, item)
              val actualSha = MediaIndexStore.sha256Hex(raw)
              MediaByteCache.put(item.sha256, raw)
              val finalBytes = w.flatMap(ww => scaleImage(raw, ww, mime)) match
                case Some(scaled) => MediaByteCache.put(cacheKey, scaled); scaled
                case None => raw
              respondBytes(req, finalBytes, actualSha, if finalBytes ne raw then "image/png" else mime)
            case None =>
              if out.terminal then Gone(Json.obj("error" -> "media_missing".asJson, "reason" -> out.error.asJson))
              else if out.upstreamStatus == 503 then
                ServiceUnavailable(Json.obj("error" -> "upstream_unavailable".asJson, "reason" -> out.error.asJson))
              else BadGateway(Json.obj("error" -> "upstream_error".asJson, "reason" -> out.error.asJson))
        }

  private def assetMime(dataRoot: os.Path, item: MediaIndexStore.ItemRow): String =
    MediaIndexStore
      .withRead(dataRoot) { conn => MediaIndexStore.assetFor(conn, item.sha256) }
      .flatten
      .map(_.mime)
      .filter(_.nonEmpty)
      .getOrElse(MediaIngest.mimeOfExt(MediaIngest.extOf(item.name)))
