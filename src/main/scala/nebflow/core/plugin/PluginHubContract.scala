package nebflow.core.plugin

import io.circe.{HCursor, Json}

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

import scala.collection.mutable.ListBuffer
import scala.util.control.NonFatal

/**
 * PluginHubContract —— 插件 Hub 静态 JSON 契约 v1（T0 #5278 冻结）的 stand 侧校验面。
 *
 * 契约正文与 JSON Schema 见仓内 `contracts/plugin-hub/v1/`（README.md / *.schema.json /
 * fixtures / listings）。本对象是契约的 **Scala 参照校验器**：
 *   - `validateIndex` / `validateManifest` / `validateListing`：对三件 JSON 做 schema=1 严格
 *     校验（返回错误列表；空列表 = 合法）。运行期读端（[[PluginHub]]）仍走宽容解析，
 *     写端/CI/测试走本严格校验——两级容忍度与 [[PluginSourceCheck]] 同款口径；
 *   - `digestOfFiles` / `digestOfDir`：契约 §5 的内容树 digest 参照实现，与
 *     [[PluginRegistry.computeDigest]] **逐字节一致**（单测比对两者）；
 *   - `sha256Hex`：zip 原始字节 SHA-256（双值校验①）。
 *
 * T1（目录仓 CI，Python）实现同一校验规则；两侧共用 `contracts/plugin-hub/v1/fixtures`。
 */
