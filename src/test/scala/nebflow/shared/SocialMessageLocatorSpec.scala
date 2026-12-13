package nebflow.shared

import io.circe.parser.*
import io.circe.syntax.*

final class SocialMessageLocatorSpec extends munit.FunSuite:

  test("build and parse round-trip across friend, group, and device kinds"):
    val cases = List(
      ("friend", "conv-123", "42"),
      ("group", "grp-abc-99", "10086"),
      ("device", "dev-win-01", "msg-uuid-1234"),
      ("friend", "conv with space/slash?x", "m#1&2=3%4")
    )
    cases.foreach { case (kind, convId, msgId) =>
      val built = SocialMessageLocator.build(
        kind = kind,
        conversationId = convId,
        messageId = msgId,
        createdAt = Some(1733750000000L),
        senderId = Some("alice"),
        displayName = Some("Alice Remark")
      )
      assert(built.isRight, clue(built))
      val loc = built.toOption.get
      val uri = loc.uri
      assert(uri.startsWith(s"nfmsg://$kind/"), clue(uri))
      val parsed = SocialMessageLocator.parse(uri)
      assert(parsed.isRight, clue(parsed))
      val p = parsed.toOption.get
      assertEquals(p.kind, kind)
      assertEquals(p.conversationId, convId)
      assertEquals(p.messageId, msgId)
      assertEquals(p.uri, uri)
    }

  test("bot locator is a first-class accept-set member (聊天检索统一批1 contract)"):
    // facbdb57f 把 `bot` 收进 LocatorKinds（Scala + JS socialLocator.js 同款）：
    // `nfmsg://bot/<sid>?m=<mid>` 是「跳转到某会话的某条消息」的唯一线上形态，
    // conversationId = 会话 id、messageId = 消息身份 mid（非数字）。
    val parsed = SocialMessageLocator.parse("nfmsg://bot/conv-1?m=1")
    assert(parsed.isRight, clue(parsed))
    val loc = parsed.toOption.get
    assertEquals(loc.kind, "bot")
    assertEquals(loc.conversationId, "conv-1")
    assertEquals(loc.messageId, "1")
    // build 同面：bot 是合法 kind，规范化（trim）后照常成立
    val built = SocialMessageLocator.build("bot", "s-123", "ts:role:fp")
    assert(built.isRight, clue(built))
    assertEquals(built.toOption.get.uri, "nfmsg://bot/s-123?m=ts%3Arole%3Afp")

  test("reject invalid locator URIs and invalid build inputs"):
    val invalidUris = List(
      "",
      "   ",
      "http://friend/conv-1?m=1",
      "nfmsg://Friend/conv-1?m=1",
      "nfmsg://friend/conv-1",
      "nfmsg://friend/conv-1?",
      "nfmsg://friend/conv-1?m=",
      "nfmsg://friend/conv-1?x=1",
      "nfmsg://friend/conv-1?m=1&m=2",
      "nfmsg://friend/?m=1",
      "nfmsg://friend/conv-1/extra?m=1",
      "nfmsg://friend/conv-1?m=1#frag",
      "nfmsg://friend/conv%ZZ?m=1",
      "nfmsg://friend/conv-1?m=1%2"
    )
    invalidUris.foreach { raw =>
      assert(SocialMessageLocator.parse(raw).isLeft, s"Expected Left for '$raw'")
    }

    assert(SocialMessageLocator.build("Bot", "c1", "1").isLeft) // 大小写敏感：Bot 不在 LocatorKinds
    assert(SocialMessageLocator.build("friend", "  ", "1").isLeft)
    assert(SocialMessageLocator.build("friend", "c1", " ").isLeft)

  test("fromReplyPair and toReplyPair superset conversion"):
    val locEither = SocialMessageLocator.fromReplyPair(
      kind = "friend",
      replyToConversationId = Some("conv-9"),
      replyToMessageId = Some(77L),
      displayName = Some("Bob")
    )
    assert(locEither.isRight)
    val loc = locEither.toOption.get
    assertEquals(loc.uri, "nfmsg://friend/conv-9?m=77")
    assertEquals(loc.toReplyPair, ("conv-9", Some(77L)))
    assertEquals(loc.messageIdLong, Some(77L))

    assert(SocialMessageLocator.fromReplyPair("friend", None, Some(1L)).isLeft)
    assert(SocialMessageLocator.fromReplyPair("friend", Some("c"), Some(0L)).isLeft)

  test("JSON encode and decode round-trip"):
    val loc = SocialMessageLocator
      .build("group", "grp-1", "55", Some(12345L), Some("u-1"), Some("Dev Team"))
      .toOption
      .get
    val jsonStr = loc.asJson.noSpaces
    val decoded = decode[SocialMessageLocator](jsonStr)
    assertEquals(decoded, Right(loc))
