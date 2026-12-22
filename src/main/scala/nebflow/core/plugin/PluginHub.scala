package nebflow.core.plugin

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference

import scala.util.control.NonFatal

/**
 * PluginHub —— 插件 Hub 静态 JSON 读客户端（M2 T3 #5282）。
 *
 * 目录权威 = Git 目录仓 + CI 生成的静态 JSON（T0 契约 `contracts/plugin-hub/v1/`）：
 *   - index：`<base>/index.json`
 *   - manifest：`<base>/<id>/manifest.json`
 *   - listing：`<base>/<id>/listing.json`
 *
 * `<base>` 缺省 = `https://<Branding.domain>/plugins`；系统属性 `nebflow.plugins.hubBaseUrl`
 * 可整串覆写（staging / 本地 fixture）。HTTP 走 `HttpFaces`（经 [[PluginSourceCheck.fetchText]]
 * 单点，5s/5s 超时）；解析宽容（schema=1 门 + 未知字段忽略 + 缺字段降级），与
 * [[PluginSourceCheck]] 同款容忍度。
 *
 * 缓存：进程内 10 分钟（index / listing / manifest 各自缓存成功结果；**失败不缓存**，
 * 面板「重试」立即可行）。测试可用系统属性 `nebflow.plugins.hubCacheTtlMs` 覆写 TTL。
 *
 * 安装：`install(id, version)` 先把 Hub manifest 与安装源（[[PluginSourceCheck]] 官方索引腿）
 * 的版本清单逐字段比对 sha256/digest，不一致即拒装（`HUB_DIGEST_MISMATCH`，零副作用）；
 * 比对通过才调用既有 [[PluginSourceInstall.installOfficial]]（双值校验 + 暂存原子落位不变）。
 */
