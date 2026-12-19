package nebflow.core.plugin

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.AtomicJson
import nebflow.shared.{NebflowLogger, PathUtil}

/**
 * Canvas viewer user preferences (`nebflow.json → plugins.viewerPrefs`, M1a).
 *
 * Shape:
 * {{{
 * "plugins": {
 *   "viewerPrefs": {
 *     "enabled": { "<plugin>": { "<viewerId>": false } },   // absent = true
 *     "openWith": { ".gds": "builtin" | "<plugin>/<viewerId>" }
 *   }
 * }
 * }}}
 *
 * - `enabled`: per-viewer Canvas switch (panel toggle). Off = the viewer no
 *   longer claims its extensions; matching falls through to the next viewer /
 *   built-in viewer. Pure user preference — package bytes never change.
 * - `openWith`: "用其他方式打开" memory keyed by extension. `"builtin"` forces the
 *   built-in viewer; `"<plugin>/<viewerId>"` pins one plugin viewer; absent =
 *   default priority chain.
 *
 * Reads are hot (every call parses the config file — small); writes are atomic
 * (`AtomicJson.writeSyncRestricted`) and invalidate the registry scan cache
 * (though the scan cache signature does not include nebflow.json, the
 * normalized viewer manifest carries `enabled`/`effective` read at manifest
 * build time, so REST consumers see the new state once the cache is dropped).
 */
