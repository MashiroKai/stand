package nebflow.agent

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{AgentCommand, InteractionAnswered, InteractionKind, InteractionReply}
import nebflow.shared.PathUtil

/**
 * 作者 2026-12-21 裁定（挂起提问跨重启保留可作答批）：LateAskUserReply 的
 * **终态兜底 = SessionMailbox 持久邮箱**。
 *
 * 来源会话既不在注册表、经 ensure 唤醒失败，也不是可原位恢复的 delegate ⇒ 答案落
 * 数据根 `sessions/<sid>/mailbox/pending`（会话唤醒即排水，MailboxDrain idle/barrier
 * 面），绝不静默丢；同 requestId 重复落箱被 identity 幂等压制（避免重复投递）。
 * 落箱失败 ⇒ ERROR + 审计行 event=late-answer-undeliverable（记录保留可归因）。
 *
 * 实证缺陷：asknb-c73e88adf5dc48c2（PsCube/bot-sess-bot-a604e137）的提问在旧包里
 * 重启即死——本 spec 钉住「重启后作答必有去处」这半条链（保留+重挂的另一半在
 * [[PendingAskR5Spec]]）。
 */
class LateAskUserReplyMailboxSpec extends CatsEffectSuite:

  private val sid = "bot-sess-bot-a604e137"
  private val rid = "asknb-c73e88adf5dc48c2"

  private def pendingRequest: InteractionHub.PendingRequest =
    InteractionHub.PendingRequest(
      reply = InteractionReply.AskUserReply(None),
      rootSessionId = sid,
      sourceAgent = "PsCube",
      sourceSession = sid,
      kind = InteractionKind.AskUser,
      payload = Json.obj("items" -> Json.arr(Json.obj("question" -> "继续执行部署吗？".asJson))),
      fifoSeq = 0L
    )

  private def answered: InteractionAnswered =
    InteractionAnswered(rid, sid, Json.obj("answers" -> Json.arr("继续".asJson)))

  /** null-容忍 SharedResources（AskUserCrossRestartSpec 同款形态）：注册表空、ensure 拒醒。 */
  private def resources: SharedResources =
    new SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = null,
      projectRoot = os.pwd,
      thinkingConfigRef = Ref.unsafe[IO, nebflow.shared.ThinkingConfig](nebflow.shared.ThinkingConfig()),
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = null,
      historyArchiver = null,
      fileLockManager = null,
      sessionModelOverrides = Ref.unsafe[IO, Map[String, nebflow.llm.ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = Ref.unsafe[IO, Boolean](false),
      ensureSessionActorRef =
        Ref.unsafe[IO, Option[String => IO[Option[nebflow.actor.ActorRef[AgentCommand]]]]](Some(_ => IO.pure(None)))
    )

  private def pendingMailFiles(root: os.Path): List[os.Path] =
    if os.exists(root / "sessions" / sid / "mailbox" / "pending") then
      os.list(root / "sessions" / sid / "mailbox" / "pending").toList
    else Nil

  test("unresolvable bot-session target: answer lands in the durable SessionMailbox, deduped on re-delivery") {
    val tmp = os.temp.dir()
    val previous = PathUtil.dataRoot
    (for
      _ <- IO(PathUtil.setDataRoot(tmp))
      _ <- LateAskUserReply.deliver(resources)(pendingRequest, answered, List("继续"), Nil)
      files1 = pendingMailFiles(tmp)
      _ <- LateAskUserReply.deliver(resources)(pendingRequest, answered, List("继续"), Nil)
      files2 = pendingMailFiles(tmp)
    yield
      assert(files1.nonEmpty, "answer must be queued in the durable mailbox, not dropped")
      val raw = os.read(files1.head)
      assert(raw.contains("继续"), s"mailbox entry carries the answer text: $raw")
      assert(raw.contains(rid), s"mailbox entry carries the requestId: $raw")
      assertEquals(files2, files1, "re-delivery of the same requestId must be deduped (no duplicate mail)")
    ).guarantee(IO { PathUtil.setDataRoot(previous); os.remove.all(tmp) })
  }

end LateAskUserReplyMailboxSpec
