package nebflow.core.project

import cats.effect.IO
import cats.syntax.all.*
import fs2.Stream
import io.circe.Json
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SpecResources
import nebflow.core.BotStore
import nebflow.core.entity.BuiltinAgents
import nebflow.core.plugin.PluginRegistry
import nebflow.core.tools.{BlockingSubagent, ToolContext}
import nebflow.shared.{Branding, LlmHandle, LlmRequest, LlmResponse, PathUtil, StreamChunk}

import scala.collection.concurrent.TrieMap
import scala.concurrent.duration.*

/**
 * B5 两层注入·forDelegate 下发通道验收（协议批 #5320/#5767；设计稿《插件两层注入
 * 协议_现状对比__20261218_120114》B5 行，依赖 B3/B4/B7）。
 *
 * 验收判据：**delegate / subagent 注入 spec + 交互性工具对 1 / 2 级零出现**。
 *
 * 负控口径（两步红法）：`PluginInjection.botDelegateInheritance`、
 * `allocatePreparation` 的 `inheritedBotPlugins` 参数与 `BlockingSubagent` 的共享
 * 块腿在本批基点 `24674cd9f`（B7）上**不存在**——同一断言在基点上编译不过（红）。
 *
 * 覆盖面：
 *   1. 通道预滤单点：bot 型受信保留；未安装 / 非 bot 型 WARN+skip（陈旧绑定不堵
 *      派发——与 Bot 会话挂载面同判据）；
 *   2. empty-catalog 腿（分配目录排除 bot 型 ⇒ 目录空的通道落点）：继承段渲染进
 *      1 级块 + builtinTools 授予 + AllocatedSet 审计面只记分配集；无 forDelegate
 *      段的 bot 型旧包空块被过滤；
 *   3. auto-off 腿：plugins.autoAllocate=false ⇒ 继承段照常下发（显式配置面）；
 *   4. disabled 腿：plugins.enabled=false ⇒ 机制关，零下发；
 *   5. 无继承（缺省参数）⇒ 旧行为逐字（空目录 = 空注入）；
 *   6. 交互面零出现：forBot 段、Plugin.md 正文、交互性标记工具不上 1 级合并块；
 *   7. 2 级同享（端到端）：Bot 绑定会话经 BlockingSubagent 起子会话 ⇒ 子会话首条
 *      消息带同一 forDelegate 非交互段（定案①——同通道同块）。
 */
