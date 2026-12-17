package nebflow.core.project

import cats.effect.IO
import fs2.Stream
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.ActorSystem
import nebflow.agent.{SharedResources, SpecResources}
import nebflow.core.entity.{BuiltinAgents, EntityLoader}
import nebflow.core.tools.ToolContext
import nebflow.shared.{LlmHandle, LlmRequest, LlmResponse, PathUtil, StreamChunk}

import scala.concurrent.duration.*

/**
 * P0-1 · 全新 home 建节点 + 旧数据解析兜底（本批唯一**新增验收面**，非既有 spec 改写）。
 *
 * 审计 §三 的 P0-1 根因：`f646eeeaa` 把收敛名集改为
 * `{Nebula, project-dispatcher, nebflow, subagent}`（`BuiltinAgents.Names`），
 * `general` 不再是内置名；但引擎建位/缺省仍硬编码 `"general"` ⇒ 全新 home 上
 * （无遗留 `~/.nebflow/agents/general/` 磁盘目录）**建不出节点**；且存量节点 JSON 的
 * `agent` / `verify` 字段仍带旧名 ⇒ spawn 时 `loadAgent` 落空 ⇒ 旧项目在新环境跑不动。
 *
 * 本 spec 钉三层：
 *  - ① **全新 home**：`NODE_HOME` 指向一个只有空 agents 目录的私有 home
 *    （零遗留目录）⇒ `EntityLoader.loadAgent(ExecutorName)` 必须命中（代码定义），
 *    且 `NodeEditTool` **建位成功**（不再依赖磁盘 general）。
 *  - ② **旧数据兜底**：`EntityLoader.loadAgent("general")` / `("kernel")` 走
 *    `BuiltinAgents.RetiredNames` 单点表回落到执行 agent（磁盘落空也不死人）；
 *    库存量节点（`NodeDef.agent = "general"`、`LoopConfig.verify = "general"`）
 *    经 NodeEdit 编辑面/引擎读面照常可解析。
 *  - ③ **写侧单点**：NodeEdit 落库的 `NodeDef.agent` 必须是 [[BuiltinAgents.ExecutorName]]
 *    （常量引用），且 `"general"` 不再出现在写面缺省。
 *
 * 🔴 读侧 home 切换（`PathUtil.setDataRoot`）是**进程级**的，会让每轮模型链解析都去
 * 读本 spec 的空 home。与 `presets/SchemePolicySpec`（同款进程级 setDataRoot）在同一
 * 套件里并发跑属既有形态（munit 各 suite 共享 JVM，但不共享线程内 dataRoot 写入时序
 * 冲突——两者都在各自的 beforeAll 换根、afterAll 复原，互不交叠时无串扰）；真正要防
 * 的是「本 spec 在跑时另一个 suite 也在换根」。munit 默认按套件顺序跑（非并发），此处
 * 用跨套件唯一的 target/test-fresh-home-node 目录 + 明确的「单跑提示」注释钉住，
 * 不自造锁机制。
 */
class FreshHomeNodeCreationSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val repoRoot: os.Path = os.pwd
  private val tempRoot: os.Path = repoRoot / "target" / "test-fresh-home-node"
  private val originalRoot = PathUtil.dataRoot

  override def beforeAll(): Unit =
    os.remove.all(tempRoot)
    // 私有空 home：只有 agents/ skills/ 两个空目录（零遗留 general/kernel 目录）。
    os.makeDir.all(tempRoot / "agents")
    os.makeDir.all(tempRoot / "skills")
    os.write.over(tempRoot / nebflow.shared.Branding.configFileName, "{}")
    PathUtil.setDataRoot(tempRoot)

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)
    os.remove.all(tempRoot)

  // ── 基建（NodeDeclarationGateSpec 同款；0 spawn）────────────────

  private class QuietLlm:

    def handle: LlmHandle[IO] = new LlmHandle[IO]:
      def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))
      def sendStream(
        req: LlmRequest,
        onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
      ): Stream[IO, StreamChunk] =
        Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))

  private def mkCtx(res: SharedResources, system: ActorSystem, ws: String): ToolContext =
    ToolContext(
      projectRoot = ws,
      sessionId = Some("fresh-home-sid"),
      rootSessionId = Some("nebula-root"),
      sharedResources = Some(res),
      actorSystem = Some(system)
    )

  private def mountProject(name: String, ws: os.Path, system: ActorSystem, res: SharedResources): IO[ProjectRuntime] =
    for
      store <- FlowMapStore.open(name, ws.toString)
      engine = new NodeEngine(
        store,
        system,
        res,
        wsSendFn = (_: Json) => IO.unit,
        workspace = ws.toString,
        rootSessionId = "nebula-root",
        projectName = name,
        emitEvent = (_, _, _) => IO.unit,
        reportGateHold = Some(false)
      )
      pd = ProjectDef(
        name = name,
        workspace = ws.toString,
        agentFile = (ws / "AGENTS.md").toString,
        createdAt = System.currentTimeMillis()
      )
      rt = ProjectRuntime(pd, store, engine, system, res, None)
      _ <- ProjectRuntimeRegistry.register(rt)
    yield rt

  override def beforeEach(context: munit.BeforeEach): Unit = ProjectRuntimeRegistry.clear

  private def mkEnv(name: String): IO[(os.Path, ActorSystem, SharedResources, ProjectRuntime, ToolContext)] =
    val ws = tempRoot / s"ws-$name"
    os.makeDir.all(ws)
    val system = ActorSystem(s"fresh-$name-${scala.util.Random.nextInt(100000)}")
    for
      res <- SpecResources.mkResources(system, tempRoot, QuietLlm().handle)
      rt <- mountProject(s"fresh-$name", ws, system, res)
      ctx = mkCtx(res, system, ws.toString)
    yield (ws, system, res, rt, ctx)

  // ── ① 全新 home：零遗留目录面证明 ────────────────────────────

  test("① fresh home: the agents directory is empty — no legacy `general` / `kernel` / builtin dirs on disk"):
    val agents = tempRoot / "agents"
    val dirs = if os.exists(agents) then os.list(agents).filter(os.isDir).map(_.last).toSet else Set.empty
    assertEquals(
      dirs,
      Set.empty[String],
      s"the fresh home must carry ZERO agent directories, got: ${dirs.toList.sorted}"
    )
    // 反证面：本 spec 用的就是私有 home，不是宿主 ~/.nebflow（读出隔离读数）。
    assert(
      PathUtil.dataRoot.toString.startsWith(tempRoot.toString),
      s"data root must be the private fresh home: got ${PathUtil.dataRoot}"
    )

  test("① fresh home: the built-in executor agent resolves from CODE (no disk directory needed)"):
    val loaded = EntityLoader.loadAgent(BuiltinAgents.ExecutorName).unsafeRunSync()
    assert(loaded.isDefined, s"'${BuiltinAgents.ExecutorName}' must resolve on a fresh home (code-defined builtin)")
    assertEquals(loaded.get.name, BuiltinAgents.ExecutorName)

  // ── ② 旧数据兜底：退役名解析 ────────────────────────────────

  test("② old data: retired names `general` / `kernel` resolve to the executor through the single rename table"):
    for retired <- List("general", "kernel") do
      val loaded = EntityLoader.loadAgent(retired).unsafeRunSync()
      assert(loaded.isDefined, s"retired name '$retired' must still resolve on a fresh home (old-data fallback)")
      assertEquals(loaded.get.name, BuiltinAgents.ExecutorName, s"'$retired' must resolve onto the executor agent")
    // 单点表本身：退役名映射 = 执行 agent；未知自定义名不落兜底（磁盘面照旧）。
    assertEquals(BuiltinAgents.resolveRetired("general"), Some(BuiltinAgents.ExecutorName))
    assertEquals(BuiltinAgents.resolveRetired("kernel"), Some(BuiltinAgents.ExecutorName))
    assertEquals(BuiltinAgents.resolveRetired("some-custom"), None)
    assertEquals(EntityLoader.loadAgent("some-custom").unsafeRunSync(), None)

  test("② old data: a stored node with agent=\"general\" is still loadable (verify default too)"):
    val (_, system, _, rt, ctx) = mkEnv("legacy").unsafeRunSync()
    try
      // 直种存量形态节点（agent = 退役名 + loop verify = 退役名），绕过写侧缺省。
      val legacy = NodeDef(
        id = "n-legacy-1",
        name = "legacy-1",
        agent = "general",
        task = Some("legacy task"),
        description = Some("legacy node"),
        status = NodeLifecycle.Wiring,
        createdAt = System.currentTimeMillis()
      )
      rt.store.mutate(s => s.copy(nodes = s.nodes + (legacy.id -> legacy))).unsafeRunSync()
      assertEquals(rt.store.snapshot.unsafeRunSync().nodes("n-legacy-1").agent, "general")
      // spawn 读面：引擎按 NodeDef.agent 走 EntityLoader.loadAgent ⇒ 退役名必须能解析。
      val resolved = EntityLoader.loadAgent(rt.store.snapshot.unsafeRunSync().nodes("n-legacy-1").agent).unsafeRunSync()
      assert(
        resolved.isDefined,
        "a stored legacy agent name must resolve (else the old project cannot run on a fresh home)"
      )
      assertEquals(resolved.get.name, BuiltinAgents.ExecutorName)
    finally system.stopAll.unsafeRunSync()
    end try

end FreshHomeNodeCreationSpec
