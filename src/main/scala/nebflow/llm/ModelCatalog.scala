package nebflow.llm

import io.circe.{Json, parser}
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.time.LocalDate

import scala.util.control.NonFatal

/**
 * 内置模型能力目录的一条记录。
 *
 * `vision = false` 表示目录未标注识图能力（不是「不支持」结论）；界面只在
 * `vision == true` 时显示徽标。
 */
final case class CatalogEntry(context: Option[Long], maxOutput: Option[Long], vision: Boolean)

/**
 * 模型能力目录（按需查询的纯数据面：只读本地种子、零出站、零持久化）。
 *
 * 匹配规则（与 `scripts/update-model-catalog.mjs` 的投影规则配套）：
 *   - 规范化见 [[ModelCatalog.candidateKeys]]；候选键按固定顺序逐个尝试，
 *     **首个命中即返回**，不做模糊 / 子串 / 相似度匹配；`-latest` 不剥离。
 *   - 目录值只作展示 / 预填参考，绝不写入 `modelMaxContext`（那仍只来自 provider
 *     `/models` 实时上报）。
 *
 * 资源缺失或损坏时降级为空目录（`lookup` 一律 `None`）并 warn 一次，不抛异常。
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

  private val logger = NebflowLogger.forName("nebflow.llm.model-catalog")

  /** 打包种子资源名（`src/main/resources/model-catalog.json` → classpath 根）。 */
  val ResourceName = "model-catalog.json"

  /** 目录数量阈值（与 `scripts/update-model-catalog.mjs` 的 `MIN_MODEL_COUNT` 对齐）。 */
  val MinCatalogEntries = 1500

  /**
   * 数据源注入面：本批只提供 classpath 种子（[[ClasspathSeed]]）；后续批（B2 的
   * dataRoot 缓存 / 联网刷新）经 [[install]] 替换当前生效目录，而不用改动查询面与
   * 路由。本批不实现缓存读写与任何联网。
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

  @volatile private var injected: Option[ModelCatalog] = None

  /** 当前生效目录（缺省 = classpath 种子；B2 注入后可叠加 dataRoot 缓存层）。 */
  def current: ModelCatalog = injected.getOrElse(seedCatalog)

  /** 注入一个数据源目录（供后续缓存层 / 测试使用；不触碰网络与磁盘）。 */
  def install(catalog: ModelCatalog): Unit = injected = Some(catalog)

  /** 恢复到 classpath 种子。 */
  def resetToSeed(): Unit = injected = None

  def lookup(rawId: String): Option[CatalogEntry] = current.lookup(rawId)

  def resolve(rawId: String): Option[(String, CatalogEntry)] = current.resolve(rawId)

  def entryCount: Int = current.entryCount

  // ── 资源解析 ────────────────────────────────────────────────────────────

  private[llm] def parseResource(text: String): Either[String, Map[String, CatalogEntry]] =
    parser.parse(text).left.map(_.message).flatMap(parseCatalogJson)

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
