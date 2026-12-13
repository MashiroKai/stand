package nebflow.gateway.session

import cats.effect.unsafe.implicits.global
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.SessionStore
import nebflow.shared.{ChatMessageIdentity, UiMessage}

import java.nio.file.{Files, Path}
import scala.jdk.CollectionConverters.*

/**
 * 聊天检索统一批1 的**定位腿**验收：`mid`（消息身份）作为唯一真源。
 *
 * 三条腿逐条钉住真实数据形态（都用**真** SessionStore + 真 `.ui.json`，不模拟）：
 *
 *   ① **LLM 侧与 UI 侧时间戳差 1~5ms 的 AI 行必须可定位**——这是 `mid` 里带 `ts`
 *      之后最容易被忽略的失败面：两侧各自取时，`mid` 逐字节不等，但「角色 + 正文
 *      指纹」相等、`ts` 相差毫秒级。定位腿必须落到**回放面那一行**，并回传
 *      **它自己的** `mid`（canonical），前端据此在 `data-mid` 上直查高亮。
 *   ② **幽灵命中**（LLM 侧注入/来源行：正文被加了 header/附件名后与回放面原文不同
 *      ⇒ 指纹不等）不得被误判成「同一行」硬指过去：定位腿返回 None，前端据此
 *      就地摊开完整原文，而不是弹「未能在会话中定位该消息」。
 *   ③ 非承载行（tool/ask/system）不参与 `mid` 匹配（两侧正文投影本就不同）。
 *
 * 与 `LocateNormalizedAndArchiveMarkSpec`（批0 的 `textPrefix` 归一化腿）互补：
 * 那条腿覆盖「同会话内按压平片段找行」，本 spec 覆盖「按身份找行」。
 */
class LocateByMidSpec extends FunSuite:

  private def withTempDir(fn: Path => Unit): Unit =
    val dir = Files.createTempDirectory("locate-by-mid-spec-")
    try fn(dir)
    finally
      if Files.exists(dir) then
        Files.walk(dir).sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)

  private def newStore(root: Path): SessionStore =
    val r = os.Path(root.toAbsolutePath.toString)
    SessionStore(r / "sessions", r / "tasks")

  private val Sid = "66666666-7777-8888-9999-000000000001"
  private val Base = 1764600000000L
  private val AiBody = "批1 定位验收：AI 行正文\n第二行带换行 **粗体**，两侧时间戳差 3ms。"

  /** 真回放面：两行消息 + 一行 tool（不可承载身份）。 */
  private def seed(root: Path): Unit =
    val store = newStore(root)
    val msgs: List[UiMessage] = List(
      UiMessage.User("批1 用户行：先问一句", timestamp = Base),
      UiMessage.Ai(AiBody, timestamp = Base + 5_000L, thinking = Some("内心戏不参与身份")),
      UiMessage.Tool("bash", "echo hi", content = "hi")
    )
    store.createSession("Mid Locate").unsafeRunSync()
    store.appendUiMessages(Sid, msgs).unsafeRunSync()
    store.flushPendingUiWrites.unsafeRunSync()

  test("① LLM 侧与 UI 侧时间戳差 3ms 的 AI 行必须可定位（回传回放面自己的 mid）"):
    withTempDir { root =>
      seed(root)
      val store = newStore(root)
      val uiTs = Base + 5_000L
      // LLM 侧自己算出来的 mid（它那边取时早 3ms）——与回放面**不**逐字节相等。
      val llmSideMid = ChatMessageIdentity.mid(uiTs - 3L, "assistant", AiBody)
      assertNotEquals(llmSideMid, ChatMessageIdentity.mid(uiTs, "assistant", AiBody), "夹具失真：两侧 mid 必须不同")

      val found = store.locateUiMessageIndexByMid(Sid, llmSideMid).unsafeRunSync()
      assertEquals(found.map(_._1), Some(1), "必须落到回放面的那条 AI 行（index=1）")
      assertEquals(found.map(_._2), Some(3), "total = 回放面消息数")
      // canonical mid = 回放面这一行自己的身份（ts 是 UI 侧那份），前端按它查 data-mid。
      assertEquals(found.map(_._3), Some(ChatMessageIdentity.mid(uiTs, "assistant", AiBody)))
    }

  test("① 逐字节相等的 mid 同样命中最先（不依赖容差段）"):
    withTempDir { root =>
      seed(root)
      val store = newStore(root)
      val exact = ChatMessageIdentity.mid(Base, "user", "批1 用户行：先问一句")
      assertEquals(store.locateUiMessageIndexByMid(Sid, exact).unsafeRunSync().map(_._1), Some(0))
    }

  test("② 幽灵命中（正文被改写 ⇒ 指纹不等）必须返回 None，不硬指到别的行"):
    withTempDir { root =>
      seed(root)
      val store = newStore(root)
      // LLM 侧注入行常被加 header / 📎 附件名：正文不同 ⇒ 指纹不同 ⇒ 不是同一身份。
      val ghost = ChatMessageIdentity.mid(Base + 5_000L, "assistant", "【通知头】\n" + AiBody)
      assertEquals(store.locateUiMessageIndexByMid(Sid, ghost).unsafeRunSync(), None)
    }

  test("③ 非承载行（tool）不参与身份匹配；shape 非法直接 None"):
    withTempDir { root =>
      seed(root)
      val store = newStore(root)
      val toolRow = ChatMessageIdentity.mid(Base + 6_000L, "assistant", "bash words echo hi")
      assertEquals(store.locateUiMessageIndexByMid(Sid, toolRow).unsafeRunSync(), None)
      assertEquals(store.locateUiMessageIndexByMid(Sid, "not-a-mid").unsafeRunSync(), None)
      assertEquals(store.locateUiMessageIndexByMid(Sid, "").unsafeRunSync(), None)
      // 会话不存在同样不得抛（handleErrorWith 收口成 None）。
      assertEquals(store.locateUiMessageIndexByMid("no-such-session", toolRow).unsafeRunSync(), None)
    }

  test("容差有界：超出 MidTsToleranceMs 的同文本行不得串门"):
    withTempDir { root =>
      seed(root)
      val store = newStore(root)
      val tooFar = ChatMessageIdentity.mid(Base + 5_000L + SessionStore.MidTsToleranceMs + 1L, "assistant", AiBody)
      assertEquals(store.locateUiMessageIndexByMid(Sid, tooFar).unsafeRunSync(), None)
    }
end LocateByMidSpec
