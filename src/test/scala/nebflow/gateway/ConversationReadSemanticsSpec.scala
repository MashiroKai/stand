package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.parser.decode
import munit.CatsEffectSuite
import nebflow.neblink.social.ConvManualUnreadStore
import nebflow.shared.PathUtil

/**
 * #4702 僵尸位根治（2026-12-12）：「已读」= 真实未读游标 + 手动未读位**同拍**熄。
 *
 * 判据面（作者硬约束「绿标不消 = 僵尸位」）：
 *  ① `POST /api/conversations/{id}/read` 走 [[ConversationReadSemantics]] 后，
 *     `<dataRoot>/conv-manual-unread.json` **确实**不再含该会话 id；
 *  ② 「重启」（新进程从同一 dataRoot 重新读盘 = 前端刷新后
 *     `syncManualUnreadConversations()` 的取数面）不再把它复活；
 *  ③ 上游 `markRead` 失败时**仍然**撤位，但只广播 `manualUnread:false` ——
 *     不谎报 `unread:false`（真实未读没清）。
 *
 * 这里测的是**路由调用的那个函数本身**（路由只是它的 HTTP 壳）：`markRead` 与
 * `broadcast` 由调用方注入，所以本 spec 不需要真实 NebLink 上游。
 */
class ConversationReadSemanticsSpec extends CatsEffectSuite:

  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private def storePath = PathUtil.dataRoot / "conv-manual-unread.json"

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "conv-read-semantics-")
    PathUtil.setDataRoot(root / "data")

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(previous)
    os.remove.all(root)

  private def diskIds: IO[Either[String, List[String]]] =
    IO {
      if os.exists(storePath) then decode[List[String]](os.read(storePath)).left.map(_.getMessage)
      else Right(Nil)
    }

  test("已读撤掉手动未读位：盘上不再含该会话，重启（重新读盘）不复活") {
    for
      _ <- IO(os.makeDir.all(PathUtil.dataRoot))
      _ <- ConvManualUnreadStore.setManualUnread("c-dm-1", unread = true)
      _ <- ConvManualUnreadStore.setManualUnread("c-group-1", unread = true)
      before <- ConvManualUnreadStore.loadIds
      calls <- Ref.of[IO, List[(String, Long)]](Nil)
      frames <- Ref.of[IO, List[Json]](Nil)
      result <- ConversationReadSemantics(
        "c-dm-1",
        101L,
        (cid, mid) => calls.update(_ :+ (cid -> mid)).as(Right("""{"ok":true}""")),
        json => frames.update(_ :+ json)
      )
      readCalls <- calls.get
      sent <- frames.get
      after <- ConvManualUnreadStore.loadIds
      relanded <- diskIds
      reloadedStore <- ConvManualUnreadStore.loadIds // 无内存缓存 ⇒ 本次即「重启后」的读数
    yield
      assertEquals(before, Set("c-dm-1", "c-group-1"))
      assertEquals(result, Right("""{"ok":true}"""))
      assertEquals(readCalls, List("c-dm-1" -> 101L))
      // ① 盘上不再含该会话（另一个会话的位不受影响）
      assertEquals(after, Set("c-group-1"))
      assertEquals(relanded, Right(List("c-group-1")))
      // ② 重启不复活
      assertEquals(reloadedStore, Set("c-group-1"))
      // 成功帧形状逐字不变（带 lastReadMessageId + 两个 false）
      assertEquals(sent.size, 1)
      assertEquals(sent.head.hcursor.downField("type").as[String], Right("conversationUnreadChanged"))
      assertEquals(sent.head.hcursor.downField("conversationId").as[String], Right("c-dm-1"))
      assertEquals(sent.head.hcursor.downField("manualUnread").as[Boolean], Right(false))
      assertEquals(sent.head.hcursor.downField("unread").as[Boolean], Right(false))
      assertEquals(sent.head.hcursor.downField("lastReadMessageId").as[Long], Right(101L))
  }

  test("上游已读失败仍撤手动未读位，且只广播 manualUnread:false（不谎报 unread:false）") {
    for
      _ <- IO(os.makeDir.all(PathUtil.dataRoot))
      _ <- ConvManualUnreadStore.setManualUnread("c-group-9", unread = true)
      frames <- Ref.of[IO, List[Json]](Nil)
      result <- ConversationReadSemantics(
        "c-group-9",
        202L,
        (_, _) => IO.pure(Left("relay unavailable")),
        json => frames.update(_ :+ json)
      )
      sent <- frames.get
      after <- ConvManualUnreadStore.loadIds
      relanded <- diskIds
    yield
      assertEquals(result, Left("relay unavailable"))
      assertEquals(after, Set.empty[String])
      assertEquals(relanded, Right(Nil))
      assertEquals(sent.size, 1)
      val frame = sent.head
      assertEquals(frame.hcursor.downField("manualUnread").as[Boolean], Right(false))
      // 🔴 关键对照：失败路径**不得**出现 unread / lastReadMessageId（真实未读没清）
      assertEquals(frame.hcursor.downField("unread").focus, None)
      assertEquals(frame.hcursor.downField("lastReadMessageId").focus, None)
  }

  test("本来没有手动位：已读失败零广播（幂等不刷屏），已读成功仍广播收敛帧") {
    for
      _ <- IO(os.makeDir.all(PathUtil.dataRoot))
      failedFrames <- Ref.of[IO, List[Json]](Nil)
      _ <- ConversationReadSemantics(
        "c-dm-2",
        303L,
        (_, _) => IO.pure(Left("offline")),
        json => failedFrames.update(_ :+ json)
      )
      afterFailure <- failedFrames.get
      okFrames <- Ref.of[IO, List[Json]](Nil)
      _ <- ConversationReadSemantics(
        "c-dm-2",
        303L,
        (_, _) => IO.pure(Right("""{"ok":true}""")),
        json => okFrames.update(_ :+ json)
      )
      afterOk <- okFrames.get
      stored <- ConvManualUnreadStore.loadIds
    yield
      assertEquals(afterFailure, Nil)
      assertEquals(afterOk.size, 1)
      assertEquals(afterOk.head.hcursor.downField("manualUnread").as[Boolean], Right(false))
      assertEquals(stored, Set.empty[String])
  }

end ConversationReadSemanticsSpec
