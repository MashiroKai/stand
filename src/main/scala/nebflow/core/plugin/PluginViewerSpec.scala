package nebflow.core.plugin

import io.circe.{Json, JsonObject}
import io.circe.syntax.*

import scala.collection.mutable

/**
 * Canvas viewer contribution schema v1 (plugin system SPEC §2.3 / M1a).
 *
 * Declaration file: `org.nebflow/viewers.json` (or the file named by manifest
 * `extensions["org.nebflow/viewers"]`). Shape:
 * {{{
 * {
 *   "schema": 1,
 *   "viewers": [
 *     {
 *       "id": "vcd",                         // optional; defaults to name; full id = "<plugin>/<id>"
 *       "name": "vcd",
 *       "label": { "en": "VCD Waveform", "zh": "VCD 波形" }, // string form also accepted
 *       "extensions": [".vcd", ".fst"],      // lowercase, dot-prefixed
 *       "mimeTypes": ["text/x-vcd"],         // optional
 *       "binary": false,                     // decides the byte-read path
 *       "priority": 100,                     // higher wins; ties break on plugin name
 *       "entry": "viewers/vcd.html",         // executable entry (absent = legacy declaration only)
 *       "permissions": ["file.read"],        // v1 enum
 *       "minEngine": "2026.12.0"             // optional compatibility floor
 *     }
 *   ]
 * }
 * }}}
 *
 * Compatibility rules (SPEC §2.3 / §2.4):
 *  - a legacy `{name,label,extensions,binary,priority}` object WITHOUT `entry`
 *    stays valid — it is a declaration-only contribution (shows in the panel,
 *    never enters the executable registry);
 *  - `name` or `id` must be present (at least one);
 *  - `extensions` non-empty OR `mimeTypes` non-empty;
 *  - malformed individual viewers are skipped with a warning (component-level
 *    degrade, the plugin still loads — same §6.2 boundary as viewers.json
 *    parse failures handled by [[PluginRegistry]]).
 */
final case class ViewerContribution(
  plugin: String,
  id: String,
  name: String,
  label: Json,
  extensions: List[String],
  mimeTypes: List[String],
  binary: Boolean,
  priority: Int,
  entry: Option[String],
  permissions: List[String],
  minEngine: Option[String],
  /** True iff `entry` is present and passed existence/containment/size/compat checks. */
  executable: Boolean,
  /** Why the viewer is not executable (missing entry, too large, minEngine floor). */
  entryError: Option[String]
):

  /** Global viewer identity: `<plugin>/<id>`. */
  def fullId: String = s"$plugin/$id"

  /** The itemType the server assigns to files this viewer claims: `plugin:<plugin>/<id>`. */
  def itemType: String = s"plugin:$fullId"

  /** Serialized form carried inline by `GET /api/plugins` (normalized; no raw pass-through). */
  def toJson(trusted: Boolean, enabled: Boolean): Json =
    val unavailable: Option[String] =
      if !trusted then Some("blocked")
      else if !enabled then Some("disabled")
      else entryError
    Json.obj(
      "plugin" -> plugin.asJson,
      "id" -> id.asJson,
      "fullId" -> fullId.asJson,
      "name" -> name.asJson,
      "label" -> label,
      "extensions" -> extensions.asJson,
      "mimeTypes" -> mimeTypes.asJson,
      "binary" -> binary.asJson,
      "priority" -> priority.asJson,
      "entry" -> entry.asJson,
      "permissions" -> permissions.asJson,
      "minEngine" -> minEngine.asJson,
      "executable" -> executable.asJson,
      "enabled" -> enabled.asJson,
      "effective" -> (trusted && executable && enabled).asJson,
      "unavailableReason" -> unavailable.asJson
    )

end ViewerContribution

