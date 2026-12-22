package nebflow.llm

import io.circe.syntax.*
import io.circe.{Json, JsonObject, parser}
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicReference

import scala.util.control.NonFatal

/**
 * 内置模型能力目录的一条记录。
 *
 * `vision = false` 表示目录未标注识图能力（不是「不支持」结论）；界面只在
 * `vision == true` 时显示徽标。
 */
final case class CatalogEntry(context: Option[Long], maxOutput: Option[Long], vision: Boolean)

/** 目录文档元数据（MIT 许可声明随种子与 dataRoot 缓存一并保留）。 */
final case class CatalogMeta(
  schema: Int,
  source: String,
  license: String,
  sourceCopyright: String,
  fetchedAt: String,
  sourceSha256: String
)

/** 投影结果：条目表 + 供原子写入缓存的确定性 JSON 文本。 */
final case class ProjectedCatalog(meta: CatalogMeta, entries: Map[String, CatalogEntry], jsonText: String)

/**
 * 模型能力目录（查询面：读当前生效目录快照）。
 *
 * 生效目录优先级（B2，作者 2026-12-15 裁定 2）：有效 dataRoot 缓存
 * （`<dataRoot>/model-catalog.json`）＞ 打包种子（classpath `model-catalog.json`）。
 * 缓存缺失 / 损坏 / schema 不符 / 空表一律降级到种子并 warn（节流），绝不抛异常。
 *
 * 匹配规则（与 `scripts/update-model-catalog.mjs` 的投影规则配套）：
 *   - 规范化见 [[ModelCatalog.candidateKeys]]；候选键按固定顺序逐个尝试，
 *     **首个命中即返回**，不做模糊 / 子串 / 相似度匹配；`-latest` 不剥离。
 *   - 目录值只作展示 / 预填参考，绝不写入 `modelMaxContext`（那仍只来自 provider
 *     `/models` 实时上报）。
 */
final class ModelCatalog(private val entries: Map[String, CatalogEntry]):

  /** 按候选键顺序解析：返回命中的目录键与条目。 */
  def resolve(rawId: String): Option[(String, CatalogEntry)] =
    ModelCatalog
      .candidateKeys(rawId)
      .iterator
      .map(key => entries.get(key).map(key -> _))
      .collectFirst { case Some(hit) => hit }

  /** 查询条目；未命中返回 `None`（不是错误）。 */
  def lookup(rawId: String): Option[CatalogEntry] = resolve(rawId).map(_._2)

  def entryCount: Int = entries.size

  def keys: Set[String] = entries.keySet

