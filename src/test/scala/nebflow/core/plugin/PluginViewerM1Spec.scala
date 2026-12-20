package nebflow.core.plugin

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.workspace.FileTypeRegistry
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * Plugin system SPEC M1 (protocol layer): normalized viewer contributions,
 * kind/engines manifest fields, server-side unknown-extension detection and
 * `viewerPrefs` (enabled switches + "open with" memory).
 */
class PluginViewerM1Spec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 60.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-plugin-viewers-m1"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)
  os.write.over(tempRoot / nebflow.shared.Branding.configFileName, "{}")

  private def pluginDir(name: String): os.Path =
    val d = tempRoot / "plugins" / name
    os.makeDir.all(d)
    d

  private def writeManifest(dir: os.Path, name: String, extra: String = ""): Unit =
    os.write.over(
      dir / "plugin.json",
      s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"$name","version":"1.0.0","description":"$name m1 fixture"$extra}"""
    )

  private def writeSkill(dir: os.Path, skill: String): Unit =
    os.makeDir.all(dir / "skills" / skill)
    os.write.over(
      dir / "skills" / skill / "SKILL.md",
      s"""---
         |name: $skill
         |description: $skill test skill
         |---
         |# $skill""".stripMargin
    )

  private def writeViewersJson(dir: os.Path, body: String): Unit =
    os.makeDir.all(dir / "org.nebflow")
    os.write.over(dir / "org.nebflow" / "viewers.json", body)

  private def writeEntry(
    dir: os.Path,
    rel: String,
    body: String = "<!doctype html><html><body>viewer</body></html>"
  ): Unit =
    val p = dir / os.RelPath(rel)
    os.makeDir.all(p / os.up)
    os.write.over(p, body)

  // ── fixtures ─────────────────────────────────────────────

  // legacy: skills only, no kind/viewers/engines — zero behavioural change.
  private val legacy = pluginDir("legacy")
  writeManifest(legacy, "legacy")
  writeSkill(legacy, "howto")

  // canvas-only: no skills/mcp; sole executable viewer must satisfy the load gate.
  private val canvasOnly = pluginDir("canvas-only")
  writeManifest(canvasOnly, "canvas-only")
  writeEntry(canvasOnly, "viewers/vcd.html")

  writeViewersJson(
    canvasOnly,
    """{"schema":1,"viewers":[{"id":"vcd","name":"vcd","label":{"en":"VCD Waveform","zh":"VCD 波形"},
      |"extensions":[".vcd"],"mimeTypes":["text/x-vcd"],"binary":false,"priority":100,
      |"entry":"viewers/vcd.html","permissions":["file.read","export"],"minEngine":"2026.12.0"}]}""".stripMargin
  )

  // binary viewer on a custom extension (.gds) — unknown to the built-in table.
  private val gdsViewer = pluginDir("gds-viewer")
  writeManifest(gdsViewer, "gds-viewer")
  writeEntry(gdsViewer, "viewers/gds.html")

  writeViewersJson(
    gdsViewer,
    """{"schema":1,"viewers":[{"id":"gds","name":"gds","extensions":["GDS"],"binary":true,
      |"priority":100,"entry":"viewers/gds.html"}]}""".stripMargin
  )

  // both faces: skills + executable viewer ⇒ inferred kind = ["agent","canvas"].
  private val both = pluginDir("both-faces")
  writeManifest(both, "both-faces")
  writeSkill(both, "s1")
  writeEntry(both, "viewers/both.html")

  writeViewersJson(
    both,
    """{"schema":1,"viewers":[{"id":"both","name":"both","extensions":[".both"],"entry":"viewers/both.html"}]}"""
  )

  // broken entries: missing file + traversal + absolute — plugin still loads via skills.
  private val broken = pluginDir("broken-entry")
  writeManifest(broken, "broken-entry")
  writeSkill(broken, "s1")

  writeViewersJson(
    broken,
    """{"schema":1,"viewers":[
      |{"id":"missing","name":"missing","extensions":[".miss"],"entry":"viewers/missing.html"},
      |{"id":"escape","name":"escape","extensions":[".esc"],"entry":"../outside.html"},
      |{"id":"abs","name":"abs","extensions":[".abs"],"entry":"/etc/passwd"}]}""".stripMargin
  )

  // minEngine: one too-new viewer, one compatible — the too-new one is not executable.
  private val minEngines = pluginDir("min-engines")
  writeManifest(minEngines, "min-engines")
  writeEntry(minEngines, "viewers/new.html")
  writeEntry(minEngines, "viewers/old.html")

  writeViewersJson(
    minEngines,
    """{"schema":1,"viewers":[
      |{"id":"too-new","name":"too-new","extensions":[".new"],"entry":"viewers/new.html","minEngine":"9999.0.0"},
      |{"id":"ok","name":"ok","extensions":[".ok"],"entry":"viewers/old.html","minEngine":"2026.12.0"}]}""".stripMargin
  )

  // normalization: id fallback to name, uppercase ext without dot, unknown perm
  // dropped, duplicate id skipped, default permissions, label object kept.
  private val normalized = pluginDir("normalized")
  writeManifest(normalized, "normalized")
  writeEntry(normalized, "viewers/n.html")

  writeViewersJson(
    normalized,
    """{"schema":1,"viewers":[
      |{"name":"n1","label":{"en":"N1"},"extensions":["XYZ"],"entry":"viewers/n.html","permissions":["file.read","root"]},
      |{"id":"n1","name":"dup","extensions":[".dup"],"entry":"viewers/n.html"},
      |{"id":"n2","name":"n2","extensions":[".n2"],"entry":"viewers/n.html"}]}""".stripMargin
  )

  // priority chain on a dedicated extension: wave-a (10) vs wave-b (50).
  private val wave = pluginDir("wave")
  writeManifest(wave, "wave")
  writeEntry(wave, "viewers/wave.html")

  writeViewersJson(
    wave,
    """{"schema":1,"viewers":[
      |{"id":"wave-a","name":"wave-a","extensions":[".wave"],"priority":10,"entry":"viewers/wave.html"},
      |{"id":"wave-b","name":"wave-b","extensions":[".wave"],"priority":50,"entry":"viewers/wave.html"}]}""".stripMargin
  )

  // declared kind: unknown value is warned + ignored (falls back to inference).
  private val kindBad = pluginDir("kind-bad")
  writeManifest(kindBad, "kind-bad", ""","kind":"tool","engines":{"stand":">=2026.12.0","other":7}""")
  writeSkill(kindBad, "s1")

  // declared canvas without any viewer entry ⇒ consistency warning, load still refused
  // because there is also no skills/mcp.
  private val canvasEmpty = pluginDir("canvas-empty")
  writeManifest(canvasEmpty, "canvas-empty", ""","kind":["canvas"]""")
  writeSkill(canvasEmpty, "s1")

  private val blockedOne = pluginDir("blocked-one")
  writeManifest(blockedOne, "blocked-one")
  writeEntry(blockedOne, "viewers/v.html")

  writeViewersJson(
    blockedOne,
    """{"schema":1,"viewers":[{"id":"v","name":"v","extensions":[".blk"],"entry":"viewers/v.html"}]}"""
  )

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  private def scan: IO[List[PluginRegistry.PluginDef]] = PluginRegistry.scan()

  private def defOf(loaded: List[PluginRegistry.PluginDef], name: String): PluginRegistry.PluginDef =
    loaded.find(_.name == name).getOrElse(fail(s"'$name' must load"))

  // ── legacy packages: zero change ─────────────────────────

  test("legacy package: kind inferred as ['agent'], no viewers/engines, no new warnings") {
    scan.map { loaded =>
      val p = defOf(loaded, "legacy")
      assertEquals(p.kind, List("agent"))
      assertEquals(p.kindDeclared, Nil)
      assertEquals(p.viewers, Nil)
      assertEquals(p.engines, Map.empty[String, String])
      assert(!p.warnings.exists(_.contains("kind")), s"legacy must not warn about kind: ${p.warnings}")
      assert(!p.warnings.exists(_.contains("viewers")), s"legacy must not warn about viewers: ${p.warnings}")
    }
  }

  // ── kind / engines ───────────────────────────────────────

  test("canvas-only package: executable viewer satisfies the load gate; kind inferred ['canvas']") {
    scan.map { loaded =>
      val p = defOf(loaded, "canvas-only")
      assertEquals(p.kind, List("canvas"))
      assertEquals(p.viewers.length, 1)
      val v = p.viewers.head
      assertEquals(v.fullId, "canvas-only/vcd")
      assertEquals(v.itemType, "plugin:canvas-only/vcd")
      assert(v.executable, s"viewer with existing entry must be executable: ${v.entryError}")
      assertEquals(v.extensions, List(".vcd"))
      assertEquals(v.permissions, List("file.read", "export"))
      assertEquals(v.label, Json.obj("en" -> "VCD Waveform".asJson, "zh" -> "VCD 波形".asJson))
    }
  }

  test("both faces package: kind inferred ['agent','canvas']; viewer normalizes .both") {
    scan.map { loaded =>
      val p = defOf(loaded, "both-faces")
      assertEquals(p.kind, List("agent", "canvas"))
      assertEquals(p.viewers.map(_.id), List("both"))
    }
  }

  test("declared kind: unknown value warned + ignored; engines kept, non-string engine values warned") {
    scan.map { loaded =>
      val p = defOf(loaded, "kind-bad")
      assertEquals(p.kind, List("agent"))
      assertEquals(p.kindDeclared, Nil)
      assert(p.warnings.exists(w => w.contains("kind") && w.contains("tool")), s"kind warning missing: ${p.warnings}")
      assertEquals(p.engines, Map("stand" -> ">=2026.12.0"))
      assert(
        p.warnings.exists(w => w.contains("engines") && w.contains("other")),
        s"engines warning missing: ${p.warnings}"
      )
    }
  }

  test("declared canvas with no viewer entry: consistency warning fires, load still succeeds via skills") {
    scan.map { loaded =>
      val p = defOf(loaded, "canvas-empty")
      assertEquals(p.kind, List("canvas"))
      assert(
        p.warnings.exists(w => w.contains("canvas") && w.contains("entry")),
        s"canvas-without-entry warning missing: ${p.warnings}"
      )
    }
  }

  // ── entry validation ─────────────────────────────────────

  test("viewers with missing / traversal / absolute entry are kept but not executable") {
    scan.map { loaded =>
      val p = defOf(loaded, "broken-entry")
      assertEquals(p.viewers.map(_.id), List("missing", "escape", "abs"))
      p.viewers.foreach(v => assert(!v.executable, s"${v.id} must not be executable"))
      assert(p.viewers.head.entryError.exists(_.contains("does not exist")), p.viewers.head.entryError.toString)
      assert(p.viewers(1).entryError.exists(_.contains("safe relative path")), p.viewers(1).entryError.toString)
      assert(p.viewers(2).entryError.exists(_.contains("safe relative path")), p.viewers(2).entryError.toString)
    }
  }

  test("minEngine: too-new viewer is unavailable with reason; compatible viewer stays executable") {
    scan.map { loaded =>
      val p = defOf(loaded, "min-engines")
      val byId = p.viewers.map(v => v.id -> v).toMap
      assert(!byId("too-new").executable)
      assert(
        byId("too-new").entryError.exists(_.contains("requires Stand >= 9999.0.0")),
        byId("too-new").entryError.toString
      )
      assert(byId("ok").executable, byId("ok").entryError.toString)
      assert(p.warnings.exists(_.contains("too-new")), s"minEngine warning missing: ${p.warnings}")
    }
  }

  // ── normalization ────────────────────────────────────────

  test("normalization: id falls back to name, ext lowercase+dot, unknown perms dropped, dup id skipped") {
    scan.map { loaded =>
      val p = defOf(loaded, "normalized")
      assertEquals(p.viewers.map(_.id), List("n1", "n2"))
      val n1 = p.viewers.head
      assertEquals(n1.extensions, List(".xyz"))
      assertEquals(n1.permissions, List("file.read"), "unknown permission must be dropped")
      assertEquals(n1.label, Json.obj("en" -> "N1".asJson))
      assert(
        p.warnings.exists(w => w.contains("unknown permission") && w.contains("root")),
        s"perm warning missing: ${p.warnings}"
      )
      assert(
        p.warnings.exists(w => w.contains("duplicate id") && w.contains("n1")),
        s"dup warning missing: ${p.warnings}"
      )
      val n2 = p.viewers(1)
      assertEquals(n2.permissions, List("file.read"), "missing permissions default to ['file.read']")
    }
  }

  // ── server-side itemType / binary detection ──────────────

  test("detectItem: binary viewer for unknown extension .gds ⇒ plugin itemType + binary=true") {
    for
      _ <- scan
      gds <- PluginRegistry.detectItem("gds")
      upper <- PluginRegistry.detectItem("GDS")
      cached = PluginRegistry.detectItemCached("gds")
    yield
      assertEquals(gds, FileTypeRegistry.Entry("plugin:gds-viewer/gds", true))
      assertEquals(upper, FileTypeRegistry.Entry("plugin:gds-viewer/gds", true))
      assertEquals(cached, FileTypeRegistry.Entry("plugin:gds-viewer/gds", true))
  }

  test("detectItem: text viewer for .vcd ⇒ plugin itemType + binary=false; unclaimed .md keeps built-in") {
    for
      _ <- scan
      vcd <- PluginRegistry.detectItem("vcd")
      md <- PluginRegistry.detectItem("md")
    yield
      assertEquals(vcd, FileTypeRegistry.Entry("plugin:canvas-only/vcd", false))
      assertEquals(md, FileTypeRegistry.Entry("markdown", false))
  }

  test("detectItem: non-executable viewer (minEngine) does not claim its extension — built-in fallback") {
    for
      _ <- scan
      e <- PluginRegistry.detectItem("new")
    yield assertEquals(e, FileTypeRegistry.Entry("code", false))
  }

  // ── priority chain + viewerPrefs ─────────────────────────

  private def resetPrefs(): IO[Unit] =
    IO.blocking(os.write.over(tempRoot / nebflow.shared.Branding.configFileName, "{}")) >>
      IO(PluginRegistry.invalidateCache())

  test("priority chain: highest priority wins; pin overrides; builtin suppresses; clear restores") {
    for
      _ <- resetPrefs()
      _ <- scan
      dflt <- PluginRegistry.detectItem("wave")
      _ <- PluginViewerPrefs.setOpenWith(".wave", Some("wave/wave-a")).map(r => assert(r.isRight, s"pin failed: $r"))
      pinned <- PluginRegistry.detectItem("wave")
      _ <- PluginViewerPrefs.setOpenWith(".WAVE", Some("builtin")).map(r => assert(r.isRight, s"builtin failed: $r"))
      builtin <- PluginRegistry.detectItem("wave")
      _ <- PluginViewerPrefs.setOpenWith("wave", None).map(r => assert(r.isRight, s"clear failed: $r"))
      cleared <- PluginRegistry.detectItem("wave")
    yield
      assertEquals(dflt, FileTypeRegistry.Entry("plugin:wave/wave-b", false))
      assertEquals(pinned, FileTypeRegistry.Entry("plugin:wave/wave-a", false))
      assertEquals(builtin, FileTypeRegistry.Entry("code", false))
      assertEquals(cleared, FileTypeRegistry.Entry("plugin:wave/wave-b", false))
  }

  test("viewerPrefs.enabled: toggle off ⇒ viewer disabled, not effective, extension falls back; toggle on restores") {
    for
      _ <- resetPrefs()
      defaultOn = PluginViewerPrefs.viewerEnabled("canvas-only", "vcd")
      off <- PluginViewerPrefs.setViewerEnabled("canvas-only", "vcd", None)
      offState = PluginViewerPrefs.viewerEnabled("canvas-only", "vcd")
      offItem <- PluginRegistry.detectItem("vcd")
      manifestOff <- scan.map(ls => PluginRegistry.approvalManifest(defOf(ls, "canvas-only")))
      offAgain <- PluginViewerPrefs.setViewerEnabled("canvas-only", "vcd", None)
      onState = PluginViewerPrefs.viewerEnabled("canvas-only", "vcd")
      onItem <- PluginRegistry.detectItem("vcd")
      explicit <- PluginViewerPrefs.setViewerEnabled("canvas-only", "vcd", Some(false))
    yield
      assert(defaultOn, "absent entry defaults to enabled")
      assertEquals(off, Right(false))
      assert(!offState)
      assertEquals(offItem, FileTypeRegistry.Entry("code", false), "disabled viewer must not claim the extension")
      val v = manifestOff.hcursor.downField("viewers").downArray
      assertEquals(v.downField("enabled").as[Boolean].toOption, Some(false))
      assertEquals(v.downField("effective").as[Boolean].toOption, Some(false))
      assertEquals(v.downField("unavailableReason").as[String].toOption, Some("disabled"))
      assertEquals(offAgain, Right(true))
      assert(onState)
      assertEquals(onItem, FileTypeRegistry.Entry("plugin:canvas-only/vcd", false))
      assertEquals(explicit, Right(false))
  }

  test("viewerPrefs.openWith: rejects invalid choice and empty extension") {
    for
      _ <- resetPrefs()
      bad <- PluginViewerPrefs.setOpenWith(".vcd", Some("not a full id"))
      noExt <- PluginViewerPrefs.setOpenWith("", Some("builtin"))
      ok <- PluginViewerPrefs.setOpenWith(".vcd", Some("canvas-only/vcd"))
      table = PluginViewerPrefs.openWithTable
    yield
      assert(bad.isLeft, s"bad fullId must be refused: $bad")
      assert(noExt.isLeft, s"empty ext must be refused: $noExt")
      assert(ok.isRight)
      assertEquals(table, Map(".vcd" -> "canvas-only/vcd"))
      assertEquals(PluginViewerPrefs.openWithForExt("VCD"), Some("canvas-only/vcd"))
  }

  // ── manifest projection + fail-closed ────────────────────

  test("approvalManifest carries kind/engines/viewers; blocked package inlines null viewers") {
    for
      trusted <- scan.map(ls => PluginRegistry.approvalManifest(defOf(ls, "canvas-only")))
      _ <- PluginBlockPolicy.block("blocked-one", "spec denial", "spec")
      blocked <- scan.map(ls => PluginRegistry.approvalManifest(defOf(ls, "blocked-one")))
      _ <- PluginBlockPolicy.unblock("blocked-one", "spec")
      restored <- scan.map(ls => PluginRegistry.approvalManifest(defOf(ls, "blocked-one")))
    yield
      assertEquals(trusted.hcursor.downField("kind").as[List[String]].toOption, Some(List("canvas")))
      assert(trusted.hcursor.downField("engines").focus.exists(_.isObject))
      assertEquals(
        trusted.hcursor.downField("viewers").downArray.downField("fullId").as[String].toOption,
        Some("canvas-only/vcd")
      )
      assertEquals(
        blocked.hcursor.downField("viewers").focus,
        Some(Json.Null),
        "blocked package must inline null viewers"
      )
      assert(restored.hcursor.downField("viewers").focus.exists(!_.isNull))
  }

end PluginViewerM1Spec
