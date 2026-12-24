package nebflow.agent

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.agent.PromptSections.*
import nebflow.core.SystemReminders
import nebflow.core.eventtask.EventTaskStore
import nebflow.core.ask.AskSessions
import nebflow.core.tools.BashTool
import nebflow.prompts.PromptCatalog
import nebflow.shared.{Defaults, PathUtil}

/**
 * #5138 gate: prompt sections and system reminders are strictly isolated per role.
 *
 * Roles covered: main root / bot (main-bot role) · temp (normal, pet, bound-doc all
 * share the temp prompt face) · delegate · subagent · subagent-worker ·
 * standalone root · canvas ask. Only explicitly shared sections may appear on every
 * role; role-exclusive sections must never bleed across roles.
 */
class PromptRoleIsolationSpec extends FunSuite:

  private def withIsolatedDataRoot[A](body: => A): A =
    val prev = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "prompt-role-iso")
    PathUtil.setDataRoot(tmp)
    try body
    finally
      PathUtil.setDataRoot(prev)
      os.remove.all(tmp)

  private val rootRouting = "## Routing discipline (bot agent)"
  private val sendMessageScope = "── SendMessage scope ──"
  private val memoryIndex = "## Memory index (bot)"
  private val mountedProjects = "# Mounted Projects"
  private val executors = "# Available executors (Delegate)"
  private val tempSection = "## Temporary Session Scope & Bot Handoff"
  private val botHandoff = "## 转交任务回报义务（Bot 会话）"
  private val eventTaskGuide = "## 自动任务使用指引（Schedule）"
  private val askHardRule = "── Decision & confirmation discipline (AskUserQuestion) ──"

  private val sharedMarkers = List(
    "## Document provenance",
    "── Secrets (credentials) ──",
    "── Quote with message cards",
    "── Time discipline (iron rule) ──"
  )

  private val presentationSection = "## Presentation & uicard Catalog v0"

  private val mainTools =
    Set("Delegate", "SendMessage", "AskUserQuestion", "Bash", "Read", "Write", "Edit", "Schedule", "Pop", "Card")

  private val tempTools = Set(
    "Read",
    "Glob",
    "Grep",
    "Write",
    "Edit",
    "Bash",
    "WebSearch",
    "WebFetch",
    "AskUserQuestion",
    "Pop",
    "SendMessage",
    "Card",
    "ConversationSearch"
  )

  private val executorTools =
    Set("Read", "Write", "Edit", "Glob", "Grep", "Bash", "AskHost", "Subagent", "Finish")

  private val mainRootCtx = PromptContext(
    isMainBot = true,
    isBotSession = false,
    availableTools = mainTools,
    mountedProjectsText = "- demo (workspace): /tmp/demo",
    executorsText = "internal"
  )

  private val botCtx = PromptContext(
    isMainBot = true,
    isBotSession = true,
    availableTools = mainTools,
    mountedProjectsText = "- demo (workspace): /tmp/demo",
    executorsText = "internal"
  )

  private val tempCtx = PromptContext(
    isTempSession = true,
    availableTools = tempTools,
    // Upstream gates this text to main-bot only; the section itself must also refuse it.
    mountedProjectsText = "- demo (workspace): /tmp/demo",
    executorsText = "internal"
  )

  // Temp branch 2 (pet): sessionKind=temp + SessionMeta.botId; same prompt flags
  // and TempSessionAllowedTools face as ordinary temp (BotIdentityResolver.resolveForSession
  // only matches sessionKind="bot").
  private val tempPetCtx = PromptContext(
    isTempSession = true,
    availableTools = tempTools,
    mountedProjectsText = "- demo (workspace): /tmp/demo",
    executorsText = "internal"
  )

  // Temp branch 3a (bound document temp): sessionKind=temp + boundTarget doc;
  // tool face = TempSessionAllowedTools - Edit/Write + DiffEdit.
  private val tempDocCtx = PromptContext(
    isTempSession = true,
    availableTools = (tempTools - "Edit" - "Write") + "DiffEdit",
    mountedProjectsText = "- demo (workspace): /tmp/demo",
    executorsText = "internal"
  )

  private val delegateCtx = PromptContext(
    depth = 1,
    agentName = "stand",
    availableTools = executorTools
  )

  private val subagentCtx = PromptContext(
    depth = 1,
    agentName = "subagent",
    availableTools = Set("Read", "Glob", "Grep", "WebSearch", "WebFetch", "Bash", "Finish")
  )

  private val subagentWorkerCtx = PromptContext(
    depth = 1,
    agentName = "subagent-worker",
    availableTools = Set("Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebSearch", "WebFetch", "Finish")
  )

  private val standaloneCtx = PromptContext(
    agentName = "reviewer",
    availableTools = Set("Read", "AskUserQuestion", "Bash")
  )

  // Temp branch 3b (canvas document session, Canvas Ask `ask-*`; D1 2026-12-17):
  // no `sessionKind = temp` meta, so it is flagged via isCanvasDocSession.
  private val tempCanvasDocCtx = PromptContext(
    agentName = "ask",
    isCanvasDocSession = true,
    availableTools = AskSessions.AllowedTools
  )

  private def blocks(ctx: PromptContext): String = PromptSections.buildConditionalBlocks(ctx)

  test("#5138 shared sections: exactly the generic sections appear on every role"):
    withIsolatedDataRoot {
      val all = List(
        "main-root" -> mainRootCtx,
        "bot" -> botCtx,
        "temp" -> tempCtx,
        "temp-pet" -> tempPetCtx,
        "temp-doc" -> tempDocCtx,
        "delegate" -> delegateCtx,
        "subagent" -> subagentCtx,
        "subagent-worker" -> subagentWorkerCtx,
        "standalone" -> standaloneCtx,
        "temp-canvas-doc" -> tempCanvasDocCtx
      )
      all.foreach { case (role, ctx) =>
        val b = blocks(ctx)
        sharedMarkers.foreach { marker =>
          assert(b.contains(marker), s"$role must receive the shared section '$marker':\n$b")
        }
      }
    }

  test("#5210 presentation section audience: bot + temp (all three branches), never delegate/subagent"):
    withIsolatedDataRoot {
      assertEquals(presentationAudienceKinds, Set("bot", "temp"))
      val audience = List(
        "main-bot" -> mainRootCtx,
        "bot" -> botCtx,
        "temp" -> tempCtx,
        "temp-pet" -> tempPetCtx,
        "temp-doc" -> tempDocCtx,
        "temp-canvas-doc" -> tempCanvasDocCtx
      )
      audience.foreach { case (role, ctx) =>
        assert(blocks(ctx).contains(presentationSection), s"$role must receive the presentation section")
        assert(presentationSessionKind(ctx).exists(presentationAudienceKinds.contains), s"$role audience")
      }
      List(
        "delegate" -> delegateCtx,
        "subagent" -> subagentCtx,
        "subagent-worker" -> subagentWorkerCtx
      ).foreach { case (role, ctx) =>
        assert(!blocks(ctx).contains(presentationSection), s"$role must NOT receive the presentation section")
        assert(!presentationSectionAudience(ctx), s"$role must not be in the presentation audience")
      }
    }

  test("#5138 main-bot role (root and bot) owns routing / SendMessage / memory / projects / executors"):
    withIsolatedDataRoot {
      List("main-root" -> mainRootCtx, "bot" -> botCtx).foreach { case (role, ctx) =>
        val b = blocks(ctx)
        List(rootRouting, sendMessageScope, memoryIndex, mountedProjects, executors).foreach { marker =>
          assert(b.contains(marker), s"$role must receive '$marker':\n$b")
        }
        assert(!b.contains(tempSection), s"$role must not receive the temp section")
      }
      assert(blocks(botCtx).contains(botHandoff), "bot session owns the handoff reporting obligation")
      assert(blocks(botCtx).contains(eventTaskGuide), "bot session with Schedule tool gets the event-task guide")
      assert(!blocks(mainRootCtx).contains(botHandoff), "Nebula root is not a Bot session")
      assert(!blocks(mainRootCtx).contains(eventTaskGuide), "Nebula root is not a Bot session")
    }

  test(
    "#5138/#5222 temp role (normal / pet / bound-doc) holds SendMessage+Pop and receives the SendMessage scope boundary; other main-bot sections stay off"
  ):
    withIsolatedDataRoot {
      List("temp" -> tempCtx, "temp-pet" -> tempPetCtx, "temp-doc" -> tempDocCtx).foreach { case (role, ctx) =>
        val b = blocks(ctx)
        assert(b.contains(tempSection), s"$role must receive the temp section")
        assert(b.contains(askHardRule), s"$role has AskUserQuestion and belongs to the user-facing AskUser rule")
        assert(
          ctx.availableTools.contains("SendMessage") && ctx.availableTools.contains("Pop"),
          s"$role fixture must hold both SendMessage and Pop"
        )
        assert(b.contains(sendMessageScope), s"$role holds SendMessage+Pop and must receive '$sendMessageScope':\n$b")
        List(
          rootRouting,
          memoryIndex,
          mountedProjects,
          executors,
          botHandoff,
          eventTaskGuide
        ).foreach { marker =>
          assert(!b.contains(marker), s"$role leaked main-bot section '$marker':\n$b")
        }
      }
    }

  test(
    "#5222 canvas document temp session (ask-*) holds SendMessage but not Pop — SendMessage scope boundary stays off"
  ):
    withIsolatedDataRoot {
      assert(
        tempCanvasDocCtx.availableTools.contains("SendMessage") && !tempCanvasDocCtx.availableTools.contains("Pop"),
        "canvas doc tool face must have SendMessage and lack Pop"
      )
      assert(
        !blocks(tempCanvasDocCtx).contains(sendMessageScope),
        "a SendMessage-only canvas doc session must not receive the SendMessage/Pop boundary section"
      )
    }

  test(
    "#5138/#5222 executor, worker and canvas-doc roles never receive SendMessage scope / user-facing / main-bot sections"
  ):
    withIsolatedDataRoot {
      List(
        "delegate" -> delegateCtx,
        "subagent" -> subagentCtx,
        "subagent-worker" -> subagentWorkerCtx,
        "temp-canvas-doc" -> tempCanvasDocCtx
      ).foreach { case (role, ctx) =>
        val b = blocks(ctx)
        List(
          rootRouting,
          sendMessageScope,
          memoryIndex,
          mountedProjects,
          executors,
          tempSection,
          botHandoff,
          eventTaskGuide,
          askHardRule
        ).foreach { marker =>
          assert(!b.contains(marker), s"$role leaked section '$marker':\n$b")
        }
      }
    }

  test("#5138 standalone root gets user-facing AskUser rule (tool-gated) but not main-bot-only sections"):
    withIsolatedDataRoot {
      val b = blocks(standaloneCtx)
      assert(b.contains(askHardRule), b)
      List(rootRouting, sendMessageScope, memoryIndex, mountedProjects, executors, tempSection, botHandoff).foreach {
        marker => assert(!b.contains(marker), s"standalone leaked '$marker':\n$b")
      }
    }

  test("#5138 role base prompts: Finish belongs to executor prompts only; temp/root prompts never mention it"):
    val nebulaPrompt = nebflow.core.entity.BuiltinAgents.entry("Nebula").map(_.systemPrompt).getOrElse("")
    val tempPrompt = BotIdentityResolver.buildTempSessionSystemPrompt
    assert(nebulaPrompt.nonEmpty && !nebulaPrompt.contains("`Finish`"), "main prompt must not mention Finish")
    assert(!tempPrompt.contains("Finish"), s"temp prompt must not mention Finish:\n$tempPrompt")
    List(
      PromptCatalog.Roles.NebflowDelegatePrompt,
      PromptCatalog.Roles.SubagentPrompt,
      PromptCatalog.Roles.SubagentWorkerPrompt
    )
      .foreach { p =>
        assert(p.contains("`Finish`"), s"executor prompt must carry the Finish contract: $p")
      }

  test(
    "#5138 shared tool descriptions never carry the Finish contract (tool face is the only role boundary); BashTool only notes finish auto-cleanup"
  ):
    // Finish 即清场（作者令 2026-12-19 10:53）：后台任务说明需同步「done 自动结束等待型任务」，
    // 但共享描述不得搬入 Finish 的调用契约（SoleCall / 五字段 / 角色面说明）。
    assert(!BashTool.description.contains("Call it ALONE"), BashTool.description)
    assert(!BashTool.description.contains("status` (required)"), BashTool.description)
    assert(!BashTool.description.contains("Executor sessions"), BashTool.description)
    assert(
      BashTool.description.contains("Finish(status = \"done\")") &&
        BashTool.description.contains("persistent: true"),
      s"the finish auto-cleanup note must be present: ${BashTool.description}"
    )
    assert(!AskSessions.TempSessionAllowedTools.contains("Finish"))
    assert(!AskSessions.AllowedTools.contains("Finish"))
    assert(!AskSessions.GitVizAllowedTools.contains("Finish"))

  test("#5138 reminder role whitelist: main-bot context reminders never reach temp / delegate / subagent / ask"):
    val taskStore = new EventTaskStore(os.temp.dir() / "reminder-role-iso")
    def collect(isMainBot: Boolean, sid: String): List[String] =
      SystemReminders
        .collectAllIO(
          isUserTurn = true,
          taskStore = taskStore,
          sessionId = Some(sid),
          deviceDelta = "+dev",
          language = Some("zh"),
          isMainBot = isMainBot,
          mountedProjectsDelta = "+proj",
          identityDelta = "identity changed"
        )
        .unsafeRunSync()
        .map(_.category)
        .sorted

    val main = collect(isMainBot = true, sid = "main-sid")
    assert(main.contains("projects"), s"main-bot gets the projects delta: $main")
    List("temp-sid" -> false, "delegate-abc" -> false, "subagent-def" -> false, "ask-1234abcd" -> false)
      .foreach { case (sid, isMainBot) =>
        val got = collect(isMainBot, sid)
        assert(!got.contains("projects"), s"$sid must not receive the projects delta: $got")
        assert(!got.contains("schedule"), s"$sid must not receive schedule reminders: $got")
        // Generic environment reminders remain shared for every role.
        assert(got.contains("devices") && got.contains("language") && got.contains("identity"), s"$sid: $got")
      }

  test("#5138 reminder whitelist is closed: plan/execution flags classify Finish only for executors"):
    val rootDef = nebflow.actor.AgentDef(name = "Nebula", description = "", tools = Nil, systemPrompt = "")
    val execDef = nebflow.actor.AgentDef(name = "stand", description = "", tools = Nil, systemPrompt = "")
    val roles = List(
      "main-root" -> FinishPolicy.isExecutorSession(Some(rootDef), 0, None, Some("root-1"), false),
      "bot" -> FinishPolicy.isExecutorSession(Some(rootDef), 1, None, Some("bot-1"), false, botSession = true),
      "temp" -> FinishPolicy.isExecutorSession(Some(rootDef), 1, None, Some("temp-1"), tempSession = true),
      "ask" -> FinishPolicy.isExecutorSession(Some(execDef), 1, None, Some("ask-1234abcd"), false),
      "delegate" -> FinishPolicy.isExecutorSession(Some(execDef), 1, None, Some("delegate-a"), false),
      "subagent" -> FinishPolicy.isExecutorSession(Some(execDef), 1, None, Some("subagent-b"), false)
    )
    assertEquals(
      roles.filter(_._2).map(_._1).sorted,
      List("delegate", "subagent"),
      s"only executor roles may receive Finish: $roles"
    )
end PromptRoleIsolationSpec