class BotDelegateInjectionSpec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 120.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-bot-delegate-injection"
  private val originalRoot = PathUtil.dataRoot
  private val configPath = tempRoot / Branding.configFileName

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)
    scala.util.Try(os.remove.all(tempRoot))

  private def pluginDir(name: String): os.Path =
    val d = tempRoot / "plugins" / name
    os.makeDir.all(d)
    d

  private def writeManifest(
    dir: os.Path,
    name: String,
    description: String,
    `type`: Option[String],
    extensions: String,
    projects: List[String] = Nil
  ): Unit =
    val typeField = `type`.map(t => s""","type":"$t"""").getOrElse("")
    val projectsField = if projects.nonEmpty then s""","projects":${projects.asJson.noSpaces}""" else ""
    os.write.over(
      dir / "plugin.json",
      s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"$name","version":"1.0.0","description":"$description"$typeField$projectsField$extensions}"""
    )

  private def writeSkill(dir: os.Path, skill: String): Unit =
    os.makeDir.all(dir / "skills" / skill)
    os.write.over(
      dir / "skills" / skill / "SKILL.md",
      s"""---
         |name: $skill
         |description: $skill test skill
         |---
         |# $skill
         |body""".stripMargin
    )

  private def writePluginMd(dir: os.Path, marker: String): Unit =
    os.write.over(dir / "Plugin.md", s"# Plugin.md for $marker\n\nBODY-$marker\n")

  private def writeToolsGrant(dir: os.Path, tools: List[String]): Unit =
    val ns = dir / "org.nebflow"
    os.makeDir.all(ns)
    os.write.over(ns / "tools.json", Json.obj("tools" -> tools.asJson).spaces2)

  // ── fixtures ─────────────────────────────────────────────────────────

  // bot-decl：新声明形态（forBot 段 = 0 级沟通面；forDelegate 段 = 1/2 级非交互面；
  // 工具级交互性标记 send_email=true——只该出现在 0 级交互面，永不进 1/2 级块）
  private val botDecl = pluginDir("bot-decl")

  writeManifest(
    botDecl,
    "bot-decl",
    "two-layer bot fixture plugin",
    `type` = Some("bot"),
    extensions =
      ""","extensions":{"org.nebflow/bot":{"prompt":"for-bot 沟通要求","capabilities":["cap-x"]},""" +
        """"org.nebflow/injection":{"forBot":{"prompt":"for-bot 沟通要求","tools":["WebSearch","send_email"]},""" +
        """"forDelegate":{"prompt":"delegate 沟通要求","knowledge":"delegate 知识段","tools":["WebSearch"]},""" +
        """"tools":{"send_email":true}}}"""
  )
  writeToolsGrant(botDecl, List("WebSearch"))
  writeSkill(botDecl, "usage")
  writePluginMd(botDecl, "bot-decl")

  // bot-legacy：旧包形态（无 injection 声明——B7 迁移面：bot 型映射 for bot 全量，
  // 无 forDelegate 段 ⇒ 1/2 级零注入面）
  private val botLegacy = pluginDir("bot-legacy")

  writeManifest(
    botLegacy,
    "bot-legacy",
    "legacy bot fixture plugin",
    `type` = Some("bot"),
    extensions =
      ""","extensions":{"org.nebflow/bot":{"prompt":"legacy bot prompt","capabilities":["mail-read"]}}"""
  )
  writeSkill(botLegacy, "usage")
  writePluginMd(botLegacy, "bot-legacy")

  // project-plain：非 bot 型对照臂（通道预滤必须跳过——分配目录排除 bot 型的镜像面）。
  // projects 限定到别的项目 ⇒ 本用例数据根的分配目录恒空（empty-catalog 腿可判）。
  private val projectPlain = pluginDir("project-plain")

  writeManifest(
    projectPlain,
    "project-plain",
    "plain project fixture plugin",
    `type` = None,
    extensions = "",
    projects = List("other-project")
  )
  writeSkill(projectPlain, "usage")
  writePluginMd(projectPlain, "project-plain")

  private def resetConfig(): Unit = scala.util.Try(os.remove.all(configPath))

  // ── 1. 通道预滤单点 ──────────────────────────────────────────────────

  test("botDelegateInheritance：bot 型受信保留；未安装 / 非 bot 型 WARN+skip（陈旧绑定不堵派发）"):
    for kept <- PluginInjection.botDelegateInheritance(
        List("bot-decl", "bot-legacy", "project-plain", "no-such-pack")
      )
    yield assertEquals(kept, List("bot-decl", "bot-legacy"), "只留 bot 型包；project 型与未安装 skip")

  // ── 2. empty-catalog 腿（分配目录排除 bot 型 ⇒ 目录空，继承段随派发下发）──

  test("empty-catalog 腿：继承段渲染进 1 级块 + 授予面 + 审计面只记分配集；旧包空块过滤"):
    for
      either <- PluginInjection.allocatePreparation(
        subject = "spec-delegate",
        taskText = "task",
        project = None,
        inheritedBotPlugins = List("bot-decl", "bot-legacy")
      )
      (prep, allocated) = either.fold(err => fail(s"应注入成功: $err"), identity)
      _ = assertEquals(allocated.names, Nil, "审计面只记分配集（目录排除 bot 型 ⇒ 分配集空）")
      _ = assertEquals(allocated.mode, "empty-catalog")
      _ = assert(prep.injectedBlock.contains("<injected-plugins>"), s"包裹应在，得:\n${prep.injectedBlock}")
      _ = assert(
        prep.injectedBlock.contains("Communication: delegate 沟通要求"),
        s"forDelegate.prompt 应上块，得:\n${prep.injectedBlock}"
      )
      _ = assert(
        prep.injectedBlock.contains("delegate 知识段"),
        s"forDelegate.knowledge 应上块，得:\n${prep.injectedBlock}"
      )
      _ = assert(prep.injectedBlock.contains("Tools: WebSearch"), s"forDelegate.tools 应上块，得:\n${prep.injectedBlock}")
      _ = assert(prep.builtinTools.contains("WebSearch"), s"bot 包的 builtin 授予应进 preparation，得: ${prep.builtinTools}")
      _ = assert(!prep.injectedBlock.contains("bot-legacy"), s"无 forDelegate 段的旧包空块应被过滤，得:\n${prep.injectedBlock}")
    yield ()

  // ── 3. auto-off 腿：分配不问模型，Bot 绑定段照常下发 ─────────────────

  // 注意：config 清理必须进 IO 链（guarantee）——try/finally 的 finally 在表达式
  // 求值期执行，会在 IO 运行前就把 config 删掉（热读读回缺省）。
  test("auto-off 腿：plugins.autoAllocate=false ⇒ 继承段照常下发（mode=auto-off）"):
    os.write.over(configPath, """{"plugins":{"autoAllocate":false}}""")
    (for
      either <- PluginInjection.allocatePreparation(
        subject = "spec-delegate-auto-off",
        taskText = "task",
        project = None,
        inheritedBotPlugins = List("bot-decl")
      )
      (prep, allocated) = either.fold(err => fail(s"应注入成功: $err"), identity)
      _ = assertEquals(allocated.mode, "auto-off")
      _ = assert(
        prep.injectedBlock.contains("Communication: delegate 沟通要求"),
        s"auto-off 下继承段应照常下发，得:\n${prep.injectedBlock}"
      )
    yield ()).guarantee(IO(resetConfig()))

  // ── 4. disabled 腿：机制总闸关，零下发 ───────────────────────────────

  test("disabled 腿：plugins.enabled=false ⇒ 继承段随机制关，零下发"):
    os.write.over(configPath, """{"plugins":{"enabled":false}}""")
    (for
      either <- PluginInjection.allocatePreparation(
        subject = "spec-delegate-disabled",
        taskText = "task",
        project = None,
        inheritedBotPlugins = List("bot-decl")
      )
      (prep, allocated) = either.fold(err => fail(s"应成功: $err"), identity)
      _ = assertEquals(allocated.mode, "disabled")
      _ = assertEquals(prep.injectedBlock, "", "机制总闸关 ⇒ 零注入面")
    yield ()).guarantee(IO(resetConfig()))

  // ── 5. 无继承（缺省参数）⇒ 旧行为逐字 ────────────────────────────────

  test("无继承（缺省参数）：empty-catalog 空注入，旧行为逐字"):
    for
      either <- PluginInjection.allocatePreparation(subject = "spec-delegate-plain", taskText = "task")
      (prep, allocated) = either.fold(err => fail(s"应成功: $err"), identity)
      _ = assertEquals(allocated.mode, "empty-catalog")
      _ = assertEquals(prep.injectedBlock, "", "无继承 ⇒ 空（旧行为逐字）")
    yield ()

  // ── 6. 交互面零出现（1 级合并块）─────────────────────────────────────

  test("交互面零出现：forBot 段 / Plugin.md 正文 / 交互性标记工具不上 1 级合并块"):
    for
      either <- PluginInjection.allocatePreparation(
        subject = "spec-delegate-interactive",
        taskText = "task",
        project = None,
        inheritedBotPlugins = List("bot-decl")
      )
      (prep, _) = either.fold(err => fail(s"应注入成功: $err"), identity)
      block = prep.injectedBlock
      _ = assert(!block.contains("for-bot 沟通要求"), s"forBot 段不上 1 级，得:\n$block")
      _ = assert(!block.contains("BODY-bot-decl"), s"Bot 型 Plugin.md 不上 1 级，得:\n$block")
      _ = assert(!block.contains("send_email"), s"交互性标记工具不进执行侧，得:\n$block")
      _ = assert(!block.contains("cap-x"), s"0 级能力面不上 1 级，得:\n$block")
    yield ()

  // ── 7. 2 级同享（端到端）：BlockingSubagent 首条消息带同一非交互段 ──

  /** 脚本化 LLM：按 sessionId 捕获请求并回文本（BlockingSubagentEndToEndSpec 同款）。 */
  private class ScriptedLlm(captured: TrieMap[String, LlmRequest]) extends LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): fs2.Stream[IO, StreamChunk] =
      Stream.eval(IO(captured.put(req.sessionId, req))).drain ++ {
        val reply = "SUBAGENT-FINAL-TEXT"
        if req.tools.exists(_.exists(_.name == "Finish")) then
          Stream(
            StreamChunk.ToolCallChunk(
              nebflow.shared.ToolCall(
                "tc-finish",
                "Finish",
                JsonObject("status" -> "done".asJson, "summary" -> reply.asJson)
              )
            ),
            StreamChunk.Done(None, None)
          )
        else Stream(StreamChunk.TextDelta(reply), StreamChunk.Done(None, None))
      }

  private def dummyParent(system: nebflow.actor.ActorSystem): IO[nebflow.actor.ActorRef[nebflow.actor.AgentCommand]] =
    def loop: nebflow.actor.Behavior[nebflow.actor.AgentCommand] =
      nebflow.actor.Behaviors.receiveMessage[nebflow.actor.AgentCommand](_ => IO.pure(loop))
    system.spawn(loop, s"parent-${scala.util.Random.nextInt(100000)}")

  test("2 级同享：Bot 绑定会话经 BlockingSubagent 起子会话 ⇒ 子会话首条消息带 forDelegate 非交互段"):
    val system = nebflow.actor.ActorSystem("bot-deleg-inj-e2e")
    val captured = TrieMap[String, LlmRequest]()
    BotStore.default
      .create(
        name = "Spec Bot",
        plugins = List("bot-decl"),
        sessionId = Some("e2e-parent")
      )
      .flatMap {
        case Left(err) => IO(fail(s"bot create failed: $err"))
        case Right(bot) =>
          (for
            parent <- dummyParent(system)
            res <- SpecResources.mkResources(system, tempRoot, new ScriptedLlm(captured))
            ctx = ToolContext(
              projectRoot = os.pwd.toString,
              sessionId = Some("e2e-parent"),
              rootSessionId = Some("e2e-parent"),
              sharedResources = Some(res),
              actorSystem = Some(system),
              agentActorRef = Some(parent)
            )
            out <- BlockingSubagent.run(
              prompt = "survey the repo",
              description = "recon",
              ctx = ctx,
              defName = BuiltinAgents.SubagentName
            )
          yield out).guarantee(
            BotStore.default.delete(bot.id).attempt.void *> system.stopAll.handleErrorWith(_ => IO.unit)
          ).flatMap { out =>
            IO {
              assert(out.isRight, s"子会话应完成: $out")
              val subReqs = captured.values.filter(_.sessionId.startsWith("subagent-")).toList
              assert(subReqs.nonEmpty, s"子会话应跑过一轮: ${captured.keys.toList}")
              val allText = subReqs.flatMap(_.messages.map(m => m.content.left.toOption.getOrElse(""))).mkString("\n")
              assert(allText.contains("<injected-plugins>"), s"2 级首条消息应带注入块包裹，得:\n$allText")
              assert(allText.contains("Communication: delegate 沟通要求"), s"forDelegate 段应随 2 级下发，得:\n$allText")
              assert(!allText.contains("for-bot 沟通要求"), s"forBot 段（0 级沟通面）不得进 2 级，得:\n$allText")
              assert(!allText.contains("send_email"), s"交互性标记工具不进 2 级，得:\n$allText")
            }
          }
      }

end BotDelegateInjectionSpec
