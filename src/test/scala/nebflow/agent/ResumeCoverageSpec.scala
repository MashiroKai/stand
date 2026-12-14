package nebflow.agent

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{ActorRef, AgentCommand, Behavior, Behaviors}
import nebflow.core.SessionStore
import nebflow.shared.{ContentBlock, Message, MessageRole, PathUtil}

import scala.concurrent.duration.*

/**
 * graceful-restart-resume 实现批 B3 的验收 spec（续跑全覆盖 + 一行重启事实）。
 *
 * 用例（与 `openspec/changes/graceful-restart-resume/trace.json` 的 GRR-SCN-007 / GRR-SCN-008 同字面量）：
 *  - **GRR-7**：root 续跑注入 = 回放 `tool_result` + **恰好一行**重启事实（含原因与时间）。
 *    钉死：注入块的 `tool_result` 回放仍在；重启事实恰一行（无换行）；带 `cause:` 线值与
 *    ISO-8601 时刻（落在本 boot 的墙钟附近）；块序 = tool_result 在前、注记文本在后
 *    （协议块序硬约束，design §13 B3 偏离 1）。
 *  - **GRR-8**：全形态续跑后未配对 `tool_use` 计数为 0 且断点读数进上下文。
 *    形态 = root / bot / ask（`RootSessionRevival` 三条腿同一判据单点）+ parked 干净边界尾
 *    （B2 让出形态：仅热重启后继 boot 续跑）；断点读数（cursor / completedTurns /
 *    completedToolRounds）一句进上下文且与盘上台账一致；台账计数单调 +1。
 *
 * 另有定向负控：`includeBoundaryTail=false`（普通冷启动）不把干净边界尾续回去；
 * temp 会话不参与本腿；`boundaryResumePlan` 无注记时 `dispatchCommand` 走
 * `ResumeFromBoundary`（零注入）。
 */
class ResumeCoverageSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 60.seconds

  private val originalRoot = PathUtil.dataRoot

  private val props = List(
    "nebflow.startup.recovery.manual",
    "nebflow.root.resume.enabled",
    "nebflow.root.resume.bootCap",
    "nebflow.root.resume.maxAgeMs"
  )

  override def beforeEach(context: munit.BeforeEach): Unit = props.foreach(sys.props.remove)
  override def afterEach(context: munit.AfterEach): Unit = props.foreach(sys.props.remove)

  override def afterAll(): Unit =
    nebflow.core.ask.AskGatewayServices.uninstall()
    PathUtil.setDataRoot(originalRoot)

  /** 末轮悬挂 AskHost 的转录（`recoverableAskHostOnly` 的唯一自动续跑形态）。 */
  private def interruptedTranscript: List[Message] = List(
    Message(MessageRole.User, Left("please ask the author")),
    Message(
      MessageRole.Assistant,
      Right(
        List(
          ContentBlock.Text("asking now"),
          ContentBlock.ToolUse("call-1", "AskHost", JsonObject("question" -> "continue?".asJson))
        )
      )
    )
  )

  /** 干净工具边界尾（B2 park 让出的盘上形态：末条 = 已配对的 user(tool_results)）。 */
  private def boundaryTailTranscript: List[Message] = List(
    Message(MessageRole.User, Left("run the probe")),
    Message(
      MessageRole.Assistant,
      Right(List(ContentBlock.ToolUse("call-b1", "Bash", JsonObject("command" -> "echo hi".asJson))))
    ),
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult("call-b1", "hi", Some(false)))))
  )

  /** 给会话登记一条 pending AskHost 账本行（资格闸的对账凭据）。 */
  private def grantAskLedger(sessionId: String, callId: String = "call-1"): IO[Unit] = IO.blocking {
    os.makeDir.all(PathUtil.dataRoot / "askhost")
    os.write.append(
      PathUtil.dataRoot / "askhost" / "ledger.jsonl",
      s"""{"correlationId":"ask-$sessionId-$callId","workerSession":"$sessionId",""" +
        s""""rootSession":"root-x","sourceAgent":"Nebula","toolCallId":"$callId",""" +
        s""""status":"pending","question":"continue?"}\n"""
    )
  }

  private final case class Capture(system: nebflow.actor.ActorSystem, received: Ref[IO, List[AgentCommand]])

  private def withCapture(name: String)(body: Capture => IO[Unit]): IO[Unit] =
    val system = nebflow.actor.ActorSystem(s"resume-cov-$name-${java.util.UUID.randomUUID().toString.take(6)}")
    Ref.of[IO, List[AgentCommand]](Nil).flatMap { received =>
      body(Capture(system, received)).guarantee(system.stopAll.attempt.void)
    }

  private def withCaptureIO(name: String)(body: Capture => IO[Unit]): IO[Unit] =
    val system = nebflow.actor.ActorSystem(s"resume-cov-$name-${java.util.UUID.randomUUID().toString.take(6)}")
    Ref.of[IO, List[AgentCommand]](Nil).flatMap { received =>
      body(Capture(system, received)).guarantee(system.stopAll.attempt.void)
    }

  private def captureBehavior(capture: Capture): Behavior[AgentCommand] =
    Behaviors.receiveMessage[AgentCommand] { msg =>
      capture.received.update(_ :+ msg).as(captureBehavior(capture))
    }

  private def waitForInjections(capture: Capture, min: Int): IO[List[AgentCommand.UserInput]] =
    def go(deadline: Long): IO[List[AgentCommand.UserInput]] =
      capture.received.get
        .map(_.collect { case u: AgentCommand.UserInput => u })
        .flatMap { ins =>
          if ins.size >= min || System.currentTimeMillis() >= deadline then IO.pure(ins)
          else IO.sleep(20.millis) *> go(deadline)
        }
    go(System.currentTimeMillis() + 5000L)

  private final case class StoreFx(store: SessionStore, tmp: os.Path)

  private def withStore(name: String)(body: StoreFx => IO[Unit]): Unit =
    val tmp = os.temp.dir(prefix = s"resume-cov-$name")
    PathUtil.setDataRoot(tmp / "data")
    os.makeDir.all(tmp / "sessions")
    os.makeDir.all(tmp / "tasks")
    val io = body(StoreFx(SessionStore(tmp / "sessions", tmp / "tasks"), tmp))
    try io.unsafeRunSync()
    finally
      nebflow.core.ask.AskGatewayServices.uninstall()
      PathUtil.setDataRoot(originalRoot)
      os.remove.all(tmp)

  private def depsOf(store: SessionStore, capture: Capture): RootSessionRevival.Deps =
    RootSessionRevival.Deps(
      store,
      sid => capture.system.spawn(captureBehavior(capture), s"agent-$sid").asInstanceOf[IO[ActorRef[AgentCommand]]]
    )

  /** 全量配对扫描：未配对 tool_use 的 id 列表（验收仪表「boot 后未配对 tool_use 数 == 0」同判据）。 */
  private def unpairedToolUses(messages: List[Message]): List[String] =
    val answered: Set[String] = messages
      .collect { case Message(MessageRole.User, Right(blocks), _, _, _, _) =>
        blocks.collect { case ContentBlock.ToolResult(id, _, _) => id }
      }
      .flatten
      .toSet
    messages.collect { case Message(MessageRole.Assistant, Right(blocks), _, _, _, _) =>
      blocks.collect { case ContentBlock.ToolUse(id, _, _, _) if !answered.contains(id) => id }
    }.flatten

  /** 注入后上下文（续跑腿把 injectBlocks / injectText 作为一条 user 消息追加 후的完整形态）。 */
  private def contextAfterInjection(plan: nebflow.core.ResumeHandoff.Plan): List[Message] =
    val injected = plan.injectBlocks match
      case Some(blocks) if blocks.nonEmpty => List(Message(MessageRole.User, Right(blocks)))
      case _ if plan.injectText.trim.nonEmpty => List(Message(MessageRole.User, Left(plan.injectText)))
      case _ => Nil
    plan.transcript ++ injected

  /** 注入给模型看的全部文本（块文本 + injectText）。 */
  private def visibleText(u: AgentCommand.UserInput): List[String] =
    u.blocks.getOrElse(Nil).collect { case ContentBlock.Text(t) => t } :+ u.text

  /** 重启事实行（领头符号锚）。 */
  private def restartNoteLines(texts: List[String]): List[String] =
    texts.flatMap(_.split("\n", -1).toList).map(_.trim).filter(_.startsWith(nebflow.core.ResumeHandoff.RestartNoteLead))

  // ── GRR-7 ──────────────────────────────────────────────────────────────

  test("GRR-7 root 续跑注入 = 回放 tool_result + 恰好一行重启事实（含原因与时间）") {
    withStore("grr7") { fx =>
      withCapture("grr7") { capture =>
        for
          s <- fx.store.createSession("interrupted root", agentName = Some("Nebula"))
          _ <- fx.store.saveMessagesForSession(s.id, interruptedTranscript)
          _ <- grantAskLedger(s.id)
          _ <- fx.store.flushPendingMessages
          _ = assertEquals(unpairedToolUses(interruptedTranscript), List("call-1"), "precondition: dangling tail")
          t0 = System.currentTimeMillis()
          resumed <- RootSessionRevival.resumeAll(depsOf(fx.store, capture))
          _ = assertEquals(resumed, List(s.id), "the interrupted root session resumes")
          injections <- waitForInjections(capture, min = 1)
          _ = assertEquals(injections.size, 1, "exactly one resume injection")
          inj = injections.head
          _ = assertEquals(inj.source, Some(nebflow.core.ResumeHandoff.Source))
          blocks = inj.blocks.getOrElse(Nil)
          // ① 回放 tool_result（无感续跑本体不变）
          trIdx = blocks.indexWhere {
            case r: ContentBlock.ToolResult => r.toolUseId == "call-1"
            case _ => false
          }
          _ = assert(trIdx >= 0, s"replayed tool_result for call-1 must be present: $blocks")
          // ② 恰好一行重启事实（含原因与时间）
          texts = visibleText(inj)
          notes = restartNoteLines(texts)
          _ = assertEquals(notes.size, 1, s"exactly ONE restart-fact line; got ${notes.size}: $notes")
          note = notes.head
          _ = assert(!note.contains("\n"), "the restart fact is exactly one line (no newline)")
          _ = assert(note.contains("cause: engine-restart"), s"cause carries the wire value: $note")
          atIdx = note.indexOf("at: ")
          _ = assert(atIdx > 0, s"restart fact carries the timestamp: $note")
          stampRaw = note.drop(atIdx + 4).takeWhile(c => c != ')' && !c.isWhitespace)
          parsed <- IO.blocking(java.time.OffsetDateTime.parse(stampRaw))
          stampMs = parsed.toInstant.toEpochMilli
          _ = assert(
            stampMs >= t0 - 2000 && stampMs <= System.currentTimeMillis() + 2000,
            s"timestamp is this boot's wall clock: $stampRaw (t0=$t0)"
          )
          // ③ 块序：tool_result 在前、注记文本块在后（协议块序硬约束；design §13 B3 偏离 1）
          noteIdx = blocks.indexWhere {
            case ContentBlock.Text(t) => t.trim.startsWith(nebflow.core.ResumeHandoff.RestartNoteLead)
            case _ => false
          }
          _ = assert(noteIdx > trIdx, s"protocol block order: tool_result($trIdx) before note($noteIdx)")
          // ④ 续跑后上下文未配对 tool_use == 0
          after = contextAfterInjection(
            nebflow.core.ResumeHandoff.Plan(
              transcript = interruptedTranscript,
              pending = Nil,
              injectBlocks = Some(blocks),
              injectText = inj.text,
              atToolBoundary = true,
              fallbackReason = None,
              repairedMidHistory = 0
            )
          )
          _ = assertEquals(unpairedToolUses(after), Nil, "after injection every tool_use is paired")
        yield ()
      }
    }
  }

  // ── GRR-8 ──────────────────────────────────────────────────────────────

  test("GRR-8 全形态续跑后未配对 tool_use 计数为 0 且断点读数进上下文") {
    withStore("grr8") { fx =>
      val reg = new nebflow.core.ask.AskSessionRegistry(PathUtil.dataRoot)
      nebflow.core.ask.AskGatewayServices.install(
        nebflow.core.ask.AskServices(
          registry = reg,
          sources = nebflow.core.ask.AskLiveSources.make(None, PathUtil.dataRoot),
          prompts = new nebflow.core.ask.AskPromptCache()
        )
      )
      for
        askBinding <- reg.bind(
          canonicalFile = (fx.tmp / "doc.md").toString,
          fileName = "doc.md",
          explicitId = "ask-0a1b2c3d"
        )
        // 形态盘点：root / bot（sessionKind=bot, agentName=Nebula；无出站去重 ⇒ 留人工）/ ask / temp（负控）
        root <- fx.store.createSession("root form", agentName = Some("Nebula"))
        bot <- fx.store.createSession("bot form", agentName = Some("Nebula"), sessionKind = Some("bot"))
        temp <- fx.store.createSession("temp form", agentName = Some("Nebula"), sessionKind = Some("temp"))
        _ <- List(root.id, bot.id, askBinding.id, temp.id).traverse_(sid =>
          fx.store.saveMessagesForSession(sid, interruptedTranscript) *> grantAskLedger(sid)
        )
        _ <- fx.store.flushPendingMessages
        _ <- withCaptureIO("grr8") { capture =>
          for
            outcome <- RootSessionRevival.resumeAllDetailed(depsOf(fx.store, capture))
            resumed = outcome.resumed
            _ = assertEquals(
              resumed.toSet,
              Set(root.id, askBinding.id),
              s"root + ask resume; bot stays manual (no outbound dedup); temp stays out; got $resumed"
            )
            _ = assertEquals(outcome.manualBotSessions, List(bot.id), "bot session is counted as left-for-manual")
            counts = RootSessionRevival.lastBootCounts
            _ = assertEquals(counts.manualBotSessions, 1, "boot counts expose the manual bot count")
            _ = assertEquals(counts.resumed, 2, "boot counts expose the resumed count")
            // bot 的悬挂调用照常如实收尾（未配对 == 0），但不自动续跑
            botMsgs <- fx.store.loadMessagesForSession(bot.id)
            _ = assertEquals(unpairedToolUses(botMsgs), Nil, "bot dangling call is settled recovered-after-crash")
            injections <- waitForInjections(capture, min = 2)
            _ = assertEquals(injections.size, 2, "one injection per resumed form")
            // 逐形态断言：① 续跑后未配对 tool_use == 0；② 断点读数进上下文且与台账一致
            bySid = resumed.zip(injections).toMap
            _ <- resumed.traverse_ { sid =>
              val inj = bySid(sid)
              val blocks = inj.blocks.getOrElse(Nil)
              val trIds = blocks.collect { case ContentBlock.ToolResult(id, _, _) => id }
              for
                plan <- IO.fromOption(
                  nebflow.core.ResumeHandoff.inFlightPlan(
                    interruptedTranscript,
                    nebflow.core.ResumeHandoff.Cause.EngineRestart,
                    Some("Δ probe"),
                    None
                  )
                )(new AssertionError("precondition: in-flight plan"))
                after = contextAfterInjection(plan.copy(injectBlocks = Some(blocks), injectText = inj.text))
                _ = assertEquals(unpairedToolUses(after), Nil, s"$sid: unpaired tool_use == 0 after resume")
                _ = assert(trIds.contains("call-1"), s"$sid: replay carries the tool_result: $trIds")
                facts = RevivalCheckpoint.factsOf(interruptedTranscript)
                note = RevivalCheckpoint.factsLine(facts, sid)
                texts = visibleText(inj)
                _ = assert(
                  texts.exists(_.contains("Completed-work checkpoint")),
                  s"$sid: checkpoint facts line must enter the context: $texts"
                )
                _ = assert(
                  texts.exists(_.contains(facts.describe)),
                  s"$sid: facts line carries cursor/completedTurns/completedToolRounds (${facts.describe})"
                )
                _ = assert(texts.exists(_.contains(note)), s"$sid: same single-source facts line")
                // 盘上台账与读数一致（cursor / completedTurns / completedToolRounds）
                ledgerRaw <- IO.blocking(os.read(RevivalCheckpoint.pathFor(sid)))
                ledger = io.circe.parser.parse(ledgerRaw).toOption.flatMap(_.hcursor.get[Int]("cursor").toOption)
                _ = assertEquals(ledger, Some(facts.cursor), s"$sid: ledger cursor matches transcript")
                count1 <- RevivalCheckpoint.readCount(sid)
                _ = assertEquals(count1, 1, s"$sid: first resume bump = 1")
                // 台账单调：同会话再 bump 一次 ⇒ 计数 2（复用既有文件，无新盘上文件）
                _ <- RevivalCheckpoint.bump(sid, interruptedTranscript, System.currentTimeMillis())
                count2 <- RevivalCheckpoint.readCount(sid)
                _ = assertEquals(count2, 2, s"$sid: revival count is monotonic")
              yield ()
            }
          yield ()
        }
      yield ()
    }
  }

  // ── parked（干净边界尾）续跑腿 + 负控 ──────────────────────────────────

  test("GRR-8b parked 干净边界尾只在热重启后继 boot 续跑（注记一行事实 + 断点读数；冷启动不续）") {
    withStore("boundary") { fx =>
      withCapture("boundary") { capture =>
        for
          parked <- fx.store.createSession("parked root", agentName = Some("Nebula"))
          _ <- fx.store.saveMessagesForSession(parked.id, boundaryTailTranscript)
          _ <- fx.store.flushPendingMessages
          // 负控：普通 boot（includeBoundaryTail=false）不把边界尾续回去
          cold <- RootSessionRevival.resumeAll(depsOf(fx.store, capture), includeBoundaryTail = false)
          receivedCold <- capture.received.get
          _ = assertEquals(cold, Nil, "cold boot must not auto-resume a parked boundary session")
          _ = assertEquals(receivedCold, Nil, "no injection on cold boot")
          // 热重启后继 boot：续跑
          hot <- RootSessionRevival.resumeAll(depsOf(fx.store, capture), includeBoundaryTail = true)
          _ = assertEquals(hot, List(parked.id), "successor boot resumes the parked session")
          injections <- waitForInjections(capture, min = 1)
          inj = injections.head
          _ = assertEquals(inj.source, Some(nebflow.core.ResumeHandoff.Source))
          _ = assertEquals(inj.blocks, None, "boundary resume replays no tool_result (already paired on disk)")
          texts = visibleText(inj)
          _ = assertEquals(restartNoteLines(texts).size, 1, s"one restart-fact line: $texts")
          _ = assert(texts.exists(_.contains("Completed-work checkpoint")), s"checkpoint facts line present: $texts")
          _ = assertEquals(unpairedToolUses(boundaryTailTranscript), Nil, "boundary tail already paired")
          // 无注记的边界交接单 → 零注入 ResumeFromBoundary（dispatch 单点）
          bare = nebflow.core.ResumeHandoff.boundaryResumePlan(boundaryTailTranscript).get
          _ = assert(bare.continueFromBoundary, "boundary plan continues from the boundary")
          _ = assertEquals(bare.injectText, "", "no notes = zero injected text")
          cmd = nebflow.core.ResumeHandoff.dispatchCommand(bare)
          _ = assert(cmd.isInstanceOf[AgentCommand.ResumeFromBoundary], s"zero-injection dispatch: $cmd")
        yield ()
      }
    }
  }

  test("GRR-8c ask 会话跟随 root 腿恢复（AskSessions 绑定表扫描）；clean boundary tail helper 判据互斥") {
    withStore("askonly") { fx =>
      val reg = new nebflow.core.ask.AskSessionRegistry(PathUtil.dataRoot)
      nebflow.core.ask.AskGatewayServices.install(
        nebflow.core.ask.AskServices(
          registry = reg,
          sources = nebflow.core.ask.AskLiveSources.make(None, PathUtil.dataRoot),
          prompts = new nebflow.core.ask.AskPromptCache()
        )
      )
      withCapture("askonly") { capture =>
        for
          b <- reg.bind(
            canonicalFile = (fx.tmp / "notes.md").toString,
            fileName = "notes.md",
            explicitId = "ask-deadbeef"
          )
          _ <- fx.store.saveMessagesForSession(b.id, interruptedTranscript)
          _ <- grantAskLedger(b.id)
          _ <- fx.store.flushPendingMessages
          resumed <- RootSessionRevival.resumeAll(depsOf(fx.store, capture))
          _ = assertEquals(resumed, List(b.id), "ask session resumes alongside the root leg")
          _ <- waitForInjections(capture, min = 1)
          // 判据互斥：悬挂尾与干净边界尾不重叠
          _ = assert(!nebflow.core.ResumeHandoff.atCleanToolBoundaryTail(interruptedTranscript))
          _ = assert(nebflow.core.ResumeHandoff.atCleanToolBoundaryTail(boundaryTailTranscript))
          _ = assert(
            nebflow.core.ResumeHandoff.inFlightPlan(boundaryTailTranscript).isEmpty,
            "clean boundary tail is not in flight"
          )
        yield ()
      }
    }
  }

  // ── bot 留人工（无出站去重 ⇒ 宁可少续，不可重发）─────────────────────────

  test("GRR-8e bot 会话停在干净边界尾 ⇒ 不续、计入留人工；root / ask 同形态 ⇒ 续") {
    withStore("botmanual") { fx =>
      val reg = new nebflow.core.ask.AskSessionRegistry(PathUtil.dataRoot)
      nebflow.core.ask.AskGatewayServices.install(
        nebflow.core.ask.AskServices(
          registry = reg,
          sources = nebflow.core.ask.AskLiveSources.make(None, PathUtil.dataRoot),
          prompts = new nebflow.core.ask.AskPromptCache()
        )
      )
      withCapture("botmanual") { capture =>
        for
          askBinding <- reg.bind(
            canonicalFile = (fx.tmp / "bot.md").toString,
            fileName = "bot.md",
            explicitId = "ask-b07ca7ed"
          )
          root <- fx.store.createSession("root boundary", agentName = Some("Nebula"))
          bot <- fx.store.createSession("bot boundary", agentName = Some("Nebula"), sessionKind = Some("bot"))
          _ <- List(root.id, bot.id, askBinding.id).traverse_(sid =>
            fx.store.saveMessagesForSession(sid, boundaryTailTranscript)
          )
          _ <- fx.store.flushPendingMessages
          // 冷启动（includeBoundaryTail=false）：边界尾全部不在飞，bot 也不计留人工
          coldOutcome <- RootSessionRevival.resumeAllDetailed(depsOf(fx.store, capture), includeBoundaryTail = false)
          _ = assertEquals(coldOutcome.resumed, Nil)
          _ = assertEquals(coldOutcome.manualBotSessions, Nil)
          // 热重启后继 boot：root / ask 续；bot 不续、计入留人工、盘上原样不动
          outcome <- RootSessionRevival.resumeAllDetailed(depsOf(fx.store, capture), includeBoundaryTail = true)
          _ = assertEquals(
            outcome.resumed.toSet,
            Set(root.id, askBinding.id),
            s"root + ask resume at the clean boundary tail; bot stays manual; got ${outcome.resumed}"
          )
          _ = assertEquals(outcome.manualBotSessions, List(bot.id), "bot boundary session is counted manual")
          counts = RootSessionRevival.lastBootCounts
          _ = assertEquals(counts.manualBotSessions, 1)
          _ = assertEquals(counts.resumed, 2)
          botMsgs <- fx.store.loadMessagesForSession(bot.id)
          _ = assertEquals(
            botMsgs.size,
            boundaryTailTranscript.size,
            "bot transcript is left untouched (no resume, no settle)"
          )
          _ = assertEquals(
            botMsgs.flatMap(_.content.toOption.getOrElse(Nil).collect { case r: ContentBlock.ToolResult =>
              r.toolUseId
            }),
            List("call-b1"),
            "bot boundary transcript still ends at its paired tool result"
          )
          botText = botMsgs
            .flatMap(_.content.toOption.getOrElse(Nil).collect { case ContentBlock.Text(t) => t })
            .mkString
          _ = assert(
            !botText.contains(nebflow.core.ResumeHandoff.RestartNoteLead),
            s"no restart note injected into the bot: $botText"
          )
          injections <- waitForInjections(capture, min = 2)
          _ = assertEquals(injections.size, 2, "only root + ask receive a resume injection")
        yield ()
      }
    }
  }

  // ── B4 缺口③：parked 名单跨进程（parked 无截断行；不在名单带截断行）───────

  test(
    "GRR-8f parked list crosses the restart: parked resumes clean; unparked boundary resume carries the truncation line"
  ) {
    withStore("parkedlist") { fx =>
      withCapture("parkedlist") { capture =>
        for
          parkedSess <- fx.store.createSession("parked root", agentName = Some("Nebula"))
          unparkedSess <- fx.store.createSession("unparked root", agentName = Some("Nebula"))
          _ <- List(parkedSess.id, unparkedSess.id).traverse_(sid =>
            fx.store.saveMessagesForSession(sid, boundaryTailTranscript)
          )
          _ <- fx.store.flushPendingMessages
          // 上一实例 park 窗口的名单经既有停机标记跨进程：只有 parkedSess 在名单里
          _ <- IO(
            nebflow.core.RestartNotice.writeShutdownMarker(
              PathUtil.dataRoot,
              bootId = "old-boot",
              cause = "hot-restart",
              parked = List(parkedSess.id),
              unparked = List(unparkedSess.id)
            )
          )
          marker <- nebflow.core.RestartNotice.peekShutdownMarker(PathUtil.dataRoot)
          _ = assertEquals(marker.map(_.parked), Some(List(parkedSess.id)), "parked list survives on disk")
          _ = assertEquals(marker.map(_.unparked), Some(List(unparkedSess.id)), "unparked list survives on disk")
          deps = depsOf(fx.store, capture).copy(parkedSessions = marker.map(_.parked.toSet))
          outcome <- RootSessionRevival.resumeAllDetailed(deps, includeBoundaryTail = true)
          _ = assertEquals(outcome.resumed.toSet, Set(parkedSess.id, unparkedSess.id), "both resume")
          injections <- waitForInjections(capture, min = 2)
          bySid = outcome.resumed.zip(injections).toMap
          parkedText = visibleText(bySid(parkedSess.id)).mkString("\n")
          unparkedText = visibleText(bySid(unparkedSess.id)).mkString("\n")
          _ = assert(
            !parkedText.contains(nebflow.core.ResumeHandoff.TruncatedToolCallNoteText),
            s"parked resume must NOT carry the truncation line: $parkedText"
          )
          _ = assert(
            unparkedText.contains(nebflow.core.ResumeHandoff.TruncatedToolCallNoteText),
            s"unparked (not in parked list) boundary resume MUST carry the truncation fact line: $unparkedText"
          )
          _ = assertEquals(
            unparkedText.linesIterator.count(_.contains("上次有一个工具调用在重启时被截断，结果丢失")),
            1,
            "exactly one truncation fact line"
          )
          // 截断数读数：不在 parked 名单的边界续跑各计 1
          counts = RootSessionRevival.lastBootCounts
          _ = assertEquals(
            counts.truncatedToolCalls,
            1,
            "one truncated tool call accounted for the unparked boundary resume"
          )
        yield ()
      }
    }
  }

  test("GRR-8g bg task terminated by restart is announced as a terminal fact on the resumed session's context") {
    withStore("bgterm") { fx =>
      withCapture("bgterm") { capture =>
        for
          s <- fx.store.createSession("root with bg", agentName = Some("Nebula"))
          _ <- fx.store.saveMessagesForSession(s.id, interruptedTranscript)
          _ <- grantAskLedger(s.id)
          _ <- fx.store.flushPendingMessages
          snap = List(
            nebflow.core.RestartNotice.BgTaskSnapshotEntry(
              jobId = "job-bg-1",
              sessionId = s.id,
              rootSessionId = s.id,
              description = "long build",
              kind = "local",
              startedAtMs = 1000L,
              persistent = false
            ),
            nebflow.core.RestartNotice.BgTaskSnapshotEntry(
              jobId = "job-other",
              sessionId = "someone-else",
              rootSessionId = "someone-else",
              description = "unrelated",
              kind = "local",
              startedAtMs = 2000L,
              persistent = false
            )
          )
          deps = depsOf(fx.store, capture).copy(terminatedBgTasks = snap)
          resumed <- RootSessionRevival.resumeAll(deps)
          _ = assertEquals(resumed, List(s.id))
          injections <- waitForInjections(capture, min = 1)
          texts = visibleText(injections.head)
          joined = texts.mkString("\n")
          _ = assert(
            joined.contains("该任务因重启终止") && joined.contains("job-bg-1"),
            s"resumed session is told the bg task terminated by restart: $joined"
          )
          _ = assert(!joined.contains("job-other"), s"other sessions' bg tasks are not injected: $joined")
          notes = restartNoteLines(texts)
          _ = assertEquals(notes.size, 1, "the bg terminal line must not add a second Δ restart-fact line")
        yield ()
      }
    }
  }

  // ── unparked / 未知工具结局：recovered-after-crash 收尾腿 ────────────────

  test("GRR-8d 未知工具结局的悬挂尾部不自动续跑，boot 按 recovered-after-crash 如实收尾落盘（未配对 == 0）") {
    // 混合批（非 AskHost 悬挂）：长工具 + AskHost 同在批内 ⇒ 盘上悬挂、资格闸拒绝自动续跑
    val mixedTail: List[Message] = List(
      Message(MessageRole.User, Left("run the long probe")),
      Message(
        MessageRole.Assistant,
        Right(
          List(
            ContentBlock.ToolUse("call-long", "Bash", JsonObject("command" -> "sleep 60".asJson)),
            ContentBlock.ToolUse("call-ask", "AskHost", JsonObject("question" -> "go?".asJson))
          )
        )
      )
    )
    withStore("settle") { fx =>
      withCapture("settle") { capture =>
        for
          s <- fx.store.createSession("unparked root", agentName = Some("Nebula"))
          _ <- fx.store.saveMessagesForSession(s.id, mixedTail)
          _ <- fx.store.flushPendingMessages
          _ = assertEquals(unpairedToolUses(mixedTail).toSet, Set("call-long", "call-ask"), "precondition")
          resumed <- RootSessionRevival.resumeAll(depsOf(fx.store, capture))
          _ = assertEquals(resumed, Nil, "unknown tool outcome is NOT auto-resumed (left for manual continue)")
          received <- capture.received.get
          _ = assertEquals(received, Nil, "no resume injection for the unresumable session")
          repaired <- fx.store.loadMessagesForSession(s.id)
          _ = assertEquals(unpairedToolUses(repaired), Nil, "boot settles every dangling tool_use (unpaired == 0)")
          results = repaired.flatMap(_.content.toOption.getOrElse(Nil)).collect { case r: ContentBlock.ToolResult =>
            r
          }
          _ = assertEquals(results.map(_.toolUseId).toSet, Set("call-long", "call-ask"), "one result per call")
          _ = assert(
            results.forall(r => r.isError.contains(true) && r.content.contains("recovered-after-crash")),
            s"every settled result carries the recovered-after-crash token: $results"
          )
          // 幂等：第二 boot 未配对为 0 ⇒ 零重写
          resumed2 <- RootSessionRevival.resumeAll(depsOf(fx.store, capture))
          _ = assertEquals(resumed2, Nil)
          repaired2 <- fx.store.loadMessagesForSession(s.id)
          _ = assertEquals(repaired2, repaired, "second boot is a no-op (idempotent)")
        yield ()
      }
    }
  }

end ResumeCoverageSpec