object PluginViewerPrefs:

  private val logger = NebflowLogger.forName("stand.plugin.viewerPrefs")

  private def configPath: os.Path = PathUtil.configJsonReadPath(PathUtil.dataRoot)
  private def writePath: os.Path = PathUtil.configJsonWritePath(PathUtil.dataRoot)

  private def readRoot: Option[JsonObject] =
    val p = configPath
    if !os.exists(p) then None
    else io.circe.parser.parse(os.read(p)).toOption.flatMap(_.asObject)

  private def viewerPrefsObj: Option[JsonObject] =
    readRoot
      .flatMap(_.apply("plugins"))
      .flatMap(_.asObject)
      .flatMap(_.apply("viewerPrefs"))
      .flatMap(_.asObject)

  /** plugin → viewerId → enabled (only explicitly-declared entries). */
  def enabledTable: Map[String, Map[String, Boolean]] =
    viewerPrefsObj
      .flatMap(_.apply("enabled"))
      .flatMap(_.asObject)
      .map { obj =>
        obj.toMap.flatMap { case (plugin, v) =>
          v.asObject
            .map(_.toMap.collect { case (id, b) if b.isBoolean => id -> b.asBoolean.get })
            .filter(_.nonEmpty)
            .map(plugin -> _)
        }
      }
      .getOrElse(Map.empty)

  /** Per-viewer enable state; absent = enabled (default true). */
  def viewerEnabled(plugin: String, viewerId: String): Boolean =
    enabledTable.get(plugin).flatMap(_.get(viewerId)).getOrElse(true)

  /** ext (normalized lowercase with leading dot) → pinned choice. */
  def openWithTable: Map[String, String] =
    viewerPrefsObj
      .flatMap(_.apply("openWith"))
      .flatMap(_.asObject)
      .map { obj =>
        obj.toMap
          .collect {
            case (ext, v) if v.isString && v.asString.exists(_.trim.nonEmpty) =>
              normalizeExt(ext) -> v.asString.get.trim
          }
          .collect { case (Some(k), v) => k -> v }
      }
      .getOrElse(Map.empty)

  def openWithForExt(ext: String): Option[String] =
    normalizeExt(ext).flatMap(openWithTable.get)

  def normalizeExt(raw: String): Option[String] =
    val t = raw.trim.toLowerCase(java.util.Locale.ROOT)
    if t.isEmpty then None
    else Some(if t.startsWith(".") then t else "." + t)

  /** Neutral choice value = back to the default priority chain. */
  val BuiltInChoice: String = "builtin"

  /** Set/toggle one viewer's Canvas switch. `None` on `enabled` = toggle current. */
  def setViewerEnabled(
    plugin: String,
    viewerId: String,
    enabled: Option[Boolean]
  ): IO[Either[String, Boolean]] =
    IO.blocking {
      if plugin.trim.isEmpty || viewerId.trim.isEmpty then Left("plugin and viewer id are required")
      else
        val target = enabled.getOrElse(!viewerEnabled(plugin, viewerId))
        mutate { rpOpt =>
          val rp = rpOpt.getOrElse(JsonObject.empty)
          val enabledObj = rp("enabled").flatMap(_.asObject).getOrElse(JsonObject.empty)
          val pluginObj = enabledObj(plugin).flatMap(_.asObject).getOrElse(JsonObject.empty)
          val nextViewer = pluginObj.add(viewerId, target.asJson)
          val nextEnabled = enabledObj.add(plugin, Json.fromJsonObject(nextViewer))
          Some(rp.add("enabled", Json.fromJsonObject(nextEnabled)))
        }.flatMap(_ => Right(target): Either[String, Boolean])
    }.flatTap(_ => IO(PluginRegistry.invalidateCache()))
      .flatTap {
        case Right(b) =>
          IO(logger.infoSync(s"viewer pref updated: $plugin/$viewerId enabled=$b"))
        case Left(e) => IO(logger.warnSync(s"viewer pref update refused: $e"))
      }

  /**
   * Remember "用其他方式打开" for an extension.
   * `choice` = `"builtin"` | `"<plugin>/<viewerId>"` | empty/None = clear.
   */
  def setOpenWith(extRaw: String, choiceRaw: Option[String]): IO[Either[String, Option[String]]] =
    IO.blocking {
      normalizeExt(extRaw) match
        case None => Left("extension is required (e.g. .vcd)")
        case Some(ext) =>
          val choice = choiceRaw.map(_.trim).filter(_.nonEmpty)
          choice match
            case Some(c) if c != BuiltInChoice && !validFullId(c) =>
              Left(s"invalid viewer choice '$c' (expected 'builtin' or '<plugin>/<viewerId>')")
            case _ =>
              mutate { rpOpt =>
                val rp = rpOpt.getOrElse(JsonObject.empty)
                val openObj = rp("openWith").flatMap(_.asObject).getOrElse(JsonObject.empty)
                choice match
                  case None => Some(rp.add("openWith", Json.fromJsonObject(openObj.remove(ext))))
                  case Some(c) => Some(rp.add("openWith", Json.fromJsonObject(openObj.add(ext, c.asJson))))
              }.flatMap(_ => Right(choice): Either[String, Option[String]])
    }.flatTap(_ => IO(PluginRegistry.invalidateCache()))

  private def validFullId(s: String): Boolean =
    s.split('/').toList match
      case List(p, v) =>
        p.nonEmpty && v.nonEmpty && p.forall(c => c.isLetterOrDigit || c == '-' || c == '.' || c == '_') &&
        v.forall(c => c.isLetterOrDigit || c == '-' || c == '.' || c == '_')
      case _ => false

  /** Mutate the `plugins.viewerPrefs` object atomically; `f` receives the current subtree. */
  private def mutate(f: Option[JsonObject] => Option[JsonObject]): Either[String, Unit] =
    val cp = configPath
    val wp = writePath
    if !os.exists(cp) then
      val next = f(Some(JsonObject.empty)).getOrElse(JsonObject.empty)
      val fresh = Json.obj("plugins" -> Json.obj("viewerPrefs" -> Json.fromJsonObject(next)))
      AtomicJson.writeSyncRestricted(wp, fresh.noSpaces)
      Right(())
    else
      io.circe.parser.parse(os.read(cp)) match
        case Left(err) =>
          Left(s"config file unparseable — refusing to rewrite for viewer prefs: ${err.message}")
        case Right(root) =>
          val plugins = root.hcursor.downField("plugins").focus.getOrElse(Json.obj())
          val existing = plugins.hcursor.downField("viewerPrefs").focus.flatMap(_.asObject)
          val nextPrefs = f(existing).getOrElse(JsonObject.empty)
          val nextPlugins =
            plugins.asObject.getOrElse(JsonObject.empty).add("viewerPrefs", Json.fromJsonObject(nextPrefs))
          val out = Json.fromJsonObject(
            root.asObject.getOrElse(JsonObject.empty).add("plugins", Json.fromJsonObject(nextPlugins))
          )
          AtomicJson.writeSyncRestricted(wp, out.noSpaces)
          Right(())

end PluginViewerPrefs