object PluginHub:

  // 稳定错误码（禁改名——CLI / REST / 测试逐字断言）
  val CodeUnreachable = "HUB_UNREACHABLE"
  val CodeIdNotFound = "HUB_ID_NOT_FOUND"
  val CodeVersionNotFound = "HUB_VERSION_NOT_FOUND"
  val CodeArtifactUnusable = "HUB_ARTIFACT_UNUSABLE"
  val CodeDigestMismatch = "HUB_DIGEST_MISMATCH"

  val DefaultCacheTtlMillis: Long = 10 * 60 * 1000L
  val PageSize: Int = 24

  final case class Publisher(id: String, displayName: String, publisherClass: String, verified: Boolean)

  final case class IndexEntry(
    id: String,
    latest: Option[String],
    sequence: Option[Long],
    manifest: Option[String],
    kind: List[String],
    categories: List[String],
    tags: List[String],
    icon: Option[String],
    summary: Option[String],
    publisher: Option[Publisher]
  )

  final case class HubIndex(
    schema: Int,
    sequence: Option[Long],
    updatedAt: Option[String],
    minCompatibleEngine: Option[String],
    plugins: List[IndexEntry]
  )

  final case class HubListing(
    schema: Int,
    id: String,
    title: Option[Json],
    summary: Option[Json],
    description: Option[Json],
    kind: List[String],
    categories: List[String],
    tags: List[String],
    screenshots: List[Json],
    license: Option[String],
    permissionsSummary: List[String],
    extensions: List[String],
    thirdParty: List[Json],
    minEngine: Option[String],
    sizeBytes: Option[Long],
    publisher: Option[Publisher],
    updatedAt: Option[String],
    status: Option[String],
    installs: Option[Long],
    raw: Json
  )

  final case class HubDetail(
    id: String,
    listing: HubListing,
    manifest: Option[PluginSourceCheck.VersionManifest]
  )

  final case class ListedPlugin(entry: IndexEntry, listing: Option[HubListing])

  final case class HubListResult(
    sequence: Option[Long],
    updatedAt: Option[String],
    minCompatibleEngine: Option[String],
    plugins: List[ListedPlugin],
    total: Int,
    page: Int,
    pageSize: Int,
    totalPages: Int
  )

  // ── 端点派生（brand.conf 单源 + 系统属性覆写）────────────────────

  def baseUrl: String =
    sys.props
      .get("nebflow.plugins.hubBaseUrl")
      .map(_.trim)
      .filter(_.nonEmpty)
      .getOrElse(s"https://${nebflow.shared.Branding.domain}/plugins")
      .stripSuffix("/")

  def indexUrl: String = s"$baseUrl/index.json"

  def manifestUrl(id: String): String = s"$baseUrl/$id/manifest.json"

  def listingUrl(id: String): String = s"$baseUrl/$id/listing.json"

  def cacheTtlMillis: Long =
    sys.props
      .get("nebflow.plugins.hubCacheTtlMs")
      .flatMap(s => scala.util.Try(s.trim.toLong).toOption)
      .filter(_ >= 0L)
      .getOrElse(DefaultCacheTtlMillis)

  // ── 解析（纯函数；schema=1 门 + 宽容降级）──────────────────────

  private def optionalStr(c: io.circe.HCursor, field: String): Option[String] =
    c.downField(field).focus match
      case Some(j) if j.isString => j.asString.map(_.trim).filter(_.nonEmpty)
      case _ => None

  private def optionalLong(c: io.circe.HCursor, field: String): Option[Long] =
    c.downField(field).focus match
      case Some(j) if j.isNumber => j.asNumber.flatMap(_.toLong).filter(_ >= 0L)
      case _ => None

  private def stringList(focus: Option[Json]): List[String] =
    focus match
      case Some(j) if j.isArray =>
        j.asArray.toList.flatten.flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
      case _ => Nil

  private def parsePublisher(focus: Option[Json]): Option[Publisher] =
    focus.filter(_.isObject).flatMap { j =>
      val c = j.hcursor
      for
        id <- optionalStr(c, "id")
        displayName <- optionalStr(c, "displayName")
      yield
        val cls = optionalStr(c, "class").getOrElse("community")
        val verified = c.downField("verified").as[Boolean].toOption.getOrElse(cls == "official")
        Publisher(id, displayName, cls, verified)
    }

  private def parseIndexEntry(json: Json): Option[IndexEntry] =
    if !json.isObject then None
    else
      val c = json.hcursor
      optionalStr(c, "id").map { id =>
        IndexEntry(
          id = id,
          latest = optionalStr(c, "latest"),
          sequence = optionalLong(c, "sequence"),
          manifest = optionalStr(c, "manifest"),
          kind = stringList(c.downField("kind").focus).map(_.toLowerCase),
          categories = stringList(c.downField("categories").focus),
          tags = stringList(c.downField("tags").focus),
          icon = optionalStr(c, "icon"),
          summary = optionalStr(c, "summary"),
          publisher = parsePublisher(c.downField("publisher").focus)
        )
      }

  /** 索引解析：非 JSON / 非 object / schema≠1 ⇒ None（该端点按不可用处理）。 */
  def parseIndex(raw: String): Option[HubIndex] =
    try
      for
        json <- io.circe.parser.parse(raw).toOption if json.isObject
        schema <- json.hcursor.downField("schema").as[Int].toOption if schema == 1
      yield
        val c = json.hcursor
        HubIndex(
          schema = schema,
          sequence = optionalLong(c, "sequence"),
          updatedAt = optionalStr(c, "updatedAt"),
          minCompatibleEngine = optionalStr(c, "minCompatibleEngine"),
          plugins = c.downField("plugins").as[List[Json]].toOption.getOrElse(Nil).flatMap(parseIndexEntry)
        )
    catch case NonFatal(_) => None

  /** listing 解析：schema=1 门 + id 必填；失败给可行动错误串。 */
  def parseListing(raw: String): Either[String, HubListing] =
    try
      io.circe.parser.parse(raw) match
        case Left(err) => Left(s"listing unparseable: ${err.message}")
        case Right(json) if !json.isObject => Left("listing must be a top-level object")
        case Right(json) =>
          val c = json.hcursor
          c.downField("schema").as[Int].toOption match
            case Some(1) =>
              optionalStr(c, "id") match
                case None => Left("listing missing required field 'id'")
                case Some(id) =>
                  Right(
                    HubListing(
                      schema = 1,
                      id = id,
                      title = c.downField("title").focus.filterNot(_.isNull),
                      summary = c.downField("summary").focus.filterNot(_.isNull),
                      description = c.downField("description").focus.filterNot(_.isNull),
                      kind = stringList(c.downField("kind").focus).map(_.toLowerCase),
                      categories = stringList(c.downField("categories").focus),
                      tags = stringList(c.downField("tags").focus),
                      screenshots = c.downField("screenshots").as[List[Json]].toOption.getOrElse(Nil),
                      license = optionalStr(c, "license"),
                      permissionsSummary = stringList(c.downField("permissionsSummary").focus),
                      extensions = stringList(c.downField("extensions").focus),
                      thirdParty = c.downField("thirdParty").as[List[Json]].toOption.getOrElse(Nil),
                      minEngine = optionalStr(c, "minEngine"),
                      sizeBytes = optionalLong(c, "sizeBytes"),
                      publisher = parsePublisher(c.downField("publisher").focus),
                      updatedAt = optionalStr(c, "updatedAt"),
                      status = optionalStr(c, "status"),
                      installs = optionalLong(c, "installs"),
                      raw = json
                    )
                  )
            case _ => Left("listing schema is not supported (requires schema=1)")
    catch case NonFatal(e) => Left(s"listing parse failed: ${e.getMessage}")

  /** 本地化文本（字符串或 {zh,en,…} 对象）→ 可搜索/可展示文本。 */
  def textOf(focus: Option[Json]): Option[String] =
    focus.flatMap { v =>
      if v.isString then v.asString.map(_.trim).filter(_.nonEmpty)
      else if v.isObject then
        val parts = v.asObject.get.values.flatMap(_.asString).map(_.trim).filter(_.nonEmpty).toList
        if parts.isEmpty then None else Some(parts.mkString(" / "))
      else None
    }

  /** 本地化文本对象 → 按 locale 取文本（缺省回退任意第一条）。 */
  def localizedText(focus: Option[Json], locale: String): Option[String] =
    focus.flatMap { v =>
      if v.isString then v.asString.map(_.trim).filter(_.nonEmpty)
      else
        v.asObject.flatMap { obj =>
          val keys = List(locale, locale.take(2), "zh", "en").distinct
          keys
            .flatMap(k => obj(k).flatMap(_.asString).map(_.trim).filter(_.nonEmpty))
            .headOption
            .orElse(obj.values.flatMap(_.asString).map(_.trim).filter(_.nonEmpty).headOption)
        }
    }

  // ── 进程内缓存（10min；成功才缓存）──────────────────────────────

  private val indexCache = new AtomicReference[Option[(Long, HubIndex)]](None)
  private val listingCache = new ConcurrentHashMap[String, (Long, HubListing)]()
  private val manifestCache = new ConcurrentHashMap[String, (Long, PluginSourceCheck.VersionManifest)]()

  def invalidateCache(): Unit =
    indexCache.set(None)
    listingCache.clear()
    manifestCache.clear()

  private def fresh(loadedAt: Long): Boolean =
    val ttl = cacheTtlMillis
    ttl > 0L && (System.currentTimeMillis() - loadedAt) <= ttl

  // ── 读取面（IO；失败不缓存，供面板重试）─────────────────────────

  /**
   * 不可达信息组装：HTTP 404 追加分型判定（目录未发布 / hubBaseUrl 配置错误）——
   * 「连不上市场」的第一眼判据（网络断 vs 目录没发布是两种处置）；其余失败原因
   * 原样透传。code 令牌恒在句中（gateway hubFailure 靠 `err.contains(code)`
   * 分型 + CLI/前端透传，契约禁改名）。
   */
  private def unreachableMsg(what: String, url: String, err: String): String =
    val base = s"hub $what unreachable ($url): $err ($CodeUnreachable)"
    if err.trim.equalsIgnoreCase("HTTP 404") then
      s"$base — 404 = catalog not published at this URL (market not deployed yet, or nebflow.plugins.hubBaseUrl misconfigured)"
    else base

  def fetchIndex(refresh: Boolean = false): IO[Either[String, HubIndex]] =
    val cached = indexCache.get()
    cached match
      case Some((ts, idx)) if !refresh && fresh(ts) => IO.pure(Right(idx))
      case _ =>
        PluginSourceCheck.fetchText(indexUrl).map {
          case Left(err) => Left(unreachableMsg("index", indexUrl, err))
          case Right(raw) =>
            parseIndex(raw) match
              case Some(idx) =>
                indexCache.set(Some((System.currentTimeMillis(), idx)))
                Right(idx)
              case None => Left(s"hub index unparseable or schema not supported ($indexUrl) ($CodeUnreachable)")
        }

  def fetchListing(id: String, refresh: Boolean = false): IO[Either[String, HubListing]] =
    val cached = Option(listingCache.get(id))
    cached match
      case Some((ts, listing)) if !refresh && fresh(ts) => IO.pure(Right(listing))
      case _ =>
        PluginSourceCheck.fetchText(listingUrl(id)).map {
          case Left(err) => Left(unreachableMsg(s"listing for '$id'", listingUrl(id), err))
          case Right(raw) =>
            parseListing(raw) match
              case Right(listing) =>
                listingCache.put(id, (System.currentTimeMillis(), listing))
                Right(listing)
              case Left(err) => Left(s"hub listing invalid for '$id': $err")
        }

  def fetchManifest(id: String, refresh: Boolean = false): IO[Either[String, PluginSourceCheck.VersionManifest]] =
    val cached = Option(manifestCache.get(id))
    cached match
      case Some((ts, manifest)) if !refresh && fresh(ts) => IO.pure(Right(manifest))
      case _ =>
        PluginSourceCheck.fetchVersionManifest(List(manifestUrl(id))).map {
          case Left(un) => Left(s"${un.render} ($CodeUnreachable)")
          case Right((manifest, _)) =>
            manifestCache.put(id, (System.currentTimeMillis(), manifest))
            Right(manifest)
        }

  /** 市场列表：index + listing 合并、搜索/face/tag 过滤、分页。 */
  def list(
    q: String,
    face: String,
    tag: String,
    page: Int,
    refresh: Boolean = false
  ): IO[Either[String, HubListResult]] =
    fetchIndex(refresh).flatMap {
      case Left(err) => IO.pure(Left(err))
      case Right(index) =>
        val ids = index.plugins.map(_.id)
        ids
          .foldLeft(IO.pure(Map.empty[String, HubListing])) { (accIO, id) =>
            accIO.flatMap { acc =>
              fetchListing(id, refresh).map {
                case Right(listing) => acc.updated(id, listing)
                case Left(_) => acc
              }
            }
          }
          .map { listingMap =>
            val qNorm = q.trim.toLowerCase(java.util.Locale.ROOT)
            val faceNorm = face.trim.toLowerCase(java.util.Locale.ROOT)
            val tagNorm = tag.trim.toLowerCase(java.util.Locale.ROOT)
            def entryText(e: IndexEntry, l: Option[HubListing]): String =
              val bits =
                e.id ::
                  e.summary.toList ++ e.categories ++ e.tags ++
                  l.toList.flatMap { ls =>
                    textOf(ls.title).toList ++ textOf(ls.summary).toList ++ textOf(ls.description).toList ++
                      ls.categories ++ ls.tags
                  }
              bits.mkString(" ").toLowerCase(java.util.Locale.ROOT)
            val filtered = index.plugins.filter { e =>
              val l = listingMap.get(e.id)
              val kinds = (e.kind ++ l.map(_.kind).getOrElse(Nil)).distinct
              val tags = (e.tags ++ l.map(_.tags).getOrElse(Nil)).distinct
              val qOk = qNorm.isEmpty || entryText(e, l).contains(qNorm)
              val faceOk = faceNorm.isEmpty || kinds.contains(faceNorm)
              val tagOk = tagNorm.isEmpty || tags.exists(_.equalsIgnoreCase(tagNorm))
              qOk && faceOk && tagOk
            }
            val pageSize = PageSize
            val safePage = math.max(1, page)
            val total = filtered.size
            val totalPages = math.max(1, math.ceil(total.toDouble / pageSize).toInt)
            val clampedPage = math.min(safePage, totalPages)
            val slice = filtered.slice((clampedPage - 1) * pageSize, clampedPage * pageSize)
            Right(
              HubListResult(
                sequence = index.sequence,
                updatedAt = index.updatedAt,
                minCompatibleEngine = index.minCompatibleEngine,
                plugins = slice.map(e => ListedPlugin(e, listingMap.get(e.id))),
                total = total,
                page = clampedPage,
                pageSize = pageSize,
                totalPages = totalPages
              )
            )
          }
    }

  /** 详情：listing 必读；manifest 失败降级为 None（版本历史缺席不阻塞详情展示）。 */
  def detail(id: String, refresh: Boolean = false): IO[Either[String, HubDetail]] =
    if !PluginRegistry.validPluginName(id) then IO.pure(Left(s"invalid plugin id '$id'"))
    else
      fetchListing(id, refresh).flatMap {
        case Left(err) => IO.pure(Left(err))
        case Right(listing) =>
          fetchManifest(id, refresh).map {
            case Right(m) => Right(HubDetail(id, listing, Some(m)))
            case Left(_) => Right(HubDetail(id, listing, None))
          }
      }

  // ── 安装（digest 守卫 + 复用既有 installOfficial）──────────────

  /**
   * Hub 安装：先校验 Hub manifest 与安装源（官方索引腿）版本清单的 sha256/digest 一致，
   * 再调 [[PluginSourceInstall.installOfficial]]（其内部仍对下载字节做双值校验）。
   * 任一校验失败 ⇒ 拒装且零副作用（不触碰 plugins/ 与账本）。
   */
  def install(id: String, version: Option[String]): IO[Either[String, String]] =
    if !PluginRegistry.validPluginName(id) then IO.pure(Left(s"invalid plugin id '$id' ($CodeIdNotFound)"))
    else
      fetchManifest(id, refresh = true).flatMap {
        case Left(err) =>
          IO.pure(Left(s"hub manifest unavailable for '$id' — refusing install (digest cannot be verified): $err"))
        case Right(manifest) =>
          val selected = version.map(_.trim).filter(_.nonEmpty).orElse(manifest.versions.headOption.map(_.version))
          selected match
            case None =>
              IO.pure(Left(s"hub manifest for '$id' has no versions ($CodeVersionNotFound)"))
            case Some(v) =>
              manifest.versions.find(_.version == v) match
                case None =>
                  IO.pure(
                    Left(
                      s"version '$v' of '$id' is not listed in the hub manifest (available: ${manifest.versions.map(_.version).mkString(", ")}) ($CodeVersionNotFound)"
                    )
                  )
                case Some(ventry) =>
                  ventry.artifacts.find(_.usableForZipInstall) match
                    case None =>
                      IO.pure(
                        Left(s"version '$id@$v' has no usable zip artifact in the hub manifest ($CodeArtifactUnusable)")
                      )
                    case Some(hubArtifact) =>
                      verifyAgainstInstallSource(id, v, hubArtifact).flatMap {
                        case Left(err) => IO.pure(Left(err))
                        case Right(()) =>
                          PluginSourceInstall.installOfficial(id, Some(v), PluginSourceInstall.engineBeta, None)
                      }
      }

  private def verifyAgainstInstallSource(
    id: String,
    version: String,
    hubArtifact: PluginSourceCheck.Artifact
  ): IO[Either[String, Unit]] =
    val beta = PluginSourceInstall.engineBeta
    PluginSourceCheck.fetchIndexAt(PluginSourceCheck.indexUrls(beta)).flatMap {
      case Left(un) => IO.pure(Left(s"${un.render} ($CodeUnreachable)"))
      case Right((index, servedIndexUrl)) =>
        index.entry(id) match
          case None =>
            IO.pure(Left(s"id '$id' is not in the official plugin index served by $servedIndexUrl ($CodeIdNotFound)"))
          case Some(entry) =>
            val urls = PluginSourceCheck.manifestUrls(servedIndexUrl, entry, beta, officialPair = true)
            PluginSourceCheck.fetchVersionManifest(urls).flatMap {
              case Left(un) => IO.pure(Left(s"${un.render} ($CodeUnreachable)"))
              case Right((manifest, _)) =>
                manifest.versions.find(_.version == version).flatMap(_.artifacts.find(_.usableForZipInstall)) match
                  case None =>
                    IO.pure(
                      Left(s"version $id@$version is missing from the install-source manifest ($CodeVersionNotFound)")
                    )
                  case Some(srcArtifact) =>
                    val hubSha = hubArtifact.sha256.map(_.toLowerCase)
                    val srcSha = srcArtifact.sha256.map(_.toLowerCase)
                    val hubDig = hubArtifact.digest.map(_.toLowerCase)
                    val srcDig = srcArtifact.digest.map(_.toLowerCase)
                    if hubSha == srcSha && hubDig == srcDig then IO.pure(Right(()))
                    else
                      IO.pure(
                        Left(
                          s"digest/sha256 mismatch for $id@$version between hub manifest and install source — refusing install " +
                            s"(hub sha=$hubSha digest=$hubDig, source sha=$srcSha digest=$srcDig) ($CodeDigestMismatch)"
                        )
                      )
            }
    }

  // ── JSON 投影（网关 / CLI 共用）────────────────────────────────

  def publisherJson(p: Publisher): Json =
    Json.obj(
      "id" -> p.id.asJson,
      "displayName" -> p.displayName.asJson,
      "class" -> p.publisherClass.asJson,
      "verified" -> p.verified.asJson
    )

  def listingJson(l: HubListing): Json = l.raw

  def versionManifestJson(m: PluginSourceCheck.VersionManifest): Json =
    Json.obj(
      "schema" -> m.schema.asJson,
      "id" -> m.id.asJson,
      "sequence" -> m.sequence.asJson,
      "versions" -> m.versions.map { v =>
        Json.obj(
          "version" -> v.version.asJson,
          "publishedAt" -> v.publishedAt.asJson,
          "notesUrl" -> v.notesUrl.asJson,
          "requires" -> Json.obj(
            "minEngine" -> v.minEngine.asJson,
            "manifestSchema" -> v.manifestSchema.asJson
          ),
          "artifacts" -> v.artifacts.map { a =>
            Json.obj(
              "format" -> a.format.asJson,
              "sizeBytes" -> a.sizeBytes.asJson,
              "sha256" -> a.sha256.asJson,
              "digest" -> a.digest.asJson,
              "url" -> a.url.asJson,
              "mirror" -> a.mirror.asJson
            )
          }.asJson
        )
      }.asJson
    )

  /** 已安装插件投影（市场面与已装面的连接点；blocked = 非受信/被点名封禁）。 */
  def installedPluginJson(p: PluginRegistry.PluginDef): Json =
    Json.obj(
      "name" -> p.name.asJson,
      "version" -> p.version.asJson,
      "blocked" -> (!p.trust.trusted).asJson,
      "contentChanged" -> p.contentChanged.asJson,
      "kind" -> p.kind.asJson
    )

  /** 引擎版本是否满足 minEngine（缺失/非法取值视为兼容——宽容口径）。 */
  def engineCompatible(minEngine: Option[String], engineVersion: String = nebflow.Version.string): Boolean =
    minEngine.map(_.trim).filter(_.nonEmpty) match
      case None => true
      case Some(min) =>
        // 宽容语义（#5521 spec 钉死：缺失/非法 ⇒ 兼容）。#15 合入适配：compareVersions
        // 对不可解析段不再抛异常而是返回整数，try/catch 兜不住 ⇒ 显式预判可解析性。
        def parseable(v: String): Boolean =
          val core = v.trim.stripPrefix("v").takeWhile(_ != '-')
          core.nonEmpty && core.split('.').map(_.toLongOption).forall(_.isDefined)
        if !parseable(min) || !parseable(engineVersion) then true
        else
          try nebflow.core.hotupdate.VersionCheck.compareVersions(engineVersion, min) >= 0
          catch case NonFatal(_) => true

  /** 市场列表单条投影：index 字段 + listing 摘要 + 安装态（installed/updateAvailable/compatible）。 */
  def listedPluginJson(
    entry: IndexEntry,
    listing: Option[HubListing],
    installed: Option[PluginRegistry.PluginDef]
  ): Json =
    val title = listing.flatMap(l => localizedText(l.title, "zh"))
    val summary = listing.flatMap(l => localizedText(l.summary, "zh")).orElse(entry.summary)
    val kinds = (entry.kind ++ listing.map(_.kind).getOrElse(Nil)).distinct
    val categories = (entry.categories ++ listing.map(_.categories).getOrElse(Nil)).distinct
    val tags = (entry.tags ++ listing.map(_.tags).getOrElse(Nil)).distinct
    val minEngine = listing.flatMap(_.minEngine).orElse(None)
    val latest = entry.latest
    val installedJson = installed match
      case Some(p) =>
        val updateAvailable = latest.exists(_ != p.version)
        Json.obj(
          "name" -> p.name.asJson,
          "version" -> p.version.asJson,
          "blocked" -> (!p.trust.trusted).asJson,
          "updateAvailable" -> updateAvailable.asJson
        )
      case None => Json.Null
    Json.obj(
      "id" -> entry.id.asJson,
      "latest" -> entry.latest.asJson,
      "sequence" -> entry.sequence.asJson,
      "title" -> title.asJson,
      "summary" -> summary.asJson,
      "kind" -> kinds.asJson,
      "categories" -> categories.asJson,
      "tags" -> tags.asJson,
      "icon" -> entry.icon.asJson,
      "publisher" -> entry.publisher.map(publisherJson).asJson,
      "license" -> listing.flatMap(_.license).asJson,
      "permissionsSummary" -> listing.map(_.permissionsSummary).getOrElse(Nil).asJson,
      "extensions" -> listing.map(_.extensions).getOrElse(Nil).asJson,
      "thirdParty" -> listing.map(_.thirdParty.size).getOrElse(0).asJson,
      "minEngine" -> minEngine.asJson,
      "sizeBytes" -> listing.flatMap(_.sizeBytes).asJson,
      "updatedAt" -> listing.flatMap(_.updatedAt).asJson,
      "compatible" -> engineCompatible(minEngine).asJson,
      "installed" -> installedJson
    )

end PluginHub
