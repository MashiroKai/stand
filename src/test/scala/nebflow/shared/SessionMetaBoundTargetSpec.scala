package nebflow.shared

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.SessionStore

/**
 * bound-temp-session standard §2/§3: SessionMeta.boundTarget persistence and
 * naming, SessionStore create/update roundtrip, legacy index compatibility.
 */
class SessionMetaBoundTargetSpec extends FunSuite:

  private val sampleBound = BoundTarget(
    `type` = "doc",
    ref = "D:/workspace/docs/spec.md",
    device = None,
    name = "spec.md",
    anchor = Some(Json.obj("kind" -> "selection".asJson, "text" -> "hello".asJson)),
    params = Map(
      "shortDocMaxChars" -> Json.fromInt(8000),
      "selectionWindowChars" -> Json.fromInt(1000)
    ),
    projectId = Some("stand")
  )

  test("BoundTarget roundtrip encode/decode preserves all fields"):
    val json = sampleBound.asJson
    assertEquals(json.hcursor.get[String]("type").toOption, Some("doc"))
    assertEquals(json.hcursor.get[String]("ref").toOption, Some("D:/workspace/docs/spec.md"))
    assertEquals(json.hcursor.get[String]("name").toOption, Some("spec.md"))
    assertEquals(json.hcursor.downField("anchor").downField("text").as[String].toOption, Some("hello"))
    assertEquals(json.hcursor.get[Int]("params").toOption, None) // params is an object
    assertEquals(json.hcursor.downField("params").get[Int]("shortDocMaxChars").toOption, Some(8000))
    assertEquals(json.hcursor.get[String]("projectId").toOption, Some("stand"))
    val decoded = json.as[BoundTarget]
    assertEquals(decoded, Right(sampleBound))

  test("BoundTarget display name is 问 · <file> and params are clamped"):
    assertEquals(sampleBound.displaySessionName, "问 · spec.md")
    val over = sampleBound.copy(params =
      Map(
        "shortDocMaxChars" -> Json.fromInt(999999),
        "selectionWindowChars" -> Json.fromInt(999999)
      )
    )
    assertEquals(over.shortDocMaxChars, BoundTarget.MaxShortDocMaxChars)
    assertEquals(over.selectionWindowChars, BoundTarget.MaxSelectionWindowChars)

  test("SessionMeta without boundTarget encodes without the key and decodes None (legacy compatible)"):
    val legacyMeta = SessionMeta(id = "s1", name = "Old", createdAt = 1L, updatedAt = 2L, hasUnread = false)
    val json = legacyMeta.asJson
    assertEquals(json.hcursor.downField("boundTarget").focus, None)
    val decoded = json.as[SessionMeta]
    assertEquals(decoded.map(_.boundTarget), Right(None))
    // Old on-disk payload with no boundTarget key still decodes.
    val oldJson = Json.obj("id" -> "s1".asJson, "name" -> "Old".asJson, "updatedAt" -> 2L.asJson)
    assertEquals(oldJson.as[SessionMeta].toOption.flatMap(_.boundTarget), None)

  test("SessionMeta with boundTarget roundtrips through JSON"):
    val meta = SessionMeta(
      id = "bound-1",
      name = "问 · spec.md",
      createdAt = 1L,
      updatedAt = 2L,
      hasUnread = false,
      sessionKind = Some("temp"),
      boundTarget = Some(sampleBound)
    )
    val decoded = meta.asJson.as[SessionMeta]
    assertEquals(decoded.map(_.boundTarget), Right(Some(sampleBound)))
    assertEquals(decoded.map(_.sessionKind), Right(Some("temp")))
    assertEquals(decoded.map(_.name), Right("问 · spec.md"))

  test("SessionStore createSession persists boundTarget and updateSessionBoundTarget updates anchor"):
    val home = os.temp.dir(prefix = "bound-target-store")
    val store = SessionStore(home / "sessions", home / "tasks")
    val io = for
      meta <- store.createSession(
        name = "问 · spec.md",
        sessionKind = Some("temp"),
        boundTarget = Some(sampleBound)
      )
      loaded <- store.getSessionMeta(meta.id)
      updatedBound = sampleBound
        .withAnchor(Some(Json.obj("kind" -> "selection".asJson, "text" -> "world".asJson)))
        .withParams(Map("contextInjected" -> Json.True, "contextMode" -> Json.fromString("full")))
      updated <- store.updateSessionBoundTarget(meta.id, Some(updatedBound))
      reloadedStore = SessionStore(home / "sessions", home / "tasks")
      _ <- reloadedStore.load
      reloaded <- reloadedStore.listSessions
    yield
      assertEquals(loaded.flatMap(_.boundTarget), Some(sampleBound))
      assertEquals(updated.flatMap(_.boundTarget), Some(updatedBound))
      assertEquals(reloaded.find(_.id == meta.id).flatMap(_.boundTarget), Some(updatedBound))
      assertEquals(reloaded.find(_.id == meta.id).map(_.name), Some("问 · spec.md"))
    io.unsafeRunSync()

  test("updateSessionBoundTarget returns None for unknown session"):
    val home = os.temp.dir(prefix = "bound-target-missing")
    val store = SessionStore(home / "sessions", home / "tasks")
    val res = store.updateSessionBoundTarget("missing", Some(sampleBound)).unsafeRunSync()
    assertEquals(res, None)

end SessionMetaBoundTargetSpec
