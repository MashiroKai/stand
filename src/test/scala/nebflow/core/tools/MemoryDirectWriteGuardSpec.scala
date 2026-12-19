package nebflow.core.tools

import munit.FunSuite
import nebflow.shared.{MemoryBudget, PathUtil}

import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * MemoryDirectWriteGuard spec（govmemory 批 2026-09-25，作者裁定 (e)① +
 * (f) 直写新形态的机械可复现面）。
 *
 * 覆盖：
 *  - classify：三层预算面（user / agent / project）逐路径判定；非预算层 ⇒ None
 *    （detail 文件、其它 agent 的 memory.md 不在闸内——与旧记账工具目标域同界）。
 *  - preCheck（只读、零写盘）：超硬顶且净增 ⇒ Left（结构化拒绝文案带
 *    MEMORYEDIT_BUDGET 与 top 节）；预算内/软警区 ⇒ Right；真收缩豁免的判据
 *    单源 MemoryWriteGate.shrinkExempt（该判据自身由 MemoryWriteGateSpec 钉住）。
 *  - postWriteReminder：超 80% 软线 ⇒ `<system-reminder>`（软/硬顶两变体）；
 *    预算内/非预算层 ⇒ ""；24h 同键防骚扰（同文件窗口内第二次 ⇒ ""）；
 *    resetForTest 清账后可再提醒。
 *
 * 隔离纪律：**本 spec 零写 `~/.stand` / `~/.nebflow`**——user/agent 两层用真实 home
 * 路径字符串只做 classify/preCheck（目标文件不存在，preSize=0 ⇒ 任何投影都是净增，
 * 恰好覆盖「首写即受闸」形态；并断言 preCheck 未在盘上创建任何文件）；需要盘上实件
 * 的提醒面走 project 层（临时 workspace 下的 `.stand/memory.md` 与迁移期旧位
 * `.nebflow/memory.md`，classify 的判定式对任何非全局 home 的 workspace 都给 "project"）。
 */
