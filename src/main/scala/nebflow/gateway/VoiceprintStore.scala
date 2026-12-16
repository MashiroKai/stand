package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.shared.{NebflowLogger, PathUtil}

import java.util.UUID

/**
 * 本机声纹库（不绑引擎，示意 v2 画面 6 + 设计稿 §5「声纹放哪」）。
 *
 * 名单存 Stand 本机 `<dataRoot>/voiceprints.json`（原子写）：每条是
 * 名字、声纹向量、向量模型标识、来源录音、登记时间、用过的时长。换到不给向量的
 * 引擎，名单不丢，只是不自动认（有则用、无则降级）。
 *
 * 认人匹配（契约 §7，自托管引擎 补充事实口径）：
 *  1. 只比 `embeddingModel` **相同**的条目（现值 `campplus-54158b13`）；
 *  2. 向量为单位向量，点积即余弦——实现仍写通用余弦，不假设已归一化；
 *  3. 每个说话人取最高相似度且 ≥ 阈值（默认 0.6，实测起步值：认对中位 0.87、
 *     第二候选最高 0.57、未登记 < 0.58）的名单条目；
 *  4. 冲突：两个不同说话人都命中同一条声纹时，相似度较高者得名字，较低者保留
 *     原始标签（服务端「同一块里模型已分开的编号永不合并」硬规则的 Stand 侧对应物）。
 */
final case class VoiceprintEntry(
  id: String,
  name: String,
  embedding: Vector[Double],
  embeddingModel: String,
  speechS: Option[Double],
  sourceRecordingId: Option[String],
  sourceRecordingTitle: Option[String],
  registeredAtMs: Long
):

  /** 响应体形状（契约 §7）：向量不回传，只回维度。 */
  def asJson: Json = Json.obj(
    "id" -> id.asJson,
    "name" -> name.asJson,
    "embeddingModel" -> embeddingModel.asJson,
    "speechS" -> speechS.map(_.round).asJson,
    "sourceRecordingId" -> sourceRecordingId.asJson,
    "sourceRecordingTitle" -> sourceRecordingTitle.asJson,
    "registeredAtMs" -> registeredAtMs.asJson,
    "dims" -> embedding.length.asJson
  )

object VoiceprintEntry:

  def parse(j: Json): Option[VoiceprintEntry] =
    val c = j.hcursor
    for
      id <- c.downField("id").as[String].toOption
      name <- c.downField("name").as[String].toOption
      model <- c.downField("embeddingModel").as[String].toOption
      vec <- c.downField("embedding").as[List[Double]].toOption
      if vec.nonEmpty
    yield VoiceprintEntry(
      id,
      name,
      vec.toVector,
      model,
      c.downField("speechS").as[Double].toOption,
      c.downField("sourceRecordingId").as[String].toOption,
      c.downField("sourceRecordingTitle").as[String].toOption,
      c.downField("registeredAtMs").as[Long].toOption.getOrElse(0L)
    )

object VoiceprintStore:

  private val logger = NebflowLogger.forName("nebflow.recording.voiceprint")

  def storePath: os.Path = PathUtil.dataRoot / "voiceprints.json"

  // ── 存取 ─────────────────────────────────────────────────────────────────

  def list(): IO[List[VoiceprintEntry]] =
    IO.blocking {
      if !os.exists(storePath) then Nil
      else
        parse(os.read(storePath)).toOption
          .flatMap(_.hcursor.downField("voiceprints").as[List[Json]].toOption)
          .getOrElse(Nil)
          .flatMap(VoiceprintEntry.parse)
    }.handleError(_ => Nil)

  private def save(entries: List[VoiceprintEntry]): IO[Unit] =
    AtomicJson.write(storePath, Json.obj("voiceprints" -> entries.map(_.toFileJson).asJson).noSpaces)

  extension (e: VoiceprintEntry)

    private def toFileJson: Json =
      e.asJson.deepMerge(Json.obj("embedding" -> e.embedding.toList.asJson))

  /** 新增（改名顺手登记与声纹管理窗共用）。返回落库后的条目（带 id）。 */
  def add(entry: VoiceprintEntry): IO[VoiceprintEntry] =
    for
      existing <- list()
      id = if entry.id.nonEmpty then entry.id else s"vp-${UUID.randomUUID().toString.take(8)}"
      saved = entry.copy(id = id)
      _ <- save(existing :+ saved)
    yield saved

  /** 改名（认错时点名字改回来）。 */
  def rename(id: String, name: String): IO[Option[VoiceprintEntry]] =
    for
      existing <- list()
      updated = existing.map(e => if e.id == id then e.copy(name = name) else e)
      hit = existing.find(_.id == id)
      _ <- if hit.isDefined then save(updated) else IO.unit
    yield hit.map(_.copy(name = name))

  def remove(id: String): IO[Boolean] =
    for
      existing <- list()
      kept = existing.filterNot(_.id == id)
      removed = kept.length < existing.length
      _ <- if removed then save(kept) else IO.unit
    yield removed

  // ── 匹配 ─────────────────────────────────────────────────────────────────

  /** 通用余弦相似度（零向量安全；实现不假设单位向量——自托管引擎 向量恰好是单位向量）。 */
  def cosineSimilarity(a: Vector[Double], b: Vector[Double]): Double =
    if a.isEmpty || b.isEmpty || a.length != b.length then 0.0
    else
      var dot = 0.0
      var na = 0.0
      var nb = 0.0
      var i = 0
      while i < a.length do
        dot += a(i) * b(i)
        na += a(i) * a(i)
        nb += b(i) * b(i)
        i += 1
      if na == 0.0 || nb == 0.0 then 0.0
      else dot / (math.sqrt(na) * math.sqrt(nb))

  /**
   * 给一个说话人向量挑名单里最像的人：**只比同 `embeddingModel`** 的条目；
   * 最高且 ≥ 阈值才返回（纯函数，单测钉 0.6 边界与跨 model 不误匹配）。
   */
  def bestMatch(
    embedding: Vector[Double],
    embeddingModel: String,
    entries: List[VoiceprintEntry],
    threshold: Double
  ): Option[(VoiceprintEntry, Double)] =
    entries
      .filter(_.embeddingModel == embeddingModel)
      .map(e => (e, cosineSimilarity(embedding, e.embedding)))
      .filter(_._2 >= threshold)
      .sortBy(-_._2)
      .headOption

  /**
   * 自动认人（转写完成时，契约 §7）：输入引擎返回的 speaker_profiles 与名单；
   * 输出「说话人标签 → 声纹条目 id」。冲突规则：多个标签命中同一条声纹 ⇒ 只留
   * 相似度最高者，其余保留原始标签（调用方不改名）。
   */
  def autoAssign(
    profiles: List[SpeakerProfileData],
    entries: List[VoiceprintEntry],
    threshold: Double
  ): Map[String, String] =
    val perLabel: List[(String, VoiceprintEntry, Double)] =
      profiles.flatMap { p =>
        bestMatch(p.embedding, p.embeddingModel, entries, threshold).map(m => (p.speaker, m._1, m._2))
      }
    // 同一声纹条目被多个标签命中 ⇒ 只留相似度最高的那个标签（较低者不改名）。
    val winners = perLabel
      .groupBy(_._2.id)
      .values
      .toList
      .map(claims => claims.maxBy(_._3))
    winners.map(w => (w._1, w._2.id)).toMap
  end autoAssign

end VoiceprintStore