object ModelCatalog:

  private val logger = NebflowLogger.forName("stand.llm.model-catalog")

  /** 打包种子资源名（`src/main/resources/model-catalog.json` → classpath 根）。 */
  val ResourceName = "model-catalog.json"

  /** dataRoot 缓存文件名（与种子同 schemata；精确匹配，不读 `*.tmp.*` 残迹）。 */
  val CacheFileName = "model-catalog.json"

  /** 目录数量阈值（与 `scripts/update-model-catalog.mjs` 的 `MIN_MODEL_COUNT` 对齐）。 */
  val MinCatalogEntries = 1500

  val CatalogSchema = 1
  val CatalogLicense = "MIT"
  val CatalogSourceCopyright = "Copyright (c) 2025 models.dev"
  val DefaultSourceUrl = "https://models.dev/api.json"

  /**
   * dataRoot 缓存路径：**每次现读** `PathUtil.dataRoot`（可被 `setDataRoot` /
   * `--home` 换根，不在 object 初始化时快照）。
   */
  def cachePath: os.Path = PathUtil.dataRoot / CacheFileName

  /**
   * 数据源注入面：本批只提供 classpath 种子（[[ClasspathSeed]]）；测试与刷新器经
   * [[install]] / [[installSnapshot]] 替换当前生效目录，而不用改动查询面与路由。
   */
  trait Source:
    def entries: Map[String, CatalogEntry]

  /** classpath 种子数据源：首次访问 lazy 解析（解析失败降级为空表并 warn 一次）。 */
  object ClasspathSeed extends Source:

    lazy val entries: Map[String, CatalogEntry] =
      val stream = Option(getClass.getClassLoader.getResourceAsStream(ResourceName))
      stream match
        case None =>
          logger.warnSync(s"model-catalog: classpath resource '$ResourceName' is missing; catalog disabled")
          Map.empty
        case Some(in) =>
          try
            val text = new String(in.readAllBytes(), StandardCharsets.UTF_8)
            parseResource(text) match
              case Right(map) => map
              case Left(err) =>
                logger.warnSync(s"model-catalog: failed to parse '$ResourceName' ($err); catalog disabled")
                Map.empty
          catch
            case NonFatal(e) =>
              logger.warnSync(s"model-catalog: failed to load '$ResourceName' (${e.getMessage}); catalog disabled")
              Map.empty
          finally in.close()

  private lazy val seedCatalog: ModelCatalog = new ModelCatalog(ClasspathSeed.entries)

  private final case class DiskSnapshot(rootKey: String, catalog: ModelCatalog)

  private val diskSnap = new AtomicReference[DiskSnapshot](null)

  @volatile private var injected: Option[ModelCatalog] = None

  private val warnStamps = new java.util.concurrent.ConcurrentHashMap[String, java.lang.Long]()

  private def warnThrottled(key: String, msg: String): Unit =
    val now = System.currentTimeMillis()
    val prev = warnStamps.get(key)
    if prev == null || now - prev > 60_000L then
      warnStamps.put(key, now)
      logger.warnSync(msg)

  /** 当前生效目录（缺省 = dataRoot 缓存 ＞ classpath 种子；dataRoot 变化时重新分层加载）。 */
  def current: ModelCatalog =
    injected match
      case Some(c) => c
      case None => loadEffective()

  private def loadEffective(): ModelCatalog = synchronized {
    val root = PathUtil.dataRoot
    val key = root.toString
    val snap = diskSnap.get()
    if snap != null && snap.rootKey == key then snap.catalog
    else
      val catalog = readCacheCatalog(root / CacheFileName).getOrElse(seedCatalog)
      diskSnap.set(DiskSnapshot(key, catalog))
      catalog
  }

  /** 读取 dataRoot 缓存；缺失/损坏/无效返回 None（调用方降级种子）。 */
  private def readCacheCatalog(path: os.Path): Option[ModelCatalog] =
    try
      if !os.exists(path) then None
      else
        val text = os.read(path)
        parseCacheText(text) match
          case Right(entries) => Some(new ModelCatalog(entries))
          case Left(err) =>
            warnThrottled(
              s"cache-invalid:$err",
              s"model-catalog: ignoring dataRoot cache '${path.last}' ($err); falling back to packaged seed"
            )
            None
    catch
      case NonFatal(e) =>
        warnThrottled(
          s"cache-io:${e.getClass.getSimpleName}",
          s"model-catalog: failed to read dataRoot cache '${path.last}' (${e.getClass.getSimpleName}); falling back to packaged seed"
        )
        None

  /** 注入一个数据源目录（供测试使用；不触碰网络与磁盘）。 */
  def install(catalog: ModelCatalog): Unit = injected = Some(catalog)

  /** 刷新成功后热切换内存快照（缓存写失败也换新；下次进程回退旧缓存/种子）。 */
  def installSnapshot(catalog: ModelCatalog): Unit =
    injected = None
    diskSnap.set(DiskSnapshot(PathUtil.dataRoot.toString, catalog))

  /** 恢复到默认分层加载（dataRoot 缓存 ＞ 种子；清掉内存快照后重读）。 */
  def resetToSeed(): Unit =
    injected = None
    diskSnap.set(null)

  /** 强制下一条查询重新分层加载磁盘（测试在替换缓存文件后调用）。 */
  def reload(): Unit =
    injected = None
    diskSnap.set(null)

  def lookup(rawId: String): Option[CatalogEntry] = current.lookup(rawId)

  def resolve(rawId: String): Option[(String, CatalogEntry)] = current.resolve(rawId)

  def entryCount: Int = current.entryCount

  /** 批量解析：只包含命中的原始 id（未命中 id 不出现，不缓存失败状态）。 */
  def resolveAll(ids: List[String]): Map[String, (String, CatalogEntry)] =
    val cat = current
    ids.distinct.flatMap(raw => cat.resolve(raw).map(raw -> _)).toMap

  // ── 资源解析 ────────────────────────────────────────────────────────────

  private[llm] def parseResource(text: String): Either[String, Map[String, CatalogEntry]] =
    parser.parse(text).left.map(_.message).flatMap(parseCatalogJson)

  /** 解析 dataRoot 缓存文档：schema 必须为 1、models 为非空对象、条目合法。 */
  private[llm] def parseCacheText(text: String): Either[String, Map[String, CatalogEntry]] =
    parser.parse(text).left.map(_.message).flatMap { json =>
      json.asObject match
        case None => Left("top-level JSON is not an object")
        case Some(top) =>
          val schemaOk = top("schema").flatMap(_.asNumber).flatMap(_.toInt).contains(CatalogSchema)
          if !schemaOk then Left(s"unsupported schema ${top("schema").map(_.noSpaces).getOrElse("missing")}")
          else
            top("models").flatMap(_.asObject) match
              case None => Left("missing 'models' object")
              case Some(models) if models.isEmpty => Left("'models' object is empty")
              case _ =>
                parseCatalogJson(json).flatMap { m =>
                  if m.isEmpty then Left("'models' object is empty") else Right(m)
                }
    }

  private[llm] def parseCatalogJson(json: Json): Either[String, Map[String, CatalogEntry]] =
    json.asObject match
      case None => Left("top-level JSON is not an object")
      case Some(top) =>
        top("models").flatMap(_.asObject) match
          case None => Left("missing 'models' object")
          case Some(models) =>
            val parsed = models.toList.map { case (id, value) => parseEntry(id, value) }
            parsed.collectFirst { case Left(err) => err } match
              case Some(err) => Left(err)
              case None => Right(parsed.collect { case Right(entry) => entry }.toMap)

  private def parseEntry(id: String, value: Json): Either[String, (String, CatalogEntry)] =
    value.asObject match
      case None => Left(s"entry '$id' is not an object")
      case Some(obj) =>
        def positive(field: String): Either[String, Option[Long]] =
          obj(field) match
            case None => Right(None)
            case Some(j) =>
              j.asNumber.flatMap(_.toLong).filter(_ > 0L) match
                case Some(n) => Right(Some(n))
                case None => Left(s"entry '$id' has invalid '$field'")
        for
          ctx <- positive("context")
          maxOut <- positive("maxOutput")
          vision <- obj("vision") match
            case None => Right(false)
            case Some(j) if j.isBoolean => Right(j.asBoolean.getOrElse(false))
            case Some(_) => Left(s"entry '$id' has invalid 'vision'")
        yield id -> CatalogEntry(ctx, maxOut, vision)

  // ── 投影（models.dev api.json → 目录文档；与 scripts/update-model-catalog.mjs 同规则）──

  private val ProjectionDigitDot = """(\d)\.(?=\d)""".r

  /** 投影用规范化：去空白、小写、数字间点号 → 连字符（不含前缀/日期剥离）。 */
  private[llm] def normalizeModelId(rawId: String): String =
    ProjectionDigitDot.replaceAllIn(rawId.trim.toLowerCase(java.util.Locale.ROOT), "$1-")

  private def positiveLong(json: Json): Option[Long] =
    json.asNumber.flatMap { n =>
      n.toLong
        .filter(_ > 0L)
        .orElse(scala.util.Try(n.toDouble.toLong).toOption.filter(_ > 0L))
    }

  private def entryHasVision(model: JsonObject): Boolean =
    val attachment = model("attachment").flatMap(_.asBoolean).contains(true)
    val hasImageModality = model("modalities")
      .flatMap(_.asObject)
      .flatMap(_("input"))
      .flatMap(_.asArray)
      .exists(_.exists(_.asString.exists(_.contains("image"))))
    attachment || hasImageModality

  /**
   * 把 models.dev `api.json`（provider → {models: {...}}）投影成目录文档（单源规则与
   * `scripts/update-model-catalog.mjs` 对齐）：
   *   - 跳过 id 含 `/` 的网关 / 转售商条目；id 小写、数字间点号 → 连字符；
   *   - 同键合并：context / maxOutput 取首个非空，vision 任一 true 即 true；
   *   - vision 只在 true 时写；缺字段省略；provider 键排序后合并，models 排序输出；
   *   - 元数据固定保留 license=MIT / sourceCopyright / source / fetchedAt / sourceSha256。
   */
  def projectRaw(
    rawJson: Json,
    source: String = DefaultSourceUrl,
    fetchedAt: String = LocalDate.now(java.time.ZoneOffset.UTC).toString,
    sourceSha256: String = ""
  ): Either[String, ProjectedCatalog] =
    rawJson.asObject match
      case None => Left("source is not a provider-keyed JSON object")
      case Some(top) =>
        val acc = scala.collection.mutable.HashMap.empty[String, (Option[Long], Option[Long], Boolean)]
        for
          providerId <- top.keys.toList.sorted
          provider <- top(providerId).flatMap(_.asObject).toList
          modelsObj <- provider("models").flatMap(_.asObject).toList
          modelKey <- modelsObj.keys.toList.sorted
          modelJson <- modelsObj(modelKey).toList
          modelObj <- modelJson.asObject.toList
        do
          val rawId = modelObj("id").flatMap(_.asString).map(_.trim).filter(_.nonEmpty).getOrElse(modelKey)
          if !rawId.contains("/") then
            val id = normalizeModelId(rawId)
            if id.nonEmpty then
              val needCtx = modelObj("limit").flatMap(_.asObject).flatMap(_("context")).flatMap(positiveLong)
              val needOut = modelObj("limit").flatMap(_.asObject).flatMap(_("output")).flatMap(positiveLong)
              val vision = entryHasVision(modelObj)
              val prev = acc.getOrElse(id, (None, None, false))
              acc.update(id, (prev._1.orElse(needCtx), prev._2.orElse(needOut), prev._3 || vision))
        val sortedIds = acc.keys.toList.sorted
        val entries = sortedIds.map(id => id -> CatalogEntry(acc(id)._1, acc(id)._2, acc(id)._3)).toMap
        val modelsJson = Json.fromJsonObject(
          JsonObject.fromIterable(sortedIds.map { id =>
            val (ctx, maxOut, vision) = acc(id)
            val fields = List(
              ctx.map(v => "context" -> v.asJson),
              maxOut.map(v => "maxOutput" -> v.asJson),
              Option.when(vision)("vision" -> true.asJson)
            ).flatten
            id -> Json.fromJsonObject(JsonObject.fromIterable(fields))
          })
        )
        val meta = CatalogMeta(CatalogSchema, source, CatalogLicense, CatalogSourceCopyright, fetchedAt, sourceSha256)
        val doc = Json.fromJsonObject(
          JsonObject.fromIterable(
            List(
              "schema" -> CatalogSchema.asJson,
              "source" -> source.asJson,
              "license" -> CatalogLicense.asJson,
              "sourceCopyright" -> CatalogSourceCopyright.asJson,
              "fetchedAt" -> fetchedAt.asJson,
              "sourceSha256" -> sourceSha256.asJson,
              "models" -> modelsJson
            )
          )
        )
        Right(ProjectedCatalog(meta, entries, doc.noSpaces + "\n"))
    end match

  // ── 匹配规则（§3.1）──────────────────────────────────────────────────────

  private val DigitDot = """(\d)\.(?=\d)""".r
  private val TailYmd = """^(.+)-(\d{8})$""".r
  private val TailIso = """^(.+)-(\d{4})-(\d{2})-(\d{2})$""".r
  private val TailMdd = """^(.+)-(\d{4})$""".r

  /** 规则 1–3：去首尾空白、转小写、剥前导 `~`、数字间点号 → 连字符。 */
  private def normalize(rawId: String): String =
    val lower = rawId.trim.toLowerCase(java.util.Locale.ROOT)
    val noTilde = if lower.startsWith("~") then lower.drop(1) else lower
    DigitDot.replaceAllIn(noTilde, "$1-")

  /** 规则 4：只按最后一个 `:` 切一次（`:latest` / `:free` / `:batch` 等标签）。 */
  private def stripLastTag(value: String): Option[String] =
    val idx = value.lastIndexOf(':')
    if idx > 0 then Some(value.substring(0, idx)) else None

  /** 规则 5：逐级剥离前导 `/` 路径段（不维护逐家白名单）。 */
  private def prefixTrims(value: String): List[String] =
    val segments = value.split("/", -1)
    if segments.length <= 1 then List(value)
    else segments.indices.map(i => segments.drop(i).mkString("/")).filter(_.nonEmpty).toList

  /** 规则 6：日期后缀候选（本形在前，剥离结果在后；`-latest` 等不在此列）。 */
  private def dateVariants(base: String): List[String] =
    base match
      case TailYmd(stem, ymd) if stem.nonEmpty && validYmd(ymd) => List(base, stem)
      case TailIso(stem, y, m, d) if stem.nonEmpty && validDate(y.toInt, m.toInt, d.toInt) => List(base, stem)
      case TailMdd(stem, mdd) if stem.length >= 4 && validMdd(mdd) => List(base, stem)
      case _ => List(base)

  private def validYmd(ymd: String): Boolean =
    validDate(ymd.substring(0, 4).toInt, ymd.substring(4, 6).toInt, ymd.substring(6, 8).toInt)

  private def validMdd(mdd: String): Boolean =
    // 年份取闰年 2024：允许 0229 作为合法月日。
    validDate(2024, mdd.substring(0, 2).toInt, mdd.substring(2, 4).toInt)

  private def validDate(year: Int, month: Int, day: Int): Boolean =
    try
      LocalDate.of(year, month, day)
      true
    catch case _: java.time.DateTimeException => false

  /**
   * 候选键（纯函数）：按顺序生成，调用方首个命中即返回。
   *
   * 顺序：形式集合 = [去空白小写+点号规范（+剥 `~`）的原形, 去掉尾部 `:tag` 的形]；
   * 对每个形式逐级剥前导路径段；每个前缀形态依次产出（本形, 日期后缀剥离形）。
   * 去重保序；不做模糊 / 子串 / 相似度匹配，`-latest` 不剥离。
   * 网关别名（如 `UTSC/deepseek-flash`）经前缀剥离后命中厂商规范 id `deepseek-flash`。
   */
  def candidateKeys(rawId: String): List[String] =
    val normalized = normalize(rawId)
    if normalized.isEmpty then Nil
    else
      val forms = scala.collection.mutable.LinkedHashSet.empty[String]
      forms.add(normalized)
      stripLastTag(normalized).foreach(forms.add)
      val seen = scala.collection.mutable.LinkedHashSet.empty[String]
      for
        form <- forms
        base <- prefixTrims(form)
        key <- dateVariants(base)
      do if key.nonEmpty then seen.add(key)
      seen.toList

end ModelCatalog
