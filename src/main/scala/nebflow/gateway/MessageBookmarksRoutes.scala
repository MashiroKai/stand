/* 对话书签引擎侧单源存储（chat-bookmarks 批 2026-12-23）。
 *
 * 作者令（2026-12-23 21:37 逐字）：「我需要给对话加一个书签功能，就是在footer加上
 * 书签按钮，点了之后在搜索聊天记录面板，多一个书签栏，然后可以点击书签来跳转找到
 * 消息。并且可以编辑每个书签的名字。」
 *
 * 形制 = [[CanvasFavoritesRoutes]] 同族（KB 级 JSON 档 + 锁内原子写 + 版本号 +
 * WS 广播），前端按「引擎真源 / 内存运行视图」读（chatBookmarks.js）。
 * 跨设备账号级云同步（AccountSyncStore 新 family）本批不接，属留项。
 */
package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.PathUtil
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

private[gateway] object MessageBookmarksRoutes:

  val MaxEntries: Int = 200

  /** 书签档文件名（落在数据根上；与其它用户态单源档同约定）。 */
  val StoreFileName: String = "message-bookmarks.json"

  def storeFileAt(root: os.Path): os.Path = root / StoreFileName

  private def storeFile: os.Path = storeFileAt(PathUtil.dataRoot)

  /**
   * 条目归一键：会话 id + 消息身份。sid 是 UUID、mid 形如 `<ts>:<role>:<fingerprint>`
   *  （js/messageIdentity.js 与 nebflow.shared.ChatMessageIdentity 双端钉死的形），
   *  两者都不含 `|`，拼接键无歧义。
   */
  private def bookmarkKeyOf(sid: String, mid: String): String = s"$sid|$mid"

  private def keyOfEntry(e: Json): Option[String] =
    val c = e.hcursor
    for
      sid <- c.downField("sid").as[String].toOption
      mid <- c.downField("mid").as[String].toOption
    yield bookmarkKeyOf(sid.trim, mid.trim)

  /**
   * mid 形判据（宽松）：非空且不带空白即可——前端 messageIdentity.isMid 已校验
   *  三段形，服务端不重复实现指纹规则（历史行还有非 mid 的旧标识兜底腿）。
   */
  private def isAcceptedMid(s: String): Boolean = s.nonEmpty && !s.exists(_.isWhitespace)

  /**
   * 单条校验（纯）：`sid`/`mid` 非空必需；`title` 缺省回落 excerpt 截段（仍空 = 空
   *  串，由前端补默认名）；`senderRole` 收口 user/assistant；`excerpt` 截 200。
   */
  def normalizeEntry(item: Json): Option[Json] =
    val c = item.hcursor
    for
      sid <- c.downField("sid").as[String].toOption.map(_.trim).filter(_.nonEmpty)
      mid <- c.downField("mid").as[String].toOption.map(_.trim).filter(isAcceptedMid)
    yield
      val excerpt = c
        .downField("excerpt")
        .as[String]
        .toOption
        .map(_.trim)
        .getOrElse("")
        .take(200)
      val title = c
        .downField("title")
        .as[String]
        .toOption
        .map(_.trim)
        .filter(_.nonEmpty)
        .getOrElse(excerpt.take(60))
      val role = c.downField("senderRole").as[String].toOption.map(_.trim).getOrElse("") match
        case "user" => "user"
        case _ => "assistant"
      val ts = c.downField("ts").as[Long].toOption.getOrElse(0L)
      val savedAt = c.downField("savedAt").as[Long].toOption.getOrElse(0L)
      Json.obj(
        "sid" -> sid.asJson,
        "mid" -> mid.asJson,
        "title" -> title.asJson,
        "excerpt" -> excerpt.asJson,
        "senderRole" -> role.asJson,
        "ts" -> ts.asJson,
        "savedAt" -> savedAt.asJson
      )

  /** 整表归一化（纯）：去重（按归一键，保首见）、丢非法、截上限。 */
  def normalizeList(raw: Vector[Json]): Vector[Json] =
    val seen = scala.collection.mutable.Set.empty[String]
    raw
      .flatMap(normalizeEntry)
      .filter { e =>
        val k = keyOfEntry(e).getOrElse("")
        if seen.contains(k) then false
        else
          seen += k; true
      }
      .take(MaxEntries)

  // 书签档 IO 单飞锁：与收藏档同一条 Windows 教训（atomic move 目标文件句柄冲突
  // ⇒ 偶发 500；见 [[CanvasFavoritesRoutes.storeIoLock]] 头注）。锁内串行后冲突
  // 消失；语义不变（最后写者赢，读恒见完整旧档或完整新档）。KB 级小档。
  private val storeIoLock = new java.util.concurrent.locks.ReentrantLock()

  private def writeStateUnlocked(f: os.Path, list: Vector[Json], version: Long): Unit =
    os.makeDir.all(f / os.up)
    val tmp = f / os.up / s"${f.last}.${java.util.UUID.randomUUID()}.tmp"
    os.write.over(tmp, Json.obj("version" -> version.asJson, "list" -> Json.arr(list*)).spaces2)
    os.move(tmp, f, replaceExisting = true, atomicMove = true)

  private def readStateUnlocked(f: os.Path): (Long, Vector[Json]) =
    if !os.isFile(f) then (0L, Vector.empty)
    else
      val parsed = io.circe.parser.parse(os.read(f)).toOption
      val ver = parsed.flatMap(_.hcursor.downField("version").as[Long].toOption).getOrElse(0L)
      val list = parsed
        .flatMap(_.hcursor.downField("list").focus)
        .flatMap(_.asArray)
        .map(_.toVector)
        .getOrElse(Vector.empty)
      (ver, list)

  private[gateway] def readStateAt(f: os.Path): (Long, Vector[Json]) =
    storeIoLock.lock()
    try readStateUnlocked(f)
    finally storeIoLock.unlock()

  private def readState(): (Long, Vector[Json]) = readStateAt(storeFile)

  /**
   * 单条变更（串行锁内）：add = 有则置顶且保留既有改名（title/savedAt 不被刷新），
   *  无则新增；remove = 按归一键剔除；rename = 原位改名（不置顶、不动 savedAt）。
   */
  private def mutateEntry(op: String, entryJson: Json): Either[String, (Long, Vector[Json])] =
    op match
      case "add" =>
        normalizeEntry(entryJson) match
          case None => Left("invalid entry")
          case Some(norm) =>
            val key = keyOfEntry(norm).getOrElse("")
            storeIoLock.lock()
            try
              val (curVer, cur) = readStateUnlocked(storeFile)
              val prev = cur.find(e => keyOfEntry(e).contains(key))
              val merged = prev match
                case None => norm
                case Some(p) =>
                  // 重收藏不覆盖用户改过的名字与原保存时间（语义 =「还在书签里」）。
                  val pTitle = p.hcursor.downField("title").as[String].toOption.getOrElse("")
                  val pSaved = p.hcursor.downField("savedAt").as[Long].toOption.getOrElse(0L)
                  norm.deepMerge(
                    Json.obj(
                      "title" -> (if pTitle.nonEmpty then pTitle else "").asJson,
                      "savedAt" -> pSaved.asJson
                    )
                  )
              val rest = cur.filterNot(e => keyOfEntry(e).contains(key))
              val next = (merged +: rest).take(MaxEntries)
              val nextVer = curVer + 1L
              writeStateUnlocked(storeFile, next, nextVer)
              Right((nextVer, next))
            finally storeIoLock.unlock()
      case "remove" =>
        val key = keyOfEntry(entryJson).getOrElse("")
        if key == "|" then Left("missing sid/mid")
        else
          storeIoLock.lock()
          try
            val (curVer, cur) = readStateUnlocked(storeFile)
            val next = cur.filterNot(e => keyOfEntry(e).contains(key))
            val nextVer = curVer + 1L
            writeStateUnlocked(storeFile, next, nextVer)
            Right((nextVer, next))
          finally storeIoLock.unlock()
      case "rename" =>
        val c = entryJson.hcursor
        val key = keyOfEntry(entryJson).getOrElse("")
        val title = c.downField("title").as[String].toOption.map(_.trim).getOrElse("")
        if key == "|" then Left("missing sid/mid")
        else if title.isEmpty then Left("empty title")
        else
          storeIoLock.lock()
          try
            val (curVer, cur) = readStateUnlocked(storeFile)
            if !cur.exists(e => keyOfEntry(e).contains(key)) then Left("bookmark not found")
            else
              val next = cur.map { e =>
                if keyOfEntry(e).contains(key) then e.deepMerge(Json.obj("title" -> title.asJson))
                else e
              }
              val nextVer = curVer + 1L
              writeStateUnlocked(storeFile, next, nextVer)
              Right((nextVer, next))
          finally storeIoLock.unlock()
      case _ => Left("unsupported op")

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    def changedFrame(ver: Long) = Json.obj("type" -> "messageBookmarksChanged".asJson, "version" -> ver.asJson)
    HttpRoutes.of[IO] {
      case req @ GET -> Root / "message-bookmarks" =>
        withAuth(req) {
          IO.blocking(readState()).flatMap { (ver, l) =>
            Ok(Json.obj("version" -> ver.asJson, "list" -> Json.arr(l*)))
          }
        }
      case req @ POST -> Root / "message-bookmarks" / "mutate" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val c = body.hcursor
            val op = c.downField("op").as[String].getOrElse("")
            val entry = c.downField("entry").focus.getOrElse(body)
            IO.blocking(mutateEntry(op, entry)).flatMap {
              case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
              case Right((ver, next)) =>
                wsHub.broadcast(changedFrame(ver)) *>
                  Ok(Json.obj("ok" -> true.asJson, "version" -> ver.asJson, "list" -> Json.arr(next*)))
            }
          }
        }
    }

end MessageBookmarksRoutes
