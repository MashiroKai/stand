package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.llm.ModelCandidate
import nebflow.shared.{PathUtil, NebflowServiceConfig, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization

/**
 * #5140 — REST contract for soft-deleted conversations:
 *   DELETE /sessions/:id             → soft delete (hidden from GET /sessions)
 *   DELETE /sessions/:id?permanent=1 → immediate physical delete
 *   GET    /sessions/deleted         → trash list + TTL
 *   POST   /sessions/:id/restore     → back to the normal list
 */
class SessionDeleteTrashRoutesSpec extends CatsEffectSuite:
  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var currentResources: SharedResources = null
  private val token = "session-trash-routes-test-token"

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "session-trash-routes-")
    val dataDir = root / "data"
    PathUtil.setDataRoot(dataDir)
    sessionStore = new SessionStore(dataDir / "sessions", dataDir / "tasks")
    sessionStore.load.unsafeRunSync()
    currentResources = SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = sessionStore,
      projectRoot = root,
      thinkingConfigRef = null,
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100000,
      agentLibrary = null,
      taskStore = null,
      historyArchiver = null,
      fileLockManager = null,
      sessionModelOverrides = Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = Ref.unsafe[IO, Boolean](false)
    )

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(previous)
    os.remove.all(root)

  private def routes = org.http4s.server
    .Router(
      "/api" -> new RestApiRoutes(
        tokenRef = Ref.unsafe[IO, String](token),
        configRef =
          Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        sharedResources = currentResources,
        sessionStore = sessionStore,
        wsRoutes = null,
        wsHub = new WsHub
      ).routes
    )
    .orNotFound

  private def authed(req: Request[IO]): Request[IO] =
    req.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, token)))

  private def getJson(path: String): IO[(Status, Json)] =
    routes.run(authed(Request[IO](Method.GET, Uri.unsafeFromString(path)))).flatMap { resp =>
      resp.as[Json].map(body => (resp.status, body))
    }

  private def post(path: String): IO[(Status, Json)] =
    routes.run(authed(Request[IO](Method.POST, Uri.unsafeFromString(path)))).flatMap { resp =>
      resp.as[Json].map(body => (resp.status, body))
    }

  private def delete(path: String): IO[(Status, Json)] =
    routes.run(authed(Request[IO](Method.DELETE, Uri.unsafeFromString(path)))).flatMap { resp =>
      resp.as[Json].map(body => (resp.status, body))
    }

  private def sessionIds(body: Json): List[String] =
    body.hcursor.downField("sessions").as[List[Json]].getOrElse(Nil).flatMap { j =>
      j.hcursor.get[String]("id").toOption.toList
    }

  test("DELETE soft-deletes, GET /sessions/deleted lists it, POST restore returns it, ?permanent=1 purges") {
    val meta = sessionStore.createSession("Temp Chat", sessionKind = Some("temp")).unsafeRunSync()
    val sid = meta.id
    for
      (st1, delBody) <- delete(s"/api/sessions/$sid")
      (_, listAfterDelete) <- getJson("/api/sessions")
      (stTrash, trashBody) <- getJson("/api/sessions/deleted")
      (stRestore, restoreBody) <- post(s"/api/sessions/$sid/restore")
      (_, listAfterRestore) <- getJson("/api/sessions")
      (_, trashAfterRestore) <- getJson("/api/sessions/deleted")
      (stNotFound, _) <- post("/api/sessions/does-not-exist/restore")
      (stPerm, permBody) <- delete(s"/api/sessions/$sid?permanent=1")
      (_, trashAfterPerm) <- getJson("/api/sessions/deleted")
      fileGone <- IO.blocking(!os.exists(PathUtil.dataRoot / "sessions" / s"$sid.json"))
    yield
      assertEquals(st1, Status.Ok)
      assertEquals(delBody.hcursor.get[Boolean]("deleted").toOption, Some(true))
      assertEquals(delBody.hcursor.get[Boolean]("softDeleted").toOption, Some(true))
      assert(delBody.hcursor.get[Long]("deletedAt").toOption.exists(_ > 0L))
      assertEquals(delBody.hcursor.get[Long]("ttlMs").toOption, Some(SessionStore.deletedTtlMs))
      assert(!sessionIds(listAfterDelete).contains(sid), "soft-deleted session must be hidden from GET /sessions")
      assertEquals(stTrash, Status.Ok)
      assertEquals(sessionIds(trashBody), List(sid))
      assertEquals(trashBody.hcursor.get[Long]("ttlMs").toOption, Some(SessionStore.deletedTtlMs))
      assertEquals(trashBody.hcursor.get[Int]("ttlDays").toOption, Some(SessionStore.deletedTtlDays))
      assertEquals(stRestore, Status.Ok)
      assertEquals(restoreBody.hcursor.get[Boolean]("restored").toOption, Some(true))
      assertEquals(
        restoreBody.hcursor.downField("session").get[String]("id").toOption,
        Some(sid)
      )
      assert(sessionIds(listAfterRestore).contains(sid), "restored session must return to GET /sessions")
      assert(!sessionIds(trashAfterRestore).contains(sid), "restored session must leave the trash list")
      assertEquals(stNotFound, Status.NotFound)
      assertEquals(stPerm, Status.Ok)
      assertEquals(permBody.hcursor.get[Boolean]("permanent").toOption, Some(true))
      assert(!sessionIds(trashAfterPerm).contains(sid))
      assert(fileGone, "permanent delete must remove the session file")
  }

  test("DELETE is idempotent for an unknown session and does not create a trash entry") {
    for
      (st, body) <- delete("/api/sessions/does-not-exist")
      (_, trash) <- getJson("/api/sessions/deleted")
    yield
      assertEquals(st, Status.Ok)
      assertEquals(body.hcursor.get[Boolean]("softDeleted").toOption, Some(false))
      assertEquals(sessionIds(trash), Nil)
  }

end SessionDeleteTrashRoutesSpec
