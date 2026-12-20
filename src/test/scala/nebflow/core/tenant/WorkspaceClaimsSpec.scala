package nebflow.core.tenant

import munit.FunSuite
import nebflow.core.tenant.WorkspaceClaims.given

/**
 * 工作区跨租户占用声明单测（多租户阶段 1 B8 批，2026-12-20；项 10 / C17 / 裁定 8）。
 *
 * 计划验收清单逐条钉：归一化、跨账号拒绝（点名占用者）、同账号更新放行、
 * 临时根路径（machineRoot 即参数，任意目录都成立）、损坏文件 fail-closed、
 * 回退口径（删声明文件即失效）。纯函数 + 显式 machineRoot 参数，零全局态。
 */
class WorkspaceClaimsSpec extends FunSuite:

  private val root: os.Path = os.temp.dir(prefix = "ws-claims-spec")

  override def afterEach(context: munit.AfterEach): Unit =
    os.remove.all(root)
    os.makeDir.all(root)

  // ── 归一化（单源 = IsolationGuards.normalizeString）────────────────────

  test("normalizeKey: backslashes, duplicate separators, trailing slash, drive-letter case"):
    assertEquals(WorkspaceClaims.normalizeKey("D:\\a\\b"), "D:/a/b")
    assertEquals(WorkspaceClaims.normalizeKey("D:/a//b/"), "D:/a/b")
    assertEquals(WorkspaceClaims.normalizeKey("d:/a/b"), "D:/a/b")

  test("normalizeKey is the ONE form used for claim keys (same string, one row)"):
    // 三种写法命中同一声明行 —— 第二次 check 命中的必须是已声明的那行。
    WorkspaceClaims.claim(root, "D:\\proj\\ws", Some("sub-A"), "p1")
    val checked = WorkspaceClaims.check(root, "d:/proj/ws/", Some("sub-B"), "p2")
    assert(checked.isLeft, "different spelling of the same path must hit the same claim row")
    val onDisk = os.read(WorkspaceClaims.path(root))
    assert(onDisk.contains("D:/proj/ws"), onDisk)

  // ── 检查腿 ──────────────────────────────────────────────────────────────

  test("check on a missing claims file allows (file absence = no declarations)"):
    assertEquals(WorkspaceClaims.check(root, "/ws/x", Some("sub-A"), "p1"), Right(()))

  test("cross-claimant check refuses and names the occupying account"):
    WorkspaceClaims.claim(root, "/ws/x", Some("sub-A"), "proj-A")
    val refused = WorkspaceClaims.check(root, "/ws/x", Some("sub-B"), "proj-B")
    assert(refused.isLeft)
    val msg = refused.swap.toOption.get
    assert(msg.contains("account 'sub-A'"), msg)
    assert(msg.contains("proj-A"), msg)
    assert(msg.contains("/ws/x"), msg)
    assert(msg.contains(WorkspaceClaims.FileName), msg)
    // 占用者自身不受影响（同占用者放行）
    assertEquals(WorkspaceClaims.check(root, "/ws/x", Some("sub-A"), "proj-A-retry"), Right(()))

  test("flat marker (no account layer) conflicts with an account claim, and vice versa"):
    // 平铺主实例先占（"" 标记），账号租户再来 ⇒ 拒
    WorkspaceClaims.claim(root, "/ws/f", None, "main-proj")
    val byAccount = WorkspaceClaims.check(root, "/ws/f", Some("sub-B"), "t-proj")
    assert(byAccount.swap.toOption.get.contains("the default root"), byAccount.toString)
    // 账号租户先占，平铺主实例再来 ⇒ 拒
    WorkspaceClaims.claim(root, "/ws/g", Some("sub-B"), "t-proj")
    val byFlat = WorkspaceClaims.check(root, "/ws/g", None, "main-proj")
    assert(byFlat.isLeft, byFlat.toString)
    // 平铺 vs 平铺（同声明文件 = 同根上下文）⇒ 放行
    assertEquals(WorkspaceClaims.check(root, "/ws/f", None, "main-proj-2"), Right(()))

  test("same claimant re-claim updates the row (project + updatedAt refresh)"):
    WorkspaceClaims.claim(root, "/ws/u", Some("sub-A"), "proj-old")
    val before = io.circe.parser
      .parse(os.read(WorkspaceClaims.path(root)))
      .flatMap(_.hcursor.downField("claims").downField("/ws/u").get[Long]("updatedAt"))
      .toOption
      .get
    Thread.sleep(5)
    WorkspaceClaims.claim(root, "/ws/u", Some("sub-A"), "proj-new")
    val json = io.circe.parser.parse(os.read(WorkspaceClaims.path(root))).toOption.get
    val row = json.hcursor.downField("claims").downField("/ws/u")
    assertEquals(row.get[String]("project").toOption, Some("proj-new"))
    assert(row.get[Long]("updatedAt").toOption.exists(_ >= before), "updatedAt must refresh")

  test("different workspaces coexist in one file (per-path rows, version header present)"):
    WorkspaceClaims.claim(root, "/ws/1", Some("sub-A"), "p1")
    WorkspaceClaims.claim(root, "/ws/2", Some("sub-B"), "p2")
    val json = io.circe.parser.parse(os.read(WorkspaceClaims.path(root))).toOption.get
    assertEquals(json.hcursor.downField("version").as[Int].toOption, Some(1))
    val claims = json.hcursor.downField("claims").as[Map[String, WorkspaceClaim]].toOption.get
    assertEquals(claims.keySet, Set("/ws/1", "/ws/2"))
    assertEquals(claims("/ws/2"), WorkspaceClaim("sub-B", "p2", claims("/ws/2").updatedAt))

  // ── 损坏文件 fail-closed ────────────────────────────────────────────────

  test("corrupt claims file: check refuses (fail-closed), claim does not overwrite"):
    os.write.over(WorkspaceClaims.path(root), "{corrupt")
    val checked = WorkspaceClaims.check(root, "/ws/x", Some("sub-A"), "p1")
    assert(checked.isLeft, "corrupt declaration file must fail the check closed")
    assert(checked.swap.toOption.get.contains("unreadable"), checked.toString)
    // 声明腿绝不拿一行新声明冲掉整个（损坏的）档 —— 字节原样保留
    val before = os.read(WorkspaceClaims.path(root))
    assert(WorkspaceClaims.claim(root, "/ws/x", Some("sub-A"), "p1").isLeft)
    assertEquals(os.read(WorkspaceClaims.path(root)), before)

  test("wrong-shape claims file (claims not a map) is refused like corruption"):
    os.write.over(WorkspaceClaims.path(root), """{"version":1,"claims":"nope"}""")
    assert(WorkspaceClaims.check(root, "/ws/x", Some("sub-A"), "p1").isLeft)

  // ── 回退口径 ────────────────────────────────────────────────────────────

  test("rollback: deleting the declaration file restores allow-all (计划 B8 回退口径)"):
    WorkspaceClaims.claim(root, "/ws/r", Some("sub-A"), "p1")
    assert(WorkspaceClaims.check(root, "/ws/r", Some("sub-B"), "p2").isLeft)
    os.remove(WorkspaceClaims.path(root))
    assertEquals(WorkspaceClaims.check(root, "/ws/r", Some("sub-B"), "p2"), Right(()))

  // ── 临时根路径（阶段 0 任意绝对路径）───────────────────────────────────

  test("arbitrary temp-root path works (claims file lives at that machine root)"):
    val tmpRoot = os.temp.dir(prefix = "ws-claims-temp-root")
    try
      assertEquals(
        WorkspaceClaims.check(tmpRoot, "/ws/t", Some("sub-A"), "p1"),
        Right(()),
        "fresh temp root has no claims file"
      )
      WorkspaceClaims.claim(tmpRoot, "/ws/t", Some("sub-A"), "p1")
      assert(os.exists(tmpRoot / "workspace-claims.json"))
      assert(WorkspaceClaims.check(tmpRoot, "/ws/t", Some("sub-B"), "p2").isLeft)
    finally os.remove.all(tmpRoot)

  // ── claimant 标签 ───────────────────────────────────────────────────────

  test("claimantLabel names accounts and the flat root distinctly"):
    assertEquals(WorkspaceClaims.claimantLabel("sub-9"), "account 'sub-9'")
    assertEquals(WorkspaceClaims.claimantLabel(WorkspaceClaims.FlatClaimantKey), "the default root (no account layer)")

end WorkspaceClaimsSpec
