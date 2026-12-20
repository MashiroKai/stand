package nebflow.shared

/**
 * `mid` 配方的**双端一致性**验收（聊天检索统一批1，2026-12-12）。
 *
 * 本 spec 的向量与 `tests/message-identity.test.mjs` **逐字相同**：两侧各跑同一组
 * 输入，断言的 `mid` 字面量也相同。任何一侧改口径（归一化、角色折叠、FNV 实现、
 * ts 处理）都会让其中一侧红——这正是「逐字节互逆」契约的可执行形态。
 *
 * 向量设计（每条都对应一个真实场景，不是凑数）：
 *   ① 空正文：指纹 = FNV 偏移基（确认没有额外的盐/长度前缀）；
 *   ② ASCII 标点：标点不参与指纹；
 *   ③ markdown：`**粗体**`/列表/反引号在身份面前等价于其正文；
 *   ④ 多行正文：批0 的实测根因（snippet 压平）在身份面前不存在；
 *   ⑤/⑥ 空白差异两串必须同指纹（`a b\nc  d` vs `a  b    c\nd`）；
 *   ⑦ emoji/符号被丢弃、CJK 字母保留；
 *   ⑧ 角色折叠：`ai` 等旧词汇按 assistant 收口（宽进）。
 */
class ChatMessageIdentitySpec extends munit.FunSuite:

  private def mid(ts: Long, role: String, text: String): String =
    ChatMessageIdentity.mid(ts, role, text)

  test("mid 向量（与 tests/message-identity.test.mjs 逐字相同）"):
    assertEquals(mid(0L, "assistant", ""), "0:assistant:cbf29ce484222325")
    assertEquals(mid(1700000000000L, "user", "Hello, World!"), "1700000000000:user:10d9315e924a5581")
    assertEquals(mid(1764500000000L, "assistant", "**粗体**\n- 列表 `code`"), "1764500000000:assistant:be049c6d75ba3d19")
    assertEquals(
      mid(1764500001000L, "assistant", "多行正文第一行 anchor-multiline-needle\n第二行：换行会把索引 snippet 压平\n第三行：结束"),
      "1764500001000:assistant:1948410454c0f2e4"
    )
    assertEquals(mid(1764500003000L, "user", "收到🙂 OK 👍"), "1764500003000:user:b34692c60a7128dc")
    // 角色折叠：ai/agent 等同 assistant（索引里可能残留旧词汇）。
    assertEquals(mid(1764500004000L, "ai", "folded role"), "1764500004000:assistant:516e430e0db8f37f")

  test("空白/markdown 改写不改变身份（批0 的实测根因）"):
    val a = mid(1764500002000L, "assistant", "a b\nc  d")
    val b = mid(1764500002000L, "assistant", "a  b    c\nd")
    assertEquals(a, "1764500002000:assistant:fc179f83ee0724dd")
    assertEquals(a, b)

  test("旧行无戳 ⇒ ts 归零；负戳同样归零"):
    assertEquals(ChatMessageIdentity.mid(0L, "user", "x"), ChatMessageIdentity.mid(-5L, "user", "x"))
    assert(ChatMessageIdentity.mid(-1L, "user", "x").startsWith("0:user:"))

  test("split/isMid：形状合法才认，非法一律 None"):
    assertEquals(ChatMessageIdentity.split("1764500001000:assistant:1948410454c0f2e4").map(_._2), Some("assistant"))
    assert(ChatMessageIdentity.isMid(mid(7L, "user", "hi")))
    assert(!ChatMessageIdentity.isMid(""))
    assert(!ChatMessageIdentity.isMid("abc"))
    assert(!ChatMessageIdentity.isMid("7:user"), "缺指纹段")
    assert(!ChatMessageIdentity.isMid("7:ai:deadbeef"), "旧角色词汇不在 Roles 内（线上只发 user/assistant）")
    assert(!ChatMessageIdentity.isMid("x:user:deadbeef"), "ts 非数字")
    assert(!ChatMessageIdentity.isMid("-1:user:deadbeef"), "负 ts（mid 里已归零，出现即非法）")

  test("partsOf：只承载 user/ai/agent 三类消息行"):
    assertEquals(ChatMessageIdentity.partsOf(UiMessage.User("u-text", timestamp = 11L)), Some((11L, "user", "u-text")))
    assertEquals(
      ChatMessageIdentity.partsOf(UiMessage.Ai("a-text", timestamp = 12L)),
      Some((12L, "assistant", "a-text"))
    )
    assertEquals(
      ChatMessageIdentity.partsOf(UiMessage.Agent("agent-1", "g-text", timestamp = 13L)),
      Some((13L, "assistant", "g-text"))
    )
    assertEquals(ChatMessageIdentity.partsOf(UiMessage.Tool("label", "summary")), None)
    // 取值面纪律：只读 `text` 单字段（不含 attachments 名、不含 thinking），
    // 否则两侧指纹必然不等。
    assertEquals(
      ChatMessageIdentity.partsOf(UiMessage.Ai("正文", timestamp = 14L, thinking = Some("内心戏"))),
      Some((14L, "assistant", "正文"))
    )
    assertEquals(ChatMessageIdentity.midOf(UiMessage.Tool("l", "s")), None)
    assertEquals(ChatMessageIdentity.midOf(UiMessage.User("hi", timestamp = 15L)), Some(mid(15L, "user", "hi")))
end ChatMessageIdentitySpec