class MemoryDirectWriteGuardSpec extends FunSuite:

  override def beforeEach(context: munit.BeforeEach): Unit =
    MemoryDirectWriteGuard.resetForTest()
    super.beforeEach(context)

  /** 真实时钟量级（墙钟毫秒）；防骚扰窗的判定在 0 起点的假时钟上会误判「窗口内」。 */
  private val Epoch = 1_700_000_000_000L

  private val home = sys.props("user.home")
  private val userPath = s"$home/.nebflow/User.md"
  private val agentPath = s"$home/.nebflow/agents/Nebula/memory.md"

  // ── classify：三层预算面 ─────────────────────────────────

  test("Memory index accepts case-only instructions and rejects remembered facts"):
    val valid = "- 需要判断审美时 → profile-db K3\n- 追溯裁定经过时 → stand-recall 对话检索\n"
    assertEquals(MemoryDirectWriteGuard.validateIndex(valid), Right(()))
    val invalid = "- Kai 喜欢蓝色紧凑界面\n"
    val refused = MemoryDirectWriteGuard.validateIndex(invalid)
    assert(refused.isLeft)
    assert(refused.swap.toOption.get.contains("改写"))

  test("Memory index path is recognized and preCheck enforces case-only rule"):
    val indexPath = s"$home/.nebflow/Memory.md"
    assertEquals(MemoryDirectWriteGuard.classify(indexPath), Some("index"))
    assert(MemoryDirectWriteGuard.preCheck(indexPath, "- 要判断偏好时 → profile-db K3\n").isRight)
    assert(MemoryDirectWriteGuard.preCheck(indexPath, "- 作者偏好是蓝色\n").isLeft)

  test("classify: user / agent 两层按精确路径命中"):
    assertEquals(MemoryDirectWriteGuard.classify(userPath), Some("user"))
    assertEquals(MemoryDirectWriteGuard.classify(agentPath), Some("agent"))

  test("classify: project 层 = 任意 workspace 的 .nebflow/memory.md（全局 home 下除外）"):
    val ws = os.temp.dir(prefix = "nb-mdwg-spec") / "proj-x"
    val p = (ws / ".nebflow" / "memory.md").toString
    assertEquals(MemoryDirectWriteGuard.classify(p), Some("project"))
    // 全局 home 域内的同名相对形态不算 project 层（全局三层判定优先）
    assertEquals(
      MemoryDirectWriteGuard.classify(s"$home/.nebflow/memory.md"),
      Some("index"),
      "global-home Memory.md is the case-only navigation index (memory-index-layer proposal, Intent)"
    )

  test("R-3: 新路径 <ws>/.stand/memory.md 走 project 分支（不被 index 分支遮蔽）"):
    val ws = os.temp.dir(prefix = "nb-mdwg-spec-stand") / "proj-x"
    val p = (ws / ".stand" / "memory.md").toString
    assertEquals(MemoryDirectWriteGuard.classify(p), Some("project"))
    // 普通项目记忆正文（非 case 白名单）在预算内必须放行：若被误判 index 会被 validateIndex 拒绝
    assert(
      MemoryDirectWriteGuard.preCheck(p, "项目背景：这是普通记忆正文，不是 case 行。\n").isRight,
      "project layer must not be validated as the case-only index"
    )
    // 超硬顶且净增 ⇒ 仍走 project 预算闸拒绝（文案是预算码，不是 case 格式拒绝）
    val projected = "y" * (MemoryBudget.ProjectHardBytes.toInt + 100)
    val refused = MemoryDirectWriteGuard.preCheck(p, projected)
    assert(refused.isLeft, "over-hard-cap project memory must be refused")
    val msg = refused.swap.toOption.get.message
    assert(msg.contains("MEMORYEDIT_BUDGET"), s"structured budget code: $msg")
    assert(!msg.contains("case 格式"), s"must not take the index case-only branch: $msg")

  test("R-2/R-3: 新路径 <ws>/.stand/memory.md 超软线 ⇒ 项目层提醒；旧路径 .nebflow 仍判 project"):
    val ws = os.temp.dir(prefix = "nb-mdwg-stand-new") / "ws"
    os.makeDir.all(ws / ".stand")
    val p = ws / ".stand" / "memory.md"
    assertEquals(MemoryDirectWriteGuard.classify(p.toString), Some("project"))
    val bytes = MemoryBudget.ProjectSoftBytes + 100
    os.write.over(p, "x" * bytes.toInt)
    val r = MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 5_000L)
    assert(r.startsWith("<system-reminder>"), s"project reminder for new path: $r")
    assert(r.contains(s"soft line ${MemoryBudget.ProjectSoftBytes}"), s"project soft line: $r")
    assertEquals(
      MemoryDirectWriteGuard.classify((ws / ".nebflow" / "memory.md").toString),
      Some("project"),
      "legacy .nebflow memory path stays guarded during migration"
    )

  test("R-3: 数据根索引文件走 index 分支，且与工作区项目层互不遮蔽"):
    val savedRoot = PathUtil.dataRoot
    val dataRoot = os.temp.dir(prefix = "nb-mdwg-index-root")
    try
      PathUtil.setDataRoot(dataRoot)
      val index = dataRoot / "Memory.md"
      assertEquals(MemoryDirectWriteGuard.classify(index.toString), Some("index"))
      // index 分支仍执行 case-only 校验
      assert(MemoryDirectWriteGuard.preCheck(index.toString, "- 作者偏好是蓝色\n").isLeft)
      assert(MemoryDirectWriteGuard.preCheck(index.toString, "- 要判断偏好时 → profile-db K3\n").isRight)
      // 大小写变体仍是全局索引
      assertEquals(MemoryDirectWriteGuard.classify((dataRoot / "memory.md").toString), Some("index"))
      // 同一换根下，工作区项目记忆（新旧路径）都是 project 而非 index
      val ws = os.temp.dir(prefix = "nb-mdwg-index-ws") / "ws"
      assertEquals(
        MemoryDirectWriteGuard.classify((ws / ".stand" / "memory.md").toString),
        Some("project"),
        "<ws>/.stand/memory.md must stay project while a dataRoot is active"
      )
      assertEquals(MemoryDirectWriteGuard.classify((ws / ".nebflow" / "memory.md").toString), Some("project"))
    finally PathUtil.setDataRoot(savedRoot)
    end try

  test("classify: 非预算层 ⇒ None（detail 文件 / 其它 agent / 普通文件）"):
    assertEquals(
      MemoryDirectWriteGuard.classify(s"$home/.nebflow/memory/abc123.md"),
      None,
      "detail files stay outside the whitelist"
    )
    assertEquals(
      MemoryDirectWriteGuard.classify(s"$home/.nebflow/agents/Coder/memory.md"),
      None,
      "non-Nebula agent memory stays outside"
    )
    assertEquals(MemoryDirectWriteGuard.classify("/tmp/whatever/notes.md"), None)

  // ── preCheck：写前检查（只读、零写盘）─────────────────────

  test("preCheck: user 层投影超硬顶且净增 ⇒ Left 拒绝（文案带 MEMORYEDIT_BUDGET + top 节），且零写盘"):
    val before = os.Path(userPath)
    val existedBefore = os.exists(before)
    val projected = "## Bulk\n\n" + ("x" * (MemoryBudget.UserHardBytes.toInt + 100))
    val result = MemoryDirectWriteGuard.preCheck(userPath, projected)
    assert(result.isLeft, "over-hard-cap net growth must be refused")
    val msg = result.swap.toOption.get.message
    assert(msg.contains("MEMORYEDIT_BUDGET"), s"structured budget code: $msg")
    assert(msg.contains("## Bulk"), "refusal text names the largest sections")
    // 只读闸：拒绝路径不在盘上留下任何文件（目标原本不在 ⇒ 现在也不在）
    assertEquals(os.exists(before), existedBefore, "preCheck must not create or touch the target file")

  test("preCheck: agent 层预算内投影 ⇒ Right 放行"):
    val result = MemoryDirectWriteGuard.preCheck(agentPath, "- 一条正常条目\n")
    assert(result.isRight)

  test("preCheck: 非预算层不设闸（detail 文件任意大小都放行）"):
    val p = os.temp.dir() / "detail-xyz.md"
    val projected = "x" * (MemoryBudget.AgentHardBytes.toInt + 1000)
    assert(
      MemoryDirectWriteGuard.preCheck(p.toString, projected).isRight,
      "unclassified paths pass the guard (whitelist scope)"
    )

  test("preCheck: 软警区（超软线未超硬顶）⇒ Right 放行（提醒面交给 postWriteReminder）"):
    val ws = os.temp.dir(prefix = "nb-mdwg-spec-soft") / "ws"
    os.makeDir.all(ws / ".nebflow")
    val p = ws / ".nebflow" / "memory.md"
    os.write.over(p, "x" * (MemoryBudget.ProjectSoftBytes.toInt + 10)) // 软警区实件
    val projected = "y" * (MemoryBudget.ProjectSoftBytes.toInt + 20)
    assert(
      MemoryDirectWriteGuard.preCheck(p.toString, projected).isRight,
      "warn zone passes the pre-check; only the hard cap refuses"
    )

  // ── postWriteReminder：超限即时提醒 + 24h 防骚扰 ──────────

  test("postWriteReminder: 超软线未超硬顶 ⇒ 软变体 system-reminder（带字节数与软线读数）"):
    val ws = os.temp.dir(prefix = "nb-mdwg-remind") / "ws"
    os.makeDir.all(ws / ".nebflow")
    val p = ws / ".nebflow" / "memory.md"
    val bytes = MemoryBudget.ProjectSoftBytes + 100 // > 8KB 软线，< 10KB 硬顶
    os.write.over(p, "x" * bytes.toInt)
    val r = MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 1_000L)
    assert(r.startsWith("<system-reminder>"), s"engine system-reminder form: $r")
    assert(r.contains("Memory budget:"), s"soft variant copy: $r")
    assert(r.contains(s"$bytes bytes"), "carries the actual byte count")
    assert(r.contains(s"soft line ${MemoryBudget.ProjectSoftBytes}"), "carries the soft line")
    assert(!r.contains("HARD CAP"), "not the hard variant")

  test("postWriteReminder: 超硬顶 ⇒ 硬变体（拒绝预告 + 先收缩指引）"):
    val ws = os.temp.dir(prefix = "nb-mdwg-hard") / "ws"
    os.makeDir.all(ws / ".nebflow")
    val p = ws / ".nebflow" / "memory.md"
    val bytes = MemoryBudget.ProjectHardBytes + 500
    os.write.over(p, "x" * bytes.toInt)
    val r = MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 2_000L)
    assert(r.startsWith("<system-reminder>"))
    assert(r.contains("HARD CAP"), s"hard variant copy: $r")
    assert(r.contains("Shrink first"), "hard variant points at the self-rescue path")

  test("postWriteReminder: 24h 防骚扰——同键窗口内第二次为空；resetForTest 后可再提醒"):
    val ws = os.temp.dir(prefix = "nb-mdwg-dedup") / "ws"
    os.makeDir.all(ws / ".nebflow")
    val p = ws / ".nebflow" / "memory.md"
    os.write.over(p, "x" * (MemoryBudget.ProjectSoftBytes + 10).toInt)
    val t0 = Epoch
    assert(MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = t0).nonEmpty, "first reminder fires")
    assert(
      MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = t0 + 3600_000L).isEmpty,
      "same key within 24h is suppressed"
    )
    assert(
      MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = t0 + 23L * 3600_000L).isEmpty,
      "still suppressed near the window edge"
    )
    MemoryDirectWriteGuard.resetForTest()
    assert(
      MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = t0 + 3600_000L).nonEmpty,
      "ledger cleared ⇒ reminder fires again"
    )

  test("postWriteReminder: 预算内 ⇒ 空；非预算层 ⇒ 空"):
    val ws = os.temp.dir(prefix = "nb-mdwg-within") / "ws"
    os.makeDir.all(ws / ".nebflow")
    val p = ws / ".nebflow" / "memory.md"
    os.write.over(p, "- tiny\n")
    assertEquals(MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = 1L), "")
    val outside = os.temp.dir() / "plain.md"
    os.write.over(outside, "x" * 9000)
    assertEquals(MemoryDirectWriteGuard.postWriteReminder(outside.toString, nowMs = 1L), "")

  // 投影字节数判定与 MemoryBudget 同一 UTF-8 口径（中文条目的字节税同源）
  test("UTF-8 口径：中文投影按字节（非字符数）计"):
    val projected = "- 记忆条目\n" * 6000 // ~24B/行 × 6000 ≈ 144KB > 50KB 硬顶
    val projectedBytes = projected.getBytes(StandardCharsets.UTF_8).length.toLong
    assert(projectedBytes > MemoryBudget.UserHardBytes, "fixture must exceed the cap in bytes")
    assert(
      MemoryDirectWriteGuard.preCheck(userPath, projected).isLeft,
      "multi-byte content is budgeted by bytes, not chars"
    )

  // ── 换根顺序无关（回归：personal-agent 批 2026-10-04 的实测缺陷）─────────
  //
  // 根因：`classify` 一度只认 `PathUtil.dataRoot` 这一个进程级可换根的基。多个
  // suite 在类体里 `setDataRoot` 且**不还原**（如 MailQueueRootSpec），紧随其后的
  // 本 spec 按 `user.home` 造路径 ⇒ 三层全部判成 `None` ⇒ 闸门 fail-open，且表现
  // 为跨 suite 顺序相关的假红（同一 spec 单跑全绿）。
  //
  // 修复 = 并认两个合法基（运行时数据根 + 默认 home 根），见 MemoryPaths.globalBases。
  // 本用例把该性质钉死在 spec 内：把数据根换到别处后，主实例路径仍须判得中。
  test("层判定与进程内换根顺序解耦（隔壁 suite 泄漏 setDataRoot 后仍判得中）"):
    val savedRoot = PathUtil.dataRoot
    val foreign = os.temp.dir(prefix = "nb-mdwg-foreign-root")
    try
      PathUtil.setDataRoot(foreign) // 模拟一个不还原的相邻 suite
      assertEquals(MemoryDirectWriteGuard.classify(userPath), Some("user"), "user 层判定不得随进程内换根丢失（否则闸门 fail-open）")
      assertEquals(MemoryDirectWriteGuard.classify(agentPath), Some("agent"), "agent 层（旧位）同样不得丢失")
      assertEquals(
        MemoryDirectWriteGuard.classify(s"$home/.nebflow/Soul.md"),
        Some("agent"),
        "agent 层（新根层 Soul.md）同样不得丢失"
      )
      // 换根后，隔离实例自己的路径也必须认（不能只认默认 home）
      assertEquals(MemoryDirectWriteGuard.classify(s"$foreign/User.md"), Some("user"), "隔离实例的数据根仍是合法基")
      // 全局 home 域内的 memory.md 依旧不是 project 层
      assertEquals(
        MemoryDirectWriteGuard.classify(s"$home/.nebflow/memory.md"),
        Some("index"),
        "global-home Memory.md stays classified as the case-only navigation index (proposal Intent)"
      )
    finally PathUtil.setDataRoot(savedRoot)
    end try
  // ── M1a: per-bot Memory.md index ────────────────────────────────────────

  test("M1a classify: per-bot bots/<botId>/Memory.md is an index; ownership/穿越拒绝"):
    val perBot = s"$home/.nebflow/bots/bot-beta/Memory.md"
    assertEquals(MemoryDirectWriteGuard.classify(perBot), Some("index"))
    assertEquals(
      MemoryDirectWriteGuard.classify(s"$home/.stand/bots/bot-beta/Memory.md"),
      Some("index"),
      "new default-home base also recognizes per-bot index"
    )
    assertEquals(
      MemoryDirectWriteGuard.classify(s"$home/.nebflow/bots/bot-beta/memory.md"),
      Some("index"),
      "file name case-insensitive"
    )
    // ownership/traversal failures must NOT be classified as an index
    assertEquals(MemoryDirectWriteGuard.classify(s"$home/.nebflow/bots/../Memory.md"), None)
    assertEquals(MemoryDirectWriteGuard.classify(s"$home/.nebflow/bots/a/b/Memory.md"), None)
    assertEquals(MemoryDirectWriteGuard.classify(s"$home/.nebflow/bots/bot-beta/Soul.md"), None)
    assertEquals(MemoryDirectWriteGuard.classify("/tmp/whatever/bots/bot-beta/Memory.md"), None)

  test("M1a preCheck: per-bot index enforces case-only rule + 4KB hard budget"):
    val perBot = s"$home/.nebflow/bots/bot-beta/Memory.md"
    assert(MemoryDirectWriteGuard.preCheck(perBot, "- 要查画像时 → stand profile user.K1\n").isRight)
    assert(MemoryDirectWriteGuard.preCheck(perBot, "- 作者喜欢蓝色\n").isLeft)
    val manyCases = ("- 需要查常见场景 → stand profile user.K1\n" * 150)
    val bytes = manyCases.getBytes(StandardCharsets.UTF_8).length.toLong
    assert(bytes > MemoryBudget.IndexHardBytes, s"fixture must exceed 4KB: $bytes")
    val refused = MemoryDirectWriteGuard.preCheck(perBot, manyCases)
    assert(refused.isLeft, "over-4KB per-bot index growth must be refused")
    val msg = refused.swap.toOption.get.message
    assert(msg.contains("MEMORYEDIT_BUDGET"), s"budget code: $msg")
    assert(msg.contains(MemoryBudget.IndexHardBytes.toString), s"names the 4KB hard cap: $msg")

  test("M1a postWriteReminder: per-bot index uses 4KB/3.2KB thresholds and index copy"):
    val savedRoot = PathUtil.dataRoot
    val dataRoot = os.temp.dir(prefix = "nb-mdwg-bot-index")
    try
      PathUtil.setDataRoot(dataRoot)
      val p = dataRoot / "bots" / "bot-beta" / "Memory.md"
      os.makeDir.all(p / os.up)
      os.write.over(p, "x" * (MemoryBudget.IndexSoftBytes.toInt + 50))
      val softReminder = MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 20_000L)
      assert(softReminder.startsWith("<system-reminder>"), softReminder)
      assert(softReminder.contains("Memory index budget:"), softReminder)
      assert(softReminder.contains(s"soft line ${MemoryBudget.IndexSoftBytes}"), softReminder)
      MemoryDirectWriteGuard.resetForTest()
      os.write.over(p, "x" * (MemoryBudget.IndexHardBytes.toInt + 50))
      val hardReminder = MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 30_000L)
      assert(hardReminder.contains("Memory index HARD CAP"), hardReminder)
      assert(hardReminder.contains("Shrink first"), hardReminder)
      assertEquals(
        MemoryDirectWriteGuard.postWriteReminder(s"$home/.nebflow/bots/bot-beta/Memory.md", nowMs = 1L),
        "",
        "missing file within budget ⇒ no reminder"
      )
    finally PathUtil.setDataRoot(savedRoot)
    end try

  test("M1a postWriteReminder: index case count >25 advisory-only reminder; 25 cases silent"):
    val savedRoot = PathUtil.dataRoot
    val dataRoot = os.temp.dir(prefix = "nb-mdwg-bot-count")
    try
      PathUtil.setDataRoot(dataRoot)
      val p = dataRoot / "bots" / "bot-beta" / "Memory.md"
      os.makeDir.all(p / os.up)
      val line = "- 场景 → stand profile user.K1\n"
      val over25 = line * 26
      assert(
        over25.getBytes(StandardCharsets.UTF_8).length < MemoryBudget.IndexSoftBytes,
        "fixture stays below soft line so only count advisory can fire"
      )
      assert(MemoryDirectWriteGuard.preCheck(p.toString, over25).isRight, "count never blocks preCheck")
      os.write.over(p, over25)
      MemoryDirectWriteGuard.resetForTest()
      val advisory = MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 40_000L)
      assert(advisory.contains("Memory index advisory"), advisory)
      assert(advisory.contains("26 cases"), advisory)
      assert(advisory.contains("never blocks a write"), advisory)
      // 25 cases within budget ⇒ silent
      os.write.over(p, line * 25)
      MemoryDirectWriteGuard.resetForTest()
      assertEquals(MemoryDirectWriteGuard.postWriteReminder(p.toString, nowMs = Epoch + 50_000L), "")
    finally PathUtil.setDataRoot(savedRoot)
    end try

end MemoryDirectWriteGuardSpec
