package nebflow.gateway.session

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.SessionStore
import nebflow.gateway.WsSessionChatHandlers
import nebflow.shared.{ChatMessageIdentity, UiMessage}

import java.nio.file.{Files, Path}
import scala.jdk.CollectionConverters.*

/**
 * 三审打回项（2026-12-12）的**服务端裁决**：`handleLocateHistoryAnchor` 的定位腿选择。
 *
 * 规则（`WsSessionChatHandlers.shouldUseTextFallback`）：请求带了 `mid` ⇒ 身份腿是唯一
 * 裁决者，`None` 就是 `found=false`，**不得**回落 `textPrefix` 兼容腿。回落的两个后果
 * 都是实测出来的：① 文本腿应答不带 canonical `mid`，前端只能按身份把 8s 预算等满
 * （探针 8138ms / 8402ms）；② 正文被索引后改写时它会把幽灵命中硬指到同文案的邻近行
 * （违背 CS-SCN-007）。`textPrefix` 腿只服务没带 `mid` 的请求（旧客户端 / 其它入口）。
 *
 * 用**真** SessionStore + 真 `.ui.json`：先钉住「身份腿 None 但文本腿确有命中」——这
 * 正是回落会真的把命中带走的数据形态，而不是无差别兜底；再钉住裁决函数的取舍。
 */
class LocateLegSelectionSpec extends FunSuite:

  private def withTempDir(fn: Path => Unit): Unit =
    val dir = Files.createTempDirectory("locate-leg-selection-spec-")
    try fn(dir)
    finally
      if Files.exists(dir) then
        Files.walk(dir).sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)

  private def newStore(root: Path): SessionStore =
    val r = os.Path(root.toAbsolutePath.toString)
    SessionStore(r / "sessions", r / "tasks")

  private val Sid = "77777777-8888-9999-0000-000000000002"
  private val Base = 1764700000000L

  /** 索引后改写的正文：前 80 字与回放行逐字节相同，尾巴不同（指纹必然不等）。 */
  private val Head =
    "幽灵命中 ghost-needle：这段正文在索引之后被改写过一次，前八十个字符与回放行逐字节完全相同，所以按文本扫描一定找得到它而按身份指纹一定认不出它，这正".take(80)
  private val ReplayBody = Head + "【回放行的尾巴：原文】"
  private val IndexBody = Head + "【索引里的尾巴：改写后】"
  private val TargetTs = Base + 5_000L

  /** 真回放面：目标 AI 行前后各一条同文案行（正文是**回放面**的原文）。 */
  private def seed(root: Path): Unit =
    val store = newStore(root)
    val msgs: List[UiMessage] = List(
      UiMessage.Ai(ReplayBody, timestamp = Base + 1_000L),
      UiMessage.User("无关用户行", timestamp = Base + 2_000L),
      UiMessage.Ai(ReplayBody, timestamp = TargetTs),
      UiMessage.Ai(ReplayBody, timestamp = TargetTs + 60_000L)
    )
    store.createSession("Locate Leg Selection").unsafeRunSync()
    store.appendUiMessages(Sid, msgs).unsafeRunSync()
    store.flushPendingUiWrites.unsafeRunSync()

  test("带 mid 且身份腿 None ⇒ 裁决为 found=false（不回落文本腿）"):
    withTempDir { root =>
      seed(root)
      val store = newStore(root)
      // 生产实况：LLM 侧落戳比回放面早 3ms，正文又在索引之后被改写 ⇒ 指纹、ts 双双不等。
      val llmTs = TargetTs - 3L
      val ghostMid = ChatMessageIdentity.mid(llmTs, "assistant", IndexBody)
      assertNotEquals(ghostMid, ChatMessageIdentity.mid(TargetTs, "assistant", ReplayBody),
        "夹具失真：索引后正文必须与回放行指纹不等")

      // 身份腿：None（正文被索引后改写）。
      assertEquals(store.locateUiMessageIndexByMid(Sid, ghostMid).unsafeRunSync(), None)

      // 文本腿：**确有命中**——所以「回落」不是无害兜底，而是会把命中按到别的行上。
      val byText = store
        .locateUiMessageIndex(Sid, Some(llmTs), Some("assistant"), Some(Head))
        .unsafeRunSync()
      assert(byText.isDefined, "夹具失真：文本腿必须能命中，否则测不出回落")
      // 3ms 偏差 ⇒ 时间戳腿不成立 ⇒ 放宽后 `lastIndexWhere` 落到**更晚**的那条同文案行
      // （index=3），不是目标行（index=2）——这就是 CS-SCN-007 的幽灵硬指。
      assertEquals(byText.map(_._1), Some(3), "回落会把命中带到同文案的邻近行")

      // 裁决：带 mid ⇒ 不回落 ⇒ handler 答 found=false（前端据此就地摊开原文）。
      assertEquals(WsSessionChatHandlers.shouldUseTextFallback(Some(ghostMid)), false)
    }

  test("没带 mid（旧客户端 / 其它入口）⇒ 允许 textPrefix 兼容腿"):
    withTempDir { root =>
      seed(root)
      assertEquals(WsSessionChatHandlers.shouldUseTextFallback(None), true)
    }

  test("空串 mid 在 handler 解析层就被过滤成 None（不会把空串当「带了身份」）"):
    // `handleLocateHistoryAnchor` 解析时 `filter(_.nonEmpty)`：`Some("")` 不会到达裁决，
    // 这里只钉住语义边界，避免后续误改成「空串也算带了 mid」。
    assertEquals(WsSessionChatHandlers.shouldUseTextFallback(Some("").filter(_.nonEmpty)), true)
    assertEquals(WsSessionChatHandlers.shouldUseTextFallback(Some("1764700005000:assistant:abc")), false)
end LocateLegSelectionSpec