object PluginViewerSpec:

  /** v1 permission enum (SPEC §3.4 / §8.2). `network` is declarable but v1 the host
   *  still enforces CSP `connect-src 'none'` (author ruling Q8). */
  val KnownPermissions: Set[String] =
    Set("file.read", "export", "openExternal", "network", "largeFile")

  /** Host-enforced permission default when the declaration omits `permissions`. */
  val DefaultPermissions: List[String] = List("file.read")

  /** Entry HTML size cap (SPEC §3.4: 入口 HTML ≤ 2MB). */
  val MaxEntryBytes: Int = 2 * 1024 * 1024

  private val IdPattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$".r
  private val ExtPattern = "^\\.[a-z0-9][a-z0-9_+-]*(\\.[a-z0-9][a-z0-9_+-]*)*$".r

  /** Normalize one extension token: lowercase, dot-prefixed; None when illegal. */
  def normalizeExtension(raw: String): Option[String] =
    val t = raw.trim.toLowerCase(java.util.Locale.ROOT)
    if t.isEmpty then None
    else
      val withDot = if t.startsWith(".") then t else "." + t
      if ExtPattern.matches(withDot) then Some(withDot) else None

  /**
   * Normalize the raw `viewers.json` object into `ViewerContribution[]`.
   * Never throws; malformed viewers are skipped with a warning appended to
   * `warnings`. `engineVersion` defaults to the running Stand version.
   */
  def normalize(
    plugin: String,
    dir: os.Path,
    raw: Json,
    warnings: mutable.ListBuffer[String],
    engineVersion: String = nebflow.Version.string
  ): List[ViewerContribution] =
    val viewersFocus = raw.hcursor.downField("viewers").focus
    if viewersFocus.isEmpty then Nil
    else if !viewersFocus.exists(_.isArray) then
      warnings += "viewers.json field 'viewers' must be an array — viewer contribution ignored"
      Nil
    else
      val entries = viewersFocus.toList.flatMap(_.asArray.toList.flatten).toList
      if raw.hcursor.downField("schema").focus.exists(s => !s.isNumber) then
        warnings += "viewers.json field 'schema' must be a number — assuming schema 1"
      if entries.isEmpty then Nil
      else normalizeEntries(plugin, dir, entries, warnings, engineVersion)
    end if
  end normalize

  private def normalizeEntries(
    plugin: String,
    dir: os.Path,
    entries: List[Json],
    warnings: mutable.ListBuffer[String],
    engineVersion: String
  ): List[ViewerContribution] =
    val seen = mutable.HashSet[String]()
    val out = mutable.ListBuffer[ViewerContribution]()
    entries.zipWithIndex.foreach { case (j, idx) =>
      j.asObject match
        case None =>
          warnings += s"viewers[$idx] must be an object — viewer skipped"
        case Some(obj) =>
          val c = j.hcursor
          val idRaw = c.downField("id").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val nameRaw = c.downField("name").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          val idOpt = idRaw.orElse(nameRaw)
          val nameOpt = nameRaw.orElse(idRaw)
          (idOpt, nameOpt) match
            case (None, _) | (_, None) =>
              warnings += s"viewers[$idx] has neither 'name' nor 'id' — viewer skipped"
            case (Some(id), Some(name)) =>
              if !IdPattern.matches(id) then
                warnings += s"viewers[$idx] id '$id' is illegal (allowed: A-Z a-z 0-9 . _ -, max 64 chars) — viewer skipped"
              else if !seen.add(id) then
                warnings += s"viewers[$idx] duplicate id '$id' — viewer skipped"
              else
                val extensions = normalizeList(obj, "extensions").flatMap { raw =>
                  normalizeExtension(raw) match
                    case Some(e) => Some(e)
                    case None =>
                      warnings += s"viewer '$id': extension '$raw' is illegal (lowercase, dot-prefixed) — dropped"
                      None
                }.distinct
                val mimeTypes =
                  normalizeList(obj, "mimeTypes").map(_.toLowerCase(java.util.Locale.ROOT)).distinct
                if extensions.isEmpty && mimeTypes.isEmpty then
                  warnings += s"viewer '$id' declares neither extensions nor mimeTypes — viewer skipped"
                else
                  val label = normalizeLabel(c.downField("label").focus, name)
                  val binary = c.downField("binary").as[Boolean].toOption.getOrElse {
                    if c.downField("binary").focus.isDefined then
                      warnings += s"viewer '$id': 'binary' must be a boolean — defaulting to false"
                    false
                  }
                  val priority = c.downField("priority").as[Int].toOption.getOrElse {
                    if c.downField("priority").focus.isDefined then
                      warnings += s"viewer '$id': 'priority' must be an integer — defaulting to 0"
                    0
                  }
                  val declaredPerms = normalizeList(obj, "permissions")
                  val permissions =
                    if c.downField("permissions").focus.isEmpty then DefaultPermissions
                    else
                      val bad = declaredPerms.filterNot(KnownPermissions.contains)
                      if bad.nonEmpty then
                        warnings += s"viewer '$id': unknown permission(s) ${bad.mkString(", ")} — dropped"
                      declaredPerms.filter(KnownPermissions.contains).distinct
                  val minEngine = c.downField("minEngine").as[String].toOption.map(_.trim).filter(_.nonEmpty)
                  val entryRaw = c.downField("entry").as[String].toOption.map(_.trim).filter(_.nonEmpty)
                  val (entry, entryErr0) = entryRaw match
                    case None => (None, None)
                    case Some(rawEntry) =>
                      validateEntry(plugin, dir, id, rawEntry, warnings) match
                        case Left(err) => (Some(rawEntry), Some(err))
                        case Right(norm) => (Some(norm), None)
                  val engineErr = minEngine.flatMap { min =>
                    try
                      val cmp =
                        nebflow.core.hotupdate.VersionCheck.compareVersions(engineVersion, min)
                      if cmp < 0 then Some(s"requires Stand >= $min (current $engineVersion)") else None
                    catch case _: Exception => None
                  }
                  val entryError = engineErr.orElse(entryErr0)
                  if engineErr.isDefined then
                    warnings += s"viewer '$id' ${engineErr.get} — viewer unavailable until Stand is updated"
                  val executable = entry.isDefined && entryError.isEmpty
                  out += ViewerContribution(
                    plugin = plugin,
                    id = id,
                    name = name,
                    label = label,
                    extensions = extensions,
                    mimeTypes = mimeTypes,
                    binary = binary,
                    priority = priority,
                    entry = entry,
                    permissions = permissions,
                    minEngine = minEngine,
                    executable = executable,
                    entryError = entryError
                  )
                end if
          end match
      end match
    }
    out.toList
  end normalizeEntries

  private def normalizeList(obj: JsonObject, key: String): List[String] =
    obj(key) match
      case Some(j) if j.isArray =>
        j.asArray.toList.flatten.flatMap(_.asString).map(_.trim).filter(_.nonEmpty)
      case _ => Nil

  private def normalizeLabel(raw: Option[Json], fallback: String): Json =
    raw match
      case Some(j) if j.isString => j
      case Some(j) if j.isObject =>
        val kept = j.asObject.getOrElse(JsonObject.empty).filter { case (_, v) => v.isString }
        if kept.nonEmpty then Json.fromJsonObject(kept) else Json.fromString(fallback)
      case _ => Json.fromString(fallback)

  /**
   * Validate a declared `entry` path: relative, no traversal, contained under the
   * plugin root (symlink-escape fence), regular file, under the 2MB HTML cap.
   * Returns the normalized relative path (forward slashes) on success.
   */
  private def validateEntry(
    plugin: String,
    dir: os.Path,
    viewerId: String,
    rawEntry: String,
    warnings: mutable.ListBuffer[String]
  ): Either[String, String] =
    val slashNorm = rawEntry.replace('\\', '/').trim
    val stripped = slashNorm.stripPrefix("./")
    if stripped.isEmpty || stripped.startsWith("/") || stripped.contains(":/") ||
      stripped.split('/').exists(seg => seg.isEmpty || seg == "..")
    then
      val err = s"entry '$rawEntry' is not a safe relative path under the plugin root"
      warnings += s"viewer '$viewerId' $err — viewer unavailable"
      Left(err)
    else
      val candidate =
        try Some(dir / os.SubPath(stripped))
        catch case _: Exception => None
      val inside = candidate.exists(p =>
        PluginRegistry.containedUnder(dir, p) && os.isFile(p)
      )
      if !inside then
        val err = s"entry '$rawEntry' does not exist under the plugin root"
        warnings += s"viewer '$viewerId' $err — viewer unavailable (declaration kept, not executable)"
        Left(err)
      else
        val p = candidate.get
        val size =
          try os.size(p)
          catch case _: Exception => 0L
        if size > MaxEntryBytes then
          val err = s"entry '$rawEntry' is $size bytes, over the $MaxEntryBytes-byte HTML entry cap"
          warnings += s"viewer '$viewerId' $err — viewer unavailable"
          Left(err)
        else Right(stripped)
  end validateEntry

end PluginViewerSpec
