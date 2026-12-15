package nebflow.core.docedit

import munit.FunSuite
import nebflow.shared.{BoundTarget, SessionMeta, UiMessage}

/**
 * Per-document Q&A history (standard §4): only doc-bound temp sessions for the
 * same document/device, newest first, first question + turn count.
 */
class BoundSessionHistorySpec extends FunSuite:

  private def meta(
    id: String,
    updatedAt: Long,
    kind: Option[String] = Some("temp"),
    bound: Option[BoundTarget] = None
  ): SessionMeta =
    SessionMeta(
      id = id,
      name = s"问 · $id",
      createdAt = updatedAt - 10,
      updatedAt = updatedAt,
      hasUnread = false,
      sessionKind = kind,
      boundTarget = bound
    )

  private def docBound(path: String, device: Option[String] = None): BoundTarget =
    BoundTarget.doc(ref = path, device = device, name = path.split('/').lastOption.getOrElse(path), anchor = None)

  test("matches only temp sessions bound to the same doc and device"):
    val target = docBound("D:/docs/a.md")
    val same = meta("s1", 100, bound = Some(target))
    val otherDoc = meta("s2", 200, bound = Some(docBound("D:/docs/b.md")))
    val unbound = meta("s3", 300)
    val nonTemp = meta("s4", 400, kind = Some("bot"), bound = Some(target))
    val slashVariant = meta("s5", 500, bound = Some(docBound("D:\\docs\\a.md")))
    assert(BoundSessionHistory.matches(same, "D:/docs/a.md", None))
    assert(BoundSessionHistory.matches(slashVariant, "D:/docs/a.md", None))
    assert(!BoundSessionHistory.matches(otherDoc, "D:/docs/a.md", None))
    assert(!BoundSessionHistory.matches(unbound, "D:/docs/a.md", None))
    assert(!BoundSessionHistory.matches(nonTemp, "D:/docs/a.md", None))
    assert(!BoundSessionHistory.matches(same, "D:/docs/a.md", Some("pc-2")))

  test("local device spellings are equivalent (None / '' / local)"):
    val bound = meta("s1", 100, bound = Some(docBound("D:/docs/a.md", None)))
    assert(BoundSessionHistory.matches(bound, "D:/docs/a.md", Some("local")))
    assert(BoundSessionHistory.matches(bound, "D:/docs/a.md", Some("")))
    val remote = meta("s2", 100, bound = Some(docBound("D:/docs/a.md", Some("pc-2"))))
    assert(BoundSessionHistory.matches(remote, "D:/docs/a.md", Some("pc-2")))
    assert(!BoundSessionHistory.matches(remote, "D:/docs/a.md", None))

  test("entriesFor sorts newest first, summarizes first question and turn count"):
    val target = docBound("D:/docs/a.md")
    val old = meta("old", 100, bound = Some(target))
    val recent = meta("recent", 300, bound = Some(target))
    val other = meta("other", 999, bound = Some(docBound("D:/docs/b.md")))
    val ui: Map[String, List[UiMessage]] = Map(
      "old" -> List(
        UiMessage.User("first old question", injected = false, timestamp = 1),
        UiMessage.Ai("answer"),
        UiMessage.User("injected", injected = true, timestamp = 2),
        UiMessage.User("second old question", injected = false, timestamp = 3)
      ),
      "recent" -> List(UiMessage.User("  recent   question\nwith spaces ", injected = false, timestamp = 4))
    )
    val entries = BoundSessionHistory.entriesFor(
      List(old, recent, other),
      "D:/docs/a.md",
      None,
      id => ui.getOrElse(id, Nil)
    )
    assertEquals(entries.map(_.sessionId), List("recent", "old"))
    assertEquals(entries.head.firstQuestion, "recent question with spaces")
    assertEquals(entries.head.turnCount, 1)
    assertEquals(entries(1).firstQuestion, "first old question")
    assertEquals(entries(1).turnCount, 2)

  test("entriesFor falls back to session name when no user messages exist"):
    val target = docBound("D:/docs/a.md")
    val m = meta("empty", 100, bound = Some(target))
    val entries = BoundSessionHistory.entriesFor(List(m), "D:/docs/a.md", None, _ => Nil)
    assertEquals(entries.head.firstQuestion, m.name)
    assertEquals(entries.head.turnCount, 0)

end BoundSessionHistorySpec
