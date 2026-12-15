package nebflow.shared

import io.circe.syntax.*
import io.circe.{Decoder, Encoder, Json}

/**
 * Generic bound object descriptor appended to `SessionMeta` as `boundTarget`
 * (bound-temp-session standard §2).
 *
 * Field rules are shared by all object types (`doc` / `bot` / `image` / `task`):
 *   - `type` & `ref` are immutable after binding;
 *   - `anchor` may be updated as the selection/position changes;
 *   - `name` follows the object display name;
 *   - `params` carries type-specific knobs registered in the standard §6/§10;
 *   - `projectId` is optional.
 */
final case class BoundTarget(
  `type`: String,
  ref: String,
  device: Option[String],
  name: String,
  anchor: Option[Json],
  params: Map[String, Json] = Map.empty,
  projectId: Option[String] = None
):
  def isDoc: Boolean = `type`.trim.equalsIgnoreCase(BoundTarget.TypeDoc)
  def isBot: Boolean = `type`.trim.equalsIgnoreCase(BoundTarget.TypeBot)

  /** Lead word for naming (`问 · <name>`, `设计 · <name>`) per standard §3. */
  def nameVerb: String =
    `type`.trim.toLowerCase match
      case BoundTarget.TypeDoc => "问"
      case BoundTarget.TypeBot => "设计"
      case _ => "问"

  def displaySessionName: String =
    val clean = Option(name).map(_.trim).getOrElse("")
    if clean.isEmpty then nameVerb else s"$nameVerb · $clean"

  /** Registered doc-class params: `shortDocMaxChars` (default 8000), `selectionWindowChars` (default 1000, cap 2000). */
  def shortDocMaxChars: Int =
    params
      .get(BoundTarget.ParamShortDocMaxChars)
      .flatMap(_.asNumber)
      .flatMap(_.toInt)
      .filter(_ > 0)
      .getOrElse(BoundTarget.DefaultShortDocMaxChars)
      .min(BoundTarget.MaxShortDocMaxChars)

  def selectionWindowChars: Int =
    params
      .get(BoundTarget.ParamSelectionWindowChars)
      .flatMap(_.asNumber)
      .flatMap(_.toInt)
      .filter(_ > 0)
      .getOrElse(BoundTarget.DefaultSelectionWindowChars)
      .min(BoundTarget.MaxSelectionWindowChars)

  /** Update `anchor` only (field discipline: `type`/`ref` immutable). */
  def withAnchor(next: Option[Json]): BoundTarget = copy(anchor = next)

  /** Merge extra registered params. */
  def withParams(extra: Map[String, Json]): BoundTarget =
    copy(params = params ++ extra)

object BoundTarget:
  val TypeDoc: String = "doc"
  val TypeBot: String = "bot"
  val TypeImage: String = "image"
  val TypeTask: String = "task"

  val ParamShortDocMaxChars: String = "shortDocMaxChars"
  val ParamSelectionWindowChars: String = "selectionWindowChars"

  val DefaultShortDocMaxChars: Int = 8000
  val MaxShortDocMaxChars: Int = 8000
  val DefaultSelectionWindowChars: Int = 1000
  val MaxSelectionWindowChars: Int = 2000

  given Encoder[BoundTarget] = Encoder.instance { t =>
    Json
      .obj(
        "type" -> t.`type`.asJson,
        "ref" -> t.ref.asJson,
        "device" -> t.device.asJson,
        "name" -> t.name.asJson,
        "anchor" -> t.anchor.getOrElse(Json.Null),
        "params" -> Json.fromFields(t.params.toList.sortBy(_._1))
      )
      .deepMerge(t.projectId.fold(Json.obj())(p => Json.obj("projectId" -> p.asJson)))
  }

  given Decoder[BoundTarget] = Decoder.instance { c =>
    for
      typ <- c.downField("type").as[String]
      ref <- c.downField("ref").as[String]
      device <- c.downField("device").as[Option[String]]
      name <- c.downField("name").as[Option[String]].map(_.getOrElse(""))
      anchor <- c.downField("anchor").as[Option[Json]].map(_.filterNot(_.isNull))
      params <- c.downField("params").as[Option[Map[String, Json]]].map(_.getOrElse(Map.empty))
      projectId <- c.downField("projectId").as[Option[String]]
    yield BoundTarget(typ, ref, device.map(_.trim).filter(_.nonEmpty), name, anchor, params, projectId)
  }

  def doc(
    ref: String,
    device: Option[String],
    name: String,
    anchor: Option[Json],
    params: Map[String, Json] = Map.empty,
    projectId: Option[String] = None
  ): BoundTarget =
    BoundTarget(TypeDoc, ref, device, name, anchor, params, projectId)

  /** Normalize a document reference for path comparison on the wire (slashes + trim). */
  def normalizeDocRef(raw: String): String =
    val s = Option(raw).getOrElse("").trim.replace('\\', '/')
    if s.startsWith("/") then s else s

end BoundTarget
