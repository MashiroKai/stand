package nebflow.gateway

import cats.effect.IO
import cats.effect.std.Dispatcher
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.compact.HistoryArchiver
import nebflow.core.project.{ProjectDef, ProjectStore}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.llm.ModelCandidate
import nebflow.shared.*
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization

import java.nio.file.Files

/** 交付配置面板 REST 面（#4801 批）：GET 实读数字 + PUT CAS/校验/落盘。 */
class DeliveryConfigRoutesSpec extends CatsEffectSuite:

  private val Token = "test-delivery-config-token"
  private var tmpDir: os.Path = null
  private var savedRoot: os.Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmpDir = os.Path(Files.createTempDirectory("nb-delivery-config"))
    PathUtil.setDataRoot(tmpDir)

  override def afterEach(context: munit.AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    try
      if java.nio.file.Files.exists(tmpDir.toNIO) then
        import scala.jdk.CollectionConverters.*
        val stream = java.nio.file.Files.walk(tmpDir.toNIO)
        try
          stream.iterator().asScala.toList.sortBy(_.toString.length).reverse.foreach { f =>
            try f.toFile.setWritable(true)
            catch case _: Throwable => ()
            try java.nio.file.Files.deleteIfExists(f)
            catch case _: Throwable => ()
          }
        finally stream.close()
    catch case _: Throwable => ()

  private def initGitRepo(dir: os.Path): Unit =
    os.makeDir.all(dir)
    os.proc("git", "init").call(cwd = dir)
    os.proc("git", "config", "user.email", "test@example.com").call(cwd = dir)
    os.proc("git", "config", "user.name", "Test").call(cwd = dir)
    os.write.over(dir / "README.md", "hello\n")
    os.proc("git", "add", "README.md").call(cwd = dir)
    os.proc("git", "commit", "-m", "init").call(cwd = dir)

  private def registerProject(name: String, ws: os.Path): Unit =
    val pd = ProjectDef(name = name, workspace = ws.toString, agentFile = (ws / "AGENTS.md").toString, createdAt = 1L)
    os.write.over(ProjectStore.projectJsonPath(name), pd.asJson.noSpaces, createFolders = true)

  private def mkResources: SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = null,
      projectRoot = os.pwd,
      thinkingConfigRef = cats.effect.Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(tmpDir / "archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
      friendService = None
    )

  private def mkRoutes(dispatcher: Dispatcher[IO]): IO[HttpRoutes[IO]] =
    for sessions <- GatewaySessionStore.create()
    yield
      val api = new RestApiRoutes(
        tokenRef = cats.effect.Ref.unsafe[IO, String](Token),
        sessions = sessions,
        configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](
          NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
        ),
        sharedResources = mkResources,
        // 通知腿要真跑 sessionStore.listSessionsByAgent（升级 Nebula 面）——临时根实例，不碰生产。
        sessionStore = new SessionStore(tmpDir / "sessions", tmpDir / "tasks"),
        wsRoutes = null,
        neblinkService = None
      )
      ProjectsRoutes.routes(api.restApiCtx)

  private def call(routes: HttpRoutes[IO], method: Method, uri: String, body: Option[Json] = None): IO[Response[IO]] =
    val base = Request[IO](method = method, uri = Uri.unsafeFromString(uri))
      .putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, Token)))
    routes.orNotFound.run(body.fold(base)(b => base.withEntity(b)))

  test("GET：缺省配置（mode A）+ git 实读数字"):
    val repo = tmpDir / "repo"
    initGitRepo(repo)
    registerProject("cfgproj", repo)
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        resp <- call(routes, Method.GET, "/projects/cfgproj/delivery-config")
        body <- resp.as[Json]
      yield
        assertEquals(resp.status, Status.Ok, body.toString)
        val cfg = body.hcursor.downField("config")
        assertEquals(cfg.get[String]("mode").toOption, Some("A"))
        assertEquals(cfg.get[Int]("version").toOption, Some(1))
        assertEquals(cfg.get[Boolean]("policyFileMissing").toOption, Some(true), body.toString)
        assert(cfg.get[List[String]]("policySearchedPaths").toOption.exists(_.size == 2), body.toString)
        val nums = body.hcursor.downField("numbers")
        assert(nums.get[Int]("branches").toOption.exists(_ >= 0), body.toString)
        assert(nums.get[Int]("worktrees").toOption.exists(_ >= 1), s"worktrees should count the repo itself: $body")
        assert(nums.get[String]("readAt").toOption.exists(_.nonEmpty), body.toString)
    }

  test("GET：branches 列本地分支（与 numbers.branches 同源）；gateCandidates 按来源返回"):
    val repo = tmpDir / "repo3"
    initGitRepo(repo)
    os.proc("git", "branch", "feat/base").call(cwd = repo)
    os.proc("git", "branch", "release-1").call(cwd = repo)
    os.write.over(repo / "package.json", """{"scripts":{"check":"node scripts/run-checks.mjs"}}""")
    os.write.over(repo / "Makefile", "check:\n\techo ok\n")
    os.write.over(
      repo / "scripts" / "run-checks.mjs",
      "const CHECKS = [nodeCheck('js-types', 'check-js-types')];\n",
      createFolders = true
    )
    os.write.over(repo / "AGENTS.md", "跑 `npm run check` 门禁。\n")
    os.write.over(repo / "README.md", "```\nmake check\n```\n")
    registerProject("cfgproj3", repo)
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        resp <- call(routes, Method.GET, "/projects/cfgproj3/delivery-config")
        body <- resp.as[Json]
      yield
        assertEquals(resp.status, Status.Ok, body.toString)
        val branches = body.hcursor.downField("branches").as[List[String]].getOrElse(Nil)
        assert(branches.contains("feat/base"), body.toString)
        assert(branches.contains("release-1"), body.toString)
        val headBranch = os.proc("git", "rev-parse", "--abbrev-ref", "HEAD").call(cwd = repo).out.text().trim
        assertEquals(body.hcursor.get[String]("currentBranch").toOption, Some(headBranch), body.toString)
        val numBranches = body.hcursor.downField("numbers").get[Int]("branches").toOption.getOrElse(-1)
        assertEquals(branches.size, numBranches, body.toString)
        val cands = body.hcursor.downField("gateCandidates").as[List[Json]].getOrElse(Nil)
        def has(source: String, command: String): Boolean = cands.exists { c =>
          c.hcursor.get[String]("source").toOption.contains(source) &&
          c.hcursor.get[String]("command").toOption.contains(command)
        }
        assert(has("package.json", "npm run check"), body.toString)
        assert(has("Makefile", "make check"), body.toString)
        assert(has("run-checks.mjs", "node scripts/check-js-types.mjs"), body.toString)
        assert(has("AGENTS.md", "npm run check"), body.toString)
        assert(has("README.md", "make check"), body.toString)
        assert(
          cands.forall { c =>
            c.hcursor.get[String]("source").toOption.exists(_.nonEmpty) &&
            c.hcursor.get[String]("label").toOption.exists(_.nonEmpty) &&
            c.hcursor.get[String]("command").toOption.exists(_.nonEmpty)
          },
          body.toString
        )
    }

  test("PUT 全链路：保存（version+1）→ GET 读回；A→B 拒绝 → 409 人话；CAS 过期 → 409"):
    val repo = tmpDir / "repo2"
    initGitRepo(repo)
    registerProject("cfgproj2", repo)
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        // 1. 先落基线/目标（首次保存，expectedVersion=1）
        put1 <- call(
          routes,
          Method.PUT,
          "/projects/cfgproj2/delivery-config",
          Some(
            Json.obj(
              "expectedVersion" -> 1.asJson,
              "integrationLine" -> "feat/base".asJson,
              "developmentLine" -> "feat/base".asJson
            )
          )
        )
        body1 <- put1.as[Json]
        // 2. A→B 门禁未配 → 409 人话（不含 code/文件名）
        put2 <- call(
          routes,
          Method.PUT,
          "/projects/cfgproj2/delivery-config",
          Some(Json.obj("expectedVersion" -> 2.asJson, "mode" -> "B".asJson))
        )
        body2 <- put2.as[Json]
        // 3. 配上门禁 → B 落盘成功
        put3 <- call(
          routes,
          Method.PUT,
          "/projects/cfgproj2/delivery-config",
          Some(Json.obj("expectedVersion" -> 2.asJson, "mode" -> "B".asJson, "acceptCheck" -> "make check".asJson))
        )
        body3 <- put3.as[Json]
        // 4. CAS 过期 → 409
        put4 <- call(
          routes,
          Method.PUT,
          "/projects/cfgproj2/delivery-config",
          Some(Json.obj("expectedVersion" -> 2.asJson, "mode" -> "A".asJson))
        )
        body4 <- put4.as[Json]
        // 5. GET 读回最终态
        resp5 <- call(routes, Method.GET, "/projects/cfgproj2/delivery-config")
        body5 <- resp5.as[Json]
      yield
        assertEquals(put1.status, Status.Ok, body1.toString)
        assertEquals(body1.hcursor.downField("config").get[Int]("version").toOption, Some(2), body1.toString)
        assertEquals(put2.status, Status.Conflict, body2.toString)
        val reason2 = body2.hcursor.get[String]("error").getOrElse("")
        assert(reason2.contains("门禁"), reason2)
        assert(!reason2.toLowerCase.contains("http"), reason2)
        assertEquals(put3.status, Status.Ok, body3.toString)
        assertEquals(body3.hcursor.downField("config").get[String]("mode").toOption, Some("B"), body3.toString)
        assertEquals(put4.status, Status.Conflict, body4.toString)
        assert(body4.hcursor.get[String]("error").getOrElse("").contains("刷新"), body4.toString)
        assertEquals(resp5.status, Status.Ok, body5.toString)
        assertEquals(body5.hcursor.downField("config").get[String]("mode").toOption, Some("B"), body5.toString)
        assertEquals(body5.hcursor.downField("config").get[Int]("version").toOption, Some(3), body5.toString)
    }

  test("PUT protectedTargets：写入 branch-policy.json 已有字段；不带时保持原值；非法项整笔拒绝"):
    val repo = tmpDir / "repo-protected"
    initGitRepo(repo)
    registerProject("cfgprotected", repo)
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        // 1. 带 protectedTargets（含空白/重复）→ 归一落盘
        put1 <- call(
          routes,
          Method.PUT,
          "/projects/cfgprotected/delivery-config",
          Some(
            Json.obj(
              "expectedVersion" -> 1.asJson,
              "integrationLine" -> "feat/base".asJson,
              "developmentLine" -> "feat/base".asJson,
              "protectedTargets" -> List(" main ", "release*", "main", "hotfix-*").asJson
            )
          )
        )
        body1 <- put1.as[Json]
        disk1 <- IO.blocking(os.read(repo / ".stand" / "branch-policy.json"))
        // 2. 不带 protectedTargets（老调用方）→ 保护目标保持原值
        put2 <- call(
          routes,
          Method.PUT,
          "/projects/cfgprotected/delivery-config",
          Some(Json.obj("expectedVersion" -> 2.asJson, "acceptCheck" -> "make check".asJson))
        )
        body2 <- put2.as[Json]
        disk2 <- IO.blocking(os.read(repo / ".stand" / "branch-policy.json"))
        // 3. 非法项（空白）→ 整笔拒绝（409 人话），版本与文件不动
        put3 <- call(
          routes,
          Method.PUT,
          "/projects/cfgprotected/delivery-config",
          Some(Json.obj("expectedVersion" -> 3.asJson, "protectedTargets" -> List("main", " ").asJson))
        )
        body3 <- put3.as[Json]
        disk3 <- IO.blocking(os.read(repo / ".stand" / "branch-policy.json"))
        // 4. 形状非法（非数组 / 含非字符串）→ 400 人话
        put4 <- call(
          routes,
          Method.PUT,
          "/projects/cfgprotected/delivery-config",
          Some(Json.obj("expectedVersion" -> 3.asJson, "protectedTargets" -> "main".asJson))
        )
        body4 <- put4.as[Json]
        put5 <- call(
          routes,
          Method.PUT,
          "/projects/cfgprotected/delivery-config",
          Some(Json.obj("expectedVersion" -> 3.asJson, "protectedTargets" -> Json.arr("main".asJson, 7.asJson)))
        )
        body5 <- put5.as[Json]
        // 4b. 写法不支持（hotfix/*）→ 409 人话，版本与文件不动
        put6 <- call(
          routes,
          Method.PUT,
          "/projects/cfgprotected/delivery-config",
          Some(Json.obj("expectedVersion" -> 3.asJson, "protectedTargets" -> List("main", "hotfix/*").asJson))
        )
        body6 <- put6.as[Json]
        disk4 <- IO.blocking(os.read(repo / ".stand" / "branch-policy.json"))
        // 5. GET 读回最终态
        get1 <- call(routes, Method.GET, "/projects/cfgprotected/delivery-config")
        body7 <- get1.as[Json]
      yield
        assertEquals(put1.status, Status.Ok, body1.toString)
        assertEquals(body1.hcursor.downField("config").get[Int]("version").toOption, Some(2), body1.toString)
        val diskJson = io.circe.parser.parse(disk1).toOption.getOrElse(Json.Null)
        assertEquals(
          diskJson.hcursor.get[List[String]]("protectedTargets").toOption,
          Some(List("main", "release*", "hotfix-*")),
          disk1
        )
        assert(!diskJson.hcursor.downField("protectedPush").focus.exists(!_.isNull), s"no new structure: $disk1")
        assertEquals(put2.status, Status.Ok, body2.toString)
        assertEquals(
          body2.hcursor.downField("config").get[List[String]]("protectedTargets").toOption,
          Some(List("main", "release*", "hotfix-*")),
          body2.toString
        )
        assert(disk2.contains("\"hotfix-*\""), disk2)
        assertEquals(put3.status, Status.Conflict, body3.toString)
        val reason3 = body3.hcursor.get[String]("error").getOrElse("")
        assert(reason3.contains("第 2 项") && reason3.contains("为空"), reason3)
        assertEquals(disk3, disk2, "rejected write must not touch branch-policy.json")
        assertEquals(put4.status, Status.BadRequest, body4.toString)
        assert(body4.hcursor.get[String]("error").getOrElse("").contains("字符串数组"), body4.toString)
        assertEquals(put5.status, Status.BadRequest, body5.toString)
        assert(body5.hcursor.get[String]("error").getOrElse("").contains("字符串"), body5.toString)
        assertEquals(put6.status, Status.Conflict, body6.toString)
        val reason6 = body6.hcursor.get[String]("error").getOrElse("")
        assert(reason6.contains("写法不支持") && reason6.contains("精确分支名") && reason6.contains("hotfix-*"), reason6)
        assertEquals(disk4, disk2, "unsupported pattern must not touch branch-policy.json")
        assertEquals(get1.status, Status.Ok, body7.toString)
        assertEquals(body7.hcursor.downField("config").get[Int]("version").toOption, Some(3), body7.toString)
        assertEquals(
          body7.hcursor.downField("config").get[List[String]]("protectedTargets").toOption,
          Some(List("main", "release*", "hotfix-*")),
          body7.toString
        )
    }