object PluginHubContract:

  val ContractVersion: String = "plugin-hub/v1"
  val SchemaVersion: Int = 1
  val KnownPublisherClasses: List[String] = List("official", "verified", "community")
  val KnownKinds: List[String] = List("agent", "canvas")

  val KnownStatuses: List[String] =
    List("draft", "submitted", "in_review", "changes_requested", "published", "rejected", "yanked", "revoked")
  val KnownChannels: List[String] = List("stable", "beta")
  val KnownManifestSchemas: List[String] = List("1.0.0", "1.1.0")

  val ExpectedOfficialIds: List[String] = List(
    "browser-use",
    "computer-use",
    "design-cards",
    "design-spec",
    "document-production",
    "engineering-methods",
    "explorer-toolkit",
    "office-viewers",
    "vcd-viewer",
    "visual-report",
    "web-search-toolkit",
    "website"
  )

  private val PluginIdPattern = "^[a-z0-9][a-z0-9.-]{0,63}$".r
  private val Hex64Pattern = "^[a-f0-9]{64}$".r
  private val ExtPattern = "^\\.[a-z0-9][a-z0-9_+-]*(\\.[a-z0-9][a-z0-9_+-]*)*$".r

  final case class Publisher(id: String, displayName: String, publisherClass: String, verified: Boolean)

  final case class IndexEntry(
    id: String,
    latest: String,
    sequence: Long,
    manifest: Option[String],
    kind: List[String],
    categories: List[String],
    tags: List[String],
    icon: Option[String],
    summary: String,
    publisher: Publisher
  )

  final case class IndexDoc(
    schema: Int,
    sequence: Long,
    updatedAt: String,
    minCompatibleEngine: Option[String],
    plugins: List[IndexEntry]
  )

  final case class Artifact(
    format: String,
    sizeBytes: Long,
    sha256: String,
    digest: String,
    url: String,
    mirror: Option[String]
  )

  final case class VersionEntry(
    version: String,
    publishedAt: String,
    notesUrl: Option[String],
    channel: Option[String],
    yanked: Boolean,
    manifestSchema: String,
    minEngine: Option[String],
    artifacts: List[Artifact]
  )

  final case class ManifestDoc(schema: Int, id: String, sequence: Long, versions: List[VersionEntry])

  final case class ThirdParty(
    name: String,
    version: String,
    license: String,
    url: String,
    sha256: Option[String],
    licenseFile: String
  )

  final case class ListingDoc(
    schema: Int,
    id: String,
    title: Json,
    summary: Json,
    description: Json,
    kind: List[String],
    categories: List[String],
    tags: List[String],
    license: Option[String],
    permissionsSummary: List[String],
    extensions: List[String],
    thirdParty: List[ThirdParty],
    minEngine: Option[String],
    sizeBytes: Option[Long],
    publisher: Publisher,
    updatedAt: String,
    status: String,
    installs: Option[Long]
  )

  // ── digest / sha256（契约 §5）────────────────────────────────────

  /** 内容树 digest 参照实现：按相对 POSIX 路径序，逐文件喂 "rel\0<bytes>\0"。 */
  def digestOfFiles(files: List[(String, Array[Byte])]): String =
    val md = MessageDigest.getInstance("SHA-256")
    files.sortBy(_._1).foreach { case (rel, bytes) =>
      md.update(rel.getBytes(StandardCharsets.UTF_8))
      md.update(0.toByte)
      md.update(bytes)
      md.update(0.toByte)
    }
    md.digest().map("%02x".format(_)).mkString

  /** 目录内容树 digest（os.walk 全部普通文件，不排除任何文件）。 */
  def digestOfDir(dir: os.Path): Either[String, (String, Int)] =
    if !os.isDir(dir) then Left(s"not a directory: $dir")
    else
      try
        val files = os.walk(dir).filter(os.isFile).toList.map(f => f.relativeTo(dir).toString -> os.read.bytes(f))
        Right((digestOfFiles(files), files.size))
      catch case NonFatal(e) => Left(s"digest computation failed: ${e.getMessage}")

  def sha256Hex(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  // ── 校验：index ────────────────────────────────────────────────

  def validateIndex(json: Json): Either[List[String], IndexDoc] =
    val e = Errors()
    if !json.isObject then
      e += "index: top-level JSON must be an object"
      Left(e.result)
    else
      val c = json.hcursor
      val schema = intField(c, "schema", "index", e)
      schema.foreach(s => if s != SchemaVersion then e += s"index.schema must be $SchemaVersion (got $s)")
      val sequence = longField(c, "sequence", "index", e)
      sequence.foreach(s => if s < 0 then e += s"index.sequence must be >= 0 (got $s)")
      val updatedAt = strField(c, "updatedAt", "index", e)
      val minCompat = optStr(c, "minCompatibleEngine")
      val entries = arrField(c, "plugins", "index", e).map(_.zipWithIndex.flatMap { case (j, i) =>
        validateIndexEntry(j, s"index.plugins[$i]", e)
      })
      entries.foreach(list => if list.isEmpty then e += "index.plugins must contain at least one entry")
      val errs = e.result
      if errs.nonEmpty then Left(errs)
      else
        Right(
          IndexDoc(
            schema = schema.getOrElse(SchemaVersion),
            sequence = sequence.getOrElse(0L),
            updatedAt = updatedAt.getOrElse(""),
            minCompatibleEngine = minCompat,
            plugins = entries.getOrElse(Nil)
          )
        )

  private def validateIndexEntry(json: Json, ctx: String, e: Errors): Option[IndexEntry] =
    if !json.isObject then
      e += s"$ctx: must be an object"
      None
    else
      val c = json.hcursor
      val id = validPluginId(c, "id", ctx, e)
      val latest = strField(c, "latest", ctx, e)
      val sequence = longField(c, "sequence", ctx, e)
      sequence.foreach(s => if s < 0 then e += s"$ctx.sequence must be >= 0 (got $s)")
      val manifest = optStr(c, "manifest")
      val kind = kindArray(c.downField("kind").focus, s"$ctx.kind", e)
      val categories = stringArray(c.downField("categories").focus, s"$ctx.categories", e)
      val tags = stringArray(c.downField("tags").focus, s"$ctx.tags", e)
      val icon = optStr(c, "icon")
      val summary = strField(c, "summary", ctx, e)
      val publisher = validatePublisher(c.downField("publisher").focus, s"$ctx.publisher", e)
      for
        i <- id
        l <- latest
        s <- sequence
        k <- kind
        cats <- categories
        tg <- tags
        sm <- summary
        pub <- publisher
      yield IndexEntry(i, l, s, manifest, k, cats, tg, icon, sm, pub)

  // ── 校验：manifest ─────────────────────────────────────────────

  def validateManifest(json: Json): Either[List[String], ManifestDoc] =
    val e = Errors()
    if !json.isObject then
      e += "manifest: top-level JSON must be an object"
      Left(e.result)
    else
      val c = json.hcursor
      val schema = intField(c, "schema", "manifest", e)
      schema.foreach(s => if s != SchemaVersion then e += s"manifest.schema must be $SchemaVersion (got $s)")
      val id = validPluginId(c, "id", "manifest", e)
      val sequence = longField(c, "sequence", "manifest", e)
      sequence.foreach(s => if s < 0 then e += s"manifest.sequence must be >= 0 (got $s)")
      val versions = arrField(c, "versions", "manifest", e).map(_.zipWithIndex.flatMap { case (j, i) =>
        validateVersion(j, s"manifest.versions[$i]", e)
      })
      versions.foreach(list => if list.isEmpty then e += "manifest.versions must contain at least one version")
      val errs = e.result
      if errs.nonEmpty then Left(errs)
      else
        Right(
          ManifestDoc(
            schema = schema.getOrElse(SchemaVersion),
            id = id.getOrElse(""),
            sequence = sequence.getOrElse(0L),
            versions = versions.getOrElse(Nil)
          )
        )

  private def validateVersion(json: Json, ctx: String, e: Errors): Option[VersionEntry] =
    if !json.isObject then
      e += s"$ctx: must be an object"
      None
    else
      val c = json.hcursor
      val version = strField(c, "version", ctx, e)
      val publishedAt = strField(c, "publishedAt", ctx, e)
      val notesUrl = optStr(c, "notesUrl")
      val channel = optStr(c, "channel")
      channel.foreach(ch =>
        if !KnownChannels.contains(ch) then
          e += s"$ctx.channel must be one of ${KnownChannels.mkString(", ")} (got $ch)"
      )
      val yanked = c.downField("yanked").focus match
        case None => false
        case Some(j) if j.isBoolean => j.asBoolean.get
        case Some(_) =>
          e += s"$ctx.yanked must be a boolean"
          false
      val requires = c.downField("requires").focus
      val (manifestSchema, minEngine) = requires match
        case Some(rj) if rj.isObject =>
          val rc = rj.hcursor
          val ms = strField(rc, "manifestSchema", s"$ctx.requires", e)
          ms.foreach(m =>
            if !KnownManifestSchemas.contains(m) then
              e += s"$ctx.requires.manifestSchema must be one of ${KnownManifestSchemas.mkString(", ")} (got $m)"
          )
          val me = rc.downField("minEngine").focus match
            case None => None
            case Some(j) if j.isNull || j.isString => j.asString.map(_.trim).filter(_.nonEmpty)
            case Some(_) =>
              e += s"$ctx.requires.minEngine must be a string or null"
              None
          (ms, me)
        case Some(_) =>
          e += s"$ctx.requires must be an object {manifestSchema, minEngine}"
          (None, None)
        case None =>
          e += s"$ctx.requires is required (nested {manifestSchema, minEngine}; flat minEngine/minEngine is not read by PluginSourceCheck)"
          (None, None)
      val artifacts = arrField(c, "artifacts", s"$ctx", e).map(_.zipWithIndex.flatMap { case (j, i) =>
        validateArtifact(j, s"$ctx.artifacts[$i]", e)
      })
      artifacts.foreach(list => if list.isEmpty then e += s"$ctx.artifacts must contain at least one artifact")
      for
        v <- version
        pa <- publishedAt
        ms <- manifestSchema
        arts <- artifacts
      yield VersionEntry(v, pa, notesUrl, channel, yanked, ms, minEngine, arts)

  private def validateArtifact(json: Json, ctx: String, e: Errors): Option[Artifact] =
    if !json.isObject then
      e += s"$ctx: must be an object"
      None
    else
      val c = json.hcursor
      val format = strField(c, "format", ctx, e)
      format.foreach(f => if f != "zip" then e += s"$ctx.format must be 'zip' (got $f)")
      val sizeBytes = longField(c, "sizeBytes", ctx, e)
      sizeBytes.foreach(s => if s <= 0 then e += s"$ctx.sizeBytes must be > 0 (got $s)")
      val sha256 = hex64Field(c, "sha256", ctx, e)
      val digest = hex64Field(c, "digest", ctx, e)
      val url = strField(c, "url", ctx, e)
      val mirror = optStr(c, "mirror")
      for
        f <- format
        s <- sizeBytes
        sh <- sha256
        dg <- digest
        u <- url
      yield Artifact(f, s, sh, dg, u, mirror)

  // ── 校验：listing ──────────────────────────────────────────────

  def validateListing(json: Json): Either[List[String], ListingDoc] =
    val e = Errors()
    if !json.isObject then
      e += "listing: top-level JSON must be an object"
      Left(e.result)
    else
      val c = json.hcursor
      val schema = intField(c, "schema", "listing", e)
      schema.foreach(s => if s != SchemaVersion then e += s"listing.schema must be $SchemaVersion (got $s)")
      val id = validPluginId(c, "id", "listing", e)
      val title = localizedTextField(c.downField("title").focus, "listing.title", e)
      val summary = localizedTextField(c.downField("summary").focus, "listing.summary", e)
      val description = localizedTextField(c.downField("description").focus, "listing.description", e)
      val kind = kindArray(c.downField("kind").focus, "listing.kind", e)
      val categories = stringArray(c.downField("categories").focus, "listing.categories", e)
      val tags = stringArray(c.downField("tags").focus, "listing.tags", e)
      c.downField("icon").focus match
        case None => ()
        case Some(j) if j.isNull || j.isString => ()
        case Some(_) => e += "listing.icon must be a string or null"
      val screenshotsErrors = c.downField("screenshots").focus match
        case None => Nil
        case Some(j) if j.isArray =>
          j.asArray.get.toList.zipWithIndex.flatMap { case (item, i) =>
            if !item.isObject || item.hcursor.downField("url").as[String].toOption.forall(_.trim.isEmpty) then
              List(s"listing.screenshots[$i] must be an object with non-empty url")
            else Nil
          }
        case Some(_) => List("listing.screenshots must be an array")
      screenshotsErrors.foreach(e += _)
      val linksErrors = c.downField("links").focus match
        case None => Nil
        case Some(j) if j.isNull => Nil
        case Some(j) if j.isObject => Nil
        case Some(_) => List("listing.links must be an object or null")
      linksErrors.foreach(e += _)
      val changelogErrors = c.downField("changelog").focus match
        case None => Nil
        case Some(j) if j.isNull => Nil
        case Some(j) if j.isString || j.isArray => Nil
        case Some(_) => List("listing.changelog must be a string, array or null")
      changelogErrors.foreach(e += _)
      val license = optStr(c, "license")
      val permissionsSummary =
        stringArrayOrNil(c.downField("permissionsSummary").focus, "listing.permissionsSummary", e)
      val extensions = c.downField("extensions").focus match
        case None => Nil
        case Some(j) if j.isNull => Nil
        case Some(j) if j.isArray =>
          j.asArray.get.toList.zipWithIndex.flatMap { case (item, i) =>
            item.asString match
              case Some(s) if ExtPattern.matches(s) => Some(s)
              case Some(s) =>
                e += s"listing.extensions[$i] invalid extension '$s' (lowercase, leading dot)"
                None
              case None =>
                e += s"listing.extensions[$i] must be a string"
                None
          }
        case Some(_) =>
          e += "listing.extensions must be an array"
          Nil
      val thirdParty = c.downField("thirdParty").focus match
        case None => List.empty[ThirdParty]
        case Some(j) if j.isNull => List.empty[ThirdParty]
        case Some(j) if j.isArray =>
          j.asArray.get.toList.zipWithIndex.flatMap { case (item, i) =>
            validateThirdParty(item, s"listing.thirdParty[$i]", e)
          }
        case Some(_) =>
          e += "listing.thirdParty must be an array"
          Nil
      val minEngine = optStr(c, "minEngine")
      val sizeBytes = optLongField(c, "sizeBytes", "listing", e)
      sizeBytes.foreach(s => if s < 0 then e += s"listing.sizeBytes must be >= 0 (got $s)")
      val publisher = validatePublisher(c.downField("publisher").focus, "listing.publisher", e)
      val updatedAt = strField(c, "updatedAt", "listing", e)
      val status = strField(c, "status", "listing", e)
      status.foreach(st =>
        if !KnownStatuses.contains(st) then
          e += s"listing.status must be one of ${KnownStatuses.mkString(", ")} (got $st)"
      )
      val installs = optLongField(c, "installs", "listing", e)
      installs.foreach(n => if n < 0 then e += s"listing.installs must be >= 0 (got $n)")
      val errs = e.result
      if errs.nonEmpty then Left(errs)
      else
        Right(
          ListingDoc(
            schema = schema.getOrElse(SchemaVersion),
            id = id.getOrElse(""),
            title = title.getOrElse(Json.Null),
            summary = summary.getOrElse(Json.Null),
            description = description.getOrElse(Json.Null),
            kind = kind.getOrElse(Nil),
            categories = categories.getOrElse(Nil),
            tags = tags.getOrElse(Nil),
            license = license,
            permissionsSummary = permissionsSummary,
            extensions = extensions,
            thirdParty = thirdParty,
            minEngine = minEngine,
            sizeBytes = sizeBytes,
            publisher = publisher.getOrElse(Publisher("", "", "", false)),
            updatedAt = updatedAt.getOrElse(""),
            status = status.getOrElse(""),
            installs = installs
          )
        )

  private def validateThirdParty(json: Json, ctx: String, e: Errors): Option[ThirdParty] =
    if !json.isObject then
      e += s"$ctx: must be an object"
      None
    else
      val c = json.hcursor
      val name = strField(c, "name", ctx, e)
      val version = strField(c, "version", ctx, e)
      val license = strField(c, "license", ctx, e)
      val url = strField(c, "url", ctx, e)
      val sha256 = optStr(c, "sha256")
      sha256.foreach(s => if !Hex64Pattern.matches(s) then e += s"$ctx.sha256 must be 64 lowercase hex chars (got $s)")
      val licenseFile = strField(c, "licenseFile", ctx, e)
      for
        n <- name
        v <- version
        l <- license
        u <- url
        lf <- licenseFile
      yield ThirdParty(n, v, l, u, sha256, lf)

  // ── 通用校验助手 ────────────────────────────────────────────────

  private final class Errors:
    private val buf = ListBuffer.empty[String]
    def +=(msg: String): Unit = buf += msg
    def result: List[String] = buf.toList

  private def strField(c: HCursor, name: String, ctx: String, e: Errors): Option[String] =
    c.downField(name).focus match
      case Some(j) if j.isString =>
        val s = j.asString.get.trim
        if s.isEmpty then
          e += s"$ctx.$name must be a non-empty string"
          None
        else Some(s)
      case Some(_) =>
        e += s"$ctx.$name must be a string"
        None
      case None =>
        e += s"$ctx.$name is required"
        None

  private def optStr(c: HCursor, name: String): Option[String] =
    c.downField(name).focus match
      case Some(j) if j.isString => j.asString.map(_.trim).filter(_.nonEmpty)
      case _ => None

  private def intField(c: HCursor, name: String, ctx: String, e: Errors): Option[Int] =
    c.downField(name).focus match
      case Some(j) if j.isNumber =>
        j.asNumber.flatMap(_.toInt) match
          case Some(v) => Some(v)
          case None =>
            e += s"$ctx.$name must be an integer"
            None
      case Some(_) =>
        e += s"$ctx.$name must be an integer"
        None
      case None =>
        e += s"$ctx.$name is required"
        None

  private def longField(c: HCursor, name: String, ctx: String, e: Errors): Option[Long] =
    c.downField(name).focus match
      case Some(j) if j.isNumber =>
        j.asNumber.flatMap(_.toLong) match
          case Some(v) => Some(v)
          case None =>
            e += s"$ctx.$name must be an integer"
            None
      case Some(_) =>
        e += s"$ctx.$name must be an integer"
        None
      case None =>
        e += s"$ctx.$name is required"
        None

  private def optLongField(c: HCursor, name: String, ctx: String, e: Errors): Option[Long] =
    c.downField(name).focus match
      case None => None
      case Some(j) if j.isNull => None
      case Some(j) if j.isNumber => j.asNumber.flatMap(_.toLong)
      case Some(_) =>
        e += s"$ctx.$name must be an integer or null"
        None

  private def arrField(c: HCursor, name: String, ctx: String, e: Errors): Option[List[Json]] =
    c.downField(name).focus match
      case Some(j) if j.isArray => Some(j.asArray.get.toList)
      case Some(_) =>
        e += s"$ctx.$name must be an array"
        None
      case None =>
        e += s"$ctx.$name is required"
        None

  private def validPluginId(c: HCursor, name: String, ctx: String, e: Errors): Option[String] =
    strField(c, name, ctx, e).flatMap { s =>
      if PluginIdPattern.matches(s) then Some(s)
      else
        e += s"$ctx.$name '$s' must match 1-64 chars of [a-z0-9.-]"
        None
    }

  private def hex64Field(c: HCursor, name: String, ctx: String, e: Errors): Option[String] =
    strField(c, name, ctx, e).flatMap { s =>
      if Hex64Pattern.matches(s) then Some(s)
      else
        e += s"$ctx.$name must be 64 lowercase hex chars (got $s)"
        None
    }

  private def kindArray(focus: Option[Json], ctx: String, e: Errors): Option[List[String]] =
    focus match
      case Some(j) if j.isArray =>
        val items = j.asArray.get.toList
        if items.isEmpty then
          e += s"$ctx must contain at least one of ${KnownKinds.mkString(", ")}"
          None
        else
          val vals = items.flatMap(_.asString).map(_.trim)
          val bad = vals.filterNot(KnownKinds.contains)
          if vals.size != items.size then
            e += s"$ctx items must be strings"
            None
          else if bad.nonEmpty then
            e += s"$ctx has unknown kind(s) ${bad.mkString(", ")} (allowed: ${KnownKinds.mkString(", ")})"
            None
          else if vals.distinct.size != vals.size then
            e += s"$ctx must not contain duplicates"
            None
          else Some(vals)
      case Some(_) =>
        e += s"$ctx must be an array of strings"
        None
      case None =>
        e += s"$ctx is required"
        None

  private def stringArray(focus: Option[Json], ctx: String, e: Errors): Option[List[String]] =
    focus match
      case Some(j) if j.isArray =>
        val items = j.asArray.get.toList
        val vals = items.flatMap(_.asString).map(_.trim)
        if vals.size != items.size then
          e += s"$ctx items must be strings"
          None
        else if vals.exists(_.isEmpty) then
          e += s"$ctx items must be non-empty strings"
          None
        else Some(vals)
      case Some(_) =>
        e += s"$ctx must be an array"
        None
      case None =>
        e += s"$ctx is required"
        None

  private def stringArrayOrNil(focus: Option[Json], ctx: String, e: Errors): List[String] =
    focus match
      case None => Nil
      case Some(j) if j.isNull => Nil
      case Some(j) if j.isArray =>
        val items = j.asArray.get.toList
        val vals = items.flatMap(_.asString).map(_.trim)
        if vals.size != items.size || vals.exists(_.isEmpty) then
          e += s"$ctx must be an array of non-empty strings"
          Nil
        else vals
      case Some(_) =>
        e += s"$ctx must be an array"
        Nil

  private def localizedTextField(focus: Option[Json], ctx: String, e: Errors): Option[Json] =
    focus match
      case Some(j) if j.isString && j.asString.exists(_.trim.nonEmpty) => Some(j)
      case Some(j) if j.isObject =>
        val vals = j.asObject.get.values.toList
        if vals.nonEmpty && vals.forall(v => v.isString && v.asString.exists(_.trim.nonEmpty)) then Some(j)
        else
          e += s"$ctx localized object must map language keys to non-empty strings"
          None
      case Some(_) =>
        e += s"$ctx must be a non-empty string or a localized object {en, zh}"
        None
      case None =>
        e += s"$ctx is required"
        None

  private def validatePublisher(focus: Option[Json], ctx: String, e: Errors): Option[Publisher] =
    focus match
      case Some(j) if j.isObject =>
        val c = j.hcursor
        val id = strField(c, "id", ctx, e)
        val displayName = strField(c, "displayName", ctx, e)
        val cls = strField(c, "class", ctx, e)
        cls.foreach(k =>
          if !KnownPublisherClasses.contains(k) then
            e += s"$ctx.class must be one of ${KnownPublisherClasses.mkString(", ")} (got $k)"
        )
        val verified = c.downField("verified").focus match
          case None => false
          case Some(v) if v.isBoolean => v.asBoolean.get
          case Some(_) =>
            e += s"$ctx.verified must be a boolean"
            false
        for
          i <- id
          d <- displayName
          k <- cls
        yield Publisher(i, d, k, verified)
      case Some(_) =>
        e += s"$ctx must be an object {id, displayName, class}"
        None
      case None =>
        e += s"$ctx is required"
        None

end PluginHubContract
