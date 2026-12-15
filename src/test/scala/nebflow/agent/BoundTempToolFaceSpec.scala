package nebflow.agent

import munit.FunSuite
import nebflow.actor.AgentDef
import nebflow.core.tools.ToolRegistry
import nebflow.shared.BoundTarget

/**
 * bound-temp-session standard §8 / canvas-ask-temp-session phase 2a:
 * a temp session bound to a document keeps ordinary Edit/Write closed and gets
 * the dedicated `diff_edit` tool; unbound temp sessions and other roles keep
 * their legacy face.
 */
class BoundTempToolFaceSpec extends FunSuite:

  private object CoreProbe extends AgentCore:

    def allowed(
      defn: AgentDef,
      tempSession: Boolean = false,
      askSession: Boolean = false,
      boundTarget: Option[BoundTarget] = None
    ): Set[String] =
      buildAllowedToolSet(
        defn,
        depth = 0,
        askSession = askSession,
        tempSession = tempSession,
        boundTarget = boundTarget
      )

    def face(
      defn: AgentDef,
      tempSession: Boolean = false,
      boundTarget: Option[BoundTarget] = None
    ): List[String] =
      buildToolList(defn, depth = 0, tempSession = tempSession, boundTarget = boundTarget)
        .getOrElse(Nil)
        .map(_.name)

  private val tempDef = AgentDef(name = "temp", description = "", tools = Nil, systemPrompt = "")

  private val rootDef = AgentDef(
    name = nebflow.actor.RootAgentIdentity.Name,
    description = "",
    tools = List("*"),
    systemPrompt = ""
  )

  private def docBound(path: String): BoundTarget =
    BoundTarget.doc(ref = path, device = None, name = "doc.md", anchor = None)

  test("diff_edit is registered in the tool registry"):
    assert(ToolRegistry.ALL_TOOLS.exists(_.name == "diff_edit"), "diff_edit tool must be registered")
    assertEquals(ToolRegistry.TOOL_MAP.get("diff_edit").map(_.name), Some("diff_edit"))

  test("temp session bound to a document: diff_edit granted, Edit/Write closed"):
    val bound = docBound("D:/workspace/docs/a.md")
    val allowed = CoreProbe.allowed(tempDef, tempSession = true, boundTarget = Some(bound))
    assert(allowed.contains("diff_edit"), s"allowed=$allowed")
    assert(allowed.contains("Read"), s"allowed=$allowed")
    assert(allowed.contains("Grep"), s"allowed=$allowed")
    assert(allowed.contains("Bash"), s"allowed=$allowed")
    assert(!allowed.contains("Edit"), "bound doc temp session must close Edit")
    assert(!allowed.contains("Write"), "bound doc temp session must close Write")
    assert(!allowed.contains("PdfPage"), "markdown binding must not expose PdfPage")

    val face = CoreProbe.face(tempDef, tempSession = true, boundTarget = Some(bound))
    assert(face.contains("diff_edit"), s"face=$face")
    assert(!face.contains("Edit"), s"face=$face")
    assert(!face.contains("Write"), s"face=$face")

  test("PDF binding: PdfPage added alongside diff_edit, Edit/Write closed"):
    val bound = docBound("D:/workspace/docs/manual.pdf")
    val allowed = CoreProbe.allowed(tempDef, tempSession = true, boundTarget = Some(bound))
    assert(allowed.contains("diff_edit"))
    assert(allowed.contains("PdfPage"))
    assert(!allowed.contains("Edit"))
    assert(!allowed.contains("Write"))

  test("unbound temp session keeps legacy face (Edit/Write open, no diff_edit)"):
    val allowed = CoreProbe.allowed(tempDef, tempSession = true, boundTarget = None)
    assert(allowed.contains("Edit"))
    assert(allowed.contains("Write"))
    assert(!allowed.contains("diff_edit"))
    assert(!allowed.contains("PdfPage"))

  test("main / ask sessions never get diff_edit"):
    assert(!CoreProbe.allowed(rootDef, tempSession = false, boundTarget = None).contains("diff_edit"))
    assert(
      !CoreProbe.allowed(rootDef, tempSession = false, boundTarget = Some(docBound("D:/a.md"))).contains("diff_edit")
    )
    assert(!CoreProbe.allowed(tempDef, askSession = true, boundTarget = None).contains("diff_edit"))

end BoundTempToolFaceSpec
